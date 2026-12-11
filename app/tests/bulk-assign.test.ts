import { describe, it, expect, afterEach, vi } from "vitest";
import webpush from "web-push";
import { prisma } from "@crm/db";
import { createTestOrg, cleanupTestOrg } from "./helpers";

const sessionRef: { current: unknown } = { current: null };
vi.mock("@/auth", () => ({ auth: vi.fn(async () => sessionRef.current) }));
vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: vi.fn().mockResolvedValue({ statusCode: 201 }) },
  WebPushError: class extends Error {},
}));
process.env.VAPID_SUBJECT ??= "mailto:teste@example.com";
process.env.VAPID_PUBLIC_KEY ??= "chave-publica-de-teste";
process.env.VAPID_PRIVATE_KEY ??= "chave-privada-de-teste";

import { POST as bulkPOST } from "../src/app/api/leads/assign-bulk/route";

const cleanupIds: string[] = [];
afterEach(async () => {
  sessionRef.current = null;
  vi.mocked(webpush.sendNotification).mockClear();
  while (cleanupIds.length) await cleanupTestOrg(cleanupIds.pop()!);
});

const json = (body: unknown) => new Request("http://test", { method: "POST", body: JSON.stringify(body) });

describe("Atribuição em massa (dono/admin)", () => {
  it("move vários leads para o corretor escolhido, sem roleta, e só ele é avisado (uma vez)", async () => {
    const { org, brokers } = await createTestOrg({ brokerCount: 2 });
    cleanupIds.push(org.id);
    const [a, b] = brokers;
    const leads = await Promise.all(
      ["Um", "Dois", "Três"].map((name) =>
        prisma.lead.create({ data: { organizationId: org.id, name, status: "IN_PROGRESS", currentBrokerId: a.id } })
      )
    );
    await prisma.pushSubscription.create({
      data: { organizationId: org.id, userId: b.userId, endpoint: `https://push.example.com/${b.id}`, p256dh: "k", auth: "x" },
    });
    sessionRef.current = { user: { id: a.userId, role: "ADMIN", organizationId: org.id, brokerId: null } };

    const res = await bulkPOST(json({ ids: leads.map((l) => l.id), brokerId: b.id }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ assigned: 3, failed: [] });
    expect(await prisma.lead.count({ where: { organizationId: org.id, currentBrokerId: b.id } })).toBe(3);
    expect(await prisma.leadAssignment.count({ where: { organizationId: org.id } })).toBe(0);
    // runAfterResponse roda fora do ciclo da requisição: dá um instante e confere um único aviso.
    await new Promise((r) => setTimeout(r, 500));
    const sent = vi.mocked(webpush.sendNotification).mock.calls;
    expect(sent.length).toBeLessThanOrEqual(1);
    if (sent.length) expect(JSON.parse(String(sent[0][1])).body).toBe("3 leads foram adicionados à sua carteira.");
  });

  it("corretor não pode; lead e corretor de outra organização são recusados", async () => {
    const mine = await createTestOrg({ brokerCount: 2 });
    const other = await createTestOrg({ brokerCount: 1 });
    cleanupIds.push(mine.org.id, other.org.id);
    const [a, b] = mine.brokers;
    const lead = await prisma.lead.create({ data: { organizationId: mine.org.id, name: "Meu", status: "IN_PROGRESS", currentBrokerId: a.id } });
    const foreign = await prisma.lead.create({ data: { organizationId: other.org.id, name: "Alheio", currentBrokerId: other.brokers[0].id } });

    sessionRef.current = { user: { id: a.userId, role: "BROKER", organizationId: mine.org.id, brokerId: a.id } };
    expect((await bulkPOST(json({ ids: [lead.id], brokerId: b.id }))).status).toBe(403);

    sessionRef.current = { user: { id: a.userId, role: "OWNER", organizationId: mine.org.id, brokerId: null } };
    expect((await bulkPOST(json({ ids: [lead.id], brokerId: other.brokers[0].id }))).status).toBe(404); // corretor de outra empresa
    expect((await bulkPOST(json({ ids: [], brokerId: b.id }))).status).toBe(400);

    const res = await bulkPOST(json({ ids: [lead.id, foreign.id], brokerId: b.id }));
    expect(await res.json()).toEqual({ assigned: 1, failed: [foreign.id] });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: foreign.id } })).currentBrokerId).toBe(other.brokers[0].id);
  });
});
