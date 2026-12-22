import { NextResponse } from "next/server";
import { z } from "zod";
import { listConnectionForms, updateConnectionForms } from "@crm/db";
import { ApiError } from "@/lib/api";
import { requirePersonalViewer, loadConnectionForViewer, personalJsonError } from "@/lib/personal-area";

type Params = { params: Promise<{ id: string }> };

/**
 * Formulários da Página desta integração, buscados na Meta a cada chamada (é o "atualizar
 * lista"), com os que estão recebendo leads marcados. O corretor dono ou o dono/admin.
 */
export async function GET(_req: Request, { params }: Params) {
  try {
    const viewer = await requirePersonalViewer();
    const connection = await loadConnectionForViewer(viewer, (await params).id);
    if (!connection.isActive) throw new ApiError(409, "Esta integração está desconectada.");
    return NextResponse.json(await listConnectionForms(connection.id));
  } catch (error) {
    return personalJsonError(error);
  }
}

const bodySchema = z.object({ formIds: z.array(z.string().min(1)).min(1).max(50) });

/** Salva quais formulários recebem leads. */
export async function PUT(req: Request, { params }: Params) {
  try {
    const viewer = await requirePersonalViewer();
    const connection = await loadConnectionForViewer(viewer, (await params).id);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(422, "Marque pelo menos um formulário.");
    return NextResponse.json(await updateConnectionForms(connection.id, parsed.data.formIds));
  } catch (error) {
    return personalJsonError(error);
  }
}
