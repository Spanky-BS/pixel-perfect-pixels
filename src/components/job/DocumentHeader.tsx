import { Fragment } from "react";
import { companyAddress, type DocumentCompany } from "@/lib/company";

/** Sender header shared by Offerte, Rechnung and Regierapport. */
export function DocumentHeader({ company }: { company: Partial<DocumentCompany> }) {
  const lines = [companyAddress({ street: company.street ?? "", zip_city: company.zip_city ?? "" }), company.phone, company.email, company.website].filter(Boolean);
  return (
    <header className="sr-header">
      <img className="sr-logo" src={company.logo_url} alt={company.name} />
      <div className="sr-co">
        <strong>{company.name}</strong>
        {lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}{line}</Fragment>)}
      </div>
    </header>
  );
}
