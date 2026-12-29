import { defaultTechnician } from "@/lib/app";

export const COMPANY_LOGO_URL = "/brand/hn-logo.jpg";

/** Only for historical invoices issued before snapshots existed; new documents read the settings. */
export const LEGACY_COMPANY = {
  name: "Haustechnik Nordwestschweiz",
  street: "Bruderholzstrasse 14",
  zipCity: "4153 Reinach BL",
  accountHolder: "Haustechnik-NWS Simonato",
  phone: "079 557 41 53",
  email: "info@haustechnik-nws.ch",
  website: "www.haustechnik-nws.ch",
  logoUrl: COMPANY_LOGO_URL,
} as const;

export type CompanySettings = {
  company_name?: string | null;
  company_street?: string | null;
  company_zip?: string | null;
  company_city?: string | null;
  company_phone?: string | null;
  company_email?: string | null;
  company_website?: string | null;
  account_holder?: string | null;
  iban?: string | null;
  default_technician?: string | null;
  technician_phone?: string | null;
};

/** Sender block stored in offer and invoice snapshots. */
export type DocumentCompany = {
  name: string; street: string; zip_city: string; phone: string; email: string; website: string;
  logo_url: string; technician: string; technician_phone: string;
};

const text = (v: string | null | undefined) => (v ?? "").trim();

export function companyProfile(settings: CompanySettings | null | undefined) {
  const name = text(settings?.company_name);
  const zip = text(settings?.company_zip);
  const city = text(settings?.company_city);
  const document: DocumentCompany = {
    name,
    street: text(settings?.company_street),
    zip_city: [zip, city].filter(Boolean).join(" "),
    phone: text(settings?.company_phone),
    email: text(settings?.company_email),
    website: text(settings?.company_website),
    logo_url: COMPANY_LOGO_URL,
    technician: defaultTechnician(settings),
    technician_phone: text(settings?.technician_phone),
  };
  return {
    document,
    zip,
    city,
    /** The account holder may deliberately differ from the company name. */
    accountHolder: text(settings?.account_holder) || name,
    iban: text(settings?.iban),
  };
}

export function companyAddress(c: Pick<DocumentCompany, "street" | "zip_city">) {
  return [c.street, c.zip_city].filter(Boolean).join(", ");
}

/** Arguments for the e-mail signature, taken from the document's own sender block. */
export function signatureOf(c: Partial<DocumentCompany>) {
  return {
    technician: c.technician ?? "",
    company: c.name ?? "",
    phone: c.technician_phone || c.phone || "",
    email: c.email || "",
    website: c.website || "",
  };
}
