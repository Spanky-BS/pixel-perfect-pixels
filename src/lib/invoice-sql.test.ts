import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const adminUrl = process.env["INVOICE_SQL_URL"] ?? "postgres://invoice_tester:test@127.0.0.1:5432/postgres";
const dbName = "invoice_sql_reg";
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
  admin = postgres(adminUrl, { max: 1 });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.unsafe(`CREATE DATABASE ${dbName}`);
  sql = postgres(adminUrl.replace(/\/postgres$/, `/${dbName}`), { max: 1 });
  await sql.unsafe(readFileSync(path.resolve("src/test/invoice-sql-setup.sql"), "utf8"));
  await sql`
    INSERT INTO public.jobs (id, user_id) VALUES (${jobId}::uuid, ${uid}::uuid)
  `;
  await sql`
    INSERT INTO public.customer_invoices (id, user_id, job_id, kind, number, invoice_date, due_date, title, net, vat, total, amount_due, status, paid_at)
    VALUES (
      '33333333-3333-3333-3333-333333333333', ${uid}::uuid, ${jobId}::uuid, 'schluss', 'RE-2026-000',
      '2026-11-01', '2026-12-01', 'Alt', 100, 8.1, 108.1, 108.1, 'bezahlt', '2026-11-15T10:00:00Z'
    )
  `;
  await sql.unsafe(readFileSync(path.resolve("drizzle/migrations/0028_protect_customer_invoices.sql"), "utf8"));
}, 30000);

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin?.end({ timeout: 5 });
});

describe("invoice SQL protection", () => {
  it("erhält historische Zahlungen und gibt Altbelege frei", async () => {
    const [row] = await sql`SELECT status, paid_at IS NOT NULL AS paid, released_at IS NOT NULL AS released FROM customer_invoices WHERE number = 'RE-2026-000'`;
    expect(row).toMatchObject({ status: "bezahlt", paid: true, released: true });
  });

  it("sperrt direkte Freigabe, Zahlung vor Freigabe und Storno ohne Korrekturbeleg", async () => {
    const invoiceId = "44444444-4444-4444-4444-444444444444";
    await asUser(async (tx) => {
      await tx`
        INSERT INTO customer_invoices (id, job_id, kind, number, invoice_date, due_date, title, lines, net, vat_rate, vat, total, amount_due, billing_address, terms_text)
        VALUES (${invoiceId}::uuid, ${jobId}::uuid, 'schluss', 'RE-2026-001', '2026-12-01', '2026-12-31', 'Bad', '[{"amount":200}]'::jsonb, 200, 8.1, 16.2, 216.2, 216.2, 'Muster AG', 'alt')
      `;
    });

    await expect(asUser((tx) => tx`
      UPDATE customer_invoices SET status = 'bezahlt', paid_at = now() WHERE id = ${invoiceId}::uuid
    `)).rejects.toThrow(/Freigabe/);

    await expect(asUser((tx) => tx`
      UPDATE customer_invoices SET released_at = now(), snapshot = '{}'::jsonb, pdf_path = 'not-a-real-path' WHERE id = ${invoiceId}::uuid
    `)).rejects.toThrow(/vorgesehene Funktion/);

    const path = `${uid}/${jobId}/${invoiceId}/a.pdf`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('invoice-pdfs', ${path})`);
    const snapshot = {
      number: "RE-2026-001", kind: "schluss", invoice_date: "2026-12-01", due_date: "2026-12-31", title: "Bad",
      lines: [{ amount: 200 }], net: 200, vat_rate: 8.1, vat: 16.2, total: 216.2, akonto_deducted: 0, amount_due: 216.2,
      billing_address: "Muster AG", terms_text: "alt", rubric_texts: {},
    };

    await asUser((tx) => tx`UPDATE customer_invoices SET invoice_date = '2026-12-20', terms_text = 'neu' WHERE id = ${invoiceId}::uuid`);
    await expect(asUser((tx) => tx`
      SELECT release_customer_invoice(${invoiceId}::uuid, ${tx.json(snapshot)}, ${path})
    `)).rejects.toThrow(/inzwischen geändert/);
    const [kept] = await sql`SELECT invoice_date::text, terms_text, released_at FROM customer_invoices WHERE id = ${invoiceId}::uuid`;
    expect(kept).toMatchObject({ invoice_date: "2026-12-20", terms_text: "neu", released_at: null });

    const current = { ...snapshot, invoice_date: "2026-12-20", terms_text: "neu" };
    await expect(asUser((tx) => tx`
      SELECT release_customer_invoice(${invoiceId}::uuid, ${tx.json(current)}, ${"not-a-real-path"})
    `)).rejects.toThrow(/Original-PDF/);

    await asUser((tx) => tx`SELECT release_customer_invoice(${invoiceId}::uuid, ${tx.json(current)}, ${path})`);
    const [released] = await sql`SELECT released_at IS NOT NULL AS released, invoice_date::text, pdf_path FROM customer_invoices WHERE id = ${invoiceId}::uuid`;
    expect(released).toMatchObject({ released: true, invoice_date: "2026-12-20", pdf_path: path });

    await expect(asUser((tx) => tx`
      UPDATE customer_invoices SET status = 'storniert', cancelled_at = now(), cancel_reason = 'direkt' WHERE id = ${invoiceId}::uuid
    `)).rejects.toThrow(/Korrekturbeleg/);
  });

  it("storniert mit negativem Korrekturbeleg, eigenem Datum und ohne QR", async () => {
    const invoiceId = "55555555-5555-5555-5555-555555555555";
    const akontoId = "66666666-6666-6666-6666-666666666666";
    const otherJob = "77777777-7777-7777-7777-777777777777";
    await sql`INSERT INTO public.jobs (id, user_id) VALUES (${otherJob}::uuid, ${uid}::uuid)`;
    await asUser(async (tx) => {
      await tx`
        INSERT INTO customer_invoices (id, job_id, kind, number, invoice_date, due_date, title, lines, net, vat_rate, vat, total, akonto_deducted, amount_due, billing_address)
        VALUES
          (${akontoId}::uuid, ${otherJob}::uuid, 'akonto', 'RE-2026-002', '2026-12-02', '2026-12-16', 'Akonto', '[{"amount":500,"price":500}]'::jsonb, 462.35, 8.1, 37.45, 500, 0, 500, 'Muster AG'),
          (${invoiceId}::uuid, ${otherJob}::uuid, 'schluss', 'RE-2026-003', '2026-12-03', '2027-01-02', 'Bad', '[{"amount":2000,"price":1000}]'::jsonb, 2000, 8.1, 162, 2162, 500, 1662, 'Muster AG')
      `;
    });
    const path = `${uid}/${otherJob}/${invoiceId}/a.pdf`;
    await asUser((tx) => tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('invoice-pdfs', ${path})`);

    await asUser((tx) => tx`UPDATE customer_invoices SET total = 600, amount_due = 600, net = 554.95, vat = 44.95 WHERE id = ${akontoId}::uuid`);
    await expect(asUser((tx) => tx`SELECT release_customer_invoice(${invoiceId}::uuid, ${tx.json({
      number: "RE-2026-003", kind: "schluss", invoice_date: "2026-12-03", due_date: "2027-01-02", title: "Bad",
      lines: [{ amount: 2000, price: 1000 }], net: 2000, vat_rate: 8.1, vat: 162, total: 2162, akonto_deducted: 500, amount_due: 1662,
      billing_address: "Muster AG", terms_text: null, rubric_texts: {},
    })}, ${path})`)).rejects.toThrow(/Akontorechnungen/);

    await asUser((tx) => tx`UPDATE customer_invoices SET total = 500, amount_due = 500, net = 462.35, vat = 37.45 WHERE id = ${akontoId}::uuid`);
    await asUser((tx) => tx`SELECT release_customer_invoice(${invoiceId}::uuid, ${tx.json({
      number: "RE-2026-003", kind: "schluss", invoice_date: "2026-12-03", due_date: "2027-01-02", title: "Bad",
      lines: [{ amount: 2000, price: 1000 }], net: 2000, vat_rate: 8.1, vat: 162, total: 2162, akonto_deducted: 500, amount_due: 1662,
      billing_address: "Muster AG", terms_text: null, rubric_texts: {},
    })}, ${path})`);

    await expect(asUser((tx) => tx`UPDATE customer_invoices SET terms_text = 'spaeter' WHERE id = ${akontoId}::uuid`)).rejects.toThrow(/Schlussrechnung/);
    await expect(asUser((tx) => tx`DELETE FROM customer_invoices WHERE id = ${akontoId}::uuid`)).rejects.toThrow(/Schlussrechnung/);

    const [credit] = await asUser((tx) => tx`
      SELECT * FROM cancel_customer_invoice(${invoiceId}::uuid, 'Betrag falsch', 'GS-2026-001', '{"number":"GS-2026-001","qr":{"amount":1662}}'::jsonb)
    `) as Array<Record<string, unknown>>;
    expect(credit).toBeTruthy();
    expect(Number(credit!["amount_due"])).toBe(-1662);
    expect(Number(credit!["total"])).toBe(-2162);
    expect(Number(credit!["vat"])).toBe(-162);
    expect(Number(credit!["net"])).toBe(-2000);
    expect(Number(credit!["akonto_deducted"])).toBe(-500);
    const [stored] = await sql`SELECT invoice_date::text AS invoice_date, snapshot FROM customer_invoices WHERE id = ${String(credit!["id"])}::uuid`;
    const todayRows = await sql`SELECT current_date::text AS today`;
    const today = todayRows[0]?.["today"];
    expect(stored?.["invoice_date"]).toBe(today);
    const snap = stored?.["snapshot"] as { qr: unknown; invoice_date: string; lines: Array<{ amount: number }> };
    expect(snap.qr).toBeNull();
    expect(snap.invoice_date).toBe(today);
    expect(snap.lines[0]?.amount).toBe(-2000);
    const [original] = await sql`SELECT status, amount_due FROM customer_invoices WHERE id = ${invoiceId}::uuid`;
    expect(original).toMatchObject({ status: "storniert" });
    expect(Number(original?.["amount_due"])).toBe(1662);

    await expect(asUser((tx) => tx`
      INSERT INTO customer_invoices (job_id, kind, number, due_date, released_at, snapshot, cancels_invoice_id)
      VALUES (${otherJob}::uuid, 'storno', 'GS-2026-099', current_date, now(), '{}'::jsonb, ${invoiceId}::uuid)
    `)).rejects.toThrow(/Stornobelege/);
  });
});
