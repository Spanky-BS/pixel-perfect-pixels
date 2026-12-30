import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const adminUrl = process.env["INVOICE_SQL_URL"] ?? "postgres://invoice_tester:test@127.0.0.1:5432/postgres";
const dbName = "service_report_sql";
const uid = "11111111-1111-1111-1111-111111111111";
const jobId = "22222222-2222-2222-2222-222222222222";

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
  sql = postgres(adminUrl.replace(/\/postgres$/, `/${dbName}`), { max: 1, onnotice: () => {} });
  await sql.unsafe(readFileSync(path.resolve("src/test/invoice-sql-setup.sql"), "utf8"));
  await sql.unsafe(`
    ALTER TABLE public.jobs
      ADD COLUMN job_type text NOT NULL DEFAULT 'service',
      ADD COLUMN status text NOT NULL DEFAULT 'Offen',
      ADD COLUMN title text,
      ADD COLUMN report_number text,
      ADD COLUMN report_created_at timestamptz,
      ADD COLUMN signature_path text,
      ADD COLUMN problem_description text,
      ADD COLUMN customer_request text,
      ADD COLUMN completion_notes text,
      ADD COLUMN customer_id uuid,
      ADD COLUMN street text,
      ADD COLUMN zip text,
      ADD COLUMN city text;
    GRANT SELECT, UPDATE ON public.jobs TO authenticated;
    ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own jobs" ON public.jobs FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE TABLE public.service_labour_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
      description text NOT NULL DEFAULT '',
      hours numeric NOT NULL DEFAULT 1
    );
    CREATE TABLE public.service_material_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
      description text NOT NULL DEFAULT ''
    );
    CREATE TABLE public.service_additional_costs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
      kind text NOT NULL DEFAULT 'Sonstiges',
      price numeric NOT NULL DEFAULT 0
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.service_labour_entries, public.service_material_entries, public.service_additional_costs TO authenticated;
    ALTER TABLE public.service_labour_entries ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.service_material_entries ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.service_additional_costs ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own labour" ON public.service_labour_entries FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE POLICY "own material" ON public.service_material_entries FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE POLICY "own extras" ON public.service_additional_costs FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE TABLE public.service_report_counters (
      user_id uuid NOT NULL,
      year integer NOT NULL,
      month integer NOT NULL,
      last_seq integer NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, year, month)
    );
    GRANT SELECT, INSERT, UPDATE ON public.service_report_counters TO authenticated;
    ALTER TABLE public.service_report_counters ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own report counters" ON public.service_report_counters FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    INSERT INTO public.jobs (id, user_id, title, problem_description, signature_path)
    VALUES ('${jobId}', '${uid}', 'Ventil', 'Ventil tropft', 'sig.png');
  `);
  await sql.unsafe(readFileSync(path.resolve("drizzle/migrations/0038_secure_service_report.sql"), "utf8"));
}, 30000);

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin?.end({ timeout: 5 });
});

describe("Regierapport SQL-Sicherung", () => {
  it("sichert das Original unverändert und verhindert das Überschreiben der Dateizuordnung ohne neuen Stand", async () => {
    const first = `${uid}/${jobId}/${randomUUID()}.pdf`;
    await sql`UPDATE jobs SET report_number = 'RR-2026-12-01' WHERE id = ${jobId}::uuid`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('report-pdfs', ${first})`);
    const [issued] = await asUser((tx) => tx`SELECT report_pdf_path, report_content_hash FROM issue_service_report_original(${jobId}::uuid, ${first}, 'hash-1')`);
    expect(issued).toMatchObject({ report_pdf_path: first, report_content_hash: "hash-1" });
    await expect(asUser((tx) => tx`UPDATE jobs SET report_pdf_path = ${`${uid}/${jobId}/other.pdf`} WHERE id = ${jobId}::uuid`)).rejects.toThrow(/überschrieben/);
    const [kept] = await asUser((tx) => tx`SELECT report_pdf_path FROM issue_service_report_original(${jobId}::uuid, ${first}, 'hash-1')`);
    expect(kept?.["report_pdf_path"]).toBe(first);
  });

  it("löst die Unterschrift bei Leistungsänderung, nicht bei reiner Anfahrt", async () => {
    await sql`UPDATE jobs SET signature_path = 'sig.png', signature_content_hash = 'stand-1' WHERE id = ${jobId}::uuid`;
    await asUser((tx) => tx`INSERT INTO service_labour_entries (job_id, description, hours) VALUES (${jobId}::uuid, 'Anfahrt', 0.5)`);
    const [afterTravel] = await sql`SELECT signature_path FROM jobs WHERE id = ${jobId}::uuid`;
    expect(afterTravel?.["signature_path"]).toBe("sig.png");
    await asUser((tx) => tx`INSERT INTO service_labour_entries (job_id, description, hours) VALUES (${jobId}::uuid, 'Ventil ersetzt', 1)`);
    const [afterWork] = await sql`SELECT signature_path, signature_content_hash FROM jobs WHERE id = ${jobId}::uuid`;
    expect(afterWork).toMatchObject({ signature_path: null, signature_content_hash: null });
  });

  it("lässt historische Rapportnummern unverändert", async () => {
    await expect(sql`UPDATE jobs SET report_number = 'RR-2026-12-99' WHERE id = ${jobId}::uuid`).rejects.toThrow(/Rapportnummer/);
    const [row] = await sql`SELECT report_number FROM jobs WHERE id = ${jobId}::uuid`;
    expect(row?.["report_number"]).toBe("RR-2026-12-01");
  });

  it("merkt den Ausgabebeginn nur bei einer neuen Rapportnummer", async () => {
    const freshId = "33333333-3333-3333-3333-333333333333";
    const historicalId = "44444444-4444-4444-4444-444444444444";
    await sql`INSERT INTO jobs (id, user_id, title, report_number, report_created_at) VALUES (${freshId}::uuid, ${uid}::uuid, 'Neu', null, null)`;
    await sql`INSERT INTO jobs (id, user_id, title, report_number, report_created_at, report_issued_at) VALUES (${historicalId}::uuid, ${uid}::uuid, 'Alt', 'RR-2025-01-01', '2025-01-02T10:00:00Z', null)`;
    const [assigned] = await asUser((tx) => tx`SELECT assign_service_report_number(${freshId}::uuid) AS report_number`);
    const [fresh] = await sql`SELECT report_number, report_issued_at, report_pdf_path FROM jobs WHERE id = ${freshId}::uuid`;
    expect(assigned?.["report_number"]).toBe(fresh?.["report_number"]);
    expect(fresh?.["report_issued_at"]).toBeTruthy();
    expect(fresh?.["report_pdf_path"]).toBeNull();
    const [again] = await asUser((tx) => tx`SELECT assign_service_report_number(${historicalId}::uuid) AS report_number`);
    const [historical] = await sql`SELECT report_number, report_issued_at, report_pdf_path FROM jobs WHERE id = ${historicalId}::uuid`;
    expect(again?.["report_number"]).toBe("RR-2025-01-01");
    expect(historical).toMatchObject({ report_number: "RR-2025-01-01", report_issued_at: null, report_pdf_path: null });
  });
});
