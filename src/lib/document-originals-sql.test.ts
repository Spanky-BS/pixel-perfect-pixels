import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const adminUrl = process.env["INVOICE_SQL_URL"] ?? "postgres://invoice_tester:test@127.0.0.1:5432/postgres";
const dbName = "document_originals_sql";
const uid = randomUUID();
const file = (name: string) => readFileSync(path.resolve(name), "utf8");

let admin: ReturnType<typeof postgres>;
let sql: ReturnType<typeof postgres>;

async function asUser<T>(fn: (tx: postgres.TransactionSql) => Promise<T>) {
  return sql.begin(async (tx) => {
    await tx`SELECT set_config('request.jwt.claim.sub', ${uid}, true)`;
    await tx`SET LOCAL ROLE authenticated`;
    return fn(tx);
  });
}

beforeAll(async () => {
  admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.unsafe(`CREATE DATABASE ${dbName}`);
  sql = postgres(adminUrl.replace(/\/postgres$/, `/${dbName}`), { max: 2 });
  await sql.unsafe(file("src/test/invoice-sql-setup.sql"));
  await sql.unsafe(`
    ALTER TABLE public.jobs ADD COLUMN job_type text NOT NULL DEFAULT 'project', ADD COLUMN status text NOT NULL DEFAULT 'Neu',
      ADD COLUMN completed_at timestamptz, ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN lifecycle_status text NOT NULL DEFAULT 'active', ADD COLUMN cancelled_at timestamptz,
      ADD COLUMN report_number text, ADD COLUMN report_created_at timestamptz, ADD COLUMN signature_path text;
    GRANT UPDATE ON public.jobs TO authenticated;
    ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own jobs" ON public.jobs FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE TABLE public.quotations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid REFERENCES public.jobs(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'Entwurf',
      total numeric, created_at timestamptz NOT NULL DEFAULT now(), version integer, snapshot jsonb, sent_at timestamptz, confirmed_at timestamptz
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.quotations TO authenticated;
    ALTER TABLE public.quotations ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own quotations" ON public.quotations FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE TABLE public.job_photos (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE, storage_path text NOT NULL
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_photos TO authenticated;
    ALTER TABLE public.job_photos ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own photos" ON public.job_photos FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE TABLE public.voice_notes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE, transcript text
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.voice_notes TO authenticated;
    ALTER TABLE public.voice_notes ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own notes" ON public.voice_notes FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE TABLE public.job_documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE, storage_path text NOT NULL
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_documents TO authenticated;
    ALTER TABLE public.job_documents ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own documents" ON public.job_documents FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE TABLE public.supplier_invoices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid REFERENCES public.jobs(id) ON DELETE SET NULL, supplier_name text
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.supplier_invoices TO authenticated;
    ALTER TABLE public.supplier_invoices ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own supplier invoices" ON public.supplier_invoices FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
  `);
  await sql.unsafe(file("drizzle/migrations/0009_service_report_number.sql"));
  await sql.unsafe(file("drizzle/migrations/0022_service_report_number_three_digits.sql"));
  await sql.unsafe(file("drizzle/migrations/0026_offer_versions.sql"));
  await sql.unsafe(file("drizzle/migrations/0036_send_status_and_close.sql"));
  await sql.unsafe(file("drizzle/migrations/0038_document_originals.sql"));
}, 30000);

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin?.end({ timeout: 5 });
});

describe("Dokumentenoriginale in der Datenbank", () => {
  it("legt neue Offertversionen mit Ausgabebeginn an und speichert das Original nur einmal", async () => {
    const job = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status) VALUES (${job}::uuid, ${uid}::uuid, 'project', 'Offerte')`;
    const snapshot = { rows: [{ id: "1" }], totals: { total: 100 }, inputs: "a" };
    const [issued] = await asUser((tx) => tx`SELECT * FROM release_offer(${job}::uuid, 'send', 0, ${tx.json(snapshot as never)})`) as Array<Record<string, unknown>>;
    expect(issued!["pdf_issued_at"]).not.toBeNull();
    expect(issued!["pdf_path"]).toBeNull();
    const pdf = `${uid}/${job}/${issued!["id"]}/a.pdf`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('offer-pdfs', ${pdf})`);
    const [saved] = await asUser((tx) => tx`SELECT * FROM complete_offer_pdf(${String(issued!["id"])}::uuid, ${pdf})`) as Array<Record<string, unknown>>;
    expect(saved!["pdf_path"]).toBe(pdf);
    const again = `${uid}/${job}/${issued!["id"]}/b.pdf`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('offer-pdfs', ${again})`);
    const [kept] = await asUser((tx) => tx`SELECT * FROM complete_offer_pdf(${String(issued!["id"])}::uuid, ${again})`) as Array<Record<string, unknown>>;
    expect(kept!["pdf_path"]).toBe(pdf);
    await expect(asUser((tx) => tx`DELETE FROM jobs WHERE id = ${job}::uuid`)).rejects.toThrow(/Originaldokumente/);
    await expect(asUser((tx) => tx`UPDATE quotations SET pdf_path = ${again} WHERE id = ${String(issued!["id"])}::uuid`)).rejects.toThrow(/Original-PDF/);
  });

  it("speichert für historische Offertstände kein nachträgliches Original", async () => {
    const job = randomUUID();
    const quotation = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status) VALUES (${job}::uuid, ${uid}::uuid, 'project', 'Ausführung')`;
    await sql`INSERT INTO quotations (id, user_id, job_id, status, total, version, snapshot) VALUES (${quotation}::uuid, ${uid}::uuid, ${job}::uuid, 'Bestätigt', 100, 1, ${sql.json({ rows: [], totals: { total: 100 } })})`;
    const pdf = `${uid}/${job}/${quotation}/old.pdf`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('offer-pdfs', ${pdf})`);
    await expect(asUser((tx) => tx`SELECT complete_offer_pdf(${quotation}::uuid, ${pdf})`)).rejects.toThrow(/nachträglich/);
    const [row] = await sql`SELECT pdf_path, pdf_issued_at FROM quotations WHERE id = ${quotation}::uuid`;
    expect(row).toMatchObject({ pdf_path: null, pdf_issued_at: null });
  });

  it("sichert neue Rapporte und lässt historische Nummern ohne Original", async () => {
    const fresh = randomUUID();
    const historic = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status) VALUES (${fresh}::uuid, ${uid}::uuid, 'service', 'Erledigt')`;
    await sql`INSERT INTO jobs (id, user_id, job_type, status, report_number, report_created_at) VALUES (${historic}::uuid, ${uid}::uuid, 'service', 'Erledigt', 'RR-2026-01-01', now())`;
    const [nr] = await asUser((tx) => tx`SELECT assign_service_report_number(${fresh}::uuid) AS n`);
    expect(String(nr!["n"])).toMatch(/^RR-/);
    const [issued] = await sql`SELECT report_issued_at, report_pdf_path FROM jobs WHERE id = ${fresh}::uuid`;
    expect(issued!["report_issued_at"]).not.toBeNull();
    const pdf = `${uid}/${fresh}/one.pdf`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('report-pdfs', ${pdf})`);
    const [saved] = await asUser((tx) => tx`SELECT * FROM issue_service_report_original(${fresh}::uuid, ${pdf}, 'hash-a')`) as Array<Record<string, unknown>>;
    expect(saved!["report_pdf_path"]).toBe(pdf);
    const nextPdf = `${uid}/${fresh}/two.pdf`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('report-pdfs', ${nextPdf})`);
    const [replaced] = await asUser((tx) => tx`SELECT * FROM issue_service_report_original(${fresh}::uuid, ${nextPdf}, 'hash-b')`) as Array<Record<string, unknown>>;
    expect(replaced!["report_pdf_path"]).toBe(nextPdf);
    expect(replaced!["report_pdf_history"]).toEqual([pdf]);
    await expect(asUser((tx) => tx`DELETE FROM jobs WHERE id = ${fresh}::uuid`)).rejects.toThrow(/Originaldokumente/);
    const historicPdf = `${uid}/${historic}/old.pdf`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('report-pdfs', ${historicPdf})`);
    await expect(asUser((tx) => tx`SELECT issue_service_report_original(${historic}::uuid, ${historicPdf}, 'hash-b')`)).rejects.toThrow(/Historische/);
  });

  it("hält abgeschlossene Aufträge und ihre Unterlagen, Lieferantenbelege bleiben zuordenbar", async () => {
    const job = randomUUID();
    const photo = randomUUID();
    const invoice = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status, lifecycle_status) VALUES (${job}::uuid, ${uid}::uuid, 'project', 'Abgeschlossen', 'completed')`;
    await sql`INSERT INTO job_photos (id, user_id, job_id, storage_path) VALUES (${photo}::uuid, ${uid}::uuid, ${job}::uuid, 'p.jpg')`;
    await sql`INSERT INTO supplier_invoices (id, user_id, job_id, supplier_name) VALUES (${invoice}::uuid, ${uid}::uuid, NULL, 'Sanitas')`;
    await expect(asUser((tx) => tx`DELETE FROM jobs WHERE id = ${job}::uuid`)).rejects.toThrow(/Abgeschlossene/);
    await expect(asUser((tx) => tx`DELETE FROM job_photos WHERE id = ${photo}::uuid`)).rejects.toThrow(/Unterlagen/);
    const photos = await asUser((tx) => tx`SELECT id FROM job_photos WHERE job_id = ${job}::uuid`);
    expect(photos).toHaveLength(1);
    await asUser((tx) => tx`UPDATE supplier_invoices SET job_id = ${job}::uuid WHERE id = ${invoice}::uuid`);
    const [linked] = await sql`SELECT job_id FROM supplier_invoices WHERE id = ${invoice}::uuid`;
    expect(linked!["job_id"]).toBe(job);
  });

  it("behandelt erledigte Serviceaufträge weiter als aktiv", async () => {
    const job = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status, lifecycle_status) VALUES (${job}::uuid, ${uid}::uuid, 'service', 'Erledigt', 'completed')`;
    const [row] = await asUser((tx) => tx`SELECT job_is_closed(j) AS closed FROM jobs j WHERE id = ${job}::uuid`);
    expect(row!["closed"]).toBe(false);
    await asUser((tx) => tx`DELETE FROM jobs WHERE id = ${job}::uuid`);
    expect(await sql`SELECT id FROM jobs WHERE id = ${job}::uuid`).toHaveLength(0);
  });
});
