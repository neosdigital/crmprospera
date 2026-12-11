"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Trash2, UserCheck, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { deleter, poster, FetchError } from "@/lib/fetcher";
import type { BrokerOption } from "@/components/leads/add-lead-form";

export type LeadRow = {
  id: string;
  name: string;
  phone: string | null;
  campaignName: string | null;
  brokerName: string | null;
  notes: string | null;
  status: string;
  statusLabel: string;
  statusTone: "neutral" | "gold" | "success" | "danger";
  createdAtLabel: string;
};

/**
 * Janela do botão "Atribuir": lista os corretores, o admin escolhe um e confirma. Só a
 * confirmação chama a API; fechar ou voltar não muda nada.
 */
function AssignDialog({
  count,
  brokers,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  count: number;
  brokers: BrokerOption[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (brokerId: string) => void;
}) {
  const [picked, setPicked] = useState<BrokerOption | null>(null);
  const leadsText = count === 1 ? "1 lead" : `${count} leads`;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center" onClick={busy ? undefined : onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Atribuir leads"
        className="w-full max-w-sm rounded-2xl border border-[color:var(--color-border-gold)] bg-surface p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-semibold text-foreground">{picked ? "Confirmar atribuição" : `Atribuir ${leadsText} para quem?`}</p>
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg p-1.5 text-text-secondary hover:bg-surface-2" aria-label="Fechar">
            <X size={16} />
          </button>
        </div>

        {picked ? (
          <>
            <p className="mt-3 text-sm text-foreground">
              Atribuir <strong>{leadsText}</strong> para <strong>{picked.displayName}</strong>?
            </p>
            <p className="mt-2 text-xs text-text-secondary">
              {count === 1 ? "O lead sai" : "Os leads saem"} da carteira atual e {count === 1 ? "vai" : "vão"} direto para a carteira de {picked.displayName}, sem passar pela roleta.
              {picked.status === "PAUSED" ? " Esse corretor está pausado na roleta." : ""}
            </p>
            {error && <p className="mt-2 text-xs text-danger">{error}</p>}
            <div className="mt-4 flex gap-2">
              <Button variant="secondary" className="flex-1" disabled={busy} onClick={() => setPicked(null)}>
                Voltar
              </Button>
              <Button className="flex-1" disabled={busy} onClick={() => onConfirm(picked.id)}>
                {busy ? "Atribuindo..." : "Confirmar"}
              </Button>
            </div>
          </>
        ) : (
          <div className="mt-3 max-h-72 space-y-1.5 overflow-y-auto">
            {brokers.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setPicked(b)}
                className="flex w-full items-center justify-between rounded-xl border border-[color:var(--color-border-gold)] bg-surface-2 px-3 py-2.5 text-left text-sm text-foreground transition-colors hover:border-[color:var(--color-border-gold-strong)]"
              >
                {b.displayName}
                {b.status === "PAUSED" && <span className="text-xs text-text-secondary">pausado</span>}
              </button>
            ))}
            {brokers.length === 0 && <p className="text-sm text-text-secondary">Nenhum corretor disponível.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Tabela de leads com seleção manual + exclusão em massa (botão "Remover leads").
 * Só é renderizada dentro de /leads, que já é uma rota exclusiva de dono/admin
 * (middleware redireciona corretor pra /broker/dashboard antes de chegar aqui) — e a
 * API de exclusão confere o role de novo, então não há caminho pra um corretor apagar
 * lead mesmo burlando a UI.
 */
export function LeadsTable({ leads, brokers }: { leads: LeadRow[]; brokers: BrokerOption[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const allSelected = leads.length > 0 && selected.size === leads.length;

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(leads.map((l) => l.id)));
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleAssign(brokerId: string) {
    setAssignBusy(true);
    setAssignError(null);
    try {
      const result = await poster<{ assigned: number; failed: string[] }>("/api/leads/assign-bulk", {
        ids: Array.from(selected),
        brokerId,
      });
      setAssigning(false);
      setSelected(new Set());
      setInfoMsg(
        result.failed.length > 0
          ? `${result.assigned} atribuído(s); ${result.failed.length} não foi/foram atribuído(s) (talvez já removido(s)).`
          : `${result.assigned} lead(s) atribuído(s).`
      );
      router.refresh();
    } catch (err) {
      setAssignError(err instanceof FetchError ? err.message : "Não foi possível atribuir os leads.");
    } finally {
      setAssignBusy(false);
    }
  }

  async function handleDelete() {
    const count = selected.size;
    if (count === 0) return;
    const confirmed = window.confirm(
      count === 1
        ? "Remover este lead? Essa ação não pode ser desfeita."
        : `Remover ${count} leads selecionados? Essa ação não pode ser desfeita.`
    );
    if (!confirmed) return;

    setDeleting(true);
    setErrorMsg(null);
    try {
      await deleter("/api/leads", { ids: Array.from(selected) });
      setSelected(new Set());
      router.refresh();
    } catch (err) {
      setErrorMsg(err instanceof FetchError ? err.message : "Não foi possível remover os leads selecionados.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <p className="text-xs text-text-secondary">
          {selected.size > 0 ? `${selected.size} selecionado(s)` : "Selecione leads para atribuir ou remover"}
        </p>
        {selected.size > 0 && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={() => {
                setAssignError(null);
                setInfoMsg(null);
                setAssigning(true);
              }}
              disabled={deleting}
            >
              <UserCheck size={16} />
              Atribuir
            </Button>
            <Button type="button" variant="secondary" onClick={handleDelete} disabled={deleting}>
              <Trash2 size={16} />
              {deleting ? "Removendo..." : `Remover ${selected.size === 1 ? "lead" : "leads"}`}
            </Button>
          </div>
        )}
      </div>
      {errorMsg && <p className="px-4 pb-2 text-xs text-danger">{errorMsg}</p>}
      {infoMsg && <p className="px-4 pb-2 text-xs text-success">{infoMsg}</p>}
      {assigning && (
        <AssignDialog
          count={selected.size}
          brokers={brokers}
          busy={assignBusy}
          error={assignError}
          onClose={() => setAssigning(false)}
          onConfirm={handleAssign}
        />
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[960px] text-sm">
          <thead>
            <tr className="border-b border-[color:var(--color-border-gold)] text-left text-xs uppercase text-text-secondary">
              <th className="w-10 px-4 py-3">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  aria-label="Selecionar todos os leads"
                  className="h-4 w-4 accent-gold"
                />
              </th>
              <th className="px-4 py-3">Nome</th>
              <th className="px-4 py-3">Telefone</th>
              <th className="px-4 py-3">Campanha</th>
              <th className="px-4 py-3">Corretor</th>
              <th className="px-4 py-3">Observação</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Recebido em</th>
            </tr>
          </thead>
          <tbody>
            {leads.map((lead) => (
              <tr
                key={lead.id}
                className="border-b border-[color:var(--color-border-gold)]/40 last:border-0 hover:bg-surface-2"
              >
                <td className="px-4 py-3">
                  <input
                    type="checkbox"
                    checked={selected.has(lead.id)}
                    onChange={() => toggleOne(lead.id)}
                    aria-label={`Selecionar ${lead.name}`}
                    className="h-4 w-4 accent-gold"
                  />
                </td>
                <td className="px-4 py-3">
                  <Link href={`/leads/${lead.id}`} className="font-medium text-foreground hover:text-gold">
                    {lead.name}
                  </Link>
                </td>
                <td className="px-4 py-3 text-text-secondary">{lead.phone ?? "—"}</td>
                <td className="px-4 py-3 text-text-secondary">{lead.campaignName ?? "—"}</td>
                <td className="px-4 py-3 text-text-secondary">{lead.brokerName ?? "—"}</td>
                <td className="max-w-[240px] px-4 py-3 text-text-secondary">
                  {lead.notes ? (
                    <p className="line-clamp-2 whitespace-pre-line text-xs" title={lead.notes}>
                      {lead.notes}
                    </p>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-4 py-3">
                  <Badge tone={lead.statusTone}>{lead.statusLabel}</Badge>
                </td>
                <td className="px-4 py-3 text-text-secondary">{lead.createdAtLabel}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {leads.length === 0 && (
          <p className="px-4 py-10 text-center text-text-secondary">Nenhum lead encontrado com esses filtros.</p>
        )}
      </div>
    </div>
  );
}
