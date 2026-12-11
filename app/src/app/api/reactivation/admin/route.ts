import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession, jsonError, ApiError } from "@/lib/api";
import { startOfBrasiliaDay } from "@/lib/brasilia-time";
import {
  prisma,
  getReactivationConfig,
  reactivationQueueWhere,
  REACTIVATION_MIN_INTERVAL,
  REACTIVATION_MAX_INTERVAL,
  REACTIVATION_EARLIEST_MINUTE,
  REACTIVATION_LATEST_MINUTE,
} from "@crm/db";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Painel da Reativação: configuração, situação de cada corretor, relatório e leads fora da fila. */
export async function GET(req: Request) {
  try {
    const session = await requireSession(["OWNER", "ADMIN"]);
    const { organizationId } = session.user;

    // days=1 é "hoje"; days=0 é todo o período.
    const raw = Number(new URL(req.url).searchParams.get("days") ?? 30);
    const days = Number.isInteger(raw) && raw >= 0 && raw <= 365 ? raw : 30;
    const today = startOfBrasiliaDay();
    const since = days === 0 ? null : new Date(today.getTime() - (days - 1) * DAY_MS);

    const [config, brokers, events, todayEvents, optedOut] = await Promise.all([
      getReactivationConfig(organizationId),
      prisma.broker.findMany({
        where: { organizationId },
        orderBy: { displayName: "asc" },
        include: { reactivationState: true, user: { select: { status: true, _count: { select: { pushSubscriptions: true } } } } },
      }),
      prisma.reactivationEvent.findMany({
        where: { organizationId, ...(since ? { createdAt: { gte: since } } : {}) },
        select: { brokerId: true, leadId: true, type: true },
      }),
      prisma.reactivationEvent.groupBy({
        by: ["brokerId"],
        where: { organizationId, type: "NOTIFIED", createdAt: { gte: today } },
        _count: { _all: true },
      }),
      prisma.reactivationItem.findMany({
        where: { organizationId, optOutAt: { not: null } },
        orderBy: { optOutAt: "desc" },
        take: 200,
        include: { lead: { select: { name: true } }, broker: { select: { displayName: true } } },
      }),
    ]);

    const rows = await Promise.all(
      brokers.map(async (broker) => {
        const mine = events.filter((e) => e.brokerId === broker.id);
        const leadsOf = (type: string) => new Set(mine.filter((e) => e.type === type).map((e) => e.leadId)).size;
        const active = broker.status !== "INACTIVE" && broker.user.status === "ACTIVE";
        return {
          paused: broker.status === "PAUSED" || !broker.isInRotation,
          id: broker.id,
          name: broker.displayName,
          active,
          hasDevices: broker.user._count.pushSubscriptions > 0,
          queue: active ? await prisma.lead.count({ where: reactivationQueueWhere(organizationId, broker.id) }) : 0,
          sentToday: todayEvents.find((e) => e.brokerId === broker.id)?._count._all ?? 0,
          lastSentAt: broker.reactivationState?.lastSentAt ?? null,
          report: {
            notified: mine.filter((e) => e.type === "NOTIFIED").length,
            opened: leadsOf("OPENED"),
            reactivated: leadsOf("REACTIVATED"),
            optedOut: leadsOf("OPTED_OUT"),
          },
        };
      })
    );

    return NextResponse.json({
      config,
      // Corretor inativo só aparece se tiver algo no período do relatório.
      brokers: rows.filter((r) => r.active || r.report.notified > 0),
      optedOut: optedOut.map((i) => ({
        leadId: i.leadId,
        leadName: i.lead.name,
        brokerName: i.broker.displayName,
        reason: i.optOutReason,
        at: i.optOutAt,
      })),
    });
  } catch (error) {
    return jsonError(error);
  }
}

const bodySchema = z.object({
  enabled: z.boolean().optional(),
  intervalMinutes: z.number().int().optional(),
  startMinute: z.number().int().optional(),
  endMinute: z.number().int().optional(),
});

const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** Liga/desliga e ajusta intervalo e horários. */
export async function PATCH(req: Request) {
  try {
    const session = await requireSession(["OWNER", "ADMIN"]);
    const { organizationId, id: userId } = session.user;
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Dados inválidos.");

    const config = { ...(await getReactivationConfig(organizationId)), ...parsed.data };
    if (config.intervalMinutes < REACTIVATION_MIN_INTERVAL || config.intervalMinutes > REACTIVATION_MAX_INTERVAL) {
      throw new ApiError(400, `O intervalo deve ficar entre ${REACTIVATION_MIN_INTERVAL} e ${REACTIVATION_MAX_INTERVAL} minutos.`);
    }
    if (config.startMinute < REACTIVATION_EARLIEST_MINUTE || config.endMinute > REACTIVATION_LATEST_MINUTE) {
      throw new ApiError(400, `Os horários devem ficar entre ${clock(REACTIVATION_EARLIEST_MINUTE)} e ${clock(REACTIVATION_LATEST_MINUTE)}.`);
    }
    if (config.startMinute >= config.endMinute) throw new ApiError(400, "O horário inicial deve ser antes do final.");

    const data = { ...config, updatedByUserId: userId };
    await prisma.reactivationSetting.upsert({ where: { organizationId }, create: { organizationId, ...data }, update: data });
    return NextResponse.json({ config });
  } catch (error) {
    return jsonError(error);
  }
}
