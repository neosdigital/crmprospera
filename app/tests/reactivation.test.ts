import { describe, it, expect, afterEach, vi } from "vitest";
import webpush from "web-push";
import { prisma, sendNextReactivation, sendDueReactivations, type LeadStatus } from "@crm/db";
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

import { GET as listGET } from "../src/app/api/reactivation/route";
import { POST as openPOST } from "../src/app/api/reactivation/leads/[id]/open/route";
import { POST as optOutPOST, DELETE as optOutDELETE } from "../src/app/api/reactivation/leads/[id]/opt-out/route";
import { GET as adminGET, PATCH as adminPATCH } from "../src/app/api/reactivation/admin/route";
import { POST as statusPOST } from "../src/app/api/leads/[id]/status/route";

const cleanupIds: string[] = [];
afterEach(async () => {
  sessionRef.current = null;
  vi.mocked(webpush.sendNotification).mockClear();
  while (cleanupIds.length) await cleanupTestOrg(cleanupIds.pop()!);
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const json = (body: unknown, method = "POST") => new Request("http://test", { method, body: JSON.stringify(body) });

/** 11/12/2026 12:00 em Brasília. */
const NOON = new Date("2026-12-11T15:00:00Z");
const minutes = (n: number) => new Date(NOON.getTime() + n * 60_000);
const daysAgo = (n: number) => new Date(NOON.getTime() - n * 86_400_000);

async function setup(brokerCount = 2) {
  const { org, brokers } = await createTestOrg({ brokerCount });
  cleanupIds.push(org.id);
  for (const b of brokers) {
    await prisma.pushSubscription.create({
      data: { organizationId: org.id, userId: b.userId, endpoint: `https://push.example.com/${b.id}`, p256dh: "k", auth: "x" },
    });
  }
  await prisma.reactivationSetting.create({ data: { organizationId: org.id, enabled: true } });
  const lead = (name: string, brokerId: string, ageDays: number, status: LeadStatus = "IN_PROGRESS") =>
    prisma.lead.create({
      data: { organizationId: org.id, name, status, currentBrokerId: brokerId, createdAt: daysAgo(ageDays), phone: "+5547999990000" },
    });
  const asBroker = (b: { id: string; userId: string }) => {
    sessionRef.current = { user: { id: b.userId, role: "BROKER", organizationId: org.id, brokerId: b.id } };
  };
  const asOwner = () => {
    sessionRef.current = { user: { id: brokers[0].userId, role: "OWNER", organizationId: org.id, brokerId: null } };
  };
  return { org, brokers, lead, asBroker, asOwner };
}

const pushes = () =>
  vi.mocked(webpush.sendNotification).mock.calls.map((c) => ({ endpoint: c[0].endpoint, ...JSON.parse(String(c[1])) }));

describe("Reativação — fila por corretor", () => {
  it("avisa do mais antigo ao mais recente, respeitando intervalo e descanso, só o dono do lead", async () => {
    const { org, brokers, lead } = await setup();
    const [a, b] = brokers;
    const novo = await lead("Mais novo", a.id, 5);
    const antigo = await lead("Mais antigo", a.id, 30);
    const doB = await lead("Do B", b.id, 10, "QUALIFIED");
    // Nenhum destes pode entrar na fila.
    await lead("Perdido", a.id, 90, "LOST");
    await lead("Kanban remarketing", a.id, 90, "REMARKETING");
    await lead("Convertido", a.id, 90, "CONVERTED");
    await lead("Agendado", a.id, 90, "SCHEDULED");
    const recemChegado = await lead("Recém-chegado", a.id, 1);

    expect(await sendDueReactivations(org.id, NOON)).toBe(2);
    expect(pushes()).toHaveLength(2);
    expect(pushes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          endpoint: `https://push.example.com/${a.id}`,
          body: "Mais antigo está na sua carteira - Faça um Remarketing",
          url: `/broker/reativacao?lead=${antigo.id}`,
        }),
        expect.objectContaining({ endpoint: `https://push.example.com/${b.id}`, url: `/broker/reativacao?lead=${doB.id}` }),
      ])
    );

    expect(await sendNextReactivation(org.id, a.id, minutes(30))).toBeNull(); // ainda não deu 40 min
    expect(await sendNextReactivation(org.id, a.id, minutes(40))).toBe(novo.id);
    expect(await sendNextReactivation(org.id, a.id, minutes(80))).toBeNull(); // os dois descansando 7 dias
    // Dias depois: o recém-chegado já pode entrar e, como nunca foi avisado, vem antes das repetições.
    expect(await sendNextReactivation(org.id, a.id, minutes(8 * 24 * 60))).toBe(recemChegado.id);
    expect(await sendNextReactivation(org.id, a.id, minutes(8 * 24 * 60 + 40))).toBe(antigo.id);
  });

  it("não envia desligado, fora da janela, sem aparelho ou com lead da roleta esperando", async () => {
    const { org, brokers, lead } = await setup(1);
    const [a] = brokers;
    const target = await lead("Alvo", a.id, 10);

    expect(await sendNextReactivation(org.id, a.id, new Date("2026-12-11T10:30:00Z"))).toBeNull(); // 07:30
    expect(await sendNextReactivation(org.id, a.id, new Date("2026-12-11T23:00:00Z"))).toBeNull(); // 20:00

    await prisma.reactivationSetting.update({ where: { organizationId: org.id }, data: { enabled: false } });
    expect(await sendDueReactivations(org.id, NOON)).toBe(0);
    await prisma.reactivationSetting.update({ where: { organizationId: org.id }, data: { enabled: true } });

    const waiting = await prisma.lead.create({ data: { organizationId: org.id, name: "Roleta", status: "ASSIGNED", currentBrokerId: a.id } });
    await prisma.leadAssignment.create({
      data: { organizationId: org.id, leadId: waiting.id, brokerId: a.id, attemptNumber: 1, expiresAt: minutes(5) },
    });
    expect(await sendNextReactivation(org.id, a.id, NOON)).toBeNull();

    await prisma.pushSubscription.deleteMany({ where: { organizationId: org.id } });
    expect(await sendDueReactivations(org.id, minutes(10))).toBe(0);
    expect(await sendNextReactivation(org.id, a.id, minutes(10))).toBe(target.id);
  });

  it("corretor pausado na roleta (ou fora dela) não recebe aviso; ao voltar, recebe", async () => {
    const { org, brokers, lead } = await setup(2);
    const [a, b] = brokers;
    const leadA = await lead("Do A", a.id, 10);
    await lead("Do B", b.id, 10);
    await prisma.broker.update({ where: { id: a.id }, data: { status: "PAUSED" } });
    await prisma.broker.update({ where: { id: b.id }, data: { isInRotation: false } });

    expect(await sendDueReactivations(org.id, NOON)).toBe(0);
    expect(await sendNextReactivation(org.id, a.id, NOON)).toBeNull(); // mesmo chamando direto
    expect(pushes()).toHaveLength(0);

    await prisma.broker.update({ where: { id: a.id }, data: { status: "ACTIVE" } });
    expect(await sendDueReactivations(org.id, NOON)).toBe(1);
    expect(pushes()[0]).toMatchObject({ url: `/broker/reativacao?lead=${leadA.id}` });
  });

  it("duas execuções simultâneas mandam um aviso só", async () => {
    const { org, brokers, lead } = await setup(1);
    await lead("Um", brokers[0].id, 10);
    await lead("Dois", brokers[0].id, 9);
    const results = await Promise.all([1, 2].map(() => sendNextReactivation(org.id, brokers[0].id, NOON)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(pushes()).toHaveLength(1);
  });
});

describe("Reativação — aba do corretor e painel do admin", () => {
  type List = { leads: { id: string; openedAt: string | null }[] };
  const list = async () => ((await (await listGET()).json()) as List).leads;
  /** Card já avisado, independente da hora em que o teste roda. */
  const notified = (organizationId: string, brokerId: string, leadId: string) =>
    prisma.reactivationItem.create({
      data: { leadId, organizationId, brokerId, lastNotifiedAt: new Date(), pendingSince: new Date() },
    });

  it("só o dono vê e age; abrir, mudar status e relatório", async () => {
    const { org, brokers, lead, asBroker, asOwner } = await setup();
    const [a, b] = brokers;
    const mine = await lead("Meu", a.id, 10);
    await notified(org.id, a.id, mine.id);

    asBroker(b);
    expect(await list()).toEqual([]);
    expect((await openPOST(json({}), ctx(mine.id))).status).toBe(404);
    expect((await optOutPOST(json({ content: "motivo bem explicado" }), ctx(mine.id))).status).toBe(404);

    asBroker(a);
    expect((await list()).map((l) => l.id)).toEqual([mine.id]);
    expect((await openPOST(json({}), ctx(mine.id))).status).toBe(200);
    expect((await list())[0].openedAt).not.toBeNull();
    expect((await statusPOST(json({ status: "QUALIFIED" }), ctx(mine.id))).status).toBe(200);
    expect(await list()).toEqual([]);

    expect((await adminGET(new Request("http://test"))).status).toBe(403);
    asOwner();
    const body = await (await adminGET(new Request("http://test?days=0"))).json();
    expect(body.brokers.find((r: { id: string }) => r.id === a.id).report).toMatchObject({ opened: 1, reactivated: 1, optedOut: 0 });
  });

  it("lead transferido sai da aba do corretor antigo", async () => {
    const { org, brokers, lead, asBroker } = await setup();
    const [a, b] = brokers;
    const target = await lead("Transferido", a.id, 10);
    await notified(org.id, a.id, target.id);
    await prisma.lead.update({ where: { id: target.id }, data: { currentBrokerId: b.id } });
    asBroker(a);
    expect(await list()).toEqual([]);
    asBroker(b);
    expect(await list()).toEqual([]); // só aparece para o novo dono quando ele for avisado
  });

  it("'não voltar mais' exige nota, tira da fila e o admin pode devolver", async () => {
    const { org, brokers, lead, asBroker, asOwner } = await setup(1);
    const [a] = brokers;
    const target = await lead("Sem interesse", a.id, 10);

    asBroker(a);
    expect((await optOutPOST(json({ content: "" }), ctx(target.id))).status).toBe(400);
    expect((await optOutPOST(json({ content: "não" }), ctx(target.id))).status).toBe(400);
    expect((await optOutPOST(json({ content: "Pediu para não ligar mais" }), ctx(target.id))).status).toBe(200);
    expect(await sendNextReactivation(org.id, a.id, NOON)).toBeNull();
    expect((await prisma.leadNote.findFirstOrThrow({ where: { leadId: target.id } })).content).toContain("Pediu para não ligar mais");
    expect((await optOutDELETE(json({}, "DELETE"), ctx(target.id))).status).toBe(403);

    asOwner();
    expect((await optOutDELETE(json({}, "DELETE"), ctx(target.id))).status).toBe(200);
    expect(await sendNextReactivation(org.id, a.id, minutes(60))).toBe(target.id);
  });

  it("valida intervalo e horários", async () => {
    const { asOwner } = await setup(1);
    asOwner();
    expect((await adminPATCH(json({ intervalMinutes: 5 }, "PATCH"))).status).toBe(400);
    expect((await adminPATCH(json({ startMinute: 6 * 60 }, "PATCH"))).status).toBe(400);
    expect((await adminPATCH(json({ startMinute: 18 * 60, endMinute: 9 * 60 }, "PATCH"))).status).toBe(400);
    expect((await adminPATCH(json({ intervalMinutes: 60, startMinute: 9 * 60, endMinute: 18 * 60 }, "PATCH"))).status).toBe(200);
  });
});
