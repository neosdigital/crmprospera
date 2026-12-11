import { NextResponse } from "next/server";
import { requireSession, jsonError, ApiError } from "@/lib/api";
import { parseNoteContent } from "@/lib/lead-notes";
import { prisma, REACTIVATION_NOTE_MIN_LENGTH } from "@crm/db";

type Params = { params: Promise<{ id: string }> };

/** "Não voltar mais para remarketing": nota obrigatória, gravada também no histórico do lead. */
export async function POST(req: Request, { params }: Params) {
  try {
    const session = await requireSession(["BROKER"]);
    const { brokerId, organizationId, id: userId } = session.user;
    const { id } = await params;
    if (!brokerId) throw new ApiError(403, "Usuário não é um corretor.");

    const reason = parseNoteContent(await req.json().catch(() => null));
    if (reason.length < REACTIVATION_NOTE_MIN_LENGTH) {
      throw new ApiError(400, `Explique o motivo com pelo menos ${REACTIVATION_NOTE_MIN_LENGTH} caracteres.`);
    }

    const lead = await prisma.lead.findFirst({ where: { id, organizationId, currentBrokerId: brokerId }, select: { id: true } });
    if (!lead) throw new ApiError(404, "Lead não encontrado na sua carteira.");

    const data = { brokerId, optOutAt: new Date(), optOutReason: reason, pendingSince: null };
    await prisma.$transaction([
      prisma.reactivationItem.upsert({ where: { leadId: id }, create: { leadId: id, organizationId, ...data }, update: data }),
      prisma.leadNote.create({
        data: { organizationId, leadId: id, authorUserId: userId, kind: "NOTE", content: `Não voltar mais para remarketing: ${reason}` },
      }),
      prisma.reactivationEvent.create({ data: { organizationId, brokerId, leadId: id, type: "OPTED_OUT" } }),
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}

/** Dono/Admin: devolve o lead para a fila de reativação. */
export async function DELETE(_req: Request, { params }: Params) {
  try {
    const session = await requireSession(["OWNER", "ADMIN"]);
    const { organizationId } = session.user;
    const { id } = await params;

    const item = await prisma.reactivationItem.findFirst({ where: { leadId: id, organizationId, optOutAt: { not: null } } });
    if (!item) throw new ApiError(404, "Esse lead não está marcado como fora da reativação.");

    await prisma.$transaction([
      prisma.reactivationItem.update({ where: { leadId: id }, data: { optOutAt: null, optOutReason: null } }),
      prisma.reactivationEvent.create({ data: { organizationId, brokerId: item.brokerId, leadId: id, type: "OPT_OUT_REVERTED" } }),
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}
