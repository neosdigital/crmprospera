import { NextResponse } from "next/server";
import { requireSession, jsonError, ApiError } from "@/lib/api";
import { prisma, REACTIVATION_STATUSES } from "@crm/db";

/** Aba Reativação do corretor: só os cards avisados para ele de leads que continuam na carteira dele. */
export async function GET() {
  try {
    const session = await requireSession(["BROKER"]);
    const { brokerId, organizationId } = session.user;
    if (!brokerId) throw new ApiError(403, "Usuário não é um corretor.");

    const items = await prisma.reactivationItem.findMany({
      where: {
        organizationId,
        brokerId,
        pendingSince: { not: null },
        optOutAt: null,
        lead: { currentBrokerId: brokerId, status: { in: REACTIVATION_STATUSES } },
      },
      orderBy: { lastNotifiedAt: "desc" },
      take: 200,
      include: { lead: { include: { _count: { select: { noteEntries: true } } } } },
    });

    return NextResponse.json({
      leads: items.map(({ lead, lastNotifiedAt, openedAt }) => ({
        id: lead.id,
        name: lead.name,
        phone: lead.phone,
        campaignName: lead.campaignName,
        status: lead.status,
        createdAt: lead.createdAt,
        noteCount: lead._count.noteEntries,
        notifiedAt: lastNotifiedAt,
        openedAt,
      })),
    });
  } catch (error) {
    return jsonError(error);
  }
}
