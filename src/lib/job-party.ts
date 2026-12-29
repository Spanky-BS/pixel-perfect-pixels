import { address, customerName, isOfferLocked, type Customer } from "@/lib/app";

export type SiteAddress = { street: string; zip: string; city: string };

export type PartyCustomer = Pick<Customer, "id" | "company_name" | "first_name" | "last_name" | "street" | "zip" | "city" | "phone" | "email">;

const blank = (value: string | null | undefined) => (value ?? "").trim();

export function siteFromParts(site: { street?: string | null; zip?: string | null; city?: string | null }): SiteAddress {
  return { street: blank(site.street), zip: blank(site.zip), city: blank(site.city) };
}

export function siteFromCustomer(customer: Partial<Pick<PartyCustomer, "street" | "zip" | "city">> | null | undefined): SiteAddress {
  return siteFromParts(customer ?? {});
}

export function siteIsEmpty(site: SiteAddress) {
  return !site.street && !site.zip && !site.city;
}

export function sameSite(a: SiteAddress, b: SiteAddress) {
  return a.street === b.street && a.zip === b.zip && a.city === b.city;
}

/** Leerer oder mit der bisherigen Kundenadresse übereinstimmender Einsatzort gilt als automatisch übernommen. */
export function siteIsAutomatic(site: SiteAddress, previousCustomer: Pick<PartyCustomer, "street" | "zip" | "city"> | null | undefined) {
  if (siteIsEmpty(site)) return true;
  if (!previousCustomer) return false;
  return sameSite(site, siteFromCustomer(previousCustomer));
}

export function customerMatches(customer: PartyCustomer, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [customer.company_name, customer.first_name, customer.last_name, customerName(customer), customer.street, customer.zip, customer.city, customer.phone, customer.email]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(q);
}

export function visibleCustomers(customers: PartyCustomer[], query: string, selectedId?: string | null) {
  const matched = customers.filter((customer) => customerMatches(customer, query));
  if (selectedId && !matched.some((customer) => customer.id === selectedId)) {
    const selected = customers.find((customer) => customer.id === selectedId);
    if (selected) return [selected, ...matched];
  }
  return matched;
}

/**
 * Kundenwechsel: automatischen Einsatzort nachziehen.
 * Manuell abweichender Einsatzort bleibt, bis die Ersetzung bestätigt wird.
 */
export function nextSiteOnCustomerChange(input: {
  site: SiteAddress;
  previousCustomer: Pick<PartyCustomer, "street" | "zip" | "city"> | null | undefined;
  nextCustomer: Pick<PartyCustomer, "street" | "zip" | "city"> | null | undefined;
  replaceManual?: boolean;
}): { site: SiteAddress; needsConfirm: boolean } {
  const next = siteFromCustomer(input.nextCustomer);
  if (!input.nextCustomer) return { site: input.site, needsConfirm: false };
  if (input.replaceManual || siteIsAutomatic(input.site, input.previousCustomer)) return { site: next, needsConfirm: false };
  if (sameSite(input.site, next)) return { site: input.site, needsConfirm: false };
  return { site: input.site, needsConfirm: true };
}

/** Beim Speichern eines neuen Auftrags den leeren Einsatzort aus der Kundenadresse füllen. */
export function siteForSave(site: SiteAddress, customer: Partial<Pick<PartyCustomer, "street" | "zip" | "city">> | null | undefined): SiteAddress {
  if (!siteIsEmpty(site) || !customer) return site;
  return siteFromCustomer(customer);
}

/** Gespeicherte Rechnungsadresse, sonst die aktuelle Kundenadresse. */
type RecipientCustomer = Partial<Pick<Customer, "company_name" | "first_name" | "last_name" | "street" | "zip" | "city">> | null | undefined;

export function invoiceRecipientAddress(stored: string | null | undefined, customer: RecipientCustomer) {
  const snapshot = stored?.trim() ?? "";
  if (snapshot) return snapshot;
  return customerAddressText(customer);
}

const addressLines = (value: string) => value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/**
 * Structured recipient of an invoice. Follows the stored billing address; a deviating
 * address is used only when it can be read unambiguously. Never falls back to the site.
 */
export function invoiceRecipientParts(stored: string | null | undefined, customer: RecipientCustomer) {
  const lines = addressLines(invoiceRecipientAddress(stored, customer));
  if (!lines.length) return null;
  if (customer && lines.join("\n") === addressLines(customerAddressText(customer)).join("\n")) {
    return { name: customerName(customer as Customer), street: blank(customer.street), zip: blank(customer.zip), city: blank(customer.city) };
  }
  if (lines.length < 2) return null;
  const last = lines.at(-1)!.match(/^(?:(?:CH|FL|LI)-)?(\d{4})\s+(.+)$/i);
  if (!last) return null;
  const name = lines[0]!;
  const before = lines.length > 2 ? lines.at(-2)! : "";
  const street = /^(z\.?\s?h|zhd|zu handen|c\/o|herr|frau)\b/i.test(before) ? "" : before;
  return { name, street, zip: last[1]!, city: last[2]!.trim() };
}

export function customerMasterBlockReason(jobs: {
  jobType: string;
  status: string;
  reportNumber?: string | null;
  invoices?: { status?: string | null }[] | null | undefined;
  quotations?: { status?: string | null }[] | null | undefined;
}[]) {
  if (jobs.some((job) => partyChangeBlockReason(job))) {
    return "Name, Adresse, Telefon und E-Mail bleiben gesperrt, weil zu diesem Kunden bereits ein Beleg ausgestellt ist.";
  }
  return null;
}

export function customerAddressText(customer: RecipientCustomer) {
  if (!customer) return "";
  const person = [customer.first_name, customer.last_name].filter(Boolean).join(" ");
  return [customer.company_name, person, customer.street, [customer.zip, customer.city].filter(Boolean).join(" ")].filter(Boolean).join("\n");
}

export function partyChangeBlockReason(input: {
  jobType: string;
  status: string;
  reportNumber?: string | null;
  invoices?: { status?: string | null }[] | null | undefined;
  quotations?: { status?: string | null }[] | null | undefined;
}): string | null {
  if ((input.invoices ?? []).some((invoice) => invoice.status !== "storniert")) {
    return "Kunde und Einsatzort bleiben gesperrt, weil bereits eine Rechnung ausgestellt ist.";
  }
  if ((input.quotations ?? []).some((quotation) => quotation.status === "Versendet" || quotation.status === "Bestätigt")) {
    return "Kunde und Einsatzort bleiben gesperrt, weil die Offerte bereits versendet oder bestätigt ist.";
  }
  if (input.jobType !== "service" && isOfferLocked(input.status)) {
    return "Kunde und Einsatzort bleiben gesperrt, weil die Offerte bereits bestätigt ist.";
  }
  if (input.reportNumber?.trim()) {
    return "Kunde und Einsatzort bleiben gesperrt, weil der Rapport bereits bestätigt ist.";
  }
  return null;
}

export function siteLabel(site: { street?: string | null; zip?: string | null; city?: string | null }) {
  return address(site);
}
