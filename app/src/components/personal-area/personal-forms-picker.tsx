"use client";

import { useCallback, useState } from "react";
import { RefreshCw, ListChecks } from "lucide-react";
import { fetcher, FetchError } from "@/lib/fetcher";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type FormOption = { id: string; name: string; status: string | null; selected: boolean; missing: boolean };

/**
 * Escolha dos formulários de uma integração já conectada. A lista vem da Meta toda vez que o
 * painel abre (e no botão "Atualizar lista"); só os formulários marcados recebem leads.
 */
export function PersonalFormsPicker({ connectionId, onSaved }: { connectionId: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [forms, setForms] = useState<FormOption[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [manual, setManual] = useState("");
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetcher<{ forms: FormOption[]; listError: string | null }>(`/api/personal/connection/${connectionId}/forms`);
      setForms(res.forms);
      setListError(res.listError);
      // A lista nova só entra nas caixas que o usuário ainda não mexeu: recarregar não desfaz marcações.
      setChecked((prev) => (prev.size > 0 ? prev : new Set(res.forms.filter((f) => f.selected).map((f) => f.id))));
    } catch (err) {
      setError(err instanceof FetchError ? err.message : "Não foi possível buscar os formulários.");
    } finally {
      setLoading(false);
    }
  }, [connectionId]);

  // Abrir sempre busca de novo na Meta e parte do que está salvo.
  function openPanel() {
    setChecked(new Set());
    setForms([]);
    setOpen(true);
    void load();
  }

  function toggle(id: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function save() {
    const formIds = [...checked, ...manual.split(/[\s,;]+/).filter(Boolean)];
    if (formIds.length === 0) return setError("Marque pelo menos um formulário.");
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/personal/connection/${connectionId}/forms`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formIds }),
      });
      const info = await res.json().catch(() => undefined);
      if (!res.ok) throw new FetchError(info?.error ?? "Não foi possível salvar.", res.status, info);
      setOpen(false);
      setChecked(new Set());
      setManual("");
      onSaved();
    } catch (err) {
      setError(err instanceof FetchError ? err.message : "Não foi possível salvar.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <Button variant="secondary" onClick={openPanel}>
        <ListChecks size={14} />
        Escolher formulários
      </Button>
    );
  }

  return (
    <div className="w-full space-y-3 rounded-xl border border-[color:var(--color-border-gold)] bg-surface-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-foreground">De quais formulários os leads devem chegar?</p>
        <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => void load()} disabled={loading || saving}>
          <RefreshCw size={13} className={loading ? "animate-spin" : undefined} />
          Atualizar lista
        </Button>
      </div>

      {loading && forms.length === 0 ? (
        <p className="text-sm text-text-secondary">Buscando na Meta...</p>
      ) : (
        <div className="space-y-1.5">
          {forms.map((f) => (
            <label
              key={f.id}
              className="flex cursor-pointer items-center gap-3 rounded-lg border border-[color:var(--color-border-gold)] bg-surface px-3 py-2.5 text-sm text-foreground"
            >
              <input type="checkbox" checked={checked.has(f.id)} onChange={() => toggle(f.id)} className="h-4 w-4 accent-gold" />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {f.status && f.status !== "ACTIVE" && <span className="text-xs text-text-secondary">({f.status.toLowerCase()})</span>}
              {f.missing && <span className="text-xs text-danger">não encontrado na Meta</span>}
            </label>
          ))}
          {forms.length === 0 && !loading && <p className="text-sm text-text-secondary">Nenhum formulário encontrado nesta Página.</p>}
        </div>
      )}

      {listError && (
        <p className="text-xs text-danger">
          Não foi possível listar os formulários na Meta: {listError} Você ainda pode informar o ID do formulário abaixo.
        </p>
      )}
      <Input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="IDs de outros formulários (opcional, separados por vírgula)" />
      <p className="text-xs text-text-secondary">
        Só chegam leads novos dos formulários marcados. Ao marcar um formulário que estava desligado, ele traz os leads gerados a partir de agora; o
        que já chegou fica na carteira.
      </p>

      {error && <p className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <Button onClick={save} disabled={saving || loading}>
          {saving ? "Validando na Meta..." : `Salvar (${checked.size + manual.split(/[\s,;]+/).filter(Boolean).length} marcado(s))`}
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
          Cancelar
        </Button>
      </div>
    </div>
  );
}
