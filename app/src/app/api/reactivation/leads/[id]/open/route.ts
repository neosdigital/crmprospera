import { NextResponse } from "next/server";
import { requireSession, jsonError, ApiError } from "@/lib/api";
import { prisma } from "@crm/db";

/** O corretor tocou em "Abrir Conversa": o card vai para "Já contatados". */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(["BROKER"]);
    const { brokerId, organizationId } = session.user;
    const { id } = await params;
    if (!brokerId) throw new ApiError(403, "Usuário não é um corretor.");

    const { count } = await prisma.reactivationItem.updateMany({
      where: { leadId: id, organizationId, brokerId, lead: { currentBrokerId: brokerId } },
      data: { openedAt: new Date() },
    });
    if (count === 0) throw new ApiError(404, "Lead não encontrado na sua carteira.");

    await prisma.reactivationEvent.create({ data: { organizationId, brokerId, leadId: id, type: "OPENED" } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}
