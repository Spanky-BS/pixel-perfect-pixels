import { address, defaultTechnician, isOfferMaterial, type Customer, type Job, type Labour, type Material } from "@/lib/app";
import { COMPANY } from "@/lib/company";
import { classifyHourlyRate } from "@/lib/money";
import { offerRows, parseOfferTextRows, type OfferRow } from "@/lib/offer-editor";
import { unitSalesPrice, type Product } from "@/lib/products";
import { computeQuote, linkedProduct, quoteDiscountPercent, quotedLabour, type QuoteTotals } from "@/lib/project-quote";
import { asStringList, effectiveExclusions, rubricByCode } from "@/lib/rubrics";

type CustomerLike = Partial<Pick<Customer, "id" | "company_name" | "first_name" | "last_name" | "street" | "zip" | "city" | "email" | "phone">>;
type JobLike = Pick<Job, "id" | "created_at" | "title"> & Partial<Pick<Job, "street" | "zip" | "city" | "customer_id" | "offer_discount_percent" | "offer_pricing_mode" | "offer_rubric_texts" | "offer_text_rows" | "offer_exclusions">> & { customers?: CustomerLike | null | undefined };
type SettingsLike = {
  company_name?: string | null; default_technician?: string | null; technician_phone?: string | null;
  vat_rate?: number | null; default_material_markup?: number | null; offer_valid_days?: number | null; offer_exclusions?: unknown;
} | null | undefined;
type MaterialLike = Material & { products?: Product | Product[] | null };

export type SnapshotRow = {
  kind: OfferRow["kind"];
  /** Id of the original position or text row. */
  id: string;
  description: string;
  rubric: string;
  sort_order: number;
  amount: number | null;
  quantity?: number;
  unit?: string;
  /** Hourly rate or the sales price actually offered per unit. */
  unit_price?: number | null;
  product_id?: string | null;
};

export type OfferSnapshot = {
  schema: 1;
  number: string;
  version: number;
  issued_at: string;
  /** Set when an older confirmed offer was deliberately secured afterwards. */
  origin?: "legacy";
  title: string;
  site: string;
  customer: { id: string | null; company_name: string | null; first_name: string | null; last_name: string | null; street: string | null; zip: string | null; city: string | null; email: string | null; phone: string | null } | null;
  company: { name: string; street: string; zip_city: string; phone: string; email: string; website: string; logo_url: string; technician: string; technician_phone: string };
  rows: SnapshotRow[];
  rubrics: Record<string, { title: string; group: string; group_title: string }>;
  rubric_texts: Record<string, string>;
  exclusions: string[];
  discount_percent: number;
  billing_text: string;
  valid_days: number;
  itemized: boolean;
  vat_rate: number;
  totals: QuoteTotals;
  /** The offer's own inputs, used to tell deliberate edits from later master-data changes. */
  inputs: string;
};

export function offerNumber(job: Pick<Job, "id" | "created_at">) {
  return `OF-${new Date(job.created_at).getFullYear()}-${job.id.slice(0, 6).toUpperCase()}`;
}

/** Offer number with the stored version, for PDF and other printed copies. */
export function offerDocumentNumber(doc: Pick<OfferSnapshot, "number" | "version">) {
  return doc.version > 0 ? `${doc.number} · Version ${doc.version}` : doc.number;
}

/** Stable JSON text, because jsonb returns keys in its own order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function rubricTexts(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
}

const num = (v: unknown) => (v == null || v === "" ? null : Number(v));

export function offerInputs(job: JobLike, labour: Labour[], materials: MaterialLike[]) {
  return canonical({
    title: job.title ?? "",
    site: address(job),
    customer: job.customer_id ?? null,
    discount: quoteDiscountPercent(job),
    itemized: job.offer_pricing_mode === "itemized",
    texts: Object.fromEntries(Object.entries(rubricTexts(job.offer_rubric_texts)).filter(([, t]) => t.trim())),
    free: parseOfferTextRows(job.offer_text_rows).sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)),
    exclusions: asStringList(job.offer_exclusions),
    labour: quotedLabour(labour).map((l) => [l.id, l.description ?? "", num(l.hours), num(l.hourly_rate), l.rubric ?? null, l.sort_order ?? 0]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    materials: materials.filter(isOfferMaterial).map((m) => [m.id, m.description ?? "", num(m.quantity), m.unit ?? "", m.product_id ?? linkedProduct(m)?.id ?? null, m.rubric ?? null, m.sort_order ?? 0]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  });
}

export function buildOfferSnapshot(input: {
  job: JobLike;
  labour: Labour[];
  materials: MaterialLike[];
  settings: SettingsLike;
  billingText: string;
  version?: number;
  issuedAt?: string;
}): OfferSnapshot {
  const { job, settings } = input;
  const labour = quotedLabour(input.labour);
  const materials = input.materials.filter(isOfferMaterial);
  const vatRate = Number(settings?.vat_rate ?? 8.1);
  const markup = Number(settings?.default_material_markup ?? 0);
  const discount = quoteDiscountPercent(job);
  const c = job.customers;
  const rows = offerRows(labour, materials, markup, job.offer_text_rows).map((r): SnapshotRow => {
    const base = { kind: r.kind, id: r.id, description: r.description ?? "", rubric: r.rubric, sort_order: r.sort_order ?? 0, amount: r.amount };
    if (r.kind === "arbeit") return { ...base, quantity: Number(r.row.hours), unit: "h", unit_price: classifyHourlyRate(r.row.hourly_rate).rate };
    if (r.kind === "material") {
      const p = linkedProduct(r.row as MaterialLike);
      return { ...base, quantity: Number(r.row.quantity), unit: r.row.unit, unit_price: p ? unitSalesPrice(p, markup) : null, product_id: p?.id ?? r.row.product_id ?? null };
    }
    return base;
  });
  const rubrics: OfferSnapshot["rubrics"] = {};
  for (const r of rows) {
    const rb = rubricByCode(r.rubric);
    if (rb) rubrics[rb.code] = { title: rb.title, group: rb.group, group_title: rb.groupTitle };
  }
  return {
    schema: 1,
    number: offerNumber(job),
    version: input.version ?? 1,
    issued_at: input.issuedAt ?? new Date().toISOString(),
    title: job.title ?? "",
    site: address(job),
    customer: c ? {
      id: c.id ?? job.customer_id ?? null, company_name: c.company_name ?? null, first_name: c.first_name ?? null, last_name: c.last_name ?? null,
      street: c.street ?? null, zip: c.zip ?? null, city: c.city ?? null, email: c.email ?? null, phone: c.phone ?? null,
    } : null,
    company: {
      name: settings?.company_name?.trim() || COMPANY.name, street: COMPANY.street, zip_city: COMPANY.zipCity, phone: COMPANY.phone,
      email: COMPANY.email, website: COMPANY.website, logo_url: COMPANY.logoUrl,
      technician: defaultTechnician(settings), technician_phone: settings?.technician_phone || COMPANY.phone,
    },
    rows,
    rubrics,
    rubric_texts: rubricTexts(job.offer_rubric_texts),
    exclusions: effectiveExclusions(job.offer_exclusions, settings?.offer_exclusions),
    discount_percent: discount,
    billing_text: input.billingText,
    valid_days: Number(settings?.offer_valid_days ?? 30),
    itemized: job.offer_pricing_mode === "itemized",
    vat_rate: vatRate,
    totals: computeQuote(labour, materials, vatRate, markup, discount),
    inputs: offerInputs(job, labour, materials),
  };
}

export function parseOfferSnapshot(value: unknown): OfferSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const s = value as OfferSnapshot;
  return s.schema === 1 && Array.isArray(s.rows) && s.totals && s.company ? s : null;
}

export function sameOfferContent(a: OfferSnapshot, b: OfferSnapshot) {
  const strip = ({ issued_at: _i, version: _v, ...rest }: OfferSnapshot) => canonical(rest);
  return strip(a) === strip(b);
}

export type QuotationLike = { id: string; status: string; total?: number | null; created_at: string; version?: number | null; snapshot?: unknown; sent_at?: string | null; confirmed_at?: string | null };
export type OfferVersion = { id: string; version: number; status: string; sentAt: string | null; confirmedAt: string | null; snapshot: OfferSnapshot };

/** Stored versions, newest first. */
export function offerVersions(quotations: QuotationLike[] | null | undefined): OfferVersion[] {
  return (quotations ?? []).flatMap((q) => {
    const snapshot = q.version != null ? parseOfferSnapshot(q.snapshot) : null;
    return snapshot ? [{ id: q.id, version: Number(q.version), status: q.status, sentAt: q.sent_at ?? null, confirmedAt: q.confirmed_at ?? null, snapshot }] : [];
  }).sort((a, b) => b.version - a.version);
}

export function confirmedOffer(quotations: QuotationLike[] | null | undefined): OfferVersion | null {
  return offerVersions(quotations).find((v) => v.status === "Bestätigt") ?? null;
}

/** A confirmation recorded before offer versions existed. */
export function legacyConfirmation(quotations: QuotationLike[] | null | undefined): QuotationLike | null {
  if (confirmedOffer(quotations)) return null;
  return (quotations ?? []).find((q) => q.status === "Bestätigt" && q.version == null) ?? null;
}

function snapshotLabour(r: SnapshotRow, jobId: string): Labour {
  return { id: r.id, job_id: jobId, description: r.description, hours: r.quantity ?? 0, hourly_rate: r.unit_price ?? null, rubric: r.rubric, sort_order: r.sort_order, source: "manual" } as unknown as Labour;
}

function snapshotMaterial(r: SnapshotRow, jobId: string, actual: number | null = null): MaterialLike {
  const products = r.unit_price == null ? null : ({ id: r.product_id ?? r.id, name: r.description, unit: r.unit, sales_price: r.unit_price, purchase_price: null, markup: null } as unknown as Product);
  return { id: r.id, job_id: jobId, description: r.description, quantity: r.quantity ?? 0, actual_quantity: actual, unit: r.unit ?? "Stk", rubric: r.rubric, sort_order: r.sort_order, source: "manual", product_id: r.product_id ?? null, products } as unknown as MaterialLike;
}

/** Rows for display. Editors keep receiving the live position when one is given. */
export function snapshotRows(s: OfferSnapshot, jobId: string, live?: OfferRow[]): OfferRow[] {
  const byId = new Map((live ?? []).map((r) => [r.id, r]));
  return s.rows.map((r) => {
    const base = { id: r.id, description: r.description, rubric: r.rubric, sort_order: r.sort_order, amount: r.amount };
    const current = byId.get(r.id);
    if (r.kind === "arbeit") return { ...base, kind: "arbeit", row: current?.kind === "arbeit" ? current.row : snapshotLabour(r, jobId) } as OfferRow;
    if (r.kind === "material") return { ...base, kind: "material", row: current?.kind === "material" ? current.row : snapshotMaterial(r, jobId) } as OfferRow;
    return { ...base, kind: r.kind, amount: null, row: { id: r.id, rubric: r.rubric, text: r.description, style: r.kind, sort_order: r.sort_order } } as OfferRow;
  });
}

/** Confirmed offer positions plus the live execution extras. */
export function confirmedPositions<L extends { source?: string | null }, M extends { id: string; source?: string | null; actual_quantity?: number | null }>(
  s: OfferSnapshot, jobId: string, labour: L[], materials: M[],
) {
  const live = new Map(materials.map((m) => [m.id, m]));
  const offerLabour = s.rows.filter((r) => r.kind === "arbeit").map((r) => snapshotLabour(r, jobId));
  const offerMaterials = s.rows.filter((r) => r.kind === "material").map((r) => snapshotMaterial(r, jobId, live.get(r.id)?.actual_quantity ?? null));
  return {
    offerLabour,
    offerMaterials,
    labour: [...offerLabour, ...labour.filter((l) => l.source === "execution")],
    materials: [...offerMaterials, ...materials.filter((m) => m.source === "execution")],
  };
}
