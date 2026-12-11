"use client";

import { useState } from "react";
import useSWR from "swr";
import { fetcher, patcher, FetchError } from "@/lib/fetcher";
import { Card, CardLabel } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBrasilia } from "@/lib/brasilia-time";

type Config = { enabled: boolean; intervalMinutes: number; startMinute: number; endMinute: number };

type AdminResponse = {
  config: Config;
  brokers: {
    id: string;
    name: string;
    active: boolean;
    /** Pausado na roleta: não recebe avisos. */
    paused: boolean;
    hasDevices: boolean;
    queue: number;
    sentToday: number;
    lastSentAt: string | null;
    report: { notified: number; opened: number; reactivated: number; optedOut: number };
  }[];
  optedOut: { leadId: string; leadName: string; brokerName: string; reason: string | null; at: string }[];
};

const PERIODS = [
  { days: 1, label: "Hoje" },
  { days: 7, label: "7 dias" },
  { days: 30, label: "30 dias" },
  { days: 0, label: "Tudo" },
];

const when = (iso: string) => `${formatBrasilia(iso, "dd/MM")} às ${formatBrasilia(iso, "HH:mm")}`;
const toTime = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const toMinute = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

function ScheduleForm({ config, onSave }: { config: Config; onSave: (patch: Partial<Config>) => Promise<boolean> }) {
  // Nulo = sem edição: o formulário acompanha o que está salvo.
  const [draft, setDraft] = useState<{ interval: string; start: string; end: string } | null>(null);
  const saved = { interval: String(config.intervalMinutes), start: toTime(config.startMinute), end: toTime(config.endMinute) };
  const value = draft ?? saved;
  const set = (patch: Partial<typeof saved>) => setDraft({ ...value, ...patch });

  return (
    <form
      className="mt-4 flex flex-wrap items-end gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await onSave({
          intervalMinutes: Number(value.interval),
          startMinute: toMinute(value.start),
          endMinute: toMinute(value.end),
        });
        if (ok) setDraft(null);
      }}
    >
      <label className="text-xs text-text-secondary">
        Intervalo (minutos)
        <Input type="number" min={10} max={1440} required value={value.interval} onChange={(e) => set({ interval: e.target.value })} className="mt-1 w-32" />
      </label>
      <label className="text-xs text-text-secondary">
        Enviar das
        <Input type="time" min="07:00" max="23:00" required value={value.start} onChange={(e) => set({ start: e.target.value })} className="mt-1 w-32" />
      </label>
      <label className="text-xs text-text-secondary">
        Até
        <Input type="time" min="07:00" max="23:00" required value={value.end} onChange={(e) => set({ end: e.target.value })} className="mt-1 w-32" />
      </label>
      <Button type="submit" variant="secondary" disabled={!draft}>
        Salvar
      </Button>
    </form>
  );
}

/** Dono/Admin: liga/desliga a Reativação, ajusta intervalo e horários e acompanha o resultado. */
export function ReactivationAdmin() {
  const [days, setDays] = useState(30);
  const { data, mutate, error: loadError } = useSWR<AdminResponse>(`/api/reactivation/admin?days=${days}`, fetcher, {
    refreshInterval: 15000,
    keepPreviousData: true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await mutate();
      return true;
    } catch (err) {
      setError(err instanceof FetchError ? err.message : "Não foi possível salvar.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const save = (patch: Partial<Config>) => run(() => patcher("/api/reactivation/admin", patch));

  const revert = (leadId: string) =>
    run(async () => {
      const res = await fetch(`/api/reactivation/leads/${leadId}/opt-out`, { method: "DELETE" });
      if (!res.ok) throw new FetchError("Não foi possível devolver o lead para a fila.", res.status, undefined);
    });

  const config = data?.config;

  return (
    <div className="px-4 py-8 sm:px-8">
      <h1 className="text-2xl font-semibold text-foreground">Reativação</h1>
      <p className="mt-1 max-w-3xl text-text-secondary">
        Com a reativação ligada, cada corretor é avisado de um lead da própria carteira por vez, do mais antigo ao mais recente. Entram os leads
        em atendimento ou qualificados com pelo menos 3 dias; o mesmo lead só volta após 7 dias. Leads em “Perdidos” ou na coluna “Remarketing” do
        kanban ficam de fora.
      </p>

      {error && <p className="mt-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}

      {!data || !config ? (
        loadError ? (
          <Card className="mt-6 text-danger">
            Não foi possível carregar: {loadError.message} Se a Reativação acabou de ser publicada, confira se a migração do banco já foi aplicada.
          </Card>
        ) : (
          <p className="mt-6 text-text-secondary">Carregando...</p>
        )
      ) : (
        <>
          <Card className="mt-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="font-semibold text-foreground">Avisos de reativação</p>
                <p className="text-xs text-text-secondary">{config.enabled ? "Ligado" : "Desligado"}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={config.enabled}
                aria-label="Ligar ou desligar os avisos de reativação"
                disabled={busy}
                onClick={() => save({ enabled: !config.enabled })}
                className={[
                  "rounded-full px-5 py-2 text-sm font-semibold transition-colors disabled:opacity-50",
                  config.enabled ? "bg-success/15 text-success" : "bg-surface-2 text-text-secondary",
                ].join(" ")}
              >
                {config.enabled ? "ON" : "OFF"}
              </button>
            </div>
            <ScheduleForm config={config} onSave={save} />
          </Card>

          <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
            <CardLabel>Corretores</CardLabel>
            <div className="flex gap-1">
              {PERIODS.map((p) => (
                <Button key={p.days} variant={days === p.days ? "primary" : "secondary"} className="px-3 py-1.5 text-xs" onClick={() => setDays(p.days)}>
                  {p.label}
                </Button>
              ))}
            </div>
          </div>

          <Card className="mt-2 overflow-x-auto p-0">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-text-secondary">
                <tr>
                  {["Corretor", "Na fila", "Hoje", "Último aviso", "Avisos", "Conversas", "Reativados", "Não voltar"].map((h) => (
                    <th key={h} className="px-4 py-3 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.brokers.map((b) => (
                  <tr key={b.id} className="border-t border-[color:var(--color-border-gold)] text-foreground">
                    <td className="px-4 py-3">
                      {b.name}
                      {b.active && b.paused && (
                        <Badge tone="gold" className="ml-2">
                          pausado na roleta — sem avisos
                        </Badge>
                      )}
                      {b.active && !b.paused && !b.hasDevices && (
                        <Badge tone="danger" className="ml-2">
                          sem notificação ativada
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-3">{b.queue}</td>
                    <td className="px-4 py-3">{b.sentToday}</td>
                    <td className="px-4 py-3 text-text-secondary">{b.lastSentAt ? when(b.lastSentAt) : "—"}</td>
                    <td className="px-4 py-3">{b.report.notified}</td>
                    <td className="px-4 py-3">{b.report.opened}</td>
                    <td className="px-4 py-3 font-semibold text-gold">{b.report.reactivated}</td>
                    <td className="px-4 py-3">{b.report.optedOut}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <p className="mt-2 text-xs text-text-secondary">
            Conversas: leads em que o corretor tocou em “Abrir Conversa”. Reativados: leads que o corretor avançou de etapa (Qualificado, Agendado
            ou Convertido) até 30 dias depois do aviso. Avisos, conversas, reativados e “não voltar” seguem o período escolhido.
          </p>

          <div className="mt-8">
            <CardLabel>Não voltam mais para remarketing ({data.optedOut.length})</CardLabel>
            {data.optedOut.length === 0 ? (
              <p className="mt-2 text-sm text-text-secondary">Nenhum lead.</p>
            ) : (
              <div className="mt-2 space-y-2">
                {data.optedOut.map((l) => (
                  <Card key={l.leadId} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">
                        {l.leadName}{" "}
                        <span className="text-text-secondary">
                          · {l.brokerName} · {when(l.at)}
                        </span>
                      </p>
                      <p className="mt-1 break-words text-xs text-text-secondary">{l.reason}</p>
                    </div>
                    <Button variant="secondary" className="shrink-0 py-1.5 text-xs" disabled={busy} onClick={() => revert(l.leadId)}>
                      Voltar para a fila
                    </Button>
                  </Card>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
