import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const adminUrl = process.env["INVOICE_SQL_URL"] ?? "postgres://invoice_tester:test@127.0.0.1:5432/postgres";
const dbName = "send_close_sql";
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
      ADD COLUMN lifecycle_status text NOT NULL DEFAULT 'active', ADD COLUMN cancelled_at timestamptz;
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
  `);
  const batch = file("drizzle/migrations/0023_safe_batch_saves.sql");
  await sql.unsafe(batch.slice(0, batch.indexOf("-- Regie:")));
  await sql.unsafe(`REVOKE ALL ON public.save_operations FROM authenticated; GRANT SELECT, INSERT ON public.save_operations TO authenticated;`);
  await sql.unsafe(file("drizzle/migrations/0026_offer_versions.sql"));
  await sql.unsafe(file("drizzle/migrations/0028_protect_customer_invoices.sql"));
  await sql.unsafe(file("drizzle/migrations/0030_secure_invoice_creation.sql"));
  await sql.unsafe(file("drizzle/migrations/0032_deduct_released_akontos.sql"));
  await sql.unsafe(file("drizzle/migrations/0036_send_status_and_close.sql"));
}, 30000);

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin?.end({ timeout: 5 });
});

describe("Auftrag 19: Versand und Abschluss in der Datenbank", () => {
  it("legt Offertstände ohne Versandzeit an und erlaubt die manuelle Korrektur", async () => {
    const job = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status) VALUES (${job}::uuid, ${uid}::uuid, 'project', 'Offerte')`;
    const snapshot = { rows: [{ id: "1" }], totals: { total: 100 }, inputs: "a" };
    const [issued] = await asUser((tx) => tx`SELECT * FROM release_offer(${job}::uuid, 'send', 0, ${tx.json(snapshot as never)})`) as Array<Record<string, unknown>>;
    expect(issued!["status"]).toBe("Versendet");
    expect(issued!["sent_at"]).toBeNull();
    const [marked] = await asUser((tx) => tx`SELECT * FROM set_offer_sent(${String(issued!["id"])}::uuid, true)`) as Array<Record<string, unknown>>;
    expect(marked!["sent_at"]).not.toBeNull();
    const [cleared] = await asUser((tx) => tx`SELECT * FROM set_offer_sent(${String(issued!["id"])}::uuid, false)`) as Array<Record<string, unknown>>;
    expect(cleared!["sent_at"]).toBeNull();
    expect(cleared!["snapshot"]).toEqual(issued!["snapshot"]);
  });

  it("schliesst Schlussrechnung und Auftrag gemeinsam und öffnet bei Versandkorrektur wieder", async () => {
    const job = randomUUID();
    const op = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status, lifecycle_status) VALUES (${job}::uuid, ${uid}::uuid, 'project', 'Ausführung', 'active')`;
    await sql`INSERT INTO quotations (user_id, job_id, status) VALUES (${uid}::uuid, ${job}::uuid, 'Bestätigt')`;
    const payload = {
      kind: "schluss", invoice_date: "2026-12-28", due_date: "2027-01-27", title: "Bad", lines: [{ amount: 100, price: 100 }],
      net: 100, vat_rate: 8.1, vat: 8.1, total: 108.1, akonto_deducted: 0, amount_due: 108.1, billing_address: "Muster AG",
    };
    await asUser((tx) => tx`SELECT create_customer_invoice(${job}::uuid, ${op}::uuid, ${tx.json(payload as never)})`);
    const [created] = await sql`SELECT status, lifecycle_status FROM jobs WHERE id = ${job}::uuid`;
    expect(created).toMatchObject({ status: "Rechnung", lifecycle_status: "active" });
    await expect(asUser((tx) => tx`SELECT close_job_with_sent_invoice(${op}::uuid)`)).rejects.toThrow(/freigeben/);
    await sql`ALTER TABLE customer_invoices DISABLE TRIGGER t_protect_customer_invoice`;
    await sql`UPDATE customer_invoices SET released_at = now(), snapshot = jsonb_build_object('number', number), pdf_path = 'x' WHERE id = ${op}::uuid`;
    await sql`ALTER TABLE customer_invoices ENABLE TRIGGER t_protect_customer_invoice`;
    await asUser((tx) => tx`SELECT close_job_with_sent_invoice(${op}::uuid)`);
    const [closed] = await sql`SELECT j.lifecycle_status, i.sent_at FROM jobs j JOIN customer_invoices i ON i.job_id = j.id WHERE j.id = ${job}::uuid`;
    expect(closed!["lifecycle_status"]).toBe("completed");
    expect(closed!["sent_at"]).not.toBeNull();
    await asUser((tx) => tx`SELECT set_invoice_sent(${op}::uuid, false)`);
    const [reopened] = await sql`SELECT j.lifecycle_status, i.sent_at, i.status FROM jobs j JOIN customer_invoices i ON i.job_id = j.id WHERE j.id = ${job}::uuid`;
    expect(reopened).toMatchObject({ lifecycle_status: "active", sent_at: null, status: "offen" });
  });

  it("öffnet den Auftrag nach Storno der Schlussrechnung wieder", async () => {
    const job = randomUUID();
    const op = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status, lifecycle_status) VALUES (${job}::uuid, ${uid}::uuid, 'project', 'Ausführung', 'active')`;
    await sql`INSERT INTO quotations (user_id, job_id, status) VALUES (${uid}::uuid, ${job}::uuid, 'Bestätigt')`;
    const payload = {
      kind: "schluss", invoice_date: "2026-12-28", due_date: "2027-01-27", title: "Bad", lines: [{ amount: 100, price: 100 }],
      net: 100, vat_rate: 8.1, vat: 8.1, total: 108.1, akonto_deducted: 0, amount_due: 108.1, billing_address: "Muster AG",
    };
    await asUser((tx) => tx`SELECT create_customer_invoice(${job}::uuid, ${op}::uuid, ${tx.json(payload as never)})`);
    await sql`ALTER TABLE customer_invoices DISABLE TRIGGER t_protect_customer_invoice`;
    await sql`UPDATE customer_invoices SET released_at = now(), snapshot = jsonb_build_object('number', number), pdf_path = 'x' WHERE id = ${op}::uuid`;
    await sql`ALTER TABLE customer_invoices ENABLE TRIGGER t_protect_customer_invoice`;
    await asUser((tx) => tx`SELECT close_job_with_sent_invoice(${op}::uuid)`);
    expect((await sql`SELECT lifecycle_status FROM jobs WHERE id = ${job}::uuid`)[0]).toMatchObject({ lifecycle_status: "completed" });
    await asUser((tx) => tx`SELECT cancel_customer_invoice(${op}::uuid, 'Betrag falsch', 'GS-2026-001', '{}'::jsonb)`);
    expect((await sql`SELECT lifecycle_status, completed_at FROM jobs WHERE id = ${job}::uuid`)[0]).toMatchObject({ lifecycle_status: "active", completed_at: null });
    expect((await sql`SELECT status FROM customer_invoices WHERE id = ${op}::uuid`)[0]).toMatchObject({ status: "storniert" });
  });

  it("schliesst den Regieauftrag nicht schon mit der Rechnung und ein Akonto nicht den Auftrag", async () => {
    const job = randomUUID();
    const invoice = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status, lifecycle_status) VALUES (${job}::uuid, ${uid}::uuid, 'service', 'Erledigt', 'active')`;
    const payload = {
      kind: "schluss", invoice_date: "2026-12-28", due_date: "2027-01-27", title: "Ventil", lines: [{ amount: 100, price: 100 }],
      net: 100, vat_rate: 8.1, vat: 8.1, total: 108.1, akonto_deducted: 0, amount_due: 108.1, billing_address: "Muster AG",
    };
    await asUser((tx) => tx`SELECT create_customer_invoice(${job}::uuid, ${invoice}::uuid, ${tx.json(payload as never)})`);
    expect((await sql`SELECT status FROM jobs WHERE id = ${job}::uuid`)[0]).toMatchObject({ status: "Erledigt" });
    await sql`ALTER TABLE customer_invoices DISABLE TRIGGER t_protect_customer_invoice`;
    await sql`UPDATE customer_invoices SET released_at = now(), snapshot = jsonb_build_object('number', number), pdf_path = 'x' WHERE id = ${invoice}::uuid`;
    await sql`ALTER TABLE customer_invoices ENABLE TRIGGER t_protect_customer_invoice`;
    await asUser((tx) => tx`SELECT close_job_with_sent_invoice(${invoice}::uuid)`);
    expect((await sql`SELECT status, lifecycle_status FROM jobs WHERE id = ${job}::uuid`)[0]).toMatchObject({ status: "Verrechnet", lifecycle_status: "completed" });

    const project = randomUUID();
    const akonto = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status) VALUES (${project}::uuid, ${uid}::uuid, 'project', 'Ausführung')`;
    await asUser((tx) => tx`SELECT create_customer_invoice(${project}::uuid, ${akonto}::uuid, ${tx.json({ ...payload, kind: "akonto" } as never)})`);
    await sql`ALTER TABLE customer_invoices DISABLE TRIGGER t_protect_customer_invoice`;
    await sql`UPDATE customer_invoices SET released_at = now(), snapshot = jsonb_build_object('number', number), pdf_path = 'x' WHERE id = ${akonto}::uuid`;
    await sql`ALTER TABLE customer_invoices ENABLE TRIGGER t_protect_customer_invoice`;
    await asUser((tx) => tx`SELECT set_invoice_sent(${akonto}::uuid, true)`);
    await expect(asUser((tx) => tx`SELECT close_job_with_sent_invoice(${akonto}::uuid)`)).rejects.toThrow(/Schlussrechnung/);
    expect((await sql`SELECT lifecycle_status FROM jobs WHERE id = ${project}::uuid`)[0]).toMatchObject({ lifecycle_status: "active" });
  });

  it("schliesst weder stornierte noch abgesagte Belege und lässt historische Abschlüsse unverändert", async () => {
    const job = randomUUID();
    const invoice = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status, lifecycle_status, completed_at) VALUES (${job}::uuid, ${uid}::uuid, 'project', 'Abgeschlossen', 'completed', '2026-11-01T10:00:00Z')`;
    await sql`ALTER TABLE customer_invoices DISABLE TRIGGER t_protect_customer_invoice`;
    await sql`INSERT INTO customer_invoices (id, user_id, job_id, kind, number, invoice_date, due_date, title, net, vat, total, amount_due, released_at, sent_at, snapshot, pdf_path)
      VALUES (${invoice}::uuid, ${uid}::uuid, ${job}::uuid, 'schluss', 'RE-2026-099', '2026-11-01', '2026-12-01', 'Alt', 100, 8.1, 108.1, 108.1, '2026-11-01T10:00:00Z', '2026-11-02T10:00:00Z', '{}'::jsonb, 'x')`;
    await sql`ALTER TABLE customer_invoices ENABLE TRIGGER t_protect_customer_invoice`;
    expect((await sql`SELECT status, lifecycle_status, completed_at FROM jobs WHERE id = ${job}::uuid`)[0]).toMatchObject({ status: "Abgeschlossen", lifecycle_status: "completed" });

    const cancelled = randomUUID();
    const openInvoice = randomUUID();
    await sql`INSERT INTO jobs (id, user_id, job_type, status, lifecycle_status) VALUES (${cancelled}::uuid, ${uid}::uuid, 'project', 'Rechnung', 'cancelled')`;
    await sql`ALTER TABLE customer_invoices DISABLE TRIGGER t_protect_customer_invoice`;
    await sql`INSERT INTO customer_invoices (id, user_id, job_id, kind, number, due_date, released_at, snapshot, pdf_path)
      VALUES (${openInvoice}::uuid, ${uid}::uuid, ${cancelled}::uuid, 'schluss', 'RE-2026-100', current_date, now(), '{}'::jsonb, 'x')`;
    await sql`ALTER TABLE customer_invoices ENABLE TRIGGER t_protect_customer_invoice`;
    await expect(asUser((tx) => tx`SELECT close_job_with_sent_invoice(${openInvoice}::uuid)`)).rejects.toThrow(/Abgesagte/);
    expect((await sql`SELECT lifecycle_status FROM jobs WHERE id = ${cancelled}::uuid`)[0]).toMatchObject({ lifecycle_status: "cancelled" });

    await sql`ALTER TABLE customer_invoices DISABLE TRIGGER t_protect_customer_invoice`;
    await sql`UPDATE customer_invoices SET status = 'storniert' WHERE id = ${openInvoice}::uuid`;
    await sql`ALTER TABLE customer_invoices ENABLE TRIGGER t_protect_customer_invoice`;
    await sql`UPDATE jobs SET lifecycle_status = 'active', status = 'Rechnung' WHERE id = ${cancelled}::uuid`;
    await expect(asUser((tx) => tx`SELECT close_job_with_sent_invoice(${openInvoice}::uuid)`)).rejects.toThrow(/stornierte/);
    expect((await sql`SELECT sent_at FROM customer_invoices WHERE id = ${openInvoice}::uuid`)[0]).toMatchObject({ sent_at: null });
  });
});
