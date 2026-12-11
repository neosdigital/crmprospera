"use client";

import { useState } from "react";
import useSWR from "swr";
import { MessageCircle, ArrowRightLeft, Ban, StickyNote, X } from "lucide-react";
import { fetcher, poster, FetchError } from "@/lib/fetcher";
import { Card, CardLabel } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ChangeStatusDialog } from "@/components/leads/leads-kanban";
import { LostReturnDialog } from "@/components/leads/lost-return-dialog";
import { LeadNotesDialog } from "@/components/leads/lead-notes-dialog";
import { PushNotificationBanner } from "@/components/notifications/push-notification-banner";
import { formatBrasilia } from "@/lib/brasilia-time";
import { leadStatusLabel } from "@/lib/labels";
import type { LostReturnPeriod } from "@/lib/lost-return";

type ReactivationLead = {
  id: string;
  name: string;
  phone: string | null;
  campaignName: string | null;
  status: string;
  createdAt: string;
  noteCount: number;
  notifiedAt: string;
  openedAt: string | null;
};

/** Mesmo mínimo exigido pelo servidor. */
const NOTE_MIN_LENGTH = 10;
const when = (iso: string) => `${formatBrasilia(iso, "dd/MM")} às ${formatBrasilia(iso, "HH:mm")}`;

function OptOutDialog({ lead, onClose, onDone }: { lead: ReactivationLead; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = reason.trim().length >= NOTE_MIN_LENGTH;

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      await poster(`/api/reactivation/leads/${lead.id}/opt-out`, { content: reason });
      onDone();
    } catch (err) {
      setError(err instanceof FetchError ? err.message : "Não foi possível salvar.");
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Não voltar mais para remarketing"
        className="w-full max-w-sm rounded-2xl border border-[color:var(--color-border-gold)] bg-surface p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-semibold text-foreground">Não voltar mais para remarketing</p>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-text-secondary hover:bg-surface-2" aria-label="Cancelar">
            <X size={16} />
          </button>
        </div>
        <p className="mt-0.5 truncate text-xs text-text-secondary">{lead.name}</p>
        <Textarea
          autoFocus
          rows={4}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Explique por que esse lead não deve voltar (obrigatório)"
          className="mt-3"
        />
        <p className="mt-1 text-xs text-text-secondary">Mínimo de {NOTE_MIN_LENGTH} caracteres. A nota fica no histórico do lead.</p>
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        <Button className="mt-3 w-full" disabled={!valid || saving} onClick={submit}>
          Confirmar
        </Button>
      </div>
    </div>
  );
}

function ReactivationCard({ lead, highlighted, onChanged }: { lead: ReactivationLead; highlighted: boolean; onChanged: () => void }) {
  const [dialog, setDialog] = useState<"status" | "optout" | "notes" | null>(null);
  const [schedule, setSchedule] = useState<"LOST" | "REMARKETING" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const digits = lead.phone?.replace(/\D/g, "");

  async function changeStatus(status: string, returnPeriod?: LostReturnPeriod) {
    setError(null);
    try {
      await poster(`/api/leads/${lead.id}/status`, { status, returnPeriod });
      onChanged();
    } catch (err) {
      setError(err instanceof FetchError ? err.message : "Não foi possível mudar o status.");
    }
  }

  function registerOpen() {
    poster(`/api/reactivation/leads/${lead.id}/open`)
      .then(onChanged)
      .catch(() => {});
  }

  return (
    <div
      ref={(el) => {
        if (el && highlighted) el.scrollIntoView({ block: "nearest" });
      }}
    >
      <Card className={highlighted ? "h-full ring-2 ring-gold" : "h-full"}>
        <div className="flex items-center justify-between gap-2">
          <p className="font-medium text-foreground">{lead.name}</p>
          <Badge tone="gold">{leadStatusLabel(lead.status)}</Badge>
        </div>
        <div className="mt-1 space-y-0.5 text-xs text-text-secondary">
          {lead.phone && <p>{lead.phone}</p>}
          {lead.campaignName && <p className="truncate">Campanha: {lead.campaignName}</p>}
          <p>Chegou em {when(lead.createdAt)}</p>
          <p>{lead.openedAt ? `Conversa aberta em ${when(lead.openedAt)}` : `Avisado em ${when(lead.notifiedAt)}`}</p>
        </div>

        {error && <p className="mt-2 text-xs text-danger">{error}</p>}

        <div className="mt-3 flex flex-col gap-1.5">
          {digits ? (
            <a href={`https://wa.me/${digits}`} target="_blank" rel="noreferrer" onClick={registerOpen}>
              <Button className="w-full py-2 text-xs">
                <MessageCircle size={13} />
                Abrir Conversa
              </Button>
            </a>
          ) : (
            <p className="text-xs text-text-secondary">Lead sem telefone cadastrado.</p>
          )}
          <Button variant="secondary" className="w-full py-1.5 text-xs" onClick={() => setDialog("status")}>
            <ArrowRightLeft size={13} />
            Mudar Status
          </Button>
          <Button variant="secondary" className="w-full py-1.5 text-xs" onClick={() => setDialog("notes")}>
            <StickyNote size={13} />
            {lead.noteCount > 0 ? `Ver Notas (${lead.noteCount})` : "Adicionar Notas"}
          </Button>
          <Button variant="danger" className="w-full py-1.5 text-xs" onClick={() => setDialog("optout")}>
            <Ban size={13} />
            Não voltar mais para remarketing
          </Button>
        </div>
      </Card>

      {dialog === "status" && (
        <ChangeStatusDialog
          lead={lead}
          onClose={() => setDialog(null)}
          onSelect={(status) => {
            setDialog(null);
            if (status === "LOST" || status === "REMARKETING") setSchedule(status);
            else void changeStatus(status);
          }}
        />
      )}
      {schedule && (
        <LostReturnDialog
          leadName={lead.name}
          title={schedule === "LOST" ? "Em quanto tempo esse lead volta para a roleta?" : "Quando reenviar a notificação para o corretor?"}
          onCancel={() => setSchedule(null)}
          onConfirm={(period) => {
            setSchedule(null);
            void changeStatus(schedule, period);
          }}
        />
      )}
      {dialog === "notes" && <LeadNotesDialog leadId={lead.id} onClose={() => setDialog(null)} onChanged={onChanged} />}
      {dialog === "optout" && (
        <OptOutDialog
          lead={lead}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/** Aba Reativação do corretor: os leads da própria carteira que ele foi avisado para retomar. */
export function ReactivationView({ highlightId }: { highlightId?: string }) {
  const { data, error, mutate, isLoading } = useSWR<{ leads: ReactivationLead[] }>("/api/reactivation", fetcher, {
    refreshInterval: 10000,
  });
  const leads = data?.leads ?? [];
  const sections = [
    { title: "Para contatar", leads: leads.filter((l) => !l.openedAt) },
    { title: "Já contatados", leads: leads.filter((l) => l.openedAt) },
  ];

  return (
    <div className="px-4 py-8 sm:px-8">
      <PushNotificationBanner />
      <h1 className="text-2xl font-semibold text-foreground">Reativação</h1>
      <p className="mt-1 text-text-secondary">Leads da sua carteira para retomar o contato.</p>

      {isLoading ? (
        <p className="mt-6 text-text-secondary">Carregando...</p>
      ) : error && !data ? (
        <Card className="mt-6 text-danger">Não foi possível carregar: {error.message}</Card>
      ) : leads.length === 0 ? (
        <Card className="mt-6 text-text-secondary">Nenhum lead para reativar no momento.</Card>
      ) : (
        sections
          .filter((s) => s.leads.length > 0)
          .map((section) => (
            <div key={section.title} className="mt-6">
              <CardLabel>
                {section.title} ({section.leads.length})
              </CardLabel>
              <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {section.leads.map((lead) => (
                  <ReactivationCard key={lead.id} lead={lead} highlighted={lead.id === highlightId} onChanged={() => mutate()} />
                ))}
              </div>
            </div>
          ))
      )}
    </div>
  );
}
