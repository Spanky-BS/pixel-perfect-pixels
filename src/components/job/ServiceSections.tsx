import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Trash2, Plus, CheckCircle2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CustomerPicker, Field } from "@/components/CustomerForm";
import { customerInvoicesQuery, customersQuery, invalidateJobDocuments, settingsQuery, productsQuery } from "@/lib/queries";
import { nextSiteOnCustomerChange, partyChangeBlockReason, siteFromCustomer, siteFromParts } from "@/lib/job-party";
import { EXTRA_COST_KINDS, VEHICLE_KIND, defaultTechnician, unitOptions, formatCHF, formatDate, signedUrls, uploadMedia, type Job } from "@/lib/app";
import { cropCanvasInk } from "@/lib/signature";
import { isTravelLabour, isVehicleExtra, pickVehicleExtra, SERVICE_EXTRA_DEFAULTS, missingServiceExtras, serviceExtraLabel } from "@/lib/service-billing";
import { classifyHourlyRate, hoursError, hourlyRateError, isBillablePrice, isBillableQuantity, lineAmount, materialPriceError, priceError, quantityError, settingsHourlyRate, sumAmounts } from "@/lib/money";
import type { Product } from "@/lib/products";
import { librarySalesPrice } from "@/lib/material-capture";
import { candidateText, priceBasisChange } from "@/lib/product-match";
import { Row } from "./Kalkulation";
import { SupplierSearch } from "./SupplierSearch";
import { addCatalogHitToService } from "@/lib/suppliers/add-to-offer";

export { isTravelLabour };

type Table = "service_labour_entries" | "service_material_entries" | "service_additional_costs";
type AnyRow = Record<string, unknown> & { id?: string; job_id: string };

function useRows(table: Table, jobId: string) {
  return useQuery({
    queryKey: [table, jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from(table).select("*").eq("job_id", jobId).order("created_at");
      if (error) throw error;
      return data as unknown as AnyRow[];
    },
  });
}

async function saveRow(table: Table, row: AnyRow) {
  const { id, created_at, user_id, ...rest } = row;
  void created_at; void user_id;
  const q = id ? supabase.from(table).update(rest as never).eq("id", id as string) : supabase.from(table).insert(rest as never);
  const { error } = await q;
  if (error) throw error;
}

export function useServiceTotals(jobId: string) {
  const lab = useRows("service_labour_entries", jobId);
  const mat = useRows("service_material_entries", jobId);
  const ext = useRows("service_additional_costs", jobId);
  const billedLab = (lab.data ?? []).filter((r) => !isTravelLabour(r));
  const labour = sumAmounts(billedLab.flatMap((r) => {
    if (!isBillableQuantity(r["hours"] ?? 0)) return [];
    const rate = classifyHourlyRate(r["hourly_rate"]);
    return rate.rate == null ? [] : [lineAmount(Number(r["hours"]) || 0, rate.rate)];
  }));
  const material = sumAmounts((mat.data ?? []).flatMap((r) => isBillableQuantity(r["quantity"] ?? 0) && isBillablePrice(r["sales_price"] ?? 0) ? [lineAmount(Number(r["quantity"]) || 0, Number(r["sales_price"]) || 0)] : []));
  const extras = sumAmounts((ext.data ?? []).filter((r) => !isVehicleExtra(r)).flatMap((r) => isBillableQuantity(r["quantity"] ?? 0) && isBillablePrice(r["price"] ?? 0) ? [lineAmount(Number(r["quantity"]) || 0, Number(r["price"]) || 0)] : []));
  const hours = billedLab.reduce((s, r) => s + (isBillableQuantity(r["hours"] ?? 0) ? Number(r["hours"]) : 0), 0);
  return { labour, material, extras, hours, lab, mat, ext };
}

const toLocalInput = (iso: unknown) => {
  if (typeof iso !== "string" || !iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

// ---------- Labour (actual effort) ----------
export function ServiceLabour({
  jobId,
  hideQuickActions,
  startWith,
  onStarted,
}: {
  jobId: string;
  hideQuickActions?: boolean;
  startWith?: "work" | null;
  onStarted?: () => void;
}) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const { lab } = useServiceTotals(jobId);
  const [d, setD] = useState<AnyRow | null>(null);
  const [roundedHours, setRoundedHours] = useState<{ raw: number; rounded: number } | null>(null);
  const rate = settingsHourlyRate(settings.data, "service");
  const technician = defaultTechnician(settings.data);
  const refresh = () => qc.invalidateQueries({ queryKey: ["service_labour_entries", jobId] });

  useEffect(() => {
    if (!startWith) return;
    setD({ job_id: jobId, description: "Service Sanitär", hours: 1, hourly_rate: rate ?? "", technician, start_at: new Date().toISOString() });
    onStarted?.();
  }, [startWith]);

  function setTime(k: "start_at" | "end_at", v: string) {
    if (!d) return;
    const next = { ...d, [k]: fromLocalInput(v) };
    const s = next["start_at"] as string | null, e = next["end_at"] as string | null;
    if (s && e && new Date(e) > new Date(s)) {
      const raw = (new Date(e).getTime() - new Date(s).getTime()) / 3.6e6;
      const rounded = Math.round(raw * 4) / 4;
      next["hours"] = rounded;
      setRoundedHours(Math.abs(raw - rounded) > 1e-9 ? { raw, rounded } : null);
    }
    setD(next);
  }

  const work = (lab.data ?? []).filter((r) => !isTravelLabour(r));
  const workHours = work.reduce((s, r) => s + Number(r["hours"]), 0);
  const workTotal = sumAmounts(work.flatMap((r) => {
    const workRate = classifyHourlyRate(r["hourly_rate"]);
    return workRate.rate == null ? [] : [lineAmount(Number(r["hours"]) || 0, workRate.rate)];
  }));

  return (
    <div className={hideQuickActions ? "" : "space-y-3"}>
      {!hideQuickActions && (
        <button className="action-tile-primary w-full" onClick={() => setD({ job_id: jobId, description: "Service Sanitär", hours: 1, hourly_rate: rate ?? "", technician, start_at: new Date().toISOString() })}><Plus className="h-6 w-6" />Arbeit erfassen</button>
      )}
      {hideQuickActions ? null : <h3 className="text-sm font-medium">Arbeit</h3>}
      {work.map((r) => (
        <ItemCard key={r.id} title={String(r["description"] || "–")} right={classifyHourlyRate(r["hourly_rate"]).rate == null ? "Ansatz fehlt" : formatCHF(lineAmount(Number(r["hours"]) || 0, classifyHourlyRate(r["hourly_rate"]).rate!))}
          sub={[`${Number(r["hours"])} h × ${classifyHourlyRate(r["hourly_rate"]).rate == null ? "Ansatz fehlt" : formatCHF(classifyHourlyRate(r["hourly_rate"]).rate!)}`, r["technician"] as string, r["start_at"] ? formatDate(r["start_at"] as string, true) : null].filter(Boolean).join(" · ")}
          onEdit={() => setD(r)} onDelete={async () => { await supabase.from("service_labour_entries").delete().eq("id", r.id!); refresh(); }} />
      ))}
      {!work.length && <Empty text="Noch keine Arbeitszeit erfasst." />}
      {work.length > 0 && <div className="rounded-lg bg-muted px-4 py-2"><Row label="Arbeitsstunden" value={`${workHours} h`} /><Row label="Arbeit total" value={formatCHF(workTotal)} bold /></div>}

      <EditSheet title="Arbeitszeit" row={d} onClose={() => { setD(null); setRoundedHours(null); }} onSave={async () => {
        const rateError = hourlyRateError(d?.["hourly_rate"]);
        if (rateError) throw new Error(rateError);
        const hoursErr = hoursError(d?.["hours"] ?? 0);
        if (hoursErr) throw new Error(hoursErr);
        const savedRate = classifyHourlyRate(d?.["hourly_rate"]).rate;
        if (savedRate == null) return;
        await saveRow("service_labour_entries", { ...d!, hourly_rate: savedRate });
        refresh();
        setD(null);
      }}>
        {d && <>
          <Field label="Beschreibung"><Input className="h-12 text-base" value={String(d["description"] ?? "")} onChange={(e) => setD({ ...d, description: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Start"><Input className="h-12 text-base" type="datetime-local" value={toLocalInput(d["start_at"])} onChange={(e) => setTime("start_at", e.target.value)} /></Field>
            <Field label="Ende"><Input className="h-12 text-base" type="datetime-local" value={toLocalInput(d["end_at"])} onChange={(e) => setTime("end_at", e.target.value)} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Stunden (h)"><Input className="h-12 text-base" type="number" inputMode="decimal" step="0.25" value={String(d["hours"] ?? 0)} onChange={(e) => { setRoundedHours(null); setD({ ...d, hours: Number(e.target.value) }); }} /></Field>
            <Field label="Ansatz CHF/h"><Input className="h-12 text-base" type="number" inputMode="decimal" value={d["hourly_rate"] == null ? "" : String(d["hourly_rate"])} onChange={(e) => setD({ ...d, hourly_rate: e.target.value })} placeholder="z.B. 0 für Kulanz" /></Field>
          </div>
          <Field label="Techniker"><Input className="h-12 text-base" value={String(d["technician"] ?? "")} onChange={(e) => setD({ ...d, technician: e.target.value })} /></Field>
          {roundedHours && <p className="text-sm text-muted-foreground">Aus Start und Ende: {roundedHours.raw.toLocaleString("de-CH", { maximumFractionDigits: 2 })} h, auf Viertelstunden gerundet: {roundedHours.rounded.toLocaleString("de-CH", { maximumFractionDigits: 2 })} h.</p>}
          <div className="flex justify-between rounded-lg bg-muted px-4 py-3 font-semibold"><span>Total</span><span className="font-mono">{classifyHourlyRate(d["hourly_rate"]).rate == null ? "–" : formatCHF(lineAmount(Number(d["hours"]) || 0, classifyHourlyRate(d["hourly_rate"]).rate!))}</span></div>
        </>}
      </EditSheet>
    </div>
  );
}

// ---------- Material used ----------
export function ServiceMaterial({
  jobId,
  hideQuickActions,
  startWith,
  onStarted,
}: {
  jobId: string;
  hideQuickActions?: boolean;
  startWith?: boolean;
  onStarted?: () => void;
}) {
  const qc = useQueryClient();
  const { mat, material } = useServiceTotals(jobId);
  const products = useQuery(productsQuery());
  const settings = useQuery(settingsQuery());
  const [d, setD] = useState<AnyRow | null>(null);
  const [basis, setBasis] = useState<{ unit: string; description: string; known: string | null }>({ unit: "Stk", description: "", known: null });
  const [searchOpen, setSearchOpen] = useState(false);
  const basisOf = (r: AnyRow, known: string | null = null) => ({ unit: String(r["unit"] ?? "Stk"), description: String(r["description"] ?? ""), known });
  const stale = d && (d["sales_price"] != null || d["purchase_price"] != null) ? priceBasisChange(basis, basisOf(d), basis.known) : null;
  const priceOf = (k: string) => (stale ? null : d?.[k] ?? null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["service_material_entries", jobId] });

  useEffect(() => {
    if (!startWith) return;
    setSearchOpen(true);
    onStarted?.();
  }, [startWith]);
  const txt = (k: string, label: string, ph?: string) => d && (
    <Field label={label}><Input className="h-12 text-base" placeholder={ph} value={String(d[k] ?? "")} onChange={(e) => setD({ ...d, [k]: e.target.value })} /></Field>
  );
  const num = (k: string, label: string, placeholder?: string) => d && (
    <Field label={label}><Input className="h-12 text-base" type="number" inputMode="decimal" step="any" placeholder={placeholder} value={d[k] == null ? "" : String(d[k])} onChange={(e) => setD({ ...d, [k]: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
  );
  const price = (k: string, label: string, placeholder?: string) => d && (
    <Field label={label}><Input className="h-12 text-base" type="number" inputMode="decimal" step="any" placeholder={placeholder} value={priceOf(k) == null ? "" : String(priceOf(k))} onChange={(e) => {
      const value = e.target.value === "" ? null : Number(e.target.value);
      setBasis(basisOf(d, stale ? null : basis.known));
      setD({ ...d, ...(stale ? { purchase_price: null, sales_price: null } : {}), [k]: value });
    }} /></Field>
  );
  return (
    <div className={hideQuickActions ? "" : "space-y-3"}>
      {!hideQuickActions && (
        <button className="action-tile-primary w-full" onClick={() => setSearchOpen(true)}><Plus className="h-6 w-6" />Material erfassen</button>
      )}
      {hideQuickActions ? null : <h3 className="text-sm font-medium">Material</h3>}
      {(mat.data ?? []).map((r) => (
        <ItemCard key={r.id} title={String(r["description"] || "–")} right={formatCHF(Number(r["quantity"]) * Number(r["sales_price"]))}
          sub={[`${Number(r["quantity"])} ${r["unit"]} × ${formatCHF(Number(r["sales_price"]))}`, r["supplier"] as string, r["supplier_article_no"] as string].filter(Boolean).join(" · ")}
          onEdit={() => { setBasis(basisOf(r)); setD(r); }} onDelete={async () => { await supabase.from("service_material_entries").delete().eq("id", r.id!); refresh(); }} />
      ))}
      {!mat.data?.length && <Empty text="Noch kein Material erfasst." />}
      {(mat.data?.length ?? 0) > 0 && <div className="rounded-lg bg-muted px-4 py-2"><Row label="Material total" value={formatCHF(material)} bold /></div>}
      <SupplierSearch
        open={searchOpen}
        title="Material"
        onClose={() => setSearchOpen(false)}
        footer={
          <button type="button" onClick={() => { setSearchOpen(false); setBasis({ unit: "Stk", description: "", known: null }); setD({ job_id: jobId, quantity: 1, unit: "Stk", sales_price: null }); }} className="h-11 w-full rounded-xl border border-dashed border-border text-sm font-medium text-primary">Manuell erfassen (ohne Katalog)</button>
        }
        onPick={async (hit) => {
          try {
            if (!settings.isSuccess) throw new Error("Einstellungen werden noch geladen");
            await addCatalogHitToService(jobId, hit, Number(settings.data?.default_material_markup ?? 0));
            toast.success("Material erfasst – Menge anpassen falls nötig");
            refresh();
            setSearchOpen(false);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : "Übernehmen fehlgeschlagen");
          }
        }}
      />
      <EditSheet title="Material" row={d} onClose={() => setD(null)} onSave={async () => {
        const qtyErr = quantityError(d?.["quantity"] ?? 1);
        if (qtyErr) throw new Error(qtyErr);
        const salesPrice = priceOf("sales_price");
        const priceErr = materialPriceError(salesPrice);
        if (priceErr) throw new Error(priceErr);
        await saveRow("service_material_entries", { ...d!, sales_price: Number(salesPrice), quantity: Number(d!["quantity"] ?? 1) });
        refresh();
        setD(null);
      }}>
        {d && <>
          {txt("description", "Beschreibung", "z.B. Siphon 5/4\"")}
          {(products.data?.length ?? 0) > 0 && (
            <Field label="Aus Produktbibliothek (optional)">
              <select
                className="h-12 w-full rounded-md border border-input bg-card px-3 text-base"
                defaultValue=""
                onChange={(e) => {
                  const p = products.data?.find((x) => x.id === e.target.value) as Product | undefined;
                  if (!p || !d) return;
                  const vk = librarySalesPrice(p, settings.isSuccess ? Number(settings.data?.default_material_markup ?? 0) : null);
                  setBasis({ unit: p.unit || "Stk", description: p.name, known: candidateText(p) });
                  setD({
                    ...d,
                    description: p.name,
                    unit: p.unit || "Stk",
                    purchase_price: p.purchase_price,
                    sales_price: vk,
                    supplier: p.supplier_name,
                    supplier_article_no: p.supplier_article_no,
                  });
                }}
              >
                <option value="">– manuell oder wählen –</option>
                {products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            {num("quantity", "Menge")}
            <Field label="Einheit">
              <select className="h-12 w-full rounded-md border border-input bg-card px-3 text-base" value={String(d["unit"] ?? "Stk")} onChange={(e) => setD({ ...d, unit: e.target.value })}>
                {unitOptions(d["unit"]).map((u) => <option key={u}>{u}</option>)}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">{price("purchase_price", "EK (optional)")}{price("sales_price", "VK CHF", "Preis fehlt")}</div>
          {stale ? (
            <p className="text-xs text-muted-foreground">
              {stale} geändert. Bitte Preis neu eintragen oder{" "}
              <button type="button" className="font-semibold text-primary underline" onClick={() => setBasis(basisOf(d))}>Bisherigen Preis{d["sales_price"] != null ? ` ${formatCHF(Number(d["sales_price"]))}` : ""} übernehmen</button>
            </p>
          ) : d["sales_price"] == null && <p className="text-xs text-muted-foreground">Preis fehlt. Bitte VK eintragen (CHF 0 für kostenloses Material).</p>}
          <div className="grid grid-cols-2 gap-3">{txt("supplier", "Lieferant (optional)")}{txt("supplier_article_no", "Art.-Nr. (optional)")}</div>
          {txt("notes", "Notiz")}
        </>}
      </EditSheet>
    </div>
  );
}

// ---------- Vehicle flat fee ----------
const seedingVehicle = new Set<string>();

export function ServiceVehicleFee({ jobId, startEdit, onStarted }: { jobId: string; startEdit?: boolean; onStarted?: () => void }) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const { ext } = useServiceTotals(jobId);
  const [editing, setEditing] = useState(false);
  const row = pickVehicleExtra(ext.data ?? []);
  const [amount, setAmount] = useState("");

  useEffect(() => {
    const settingsRow = settings.data;
    if (!ext.data || row || !settingsRow || seedingVehicle.has(jobId)) return;
    seedingVehicle.add(jobId);
    void (async () => {
      try {
        const { data } = await supabase.from("service_additional_costs").select("id, kind").eq("job_id", jobId);
        const existing = (data ?? []).some((r) => r.kind === VEHICLE_KIND || r.kind === "Anfahrt");
        if (existing) return;
        const price = Number(settingsRow.vehicle_fee ?? 0);
        const { error } = await supabase.from("service_additional_costs").insert({
          job_id: jobId,
          kind: VEHICLE_KIND,
          description: VEHICLE_KIND,
          quantity: 1,
          price,
        });
        if (error) toast.error(error.message);
        else await qc.invalidateQueries({ queryKey: ["service_additional_costs", jobId] });
      } finally {
        seedingVehicle.delete(jobId);
      }
    })();
  }, [ext.data, row, settings.data, jobId, qc]);

  const value = row ? Number(row["quantity"]) * Number(row["price"]) : Number(settings.data?.vehicle_fee ?? 0);

  useEffect(() => {
    if (!startEdit) return;
    setAmount(String(value));
    setEditing(true);
    onStarted?.();
  }, [startEdit]);

  async function saveAmount() {
    const price = Number(amount);
    if (!Number.isFinite(price) || price < 0) return toast.error("Betrag ungültig. Negative Korrekturen werden nicht unterstützt.");
    const id = row?.["id"];
    if (typeof id === "string") {
      const { error } = await supabase.from("service_additional_costs").update({ price, quantity: 1, description: VEHICLE_KIND }).eq("id", id);
      if (error) return toast.error(error.message);
    } else {
      const { error } = await supabase.from("service_additional_costs").insert({
        job_id: jobId, kind: VEHICLE_KIND, description: VEHICLE_KIND, quantity: 1, price,
      });
      if (error) return toast.error(error.message);
    }
    setEditing(false);
    qc.invalidateQueries({ queryKey: ["service_additional_costs", jobId] });
  }

  return (
    <section className="border-b border-border/60 py-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium">{VEHICLE_KIND}</div>
          <div className="font-mono text-sm text-muted-foreground">{formatCHF(value)}</div>
        </div>
        <button type="button" className="h-10 px-2 text-sm font-medium text-primary" onClick={() => { setAmount(String(value)); setEditing(true); }}>
          Bearbeiten
        </button>
      </div>
      <Sheet open={editing} onOpenChange={(o) => !o && setEditing(false)}>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader><SheetTitle>{VEHICLE_KIND}</SheetTitle></SheetHeader>
          <div className="space-y-3 p-4 pt-0">
            <Field label="Betrag CHF">
              <Input className="h-12 text-base" type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Button className="h-12 w-full font-semibold" onClick={() => void saveAmount()}>Speichern</Button>
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}

// ---------- Additional costs ----------
const seedingExtras = new Set<string>();
export function ServiceExtras({
  jobId,
  hideQuickActions,
  startWith,
  onStarted,
}: {
  jobId: string;
  hideQuickActions?: boolean;
  startWith?: string | null;
  onStarted?: () => void;
}) {
  const qc = useQueryClient();
  const { ext } = useServiceTotals(jobId);
  const [d, setD] = useState<AnyRow | null>(null);
  const initialized = useRef<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["service_additional_costs", jobId] });
  const defaults = SERVICE_EXTRA_DEFAULTS;
  useEffect(() => {
    if (!ext.data || initialized.current === jobId || seedingExtras.has(jobId)) return;
    seedingExtras.add(jobId);
    void (async () => {
      try {
        const [job, invoices, existing] = await Promise.all([
          supabase.from("jobs").select("status, lifecycle_status").eq("id", jobId).single(),
          supabase.from("customer_invoices").select("id").eq("job_id", jobId).neq("status", "storniert").limit(1),
          supabase.from("service_additional_costs").select("kind").eq("job_id", jobId),
        ]);
        if (job.error) throw job.error;
        if (invoices.error) throw invoices.error;
        if (existing.error) throw existing.error;
        // Never alter an already billed, completed or archived service job automatically.
        if (["Verrechnet", "Erledigt", "Abgesagt"].includes(job.data.status) || job.data.lifecycle_status !== "active" || invoices.data.length) {
          initialized.current = jobId;
          return;
        }
        const missing = missingServiceExtras(existing.data);
        if (missing.length) {
          const { error } = await supabase.from("service_additional_costs").insert(missing.map((r) => ({ ...r, job_id: jobId })));
          if (error) throw error;
          await qc.invalidateQueries({ queryKey: ["service_additional_costs", jobId] });
        }
        initialized.current = jobId;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Pauschalen konnten nicht gespeichert werden.");
      } finally {
        seedingExtras.delete(jobId);
      }
    })();
  }, [ext.data, jobId, qc]);
  useEffect(() => {
    if (!startWith) return;
    const k = startWith;
    setD(ext.data?.find((r) => r["kind"] === k) ?? { job_id: jobId, kind: k, description: k, quantity: 1, price: defaults[k] ?? 0 });
    onStarted?.();
  }, [startWith]);
  const other = (ext.data ?? []).filter((r) => !isVehicleExtra(r));
  const otherTotal = other.reduce((s, r) => s + Number(r["quantity"]) * Number(r["price"]), 0);

  return (
    <section className="space-y-2">
      {!hideQuickActions && (
        <>
          <h2 className="section-title">Zusatzkosten</h2>
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
            {EXTRA_COST_KINDS.map((k) => (
              <button key={k} onClick={() => setD(ext.data?.find((r) => r["kind"] === k) ?? { job_id: jobId, kind: k, description: k, quantity: 1, price: defaults[k] ?? 0 })} className="h-10 shrink-0 rounded-full border bg-card px-4 text-sm font-medium">+ {k}</button>
            ))}
          </div>
        </>
      )}
      {hideQuickActions ? null : <h3 className="text-sm font-medium">Zusatzkosten</h3>}
      {other.map((r) => (
        <ItemCard key={r.id} title={serviceExtraLabel(r)} right={formatCHF(Number(r["quantity"]) * Number(r["price"]))}
          sub={`${Number(r["quantity"])} × ${formatCHF(Number(r["price"]))}`}
          onEdit={() => setD(r)} onDelete={async () => {
            const query = Object.hasOwn(defaults, String(r["kind"]))
              ? supabase.from("service_additional_costs").update({ price: 0, quantity: 1 }).eq("id", r.id!)
              : supabase.from("service_additional_costs").delete().eq("id", r.id!);
            const { error } = await query;
            if (error) return toast.error(error.message);
            refresh();
          }} />
      ))}
      {!other.length && <Empty text="Keine Zusatzkosten erfasst." />}
      {other.length > 0 && <div className="rounded-lg bg-muted px-4 py-2"><Row label="Zusatzkosten total" value={formatCHF(otherTotal)} bold /></div>}
      <EditSheet title="Zusatzkosten" row={d} onClose={() => setD(null)} onSave={async () => {
        const qtyErr = quantityError(d?.["quantity"] ?? 1);
        if (qtyErr) throw new Error(qtyErr);
        const priceErr = priceError(d?.["price"] ?? 0);
        if (priceErr) throw new Error(priceErr);
        await saveRow("service_additional_costs", d!);
        refresh();
        setD(null);
      }}>
        {d && <>
          <Field label="Art">
            <select className="h-12 w-full rounded-md border border-input bg-card px-3 text-base" value={String(d["kind"] ?? "Sonstiges")} onChange={(e) => setD({ ...d, kind: e.target.value, description: String(d["description"] || e.target.value) })}>
              {Array.from(new Set([String(d["kind"] ?? ""), ...EXTRA_COST_KINDS])).filter(Boolean).map((k) => <option key={k}>{k}</option>)}
            </select>
          </Field>
          <Field label="Beschreibung"><Input className="h-12 text-base" value={String(d["description"] ?? "")} onChange={(e) => setD({ ...d, description: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Menge"><Input className="h-12 text-base" type="number" inputMode="decimal" value={String(d["quantity"] ?? 1)} onChange={(e) => setD({ ...d, quantity: Number(e.target.value) })} /></Field>
            <Field label="Preis CHF"><Input className="h-12 text-base" type="number" inputMode="decimal" value={String(d["price"] ?? 0)} onChange={(e) => setD({ ...d, price: Number(e.target.value) })} /></Field>
          </div>
        </>}
      </EditSheet>
    </section>
  );
}

// ---------- Auftrag (order capture) ----------
export function ServiceOrder({ job, onSaved }: { job: Job; onSaved?: () => void }) {
  const qc = useQueryClient();
  const customers = useQuery(customersQuery());
  const invoices = useQuery(customerInvoicesQuery(job.id));
  const lockReason = partyChangeBlockReason({ jobType: job.job_type, status: job.status, reportNumber: job.report_number, invoices: invoices.data });
  const [customerId, setCustomerId] = useState(job.customer_id ?? "");
  const [d, setD] = useState({
    problem_description: job.problem_description ?? "", customer_request: job.customer_request ?? "", internal_notes: job.internal_notes ?? "", appointment_at: job.appointment_at,
    street: job.street ?? "", zip: job.zip ?? "", city: job.city ?? "",
  });
  function pickCustomer(id: string) {
    if (lockReason) return toast.error(lockReason);
    const previous = customers.data?.find((c) => c.id === customerId) ?? null;
    const next = customers.data?.find((c) => c.id === id) ?? null;
    const decision = nextSiteOnCustomerChange({ site: siteFromParts(d), previousCustomer: previous, nextCustomer: next });
    if (decision.needsConfirm && !confirm("Der Einsatzort weicht von der Kundenadresse ab. Durch die Adresse des neuen Kunden ersetzen?")) {
      setCustomerId(id);
      return;
    }
    setCustomerId(id);
    const adopted = decision.needsConfirm ? siteFromCustomer(next) : decision.site;
    setD({ ...d, street: adopted.street, zip: adopted.zip, city: adopted.city });
  }
  async function save() {
    const siteChanged = d.street !== (job.street ?? "") || d.zip !== (job.zip ?? "") || d.city !== (job.city ?? "");
    const customerChanged = (customerId || null) !== job.customer_id;
    if ((siteChanged || customerChanged) && invoices.isLoading) return toast.error("Belegstatus wird noch geladen. Bitte danach speichern.");
    if ((siteChanged || customerChanged) && invoices.isError) return toast.error("Belegstatus konnte nicht geprüft werden.");
    if ((siteChanged || customerChanged) && lockReason) return toast.error(lockReason);
    const { error } = await supabase.from("jobs").update({ ...d, customer_id: customerId || null }).eq("id", job.id);
    if (error) return toast.error(error.message);
    toast.success("Gespeichert");
    await invalidateJobDocuments(qc, job.id);
    onSaved?.();
  }
  return (
    <div className="space-y-3">
      <Field label="Kunde">
        <CustomerPicker customers={customers.data ?? []} value={customerId} onChange={pickCustomer} emptyLabel="Ohne Kunde" disabled={!!lockReason} />
      </Field>
      {lockReason && <p className="text-sm text-muted-foreground">{lockReason}</p>}
      <Field label="Strasse (Einsatzort)"><Input className="h-12 text-base" value={d.street} disabled={!!lockReason} onChange={(e) => setD({ ...d, street: e.target.value })} /></Field>
      <div className="grid grid-cols-[6rem_1fr] gap-3">
        <Field label="PLZ"><Input className="h-12 text-base" value={d.zip} disabled={!!lockReason} onChange={(e) => setD({ ...d, zip: e.target.value })} /></Field>
        <Field label="Ort"><Input className="h-12 text-base" value={d.city} disabled={!!lockReason} onChange={(e) => setD({ ...d, city: e.target.value })} /></Field>
      </div>
      <Field label="Problembeschreibung"><Textarea className="min-h-24 text-base" value={d.problem_description} onChange={(e) => setD({ ...d, problem_description: e.target.value })} placeholder="z.B. WC-Spülung läuft nach" /></Field>
      <Field label="Kundenwunsch"><Textarea className="min-h-20 text-base" value={d.customer_request} onChange={(e) => setD({ ...d, customer_request: e.target.value })} /></Field>
      <Field label="Termin (optional)"><Input className="h-12 text-base" type="datetime-local" value={toLocalInput(d.appointment_at)} onChange={(e) => setD({ ...d, appointment_at: fromLocalInput(e.target.value) })} /></Field>
      <Field label="Interne Notizen"><Textarea className="min-h-20 text-base" value={d.internal_notes} onChange={(e) => setD({ ...d, internal_notes: e.target.value })} /></Field>
      <Button className="h-12 w-full font-medium" onClick={save}>Speichern</Button>
    </div>
  );
}

// ---------- Abschluss ----------
export function ServiceCompletion({ job, onStatus }: { job: Job; onStatus: (s: string) => void }) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const t = useServiceTotals(job.id);
  const [notes, setNotes] = useState(job.completion_notes ?? "");
  const [sigOpen, setSigOpen] = useState(false);
  const sig = useQuery({
    queryKey: ["sig", job.signature_path],
    enabled: !!job.signature_path,
    queryFn: async () => (await signedUrls([job.signature_path!]))[job.signature_path!] ?? null,
  });
  const vatRate = Number(settings.data?.vat_rate ?? 8.1);
  const subtotal = t.labour + t.material + t.extras;
  const vat = Math.round(subtotal * vatRate) / 100;
  const refresh = () => { qc.invalidateQueries({ queryKey: ["job", job.id] }); qc.invalidateQueries({ queryKey: ["jobs"] }); };

  async function update(v: Partial<Omit<Job, "job_is_closed">>) {
    const { error } = await supabase.from("jobs").update(v).eq("id", job.id);
    if (error) return toast.error(error.message);
    refresh();
  }
  async function complete() {
    if (!job.work_confirmed) return toast.error("Bitte zuerst «Arbeit ausgeführt» bestätigen");
    await update({ completion_notes: notes, completed_at: new Date().toISOString(), lifecycle_status: "completed" });
    onStatus("Erledigt");
    toast.success("Auftrag abgeschlossen");
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card p-4">
        <Row label={`Arbeit (${t.hours} h)`} value={formatCHF(t.labour)} />
        <Row label="Material" value={formatCHF(t.material)} />
        <Row label="Zusatzkosten" value={formatCHF(t.extras)} />
        <div className="mt-2 border-t pt-2">
          <Row label="Zwischensumme" value={formatCHF(subtotal)} />
          <Row label={`MWST ${vatRate}%`} value={formatCHF(vat)} />
          <Row label="Total CHF" value={formatCHF(subtotal + vat)} bold />
        </div>
      </section>
      <ServiceExtras jobId={job.id} />
      <Field label="Abschlussnotizen"><Textarea className="min-h-24 text-base" value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (job.completion_notes ?? "") && update({ completion_notes: notes })} /></Field>

      <button onClick={() => update({ work_confirmed: !job.work_confirmed })}
        className={`flex h-14 w-full items-center gap-3 rounded-xl border px-4 text-left font-semibold ${job.work_confirmed ? "border-success bg-success/10 text-success" : "bg-card"}`}>
        <CheckCircle2 className="h-6 w-6" /> Arbeit ausgeführt {job.work_confirmed ? "– bestätigt" : "– bestätigen"}
      </button>

      <section className="space-y-2">
        <h2 className="section-title">Unterschrift Kunde (optional)</h2>
        {sig.data ? <img src={sig.data} alt="Unterschrift" className="h-32 w-full rounded-xl border bg-card object-contain" /> : null}
        <Button variant="outline" className="h-12 w-full" onClick={() => setSigOpen(true)}>{job.signature_path ? "Neu unterschreiben" : "Unterschrift erfassen"}</Button>
      </section>

      <Button className="h-14 w-full text-base font-semibold" onClick={complete}>Auftrag abschliessen</Button>
      {job.completed_at && <p className="text-center text-xs text-muted-foreground">Abgeschlossen am {formatDate(job.completed_at, true)}</p>}

      <Sheet open={sigOpen} onOpenChange={setSigOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader><SheetTitle>Unterschrift</SheetTitle></SheetHeader>
          {sigOpen && <SignaturePad onSave={async (blob) => {
            try {
              const path = await uploadMedia(job.id, blob, "png");
              await update({ signature_path: path });
              setSigOpen(false);
            } catch (e) { toast.error(e instanceof Error ? e.message : "Fehler"); }
          }} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}

export function SignaturePad({ onSave }: { onSave: (b: Blob) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    c.width = r.width * 2; c.height = r.height * 2;
    const ctx = c.getContext("2d")!;
    ctx.scale(2, 2); ctx.lineWidth = 2.5; ctx.lineCap = "round"; ctx.strokeStyle = "#0f1f3a";
  }, []);
  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  return (
    <div className="space-y-3 p-4 pt-0">
      <canvas ref={ref} className="h-48 w-full touch-none rounded-xl border bg-card"
        onPointerDown={(e) => { drawing.current = true; const ctx = ref.current!.getContext("2d")!; const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); }}
        onPointerMove={(e) => { if (!drawing.current) return; const ctx = ref.current!.getContext("2d")!; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); setDirty(true); }}
        onPointerUp={() => (drawing.current = false)} onPointerLeave={() => (drawing.current = false)} />
      <div className="grid grid-cols-2 gap-2">
        <Button variant="outline" className="h-12" onClick={() => { const c = ref.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setDirty(false); }}>Löschen</Button>
        <Button className="h-12 font-semibold" disabled={!dirty} onClick={() => cropCanvasInk(ref.current!).toBlob((b) => b && onSave(b), "image/png")}>Speichern</Button>
      </div>
    </div>
  );
}

// ---------- shared bits ----------
function ItemCard({ title, sub, right, onEdit, onDelete }: { title: string; sub?: string; right: string; onEdit: () => void; onDelete: () => void }) {
  return (
    <div className="flex items-center gap-2 border-b border-border/60 py-3 last:border-b-0">
      <button type="button" onClick={onEdit} className="min-w-0 flex-1 text-left">
        <div className="flex items-baseline justify-between gap-2"><span className="truncate font-medium">{title}</span><span className="shrink-0 font-mono text-sm">{right}</span></div>
        {sub && <div className="mt-0.5 truncate text-sm text-muted-foreground">{sub}</div>}
      </button>
      <button type="button" aria-label="Löschen" onClick={() => confirm("Position löschen?") && onDelete()} className="flex h-10 w-10 shrink-0 items-center justify-center text-destructive"><Trash2 className="h-4 w-4" /></button>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="py-1 text-sm text-muted-foreground">{text}</p>;
}

function EditSheet({ title, row, onClose, onSave, children }: { title: string; row: AnyRow | null; onClose: () => void; onSave: () => Promise<void>; children: React.ReactNode }) {
  return (
    <Sheet open={!!row} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-2xl">
        <SheetHeader><SheetTitle>{row?.id ? `${title} bearbeiten` : `${title} hinzufügen`}</SheetTitle></SheetHeader>
        <div className="space-y-3 p-4 pt-0">
          {children}
          <Button className="h-12 w-full font-semibold" onClick={() => onSave().catch((e) => toast.error(e instanceof Error ? e.message : "Fehler"))}>Speichern</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
