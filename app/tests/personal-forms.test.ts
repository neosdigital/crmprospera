import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { prisma, __setGraphFetchForTests, syncBrokerMetaConnection } from "@crm/db";
import { createTestOrg, cleanupTestOrg } from "./helpers";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth", () => ({ auth: vi.fn(async () => sessionRef.current) }));
vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: vi.fn().mockResolvedValue({ statusCode: 201 }) },
  WebPushError: class extends Error {},
}));

import { POST as connectPOST } from "../src/app/api/personal/connection/route";
import { GET as formsGET, PUT as formsPUT } from "../src/app/api/personal/connection/[id]/forms/route";
import { PATCH as adminAccessPATCH } from "../src/app/api/personal/admin/brokers/[id]/route";

type Lead = { id: string; created_time: string; field_data: { name: string; values: string[] }[] };
const meta = {
  pageId: "",
  /** Formulários que a Meta lista hoje (muda entre uma chamada e outra para testar o refresh). */
  forms: [] as { id: string; name: string; status: string }[],
  leads: {} as Record<string, Lead[]>,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fakeGraph(input: string | URL | Request) {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
  const token = url.searchParams.get("access_token") ?? "";
  const path = url.pathname.replace(/^\/v[\d.]+/, "");
  const pageToken = `page_tok_${meta.pageId}`;
  if (path === "/me" && token === "user_tok_valido") return json({ id: "user_1", name: "Corretor" });
  if (path === "/me/accounts") return json({ data: [{ id: meta.pageId, name: "Página", access_token: pageToken }] });
  if (path === "/me/adaccounts") return json({ data: [] });
  if (token !== pageToken) return json({ error: { message: "Invalid OAuth access token", code: 190 } }, 400);
  if (path === `/${meta.pageId}/leadgen_forms`) return json({ data: meta.forms });
  const form = /^\/(form_\w+)(\/leads)?$/.exec(path);
  if (form && !meta.forms.some((f) => f.id === form[1])) return json({ error: { message: "Unsupported get request", code: 100 } }, 400);
  if (form?.[2]) {
    // A Meta aplica o filtro de data no servidor; o falso faz o mesmo.
    const filtering = url.searchParams.get("filtering");
    const since = filtering ? (JSON.parse(filtering) as { value: number }[])[0].value : 0;
    return json({ data: (meta.leads[form[1]] ?? []).filter((l) => new Date(l.created_time).getTime() / 1000 >= since) });
  }
  if (form) return json({ id: form[1], name: meta.forms.find((f) => f.id === form[1])!.name, page: { id: meta.pageId } });
  return json({ error: { message: `rota falsa não mapeada: ${path}`, code: 100 } }, 400);
}

const cleanupIds: string[] = [];
let seq = 0;
beforeEach(() => {
  seq += 1;
  meta.pageId = `page_forms_${Date.now()}_${seq}`;
  meta.forms = [
    { id: "form_a", name: "Formulário A", status: "ACTIVE" },
    { id: "form_b", name: "Formulário B", status: "ACTIVE" },
  ];
  meta.leads = {};
  __setGraphFetchForTests(fakeGraph as typeof fetch);
});
afterEach(async () => {
  sessionRef.current = null;
  __setGraphFetchForTests(null);
  while (cleanupIds.length) await cleanupTestOrg(cleanupIds.pop()!);
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown) =>
  new Request("http://localhost/x", { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const lead = (id: string, minutesAgo = 1): Lead => ({
  id,
  created_time: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  field_data: [{ name: "full_name", values: [id] }],
});

async function connectWithFormA() {
  const { org, brokers } = await createTestOrg({ brokerCount: 2 });
  cleanupIds.push(org.id);
  const login = (b: (typeof brokers)[number]) => {
    sessionRef.current = { user: { id: b.userId, role: "BROKER", organizationId: org.id, brokerId: b.id } };
  };
  sessionRef.current = { user: { id: "owner", role: "OWNER", organizationId: org.id, brokerId: null } };
  expect((await adminAccessPATCH(req("PATCH", { enabled: true }), ctx(brokers[0].id))).status).toBe(200);
  login(brokers[0]);
  const res = await connectPOST(req("POST", { token: "user_tok_valido", pageId: meta.pageId, formIds: ["form_a"] }));
  expect(res.status).toBe(200);
  const { connection } = (await res.json()) as { connection: { id: string } };
  return { org, brokers, login, connectionId: connection.id };
}

type FormsBody = { forms: { id: string; name: string; selected: boolean; missing: boolean }[]; listError: string | null };

describe("Escolher formulários da integração (Área do Corretor)", () => {
  it("lista sempre da Meta (com refresh), marca os ativos e troca a seleção; só leads novos do formulário recém-marcado", async () => {
    const { connectionId } = await connectWithFormA();

    let body = (await (await formsGET(req("GET"), ctx(connectionId))).json()) as FormsBody;
    expect(body.forms.map((f) => [f.id, f.selected])).toEqual([["form_a", true], ["form_b", false]]);

    // Um formulário novo criado na Meta aparece na próxima abertura/atualização.
    meta.forms.push({ id: "form_c", name: "Formulário C", status: "ACTIVE" });
    body = (await (await formsGET(req("GET"), ctx(connectionId))).json()) as FormsBody;
    expect(body.forms.map((f) => f.id)).toEqual(["form_a", "form_b", "form_c"]);

    // Leads antigos do form_b não entram; os novos (depois de marcar) entram.
    meta.leads.form_b = [lead("antigo_b", 120)];
    expect((await formsPUT(req("PUT", { formIds: ["form_a", "form_b"] }), ctx(connectionId))).status).toBe(200);
    expect(await syncBrokerMetaConnection(connectionId, "manual")).toMatchObject({ created: 0 });
    meta.leads.form_b = [lead("novo_b", 0)];
    meta.leads.form_a = [lead("novo_a", 0)];
    expect(await syncBrokerMetaConnection(connectionId, "manual")).toMatchObject({ created: 2 });

    // Desmarcar A: os leads dele param de chegar, o histórico fica.
    expect((await formsPUT(req("PUT", { formIds: ["form_b"] }), ctx(connectionId))).status).toBe(200);
    meta.leads.form_a = [lead("novo_a2", 0)];
    meta.leads.form_b = [lead("novo_b2", 0)];
    expect(await syncBrokerMetaConnection(connectionId, "manual")).toMatchObject({ created: 1 });
    const saved = await prisma.personalLead.findMany({ where: { connectionId }, select: { metaLeadId: true } });
    expect(saved.map((l) => l.metaLeadId).sort()).toEqual(["novo_a", "novo_b", "novo_b2"]);
  });

  it("exige ao menos um formulário e recusa formulário de outra Página; outro corretor não acessa", async () => {
    const { brokers, login, connectionId } = await connectWithFormA();
    expect((await formsPUT(req("PUT", { formIds: [] }), ctx(connectionId))).status).toBe(422);
    const bad = await formsPUT(req("PUT", { formIds: ["form_a", "form_de_outro"] }), ctx(connectionId));
    expect(bad.status).toBe(422);
    // Nada mudou.
    const body = (await (await formsGET(req("GET"), ctx(connectionId))).json()) as FormsBody;
    expect(body.forms.filter((f) => f.selected).map((f) => f.id)).toEqual(["form_a"]);

    await prisma.brokerPersonalAccess.create({
      data: { organizationId: brokers[1].organizationId, brokerId: brokers[1].id, enabled: true },
    });
    login(brokers[1]);
    expect((await formsGET(req("GET"), ctx(connectionId))).status).toBe(404);
    expect((await formsPUT(req("PUT", { formIds: ["form_b"] }), ctx(connectionId))).status).toBe(404);
  });
});
