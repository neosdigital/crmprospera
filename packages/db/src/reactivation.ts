import { LeadStatus, Prisma } from "@prisma/client";
import { prisma } from "./index";
import { isQuietHours, QUIET_HOURS_END, QUIET_HOURS_START } from "./quiet-hours";
import { sendReactivationPush } from "./push";

/**
 * Reativação: a cada X minutos, avisa cada corretor sobre UM lead da própria carteira, do mais
 * antigo para o mais recente. Não confundir com a coluna "Remarketing" do kanban — leads nela
 * (e em "Perdidos") nunca entram aqui.
 */

/** Só quem está em atendimento ou qualificado. */
export const REACTIVATION_STATUSES: LeadStatus[] = [LeadStatus.IN_PROGRESS, LeadStatus.QUALIFIED];
/** O mesmo lead só volta a ser avisado depois deste prazo. */
export const REACTIVATION_REPEAT_AFTER_DAYS = 7;
/** Lead recém-chegado não entra na fila antes disto. */
export const REACTIVATION_MIN_LEAD_AGE_DAYS = 3;

export const REACTIVATION_MIN_INTERVAL = 10;
export const REACTIVATION_MAX_INTERVAL = 24 * 60;
/** A janela de envio não pode passar do horário de silêncio do sistema (23h–07h). */
export const REACTIVATION_EARLIEST_MINUTE = QUIET_HOURS_END * 60;
export const REACTIVATION_LATEST_MINUTE = QUIET_HOURS_START * 60;
export const REACTIVATION_NOTE_MIN_LENGTH = 10;

const DAY_MS = 24 * 60 * 60 * 1000;
/** O worker roda de minuto em minuto: a folga evita que 40 min virem 41. */
const TICK_TOLERANCE_MS = 30_000;
/** Avanço de etapa até este prazo depois do aviso conta como "reativado" no relatório. */
const REACTIVATED_WINDOW_DAYS = 30;

export type ReactivationConfig = { enabled: boolean; intervalMinutes: number; startMinute: number; endMinute: number };

export const REACTIVATION_DEFAULTS: ReactivationConfig = {
  enabled: false,
  intervalMinutes: 40,
  startMinute: 8 * 60,
  endMinute: 20 * 60,
};

export async function getReactivationConfig(organizationId: string): Promise<ReactivationConfig> {
  const row = await prisma.reactivationSetting.findUnique({ where: { organizationId } });
  if (!row) return { ...REACTIVATION_DEFAULTS };
  const { enabled, intervalMinutes, startMinute, endMinute } = row;
  return { enabled, intervalMinutes, startMinute, endMinute };
}

/** Brasília é UTC-3 fixo (mesma premissa de quiet-hours.ts). */
function brasiliaMinuteOfDay(date: Date): number {
  return (date.getUTCHours() * 60 + date.getUTCMinutes() - 180 + 1440) % 1440;
}

export function isInReactivationWindow(config: ReactivationConfig, date: Date): boolean {
  if (isQuietHours(date)) return false;
  const minute = brasiliaMinuteOfDay(date);
  return minute >= config.startMinute && minute < config.endMinute;
}

/** Leads de um corretor que podem estar na fila (sem considerar o descanso entre avisos). */
export function reactivationQueueWhere(organizationId: string, brokerId: string, now = new Date()): Prisma.LeadWhereInput {
  return {
    organizationId,
    currentBrokerId: brokerId,
    status: { in: REACTIVATION_STATUSES },
    createdAt: { lte: new Date(now.getTime() - REACTIVATION_MIN_LEAD_AGE_DAYS * DAY_MS) },
    OR: [{ reactivationItem: { is: null } }, { reactivationItem: { is: { optOutAt: null } } }],
  };
}

/**
 * Se estiver na hora, avisa o corretor sobre o próximo lead da carteira dele. Devolve o id do
 * lead avisado ou null. A linha de ReactivationBrokerState é travada, então duas execuções
 * simultâneas não mandam dois avisos.
 */
export async function sendNextReactivation(organizationId: string, brokerId: string, now = new Date()) {
  await prisma.reactivationBrokerState.createMany({ data: [{ organizationId, brokerId }], skipDuplicates: true });

  const picked = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT broker_id FROM reactivation_broker_states WHERE broker_id = ${brokerId} FOR UPDATE`;

      const config = await tx.reactivationSetting.findUnique({ where: { organizationId } });
      if (!config?.enabled || !isInReactivationWindow(config, now)) return null;

      const broker = await tx.broker.findUnique({ where: { id: brokerId }, select: { status: true, isInRotation: true } });
      if (!broker || broker.status !== "ACTIVE" || !broker.isInRotation) return null;

      const state = await tx.reactivationBrokerState.findUniqueOrThrow({ where: { brokerId } });
      const wait = config.intervalMinutes * 60_000 - TICK_TOLERANCE_MS;
      if (state.lastSentAt && now.getTime() - state.lastSentAt.getTime() < wait) return null;

      // Lead da roleta esperando resposta tem prioridade: a reativação espera.
      const waitingTurn = await tx.leadAssignment.count({ where: { brokerId, status: "ASSIGNED", expiresAt: { gt: now } } });
      if (waitingTurn > 0) return null;

      const queue = reactivationQueueWhere(organizationId, brokerId, now);
      // Primeiro quem nunca foi avisado (do mais antigo ao mais recente)...
      let lead = await tx.lead.findFirst({
        where: { AND: [queue, { OR: [{ reactivationItem: { is: null } }, { reactivationItem: { is: { lastNotifiedAt: null } } }] }] },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      // ...depois recomeça por quem está há mais tempo sem aviso, respeitando o descanso.
      if (!lead) {
        const rested = new Date(now.getTime() - REACTIVATION_REPEAT_AFTER_DAYS * DAY_MS);
        lead = await tx.lead.findFirst({
          where: { AND: [queue, { reactivationItem: { is: { lastNotifiedAt: { lte: rested } } } }] },
          orderBy: [{ reactivationItem: { lastNotifiedAt: "asc" } }, { createdAt: "asc" }],
          select: { id: true },
        });
      }
      if (!lead) return null;

      // Trava o lead e confere de novo o dono e a etapa: o aviso nunca vai para outro corretor.
      await tx.$queryRaw`SELECT id FROM leads WHERE id = ${lead.id} FOR UPDATE`;
      const current = await tx.lead.findFirst({
        where: { id: lead.id, organizationId, currentBrokerId: brokerId, status: { in: REACTIVATION_STATUSES } },
        select: { id: true, name: true },
      });
      if (!current) return null;

      const data = { brokerId, lastNotifiedAt: now, pendingSince: now, openedAt: null };
      await tx.reactivationItem.upsert({
        where: { leadId: current.id },
        create: { leadId: current.id, organizationId, ...data },
        update: data,
      });
      await tx.reactivationBrokerState.update({ where: { brokerId }, data: { lastSentAt: now } });
      const event = await tx.reactivationEvent.create({
        data: { organizationId, brokerId, leadId: current.id, type: "NOTIFIED", createdAt: now },
      });
      return { lead: current, eventId: event.id, intervalMinutes: config.intervalMinutes };
    },
    { maxWait: 10_000, timeout: 20_000 }
  );

  if (!picked) return null;
  const outcome = await sendReactivationPush(brokerId, picked.lead, picked.intervalMinutes * 60);
  await prisma.reactivationEvent.update({ where: { id: picked.eventId }, data: { metadata: { outcome } } });
  return picked.lead.id;
}

/**
 * Varredura do worker. Corretor sem aparelho com notificação ativada é pulado, para a fila dele
 * não andar sem ele saber (o painel do admin avisa).
 */
export async function sendDueReactivations(organizationId?: string, now = new Date()): Promise<number> {
  if (isQuietHours(now)) return 0;
  const settings = await prisma.reactivationSetting.findMany({
    where: { enabled: true, ...(organizationId ? { organizationId } : {}) },
  });

  let sent = 0;
  for (const config of settings) {
    if (!isInReactivationWindow(config, now)) continue;
    const brokers = await prisma.broker.findMany({
      where: {
        organizationId: config.organizationId,
        // Pausado na roleta (ou fora dela) não recebe aviso — mesma regra de quem entra na roleta.
        status: "ACTIVE",
        isInRotation: true,
        user: { status: "ACTIVE", pushSubscriptions: { some: {} } },
      },
      select: { id: true },
    });
    for (const broker of brokers) {
      try {
        if (await sendNextReactivation(config.organizationId, broker.id, now)) sent += 1;
      } catch (error) {
        console.error("[reactivation] falha ao avisar corretor", broker.id, error);
      }
    }
  }
  return sent;
}

const STAGE_RANK: Partial<Record<LeadStatus, number>> = {
  IN_PROGRESS: 1,
  QUALIFIED: 2,
  SCHEDULED: 3,
  CONVERTED: 4,
};

/**
 * Chamado quando alguém muda a etapa de um lead (na aba Reativação ou no kanban): o card sai da
 * aba e, se o próprio corretor avisado avançou a etapa, conta como reativado no relatório.
 */
export async function recordReactivationStatusChange(params: {
  leadId: string;
  actorBrokerId: string | null;
  from: LeadStatus;
  to: LeadStatus;
  now?: Date;
}) {
  const { leadId, actorBrokerId, from, to, now = new Date() } = params;
  const item = await prisma.reactivationItem.findUnique({ where: { leadId } });
  if (!item) return;

  if (item.pendingSince) {
    await prisma.reactivationItem.update({ where: { leadId }, data: { pendingSince: null } });
  }

  const advanced = (STAGE_RANK[to] ?? 0) > (STAGE_RANK[from] ?? Infinity);
  const recent = item.lastNotifiedAt && now.getTime() - item.lastNotifiedAt.getTime() <= REACTIVATED_WINDOW_DAYS * DAY_MS;
  if (advanced && recent && actorBrokerId === item.brokerId) {
    await prisma.reactivationEvent.create({
      data: { organizationId: item.organizationId, brokerId: item.brokerId, leadId, type: "REACTIVATED", metadata: { from, to } },
    });
  }
}
