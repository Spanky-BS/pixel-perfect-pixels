import { address, customerName, defaultTechnician, formatDate, type Customer, type Job } from "@/lib/app";
import { companyAddress, companyProfile, type CompanySettings, type DocumentCompany } from "@/lib/company";
import { billedVehicleExtras, isTravelLabour, isVehicleExtra, serviceBill, serviceExtraLabel, type ServiceBill } from "@/lib/service-billing";
import { classifyHourlyRate, isBillablePrice, isBillableQuantity, lineAmount } from "@/lib/money";

export type ServiceReportLabour = { description: string; technician: string; hours: number; rate: number | null; amount: number };
export type ServiceReportMaterial = { name: string; qty: number; unit: string; price: number; amount: number };
export type ServiceReportExtra = { name: string; amount: number };

export type ServiceReportModel = {
  logoUrl: string;
  companyName: string;
  companyAddress: string;
  companyPhone: string;
  companyEmail: string;
  companyWebsite: string;
  company: DocumentCompany;
  rapportNr: string;
  title: string;
  createdAt: string;
  executedAt: string;
  technician: string;
  customerName: string;
  contactPerson: string;
  site: string;
  phone: string;
  email: string;
  problem: string;
  notes: string;
  labour: ServiceReportLabour[];
  material: ServiceReportMaterial[];
  extras: ServiceReportExtra[];
  vatRate: number;
  bill: ServiceBill;
  signatureUrl: string | null;
  technicianSignatureUrl: string | null;
  technicianRole: string;
  technicianPhone: string;
  signerName: string;
  signedAt: string;
  filename: string;
};

export function formatServiceReportNumber(year: number, month: number, seq: number) {
  return `RR-${year}-${String(month).padStart(2, "0")}-${String(seq).padStart(2, "0")}`;
}

export function canGenerateServiceReport(input: {
  labour: Record<string, unknown>[];
  material: Record<string, unknown>[];
  extras: Record<string, unknown>[];
  signaturePath?: string | null;
}) {
  const work = input.labour.filter((r) => !isTravelLabour(r));
  return work.length > 0 || input.material.length > 0 || input.extras.length > 0 || !!input.signaturePath;
}

function dash(v: string | null | undefined) {
  const t = (v ?? "").trim();
  return t || "–";
}

function contactPerson(c?: Pick<Customer, "first_name" | "last_name" | "company_name"> | null) {
  if (!c) return "–";
  const person = [c.first_name, c.last_name].filter(Boolean).join(" ").trim();
  if (c.company_name && person) return person;
  return person || "–";
}

export function buildServiceReport(input: {
  job: Job;
  customer?: (Pick<Customer, "company_name" | "first_name" | "last_name" | "phone" | "email" | "street" | "zip" | "city">) | null;
  settings?: (CompanySettings & {
    vat_rate?: number | null;
    technician_role?: string | null;
  }) | null;
  labour: Record<string, unknown>[];
  material: Record<string, unknown>[];
  extras: Record<string, unknown>[];
  signatureUrl?: string | null;
  technicianSignatureUrl?: string | null;
}): ServiceReportModel {
  const { job, customer, settings } = input;
  const vatRate = Number(settings?.vat_rate ?? 8.1);
  const work = input.labour.filter((r) => !isTravelLabour(r));
  const labour: ServiceReportLabour[] = work.map((r) => {
    const hours = Number(r["hours"] ?? 0);
    const classified = classifyHourlyRate(r["hourly_rate"]);
    const billable = isBillableQuantity(r["hours"] ?? 0) && hours > 0;
    return {
      description: String(r["description"] ?? "").trim() || "–",
      technician: String(r["technician"] || defaultTechnician(settings) || "").trim() || defaultTechnician(settings),
      hours,
      rate: classified.rate,
      amount: !billable || classified.rate == null ? 0 : lineAmount(hours, classified.rate),
    };
  });
  const material: ServiceReportMaterial[] = input.material.map((r) => {
    const qty = Number(r["quantity"] ?? 0);
    const price = Number(r["sales_price"] ?? 0);
    const billable = isBillableQuantity(r["quantity"] ?? 0) && isBillablePrice(r["sales_price"] ?? 0) && qty > 0;
    return {
      name: String(r["description"] || "–"),
      qty,
      unit: String(r["unit"] || "Stk"),
      price,
      amount: billable ? lineAmount(qty, price) : 0,
    };
  });
  const extras: ServiceReportExtra[] = [
    ...billedVehicleExtras(input.extras),
    ...input.extras.filter((r) => !isVehicleExtra(r)),
  ].map((r) => ({
    name: serviceExtraLabel(r),
    amount: isBillableQuantity(r["quantity"] ?? 0) && isBillablePrice(r["price"] ?? 0) ? lineAmount(Number(r["quantity"] ?? 0), Number(r["price"] ?? 0)) : 0,
  }));

  const technician =
    labour.find((r) => r.technician)?.technician || defaultTechnician(settings);
  const executed =
    job.appointment_at ||
    (work.find((r) => r["start_at"])?.["start_at"] as string | undefined) ||
    job.completed_at ||
    job.created_at;
  const rapportNr = job.report_number?.trim() || "–";
  const reportDate = job.report_created_at || job.created_at;
  const site = address(job) || (customer ? address(customer) : "") || "–";
  const problem = [job.problem_description, job.customer_request].filter((s) => s?.trim()).join("\n\n") || "–";
  const notes = job.completion_notes?.trim() || "";

  const person = contactPerson(customer);
  const signer = person !== "–" ? person : customerName(customer);

  const company = companyProfile(settings).document;
  return {
    logoUrl: company.logo_url,
    companyName: company.name,
    companyAddress: companyAddress(company),
    companyPhone: company.phone,
    companyEmail: company.email,
    companyWebsite: company.website,
    company,
    rapportNr,
    title: job.title,
    createdAt: formatDate(reportDate),
    executedAt: formatDate(executed),
    technician,
    customerName: customerName(customer),
    contactPerson: person,
    site,
    phone: dash(customer?.phone),
    email: dash(customer?.email),
    problem,
    notes,
    labour,
    material,
    extras,
    vatRate,
    bill: serviceBill(input.labour, input.material, input.extras, vatRate),
    signatureUrl: input.signatureUrl ?? null,
    technicianSignatureUrl: input.technicianSignatureUrl ?? null,
    technicianRole: settings?.technician_role?.trim() || "Monteur",
    technicianPhone: dash(settings?.technician_phone),
    signerName: signer,
    signedAt: job.completed_at ? formatDate(job.completed_at, true) : formatDate(job.updated_at, true),
    filename: `Regierapport-${rapportNr === "–" ? job.id.slice(0, 8) : rapportNr}`,
  };
}

export const SERVICE_REPORT_CSS = `
@page { size: A4 portrait; margin: 12mm 12mm 16mm 12mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; color: #1a1a1a; }
body { font-family: "IBM Plex Sans", Helvetica, Arial, sans-serif; font-size: 10pt; line-height: 1.35; }
.sr-page { width: 186mm; max-width: 100%; margin: 0 auto; color: #1a1a1a; background: #fff; }
.sr-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding-bottom: 10px; border-bottom: 2px solid #1e4d8c; }
.sr-logo { height: 48px; width: auto; object-fit: contain; }
.sr-co { text-align: right; font-size: 8.5pt; color: #1e4d8c; line-height: 1.4; }
.sr-co strong { display: block; font-size: 9.5pt; }
.sr-title { margin: 12px 0 4px; font-size: 22pt; font-weight: 700; color: #1e4d8c; letter-spacing: -0.02em; }
.sr-sub { margin: 0 0 12px; font-size: 10pt; color: #5a6b80; }
.sr-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 10px; }
.sr-box { border-top: 2px solid #1e4d8c; padding-top: 2px; }
.sr-box h3 { margin: 0; padding: 4px 0; color: #1e4d8c; font-size: 8.5pt; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
.sr-box dl { margin: 0; padding: 4px 0; display: grid; grid-template-columns: 38% 62%; gap: 3px 8px; }
.sr-box dt { color: #5a6b80; font-weight: 600; }
.sr-box dd { margin: 0; font-weight: 500; }
.sr-sec { margin: 14px 0; }
.sr-sec h3 { margin: 0 0 4px; padding: 0 0 4px; border-bottom: 1.5px solid #1e4d8c; color: #1e4d8c; font-size: 8.5pt; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
.sr-sec p { margin: 0; padding: 4px 0 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.sr-table { width: 100%; border-collapse: collapse; }
.of-group { margin: 18px 0 6px; }
.of-group-h { margin: 0 0 8px; padding: 0 0 5px; border-bottom: 1.5px solid #1e4d8c; color: #1e4d8c; font-size: 11pt; font-weight: 700; }
.of-group-h span, .of-rub-h span { display: inline-block; min-width: 46px; }
.of-rub { margin: 0 0 12px; break-inside: avoid; }
.of-rub-h { margin: 0 0 3px; color: #1a2433; font-size: 9.5pt; font-weight: 700; }
.of-text { margin: 0 0 4px 46px; max-width: 70%; white-space: pre-line; line-height: 1.45; color: #2b3645; }
.of-items { margin: 0 0 0 46px; width: calc(100% - 46px); }
.of-items td { padding-top: 2px; padding-bottom: 2px; border-bottom: none; }
.of-free-h { margin: 7px 0 3px 46px; color: #1e4d8c; font-size: 8.5pt; font-weight: 700; }
.of-free-text { margin: 0 0 5px 46px; max-width: 70%; white-space: pre-line; line-height: 1.45; color: #2b3645; }
.of-sum { display: flex; justify-content: space-between; margin-left: 46px; padding: 4px 0 0; border-top: 1px solid #d5dfeb; font-weight: 600; font-variant-numeric: tabular-nums; }
.of-gsum { display: flex; justify-content: space-between; padding: 6px 0; border-top: 1.5px solid #1e4d8c; color: #1e4d8c; font-weight: 700; font-variant-numeric: tabular-nums; }
.sr-table th { color: #1e4d8c; border-bottom: 1px solid #1e4d8c; font-size: 8pt; font-weight: 700; text-align: left; padding: 5px 6px; }
.sr-table th.num, .sr-table td.num { text-align: right; }
.sr-table td { padding: 5px 6px; border-bottom: 1px solid #e3eaf3; vertical-align: top; }
.sr-table tfoot td { font-weight: 700; border-top: 1px solid #9fb3cc; border-bottom: none; }
.sr-tot { margin: 14px 0 0 auto; width: 60%; }
.sr-tot h3 { margin: 0; padding: 0 0 4px; border-bottom: 1.5px solid #1e4d8c; color: #1e4d8c; font-size: 8.5pt; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
.sr-tot table { width: 100%; border-collapse: collapse; }
.sr-tot td { padding: 4px 0; }
.sr-tot .num { text-align: right; font-variant-numeric: tabular-nums; }
.sr-tot .grand { border-top: 2px solid #1e4d8c; color: #1e4d8c; font-weight: 700; font-size: 11pt; }
.sr-sig { margin-top: 14px; display: grid; grid-template-columns: 1fr 1fr; gap: 20px; align-items: end; }
.sr-sig h3 { font-size: 8.5pt; color: #1e4d8c; margin: 0 0 6px; }
.sr-sig p { margin: 0 0 6px; }
.sr-sig {
  break-inside: avoid;
  page-break-inside: avoid;
}
.sr-tot, .sr-box, .sr-header {
  break-inside: avoid;
  page-break-inside: avoid;
}
.sr-sig-box {
  width: 100%;
  max-width: 240px;
  min-height: 88px;
  height: 96px;
  display: flex;
  align-items: flex-end;
  justify-content: flex-start;
  padding: 4px 6px 2px;
  overflow: visible;
}
.sr-sig-box img {
  display: block;
  max-width: 100%;
  max-height: 88px;
  width: auto;
  height: auto;
  object-fit: contain;
  object-position: left bottom;
}
.sr-sig-empty {
  width: 100%;
  max-width: 240px;
  min-height: 88px;
  height: 96px;
  display: flex;
  align-items: flex-end;
  color: #5a6b80;
  font-size: 8pt;
  font-style: italic;
  padding: 0 0 4px;
}
.sr-line { margin-top: 0; border-top: 1px solid #1a1a1a; padding-top: 4px; font-size: 8.5pt; color: #5a6b80; }
.sr-foot { margin-top: 16px; padding-top: 6px; border-top: 1px solid #c5d4e8; font-size: 7.5pt; color: #5a6b80; display: flex; justify-content: space-between; }
.sr-muted { color: #5a6b80; font-style: italic; padding: 8px; }
@media print {
  body { background: #fff; }
  .sr-page { width: auto; }
  thead { display: table-header-group; }
  tr, img, .sr-sig, .sr-tot { break-inside: avoid; page-break-inside: avoid; }
  .sr-foot .sr-page-label { display: none; }
}
`;
