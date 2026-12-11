import cron from "node-cron";

// Identifica este processo nos registros de envio de push (audit_log PUSH_SENT/PUSH_FAILED),
// pra o alerta do painel conseguir dizer "o WORKER está sem as chaves", e não só "falhou".
process.env.CRM_PROCESS_NAME = "worker";

import {
  findExpiredAssignmentIds,
  expireAndRotate,
  returnDueLostLeads,
  sendDueRemarketingReminders,
  prisma,
  isPushConfigured,
  runAdAccountMonitor,
  syncAllBrokerMetaConnections,
  sendDuePersonalReminders,
  sendDueReactivations,
} from "@crm/db";
import { runHealthcheck } from "./healthcheck";

const intervalSeconds = Number(process.env.EXPIRATION_CHECK_INTERVAL_SECONDS ?? 15);
const healthcheckIntervalSeconds = Number(process.env.HEALTHCHECK_INTERVAL_SECONDS ?? 60);

function log(event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), scope: "EXPIRATION", event, ...data }));
}

/**
 * Varredura idempotente: busca tentativas ASSIGNED vencidas e, para cada uma, tenta
 * expirá-la e girar a roleta dentro de uma transação com lock (ver packages/db/src/rotation.ts).
 * Se uma corrida (claim concorrente ou execução anterior do worker) já resolveu a
 * tentativa, expireAndRotate simplesmente não faz nada — seguro rodar em paralelo/repetido.
 */
async function sweep() {
  // Leads "Perdidos" com retorno agendado que já venceu voltam para a roleta existente.
  try {
    const returned = await returnDueLostLeads(50);
    if (returned > 0) log("lost_leads_returned", { count: returned });
  } catch (error) {
    log("lost_leads_return_error", { error: String(error) });
  }

  // Lembretes de Remarketing vencidos: reenvia a notificação para o corretor com o lead.
  try {
    const reminded = await sendDueRemarketingReminders(50);
    if (reminded > 0) log("remarketing_reminders_sent", { count: reminded });
  } catch (error) {
    log("remarketing_reminders_error", { error: String(error) });
  }

  const ids = await findExpiredAssignmentIds(100);
  if (ids.length === 0) return;

  log("sweep_start", { count: ids.length });

  for (const id of ids) {
    try {
      const result = await expireAndRotate(id);
      if (result.expired) {
        log("assignment_expired", {
          assignmentId: id,
          nextBrokerId: result.nextAssignment?.brokerId ?? null,
          transferred: Boolean(result.nextAssignment),
        });
      }
    } catch (error) {
      log("assignment_expire_error", { assignmentId: id, error: String(error) });
    }
  }
}

// Cadência configurável em segundos (default 15s); node-cron precisa de expressão cron,
// então convertemos o intervalo em "*/N * * * * *" (segundos) quando N < 60.
const cronExpression = intervalSeconds < 60 ? `*/${intervalSeconds} * * * * *` : `*/${Math.round(intervalSeconds / 60)} * * * *`;
const healthcheckCronExpression =
  healthcheckIntervalSeconds < 60 ? `*/${healthcheckIntervalSeconds} * * * * *` : `*/${Math.round(healthcheckIntervalSeconds / 60)} * * * *`;

log("worker_started", {
  intervalSeconds,
  cronExpression,
  healthcheckIntervalSeconds,
  healthcheckEnabled: Boolean(process.env.HEALTHCHECK_ALERT_PHONE),
  pushConfigured: isPushConfigured(),
  commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
});
if (!isPushConfigured()) {
  // Sem as chaves, TODA passagem da roleta feita por este worker sai sem aviso pro corretor.
  // O painel do dono também mostra isso (alerta de notificações), mas deixa gritante no log.
  log("PUSH_NOT_CONFIGURED", {
    error: "VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT ausentes — corretores NÃO serão notificados nas passagens da roleta",
  });
}

cron.schedule(cronExpression, () => {
  sweep().catch((error) => log("sweep_fatal_error", { error: String(error) }));
});

cron.schedule(healthcheckCronExpression, () => {
  runHealthcheck().catch((error) => log("healthcheck_fatal_error", { error: String(error) }));
});

// Central Meta Ads: saldo/veiculação da conta de anúncio → push para donos (ver packages/db/src/meta-ads.ts)
const metaAdsMinutes = Math.max(5, Number(process.env.META_ADS_MONITOR_MINUTES ?? 15));
cron.schedule(`*/${metaAdsMinutes} * * * *`, () => {
  runAdAccountMonitor().catch((error) => log("meta_ads_monitor_fatal_error", { error: String(error) }));
});

// Área do Corretor (módulo isolado): busca os leads das Páginas particulares dos corretores e
// envia os lembretes da carteira particular. Agendamento próprio — não participa do sweep da
// roleta acima e nunca chama a roleta (ver packages/db/src/personal-leads.ts).
const personalAreaSeconds = Math.max(30, Number(process.env.PERSONAL_AREA_SYNC_SECONDS ?? 60));
const personalAreaCron =
  personalAreaSeconds < 60 ? `*/${personalAreaSeconds} * * * * *` : `*/${Math.round(personalAreaSeconds / 60)} * * * *`;
let personalAreaRunning = false;
cron.schedule(personalAreaCron, async () => {
  if (personalAreaRunning) return; // evita duas passadas sobrepostas se a Meta estiver lenta
  personalAreaRunning = true;
  try {
    const results = await syncAllBrokerMetaConnections();
    const created = results.reduce((sum, r) => sum + r.created, 0);
    if (created > 0) log("personal_leads_imported", { count: created });
    const reminders = await sendDuePersonalReminders(50);
    if (reminders > 0) log("personal_reminders_sent", { count: reminders });
  } catch (error) {
    log("personal_area_fatal_error", { error: String(error) });
  } finally {
    personalAreaRunning = false;
  }
});

// Reativação: cada corretor recebe, no intervalo definido pelo admin, um lead da própria
// carteira para retomar contato (ver packages/db/src/reactivation.ts). Checa de minuto em minuto.
let reactivationRunning = false;
cron.schedule("* * * * *", async () => {
  if (reactivationRunning) return;
  reactivationRunning = true;
  try {
    const sent = await sendDueReactivations();
    if (sent > 0) log("reactivations_sent", { count: sent });
  } catch (error) {
    log("reactivation_fatal_error", { error: String(error) });
  } finally {
    reactivationRunning = false;
  }
});

async function shutdown() {
  log("worker_shutdown");
  await prisma.$disconnect();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
