import { z } from "zod";
import { AI_MESSAGES, AiError } from "@/lib/ai/provider";

const blank = (v: unknown) => (v == null || (typeof v === "string" && !v.trim()) ? undefined : v);

const text = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : blank(v)),
  z.string().trim().optional(),
);
const required = z.string().trim().min(1);
const amount = z.preprocess((v) => {
  const value = blank(v);
  if (typeof value === "string" && /^-?\d+(?:[.,]\d+)?$/.test(value.trim())) return Number(value.trim().replace(",", "."));
  return value;
}, z.number().finite().nonnegative().optional());
const signed = z.preprocess((v) => {
  const value = blank(v);
  if (typeof value === "string" && /^-?\d+(?:[.,]\d+)?$/.test(value.trim())) return Number(value.trim().replace(",", "."));
  return value;
}, z.number().finite().optional());
const flag = z.preprocess((v) => v ?? undefined, z.boolean().optional());
const list = <T extends z.ZodTypeAny>(item: T) => z.preprocess((v) => v ?? [], z.array(item));
const texts = z.preprocess((v) => v ?? [], z.array(z.string().trim()).transform((rows) => rows.filter(Boolean)));
const confidence = z.preprocess(
  (v) => (v === "niedrig" || v === "mittel" || v === "hoch" ? v : "mittel"),
  z.enum(["niedrig", "mittel", "hoch"]),
);

const material = z.object({
  beschreibung: required,
  menge: amount,
  einheit: text,
  kategorie: text,
  marke: text,
  dimension: text,
  ausfuehrung: text,
  notiz: text,
});
const labour = z.object({ beschreibung: required, stunden: amount, notiz: text });

export const analysisSchema = z.object({
  material: list(material.extend({ raum: text, sicherheit: confidence })),
  arbeit: list(labour.extend({ raum: text, sicherheit: confidence })),
  offene_punkte: texts,
});

export const imageNotesSchema = z.object({
  bilder: z.array(z.object({ nummer: z.number().int().positive(), beschreibung: required })),
});

export const serviceSchema = z.object({
  arbeit: list(z.object({ beschreibung: required, stunden: amount })),
  material: list(z.object({ beschreibung: required, menge: amount, einheit: text })),
  fahrzeugpauschale: z.preprocess((v) => v ?? undefined, z.object({ anwenden: flag, betrag: amount }).optional()),
  zusatzkosten: list(z.object({ art: text, beschreibung: text, betrag: amount })),
  befund: text,
  empfehlungen: texts,
  abschlussnotiz: text,
});

export const executionSchema = z.object({
  arbeit: list(z.object({ position: required, stunden: amount, notiz: text, zusatz: flag })),
  material: list(z.object({ beschreibung: required, menge: amount, einheit: text })),
});

export const revisionSchema = z.object({
  unklar: z.boolean(),
  arbeit: list(labour),
  material: list(material),
});

export const invoiceSchema = z.object({
  lieferant: text,
  rechnungsnummer: text,
  rechnungsdatum: text,
  waehrung: text,
  netto: signed,
  mwst: signed,
  brutto: signed,
  sicherheit: confidence,
  positionen: z.array(z.object({
    lieferanten_art_nr: text,
    hersteller: text,
    hersteller_art_nr: text,
    beschreibung: required,
    menge: signed,
    einheit: text,
    einzelpreis: signed,
    rabatt: signed,
    netto: signed,
    sicherheit: confidence,
  })),
});

/** Parses and checks a tool answer. Anything unexpected is rejected before data is touched. */
export function parseAiAnswer<S extends z.AnyZodObject>(schema: S, raw: string | null | undefined): z.output<S> {
  const invalid = () => new AiError("invalid", AI_MESSAGES.invalid);
  if (!raw) throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const keys = Object.keys(schema.shape);
  if (!keys.some((key) => key in value)) throw invalid();
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalid();
  return parsed.data;
}
