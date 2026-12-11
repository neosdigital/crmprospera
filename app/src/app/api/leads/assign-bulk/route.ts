import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession, jsonError, ApiError } from "@/lib/api";
import { assignLeadManually, ManualAssignError } from "@crm/db";
import { notifyLeadsAssignedToBroker } from "@/lib/push-server";
import { runAfterResponse } from "@/lib/run-after-response";

const bodySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  brokerId: z.string().min(1),
});

/**
 * Atribuição em massa (botão "Atribuir" em /leads) — só dono/admin. Cada lead passa pela mesma
 * regra da transferência individual (assignLeadManually: confere organização e corretor,
 * encerra a tentativa ativa da roleta e registra no histórico). O corretor recebe UM aviso
 * no total, não um por lead.
 */
export async function POST(req: Request) {
  try {
    const session = await requireSession(["OWNER", "ADMIN"]);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Selecione de 1 a 100 leads e um corretor.");
    const { ids, brokerId } = parsed.data;
    const organizationId = session.user.organizationId;

    let assigned = 0;
    const failed: string[] = [];
    for (const leadId of Array.from(new Set(ids))) {
      try {
        await assignLeadManually({ organizationId, leadId, brokerId, userId: session.user.id });
        assigned += 1;
      } catch (error) {
        // Corretor inexistente/inativo vale para todos: interrompe e explica.
        if (error instanceof ManualAssignError && error.code !== "NOT_FOUND") {
          if (assigned === 0) throw new ApiError(error.code === "BROKER_INACTIVE" ? 409 : 404, error.message);
        }
        console.error("[leads] falha ao atribuir lead em massa", leadId, error);
        failed.push(leadId);
      }
    }

    if (assigned > 0) runAfterResponse(() => notifyLeadsAssignedToBroker(assigned, brokerId));
    return NextResponse.json({ assigned, failed });
  } catch (error) {
    return jsonError(error);
  }
}
