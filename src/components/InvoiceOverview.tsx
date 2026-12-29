import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { ClarificationNote, InvoiceStatusBadge, PaymentError, useInvoicePayment } from "@/components/InvoicePayment";
import { formatCHF, formatDate } from "@/lib/app";
import { formatISODate } from "@/lib/customer-invoice";
import {
  INVOICE_STATUS_LABEL, INVOICE_TYPE_LABEL, canMarkPaid, filterInvoiceRows, invoiceOverviewRows, openInvoiceTotals,
  type InvoiceStatus, type InvoiceType, type OverviewRow,
} from "@/lib/invoice-overview";
import { invoiceOverviewQuery, jobsQuery } from "@/lib/queries";

const STATUSES = Object.keys(INVOICE_STATUS_LABEL) as InvoiceStatus[];
const TYPES = Object.keys(INVOICE_TYPE_LABEL) as InvoiceType[];
const COLUMNS = "xl:grid xl:grid-cols-[minmax(0,1.6fr)_8.5rem_5.5rem_7rem_8.5rem_6.5rem_1rem] xl:items-center xl:gap-3";

export function useInvoiceOverview() {
  const invoices = useQuery(invoiceOverviewQuery());
  const jobs = useQuery(jobsQuery());
  const rows = useMemo(
    () => (invoices.data && jobs.data ? invoiceOverviewRows(invoices.data, jobs.data) : null),
    [invoices.data, jobs.data],
  );
  return {
    rows,
    totals: openInvoiceTotals(rows ?? []),
    failed: invoices.isError || jobs.isError,
    retry: () => void Promise.all([invoices.refetch(), jobs.refetch()]),
  };
}

export function InvoiceOverview() {
  const { rows, totals, failed, retry } = useInvoiceOverview();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<InvoiceStatus | "alle">("alle");
  const [type, setType] = useState<InvoiceType | "alle">("alle");

  const all = rows ?? [];
  const scoped = filterInvoiceRows(all, { query, type });
  const shown = filterInvoiceRows(scoped, { status });
  const clarifications = all.filter((r) => r.clarification);
  const filtered = !!query.trim() || status !== "alle" || type !== "alle";

  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-semibold tracking-tight">Rechnungen</h1>

      {failed && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">
          <span>Rechnungen konnten nicht geladen werden.</span>
          <button type="button" onClick={retry} className="shrink-0 font-semibold text-primary">Erneut laden</button>
        </div>
      )}
      {!rows && !failed && <p className="text-sm text-muted-foreground">Laden…</p>}

      {rows && (
        <>
          <section aria-label="Offene Forderungen" className="grid grid-cols-2 overflow-hidden rounded-xl text-primary-foreground" style={{ background: "var(--gradient-primary)", boxShadow: "var(--shadow-primary)" }}>
            <div className="min-w-0 px-4 py-3">
              <div className="text-[11px] font-semibold uppercase tracking-[0.08em] opacity-75">Offen gesamt</div>
              <div data-testid="open-total" className="mt-0.5 truncate text-lg font-semibold tabular sm:text-2xl">{formatCHF(totals.open)}</div>
              <div className="text-xs opacity-75">{countLabel(totals.openCount)}</div>
            </div>
            <button type="button" onClick={() => setStatus(status === "ueberfaellig" ? "alle" : "ueberfaellig")}
              className="min-w-0 border-l border-primary-foreground/15 px-4 py-3 text-left active:bg-primary-foreground/10">
              <div className="text-[11px] font-semibold uppercase tracking-[0.08em] opacity-75">Davon überfällig</div>
              <div data-testid="overdue-total" className="mt-0.5 truncate text-lg font-semibold tabular sm:text-2xl">{formatCHF(totals.overdue)}</div>
              <div className="text-xs opacity-75">{countLabel(totals.overdueCount)}</div>
            </button>
          </section>

          {clarifications.length > 0 && (
            <section aria-label="Klärfälle" className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-2.5 text-sm">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
                {clarifications.length === 1 ? "1 Klärfall" : `${clarifications.length} Klärfälle`}
                <span className="font-normal text-muted-foreground">· wird nicht automatisch verrechnet</span>
              </div>
              <ul className="mt-1 space-y-0.5">
                {clarifications.map((r) => (
                  <li key={r.invoice.id}>
                    <Link to="/baustellen/$id" params={{ id: r.invoice.job_id }} search={{ ansicht: "rechnung" }} className="block py-0.5 hover:underline">
                      <span className="font-medium tabular">{r.invoice.number}</span> · {r.customer}: {r.clarification!.text}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Rechnungen suchen" placeholder="Rechnung suchen"
                className="h-11 rounded-xl border-border bg-card pl-9 pr-9 text-base shadow-none" />
              {query && (
                <button type="button" onClick={() => setQuery("")} aria-label="Suche leeren" className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground">
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <select value={type} onChange={(e) => setType(e.target.value as InvoiceType | "alle")} aria-label="Rechnungsart"
              className="h-11 w-[6.75rem] shrink-0 rounded-xl border border-border bg-card px-2 text-base sm:w-36">
              <option value="alle">Alle Arten</option>
              {TYPES.map((t) => <option key={t} value={t}>{INVOICE_TYPE_LABEL[t]}</option>)}
            </select>
          </div>

          <div role="group" aria-label="Status" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] lg:mx-0 lg:flex-wrap lg:px-0">
            <Chip label="Alle" count={scoped.length} active={status === "alle"} onClick={() => setStatus("alle")} />
            {STATUSES.map((s) => (
              <Chip key={s} label={INVOICE_STATUS_LABEL[s]} count={scoped.filter((r) => r.status === s).length} active={status === s} onClick={() => setStatus(status === s ? "alle" : s)} />
            ))}
          </div>

          {shown.length ? (
            <div className="list-group">
              <div className={`hidden bg-muted/50 py-2 pl-[3.25rem] pr-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground ${COLUMNS}`}>
                <span>Kunde / Auftrag</span><span>Nummer</span><span>Art</span><span>Fällig</span><span className="text-right">Betrag</span><span>Status</span><span />
              </div>
              <ul className="divide-y divide-border">
                {shown.map((r) => <OverviewItem key={r.invoice.id} row={r} />)}
              </ul>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
              {filtered ? (
                <>Keine passenden Rechnungen. <button type="button" className="font-semibold text-primary" onClick={() => { setQuery(""); setStatus("alle"); setType("alle"); }}>Filter zurücksetzen</button></>
              ) : "Noch keine Rechnungen erstellt."}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function countLabel(n: number) {
  return n === 1 ? "1 Rechnung" : `${n} Rechnungen`;
}

function Chip({ label, count, active, onClick }: { label: string; count: number; active: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={`flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors ${active ? "border-foreground bg-foreground text-background" : "border-border bg-card text-foreground active:bg-muted"}`}>
      {label}
      <span className={`tabular text-xs ${active ? "opacity-70" : "text-muted-foreground"}`}>{count}</span>
    </button>
  );
}

function OverviewItem({ row }: { row: OverviewRow }) {
  const inv = row.invoice;
  const payment = useInvoicePayment(inv);
  const paid = row.status === "bezahlt";
  const cancelled = row.status === "storniert";
  const deducted = Number(inv.akonto_deducted) > 0;
  const notes = [
    paid && inv.paid_at ? `Bezahlt am ${formatDate(inv.paid_at)}` : null,
    row.creditNumber ? `Stornobeleg ${row.creditNumber}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <li data-invoice={inv.number}>
      <div className="flex items-stretch">
        <div className="flex w-[3.25rem] shrink-0 items-center justify-center">
          {canMarkPaid(inv) ? (
            <label className="flex h-11 w-11 cursor-pointer items-center justify-center">
              <input type="checkbox" checked={paid} disabled={payment.saving} onChange={() => void payment.toggle()}
                aria-label={`${inv.number} bezahlt`}
                className="h-5 w-5 cursor-pointer accent-[var(--success)] disabled:cursor-wait disabled:opacity-50" />
            </label>
          ) : <span className="h-5 w-5" aria-hidden />}
        </div>

        <Link to="/baustellen/$id" params={{ id: inv.job_id }} search={{ ansicht: "rechnung" }}
          aria-label={`Auftrag ${row.jobTitle} öffnen, ${row.customer}, ${inv.number}`}
          className={`grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 pr-3 transition-colors hover:bg-muted/40 active:bg-muted/60 ${COLUMNS}`}>
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold leading-tight">{row.customer}</span>
            <span className="block truncate text-sm text-muted-foreground">{row.jobTitle}</span>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular max-xl:order-3 xl:contents xl:text-sm">
            <span className="xl:text-foreground">{inv.number}</span>
            <span>{INVOICE_TYPE_LABEL[row.type]}</span>
            <span className={row.status === "ueberfaellig" ? "font-medium text-destructive" : ""}>
              <span className="xl:hidden">fällig </span>{formatISODate(inv.due_date)}
            </span>
          </span>
          <span className={`text-right text-[15px] font-semibold tabular ${cancelled ? "text-muted-foreground line-through" : ""}`}>
            {formatCHF(row.amount)}
            {deducted && <span className="hidden text-[11px] font-normal text-muted-foreground xl:block">nach Akonto</span>}
          </span>
          <span className="text-right max-xl:order-4 xl:text-left"><InvoiceStatusBadge status={row.status} /></span>
          <ChevronRight className="hidden h-4 w-4 text-muted-foreground/50 xl:block" aria-hidden />
        </Link>
      </div>
      {(notes || deducted || row.clarification || payment.error) && (
        <div className={`-mt-1.5 pb-2.5 pl-[3.25rem] pr-3 ${!notes && !row.clarification && !payment.error ? "xl:hidden" : ""}`}>
          {(notes || deducted) && (
            <p className="text-xs text-muted-foreground tabular">
              {notes}
              {deducted && <span className="xl:hidden">{notes ? " · " : ""}nach Akontoabzug {formatCHF(Number(inv.akonto_deducted))}</span>}
            </p>
          )}
          {row.clarification && <ClarificationNote clarification={row.clarification} />}
          <PaymentError error={payment.error} />
        </div>
      )}
    </li>
  );
}
