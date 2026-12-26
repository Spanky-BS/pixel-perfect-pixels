import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { customerName, type Customer } from "@/lib/app";
import { visibleCustomers, type PartyCustomer } from "@/lib/job-party";

export type CustomerDraft = Pick<Customer, "company_name" | "first_name" | "last_name" | "street" | "zip" | "city" | "phone" | "email" | "notes">;

export const emptyCustomer: CustomerDraft = {
  company_name: "", first_name: "", last_name: "", street: "", zip: "", city: "", phone: "", email: "", notes: "",
};

export function useCustomerDraft(initial?: Partial<CustomerDraft>) {
  return useState<CustomerDraft>({ ...emptyCustomer, ...initial });
}

export function CustomerFields({ value, onChange, lockIdentity = false }: { value: CustomerDraft; onChange: (v: CustomerDraft) => void; lockIdentity?: boolean }) {
  const f = (k: keyof CustomerDraft, locked = false) => ({
    value: value[k] ?? "",
    disabled: locked,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...value, [k]: e.target.value }),
  });
  return (
    <div className="space-y-3">
      <Field label="Firma / Kundenname"><Input className="h-12 text-base" {...f("company_name", lockIdentity)} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Vorname"><Input className="h-12 text-base" {...f("first_name", lockIdentity)} /></Field>
        <Field label="Nachname"><Input className="h-12 text-base" {...f("last_name", lockIdentity)} /></Field>
      </div>
      <Field label="Strasse"><Input className="h-12 text-base" autoComplete="street-address" {...f("street", lockIdentity)} /></Field>
      <div className="grid grid-cols-[6rem_1fr] gap-3">
        <Field label="PLZ"><Input className="h-12 text-base" inputMode="numeric" {...f("zip", lockIdentity)} /></Field>
        <Field label="Ort"><Input className="h-12 text-base" {...f("city", lockIdentity)} /></Field>
      </div>
      <Field label="Telefon"><Input className="h-12 text-base" type="tel" {...f("phone", lockIdentity)} /></Field>
      <Field label="E-Mail"><Input className="h-12 text-base" type="email" {...f("email", lockIdentity)} /></Field>
      <Field label="Notizen"><Textarea className="min-h-24 text-base" {...f("notes")} /></Field>
    </div>
  );
}

export function CustomerPicker({
  customers,
  value,
  onChange,
  emptyLabel = "Kunde wählen…",
  disabled = false,
}: {
  customers: PartyCustomer[];
  value: string;
  onChange: (id: string) => void;
  emptyLabel?: string;
  disabled?: boolean;
}) {
  const [q, setQ] = useState("");
  const list = visibleCustomers(customers, q, value);
  return (
    <div className="space-y-2">
      <Input className="h-12 text-base" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Kunde suchen" disabled={disabled} />
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="h-12 w-full rounded-md border border-input bg-card px-3 text-base"
      >
        <option value="">{emptyLabel}</option>
        {list.map((c) => (
          <option key={c.id} value={c.id}>{customerName(c)}{c.city ? ` – ${c.city}` : ""}</option>
        ))}
      </select>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="field-label">{label}</label>
      {children}
    </div>
  );
}
