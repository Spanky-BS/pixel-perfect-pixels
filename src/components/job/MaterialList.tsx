import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Copy, Pencil, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/CustomerForm";
import { StatusBadge } from "@/components/Brand";
import { categoriesQuery } from "@/lib/queries";
import { EXECUTION_SOURCE, MATERIAL_STATUSES, unitOptions, displayMaterialStatus, type Material } from "@/lib/app";
import { quantityError } from "@/lib/money";
import { candidateText, priceBasisChange } from "@/lib/product-match";
import { linkedProduct } from "@/lib/project-quote";
import { ProductSearch } from "./ProductSearch";

type Draft = Partial<Material> & { job_id: string };

export function useMaterials(jobId: string) {
  return useQuery({
    queryKey: ["materials", jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from("material_requirements").select("*, products(*)").eq("job_id", jobId).order("sort_order").order("created_at");
      if (error) throw error;
      return data;
    },
  });
}

export function MaterialEditor({ draft, onClose }: { draft: Draft | null; onClose: () => void }) {
  const qc = useQueryClient();
  const cats = useQuery(categoriesQuery());
  const [d, setD] = useState<Draft | null>(draft);
  const cur = d;
  // Extra material is billed by actual_quantity; its offer quantity stays 0.
  const qtyField = cur?.source === EXECUTION_SOURCE && cur.actual_quantity != null ? "actual_quantity" : "quantity";
  const basisOf = (m: Draft | null) => ({
    unit: m?.unit ?? "Stk",
    description: [m?.description, m?.dimensions, m?.finish].filter((v) => v?.trim()).join(" "),
  });
  const [basis, setBasis] = useState(() => basisOf(draft));
  const linked = draft ? linkedProduct(draft as Parameters<typeof linkedProduct>[0]) : null;
  const stale = cur?.product_id ? priceBasisChange(basis, basisOf(cur), linked ? candidateText(linked) : null) : null;

  async function save() {
    if (!cur) return;
    const qtyErr = quantityError(cur.quantity ?? 0);
    if (qtyErr) return toast.error(qtyErr);
    if (cur.actual_quantity != null) {
      const actualErr = quantityError(cur.actual_quantity);
      if (actualErr) return toast.error(actualErr);
    }
    const { id, created_at, updated_at, user_id, products: _products, ...rest } = cur as Draft & { products?: unknown };
    void created_at; void updated_at; void user_id; void _products;
    const payload = { ...rest, description: rest.description ?? "", job_id: cur.job_id, ...(stale ? { product_id: null, status: "Offen" } : {}) };
    const { error } = id
      ? await supabase.from("material_requirements").update(payload).eq("id", id)
      : await supabase.from("material_requirements").insert({ ...payload, sort_order: Date.now() % 1_000_000_000 });
    if (error) return toast.error(error.message);
    qc.invalidateQueries({ queryKey: ["materials", cur.job_id] });
    onClose();
  }

  const set = (k: keyof Material, v: unknown) => cur && setD({ ...cur, [k]: v });

  return (
    <Sheet open={!!draft} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-2xl">
        <SheetHeader><SheetTitle>{cur?.id ? "Material bearbeiten" : "Material hinzufügen"}</SheetTitle></SheetHeader>
        {cur && (
          <div className="space-y-3 p-4 pt-0">
            <Field label="Kategorie">
              <select value={cur.category_id ?? ""} onChange={(e) => set("category_id", e.target.value || null)} className="h-12 w-full rounded-md border border-input bg-card px-3 text-base">
                <option value="">– wählen –</option>
                {cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Beschreibung"><Input autoFocus className="h-12 text-base" value={cur.description ?? ""} onChange={(e) => set("description", e.target.value)} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Menge"><Input className="h-12 text-base" inputMode="decimal" type="number" step="any" value={cur[qtyField] ?? 1} onChange={(e) => set(qtyField, Number(e.target.value))} /></Field>
              <Field label="Einheit">
                <select value={cur.unit ?? "Stk"} onChange={(e) => set("unit", e.target.value)} className="h-12 w-full rounded-md border border-input bg-card px-3 text-base">
                  {unitOptions(cur.unit).map((u) => <option key={u}>{u}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Bevorzugte Marke"><Input className="h-12 text-base" value={cur.preferred_brand ?? ""} onChange={(e) => set("preferred_brand", e.target.value)} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Masse"><Input className="h-12 text-base" value={cur.dimensions ?? ""} onChange={(e) => set("dimensions", e.target.value)} /></Field>
              <Field label="Farbe / Oberfläche"><Input className="h-12 text-base" value={cur.finish ?? ""} onChange={(e) => set("finish", e.target.value)} /></Field>
            </div>
            <Field label="Status">
              <div className="grid grid-cols-2 gap-2">
                {MATERIAL_STATUSES.map((s) => (
                  <button key={s} onClick={() => set("status", s)} className={`h-11 rounded-lg border text-sm font-medium ${displayMaterialStatus(cur.status ?? "Offen") === s ? "border-primary bg-primary text-primary-foreground" : "bg-card"}`}>{s}</button>
                ))}
              </div>
            </Field>
            <Field label="Notizen"><Textarea className="min-h-20 text-base" value={cur.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></Field>
            {stale && (
              <p className="text-xs text-muted-foreground">
                {stale} geändert. Das zugeordnete Produkt{linked ? ` «${linked.name}»` : ""} wird gelöst, der Preis fehlt danach.{" "}
                <button type="button" className="font-semibold text-primary underline" onClick={() => setBasis(basisOf(cur))}>Produkt behalten</button>
              </p>
            )}
            <Button className="h-12 w-full font-semibold" onClick={save}>Speichern</Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function MaterialList({ jobId, onEdit, readOnly }: { jobId: string; onEdit: (m: Draft) => void; readOnly?: boolean }) {
  const qc = useQueryClient();
  const { data } = useMaterials(jobId);
  const cats = useQuery(categoriesQuery());
  const [searchFor, setSearchFor] = useState<Material | null>(null);
  const catName = (id: string | null) => cats.data?.find((c) => c.id === id)?.name ?? "Ohne Kategorie";
  const list = data ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: ["materials", jobId] });

  async function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    const a = list[i]!, b = list[j]!;
    await Promise.all([
      supabase.from("material_requirements").update({ sort_order: j }).eq("id", a.id),
      supabase.from("material_requirements").update({ sort_order: i }).eq("id", b.id),
      ...list.map((m, k) => (k !== i && k !== j && m.sort_order !== k ? supabase.from("material_requirements").update({ sort_order: k }).eq("id", m.id) : null)),
    ]);
    refresh();
  }
  async function duplicate(m: Material) {
    const { id, created_at, updated_at, user_id, products: _products, ...rest } = m as Material & { products?: unknown };
    void id; void created_at; void updated_at; void user_id; void _products;
    await supabase.from("material_requirements").insert({ ...rest, sort_order: m.sort_order + 1 });
    refresh();
  }
  async function remove(m: Material) {
    if (!confirm("Position löschen?")) return;
    await supabase.from("material_requirements").delete().eq("id", m.id);
    refresh();
  }

  if (!list.length) return <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">Noch kein Material erfasst.</p>;

  return (
    <div className="space-y-2">
      {list.map((m, i) => {
        const raw = (m as Material & { products?: { name: string } | { name: string }[] | null }).products;
        const prod = Array.isArray(raw) ? raw[0] : raw;
        return (
        <div key={m.id} className="rounded-xl border bg-card p-3">
          <button onClick={() => !readOnly && onEdit(m)} className="block w-full text-left">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground">{catName(m.category_id)}</span>
              <StatusBadge status={displayMaterialStatus(m.status)} />
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-semibold">{m.description || "–"}</span>
              <span className="shrink-0 font-mono text-sm">{Number(m.quantity)} {m.unit}</span>
            </div>
            {(m.preferred_brand || m.dimensions || m.finish) && (
              <div className="mt-1 text-sm text-muted-foreground">{[m.preferred_brand, m.dimensions, m.finish].filter(Boolean).join(" · ")}</div>
            )}
            {m.notes && <div className="mt-1 text-sm text-muted-foreground">{m.notes}</div>}
            {prod && <div className="mt-1 text-sm font-medium text-primary">Produkt: {prod.name}</div>}
            {m.confidence && <div className="mt-1 text-[11px] font-semibold text-muted-foreground">KI-Vorschlag · Sicherheit: {m.confidence}</div>}
          </button>
          {!readOnly && (
          <button
            onClick={() => setSearchFor(m)}
            className="mt-2 h-10 w-full rounded-lg border border-primary text-sm font-semibold text-primary"
          >
            Produkt auswählen
          </button>
          )}
          {!readOnly && (
          <div className="mt-2 flex justify-end gap-1 border-t pt-2">
            <IconBtn label="Nach oben" onClick={() => move(i, -1)} disabled={i === 0}><ArrowUp className="h-4 w-4" /></IconBtn>
            <IconBtn label="Nach unten" onClick={() => move(i, 1)} disabled={i === list.length - 1}><ArrowDown className="h-4 w-4" /></IconBtn>
            <IconBtn label="Duplizieren" onClick={() => duplicate(m)}><Copy className="h-4 w-4" /></IconBtn>
            <IconBtn label="Bearbeiten" onClick={() => onEdit(m)}><Pencil className="h-4 w-4" /></IconBtn>
            <IconBtn label="Löschen" onClick={() => remove(m)} danger><Trash2 className="h-4 w-4" /></IconBtn>
          </div>
          )}
        </div>
        );
      })}
      {searchFor && (
        <ProductSearch
          open
          materialId={searchFor.id}
          jobId={jobId}
          hint={searchFor.description}
          position={searchFor}
          onClose={() => setSearchFor(null)}
        />
      )}
    </div>
  );
}

export function IconBtn({ children, label, onClick, disabled, danger }: { children: React.ReactNode; label: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button aria-label={label} onClick={onClick} disabled={disabled}
      className={`flex h-10 w-10 items-center justify-center rounded-lg border disabled:opacity-30 ${danger ? "text-destructive" : "text-muted-foreground"}`}>
      {children}
    </button>
  );
}
