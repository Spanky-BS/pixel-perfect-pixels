import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const adminUrl = process.env["INVOICE_SQL_URL"] ?? "postgres://invoice_tester:test@127.0.0.1:5432/postgres";
const dbName = "invoice_create_sql";
const uid = randomUUID();
const legacyJob = randomUUID();
const notices: string[] = [];

let admin: ReturnType<typeof postgres>;
let sql: ReturnType<typeof postgres>;
let year: number;

const file = (name: string) => readFileSync(path.resolve(name), "utf8");

async function asUser<T>(fn: (tx: postgres.TransactionSql) => Promise<T>, user = uid) {
  return sql.begin(async (tx) => {
    await tx`SELECT set_config('request.jwt.claim.sub', ${user}, true)`;
    await tx`SET LOCAL ROLE authenticated`;
    return fn(tx);
  });
}

async function newJob(jobType = "project", status = "Ausführung", confirmed = true, user = uid) {
  const id = randomUUID();
  await sql`INSERT INTO jobs (id, user_id, job_type, status) VALUES (${id}::uuid, ${user}::uuid, ${jobType}, ${status})`;
  if (confirmed) await sql`INSERT INTO quotations (user_id, job_id, status) VALUES (${user}::uuid, ${id}::uuid, 'Bestätigt')`;
  return id;
}

const payload = (kind = "schluss", extra: Record<string, unknown> = {}) => ({
  kind, invoice_date: "2026-12-28", due_date: "2027-01-27", title: "Bad", lines: [{ amount: 100, price: 100 }],
  net: 100, vat_rate: 8.1, vat: 8.1, total: 108.1, akonto_deducted: 0, amount_due: 108.1, billing_address: "Muster AG", ...extra,
});

async function create(jobId: string, body: Record<string, unknown> = payload(), op = randomUUID(), user = uid) {
  const [row] = await asUser((tx) => tx`SELECT create_customer_invoice(${jobId}::uuid, ${op}::uuid, ${tx.json(body as never)}) AS replayed`, user) as Array<{ replayed: boolean }>;
  const [inv] = await sql`SELECT * FROM customer_invoices WHERE id = ${op}::uuid`;
  return { id: op, replayed: row!.replayed, inv: inv!, number: String(inv?.["number"]) };
}

const invoiceNumber = (seq: number, prefix = "RE", y = year) => `${prefix}-${y}-${String(seq).padStart(3, "0")}`;
const seqOf = (number: string) => Number(number.split("-")[2]);

async function release(id: string) {
  await sql`ALTER TABLE customer_invoices DISABLE TRIGGER t_protect_customer_invoice`;
  await sql`UPDATE customer_invoices SET released_at = now(), snapshot = jsonb_build_object('number', number) WHERE id = ${id}::uuid`;
  await sql`ALTER TABLE customer_invoices ENABLE TRIGGER t_protect_customer_invoice`;
}

async function cancel(id: string) {
  const [credit] = await asUser((tx) => tx`SELECT * FROM cancel_customer_invoice(${id}::uuid, 'Korrektur', 'GS-1999-999', '{}'::jsonb)`) as Array<Record<string, unknown>>;
  return credit!;
}

beforeAll(async () => {
  admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.unsafe(`CREATE DATABASE ${dbName}`);
  sql = postgres(adminUrl.replace(/\/postgres$/, `/${dbName}`), { max: 2, onnotice: (n) => notices.push(String(n["message"])) });
  await sql.unsafe(file("src/test/invoice-sql-setup.sql"));
  await sql.unsafe(`
    ALTER TABLE public.jobs ADD COLUMN job_type text NOT NULL DEFAULT 'project', ADD COLUMN status text NOT NULL DEFAULT 'Neu',
      ADD COLUMN completed_at timestamptz, ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
    GRANT UPDATE ON public.jobs TO authenticated;
    ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own jobs" ON public.jobs FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE FUNCTION public.touch_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
    BEGIN UPDATE public.jobs SET updated_at = now() WHERE id = COALESCE(NEW.job_id, OLD.job_id); RETURN NULL; END; $$;
    CREATE TRIGGER tj_customer_invoices AFTER INSERT OR UPDATE OR DELETE ON public.customer_invoices FOR EACH ROW EXECUTE FUNCTION public.touch_job();
    CREATE TABLE public.quotations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL DEFAULT auth.uid(),
      job_id uuid REFERENCES public.jobs(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'Entwurf');
    GRANT SELECT ON public.quotations TO authenticated;
    ALTER TABLE public.quotations ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own quotations" ON public.quotations FOR ALL TO authenticated USING (user_id = auth.uid());
  `);
  const batch = file("drizzle/migrations/0023_safe_batch_saves.sql");
  await sql.unsafe(batch.slice(0, batch.indexOf("-- Regie:")));
  await sql.unsafe(`REVOKE ALL ON public.save_operations FROM authenticated; GRANT SELECT, INSERT ON public.save_operations TO authenticated;`);
  await sql.unsafe(file("drizzle/migrations/0028_protect_customer_invoices.sql"));
  await sql.unsafe(file("drizzle/migrations/0029_delete_job_with_draft_invoices.sql"));
  const [now] = await sql`SELECT EXTRACT(YEAR FROM now() AT TIME ZONE 'Europe/Zurich')::int AS year`;
  year = Number(now!["year"]);
  await sql`INSERT INTO jobs (id, user_id, status) VALUES (${legacyJob}::uuid, ${uid}::uuid, 'Rechnung')`;
  await sql`
    INSERT INTO customer_invoices (user_id, job_id, kind, number, due_date) VALUES
      (${uid}::uuid, ${legacyJob}::uuid, 'schluss', ${invoiceNumber(40)}, current_date),
      (${uid}::uuid, ${legacyJob}::uuid, 'schluss', ${invoiceNumber(41)}, current_date),
      (${uid}::uuid, ${legacyJob}::uuid, 'akonto', 'ALT-7', current_date)
  `;
  notices.length = 0;
  await sql.unsafe(file("drizzle/migrations/0030_secure_invoice_creation.sql"));
  await sql.unsafe(file("drizzle/migrations/0032_deduct_released_akontos.sql"));
  await sql`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS lifecycle_status text NOT NULL DEFAULT 'active', ADD COLUMN IF NOT EXISTS cancelled_at timestamptz`;
  await sql.unsafe(file("drizzle/migrations/0036_send_status_and_close.sql"));
}, 30000);

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin?.end({ timeout: 5 });
});

describe("Auftrag 16: Rechnungserstellung in der Datenbank", () => {
  it("meldet bestehende Doppelbelege und lässt sie unverändert", async () => {
    expect(notices.some((n) => n.includes(legacyJob) && n.includes(invoiceNumber(40)))).toBe(true);
    const rows = await sql`SELECT number FROM customer_invoices WHERE job_id = ${legacyJob}::uuid AND kind = 'schluss' ORDER BY number`;
    expect(rows.map((r) => r["number"])).toEqual([invoiceNumber(40), invoiceNumber(41)]);
    await expect(create(legacyJob)).rejects.toThrow(/bereits eine Schlussrechnung/);
  });

  it("setzt bestehende Nummern fort und vergibt gelöschte nicht neu", async () => {
    const job = await newJob();
    const first = await create(job);
    expect(first.number).toBe(invoiceNumber(42));
    expect(first.inv).toMatchObject({ status: "offen", released_at: null, rubric_texts: {}, billing_address: "Muster AG" });
    await asUser((tx) => tx`UPDATE customer_invoices SET terms_text = 'bearbeitet' WHERE id = ${first.id}::uuid`);
    await asUser((tx) => tx`DELETE FROM customer_invoices WHERE id = ${first.id}::uuid`);
    const second = await create(job);
    expect(second.number).toBe(invoiceNumber(43));
    await asUser((tx) => tx`DELETE FROM jobs WHERE id = ${job}::uuid`);
    expect((await create(await newJob())).number).toBe(invoiceNumber(44));
  });

  it("speichert einen wiederholten Vorgang nur einmal", async () => {
    const job = await newJob();
    const op = randomUUID();
    const [a, b] = await Promise.all([create(job, payload("akonto"), op), create(job, payload("akonto"), op)]);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect((await create(job, payload("akonto"), op)).replayed).toBe(true);
    const rows = await sql`SELECT id FROM customer_invoices WHERE job_id = ${job}::uuid`;
    expect(rows).toHaveLength(1);
    await expect(create(job, payload("schluss"), op)).rejects.toThrow(/anderen Vorgang/);
  });

  it("erlaubt nur eine aktive Schlussrechnung, auch bei parallelen Vorgängen", async () => {
    const job = await newJob();
    const results = await Promise.allSettled([create(job), create(job)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(asUser((tx) => tx`
      INSERT INTO customer_invoices (job_id, kind, number, due_date) VALUES (${job}::uuid, 'schluss', 'X-1', current_date)
    `)).rejects.toThrow(/bereits eine Schlussrechnung/);
  });

  it("speichert Rechnung, Nummer und Status gemeinsam oder gar nicht", async () => {
    const job = await newJob("project", "Auftrag");
    const counter = async () => Number((await sql`SELECT last_seq FROM customer_invoice_counters WHERE user_id = ${uid}::uuid AND prefix = 'RE' AND year = ${year}`)[0]!["last_seq"]);
    const before = await counter();
    await sql.unsafe(`ALTER TABLE jobs ADD CONSTRAINT fail_status CHECK (id <> '${job}' OR status <> 'Rechnung')`);
    const op = randomUUID();
    await expect(create(job, payload(), op)).rejects.toThrow(/fail_status/);
    expect(await sql`SELECT 1 FROM customer_invoices WHERE job_id = ${job}::uuid`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM save_operations WHERE operation_id = ${op}::uuid`).toHaveLength(0);
    expect(await counter()).toBe(before);
    await sql.unsafe(`ALTER TABLE jobs DROP CONSTRAINT fail_status`);
    const saved = await create(job, payload(), op);
    expect(saved.replayed).toBe(false);
    expect(saved.number).toBe(invoiceNumber(before + 1));
    expect((await sql`SELECT status FROM jobs WHERE id = ${job}::uuid`)[0]!["status"]).toBe("Rechnung");
  });

  it("lehnt unvollständige Abrechnungsdaten und veränderte Akontos ab", async () => {
    const job = await newJob();
    await expect(create(job, payload("schluss", { lines: [] }))).rejects.toThrow(/unvollständig/);
    await expect(create(job, payload("schluss", { total: null }))).rejects.toThrow(/unvollständig/);
    await expect(create(job, payload("storno"))).rejects.toThrow(/Rechnungsart/);
    await release((await create(job, payload("akonto"))).id);
    await expect(create(job)).rejects.toThrow(/Akontorechnungen haben sich geändert/);
    const schluss = await create(job, payload("schluss", { akonto_deducted: 108.1, amount_due: 0 }));
    expect(Number(schluss.inv["akonto_deducted"])).toBe(108.1);
  });

  it("wechselt am Jahreswechsel und zählt über 999 weiter", async () => {
    const user = randomUUID();
    const allocate = async (prefix: string, y: number) =>
      String(((await asUser((tx) => tx`SELECT allocate_customer_invoice_number(${user}::uuid, ${prefix}, ${y}) AS n`, user)) as Array<{ n: string }>)[0]!.n);
    await sql`INSERT INTO customer_invoice_counters (user_id, prefix, year, last_seq) VALUES (${user}::uuid, 'RE', 2026, 998)`;
    expect(await allocate("RE", 2026)).toBe("RE-2026-999");
    expect(await allocate("RE", 2026)).toBe("RE-2026-1000");
    expect(await allocate("RE", 2026)).toBe("RE-2026-1001");
    expect(await allocate("RE", 2027)).toBe("RE-2027-001");
    expect(await allocate("GS", 2026)).toBe("GS-2026-001");

    // A draft still inserted by an older app version advances the counter as well.
    const other = randomUUID();
    const job = await newJob("project", "Ausführung", false, other);
    await asUser((tx) => tx`
      INSERT INTO customer_invoices (job_id, kind, number, due_date) VALUES (${job}::uuid, 'akonto', ${invoiceNumber(999)}, current_date)
    `, other);
    await asUser((tx) => tx`DELETE FROM customer_invoices WHERE job_id = ${job}::uuid`, other);
    expect((await create(job, payload(), randomUUID(), other)).number).toBe(invoiceNumber(1000));
  });

  it("erlaubt mehrere Akontos bis zur freigegebenen Schlussrechnung und danach die Neuausstellung", async () => {
    const job = await newJob("project", "Offerte", false);
    await release((await create(job, payload("akonto"))).id);
    await release((await create(job, payload("akonto"))).id);
    expect((await sql`SELECT status FROM jobs WHERE id = ${job}::uuid`)[0]!["status"]).toBe("Offerte");
    await sql`INSERT INTO quotations (user_id, job_id, status) VALUES (${uid}::uuid, ${job}::uuid, 'Bestätigt')`;
    const schluss = await create(job, payload("schluss", { akonto_deducted: 216.2, amount_due: 0 }));
    expect((await sql`SELECT status FROM jobs WHERE id = ${job}::uuid`)[0]!["status"]).toBe("Rechnung");
    const third = await create(job, payload("akonto"));
    await release(schluss.id);
    await expect(create(job, payload("akonto"))).rejects.toThrow(/keine Akontorechnung/);

    const credit = await cancel(schluss.id);
    const [today] = await sql`SELECT EXTRACT(YEAR FROM current_date)::int AS y`;
    expect(credit["number"]).toBe(invoiceNumber(1, "GS", Number(today!["y"])));
    expect((credit["snapshot"] as { number: string }).number).toBe(credit["number"]);
    await release(third.id);
    await release((await create(job, payload("akonto"))).id);
    const again = await create(job, payload("schluss", { akonto_deducted: 432.4, amount_due: 0 }));
    expect(seqOf(again.number)).toBe(seqOf(third.number) + 2);
    await release(again.id);
    const second = await cancel(again.id);
    expect(second["number"]).toBe(invoiceNumber(2, "GS", Number(today!["y"])));
  });

  it("schliesst Regieaufträge nicht mit der Rechnung und lässt nach Storno neu ausstellen", async () => {
    const job = await newJob("service", "Erledigt", false);
    await sql`UPDATE jobs SET completed_at = '2026-12-01T10:00:00Z' WHERE id = ${job}::uuid`;
    const first = await create(job);
    const [row] = await sql`SELECT status, completed_at, lifecycle_status FROM jobs WHERE id = ${job}::uuid`;
    expect(row!["status"]).toBe("Erledigt");
    expect(row!["lifecycle_status"]).toBe("active");
    expect(new Date(row!["completed_at"] as string).toISOString()).toBe("2026-12-01T10:00:00.000Z");
    await expect(create(job)).rejects.toThrow(/bereits eine Schlussrechnung/);
    await release(first.id);
    await cancel(first.id);
    const second = await create(job);
    expect(seqOf(second.number)).toBe(seqOf(first.number) + 1);
    const open = await newJob("service", "Offen", false);
    await create(open);
    expect((await sql`SELECT status, completed_at FROM jobs WHERE id = ${open}::uuid`)[0]).toMatchObject({ status: "Offen", completed_at: null });
  });

  it("lässt Status abgeschlossener Projekte und Zugriffsrechte unverändert", async () => {
    const done = await newJob("project", "Abgeschlossen");
    await create(done);
    expect((await sql`SELECT status FROM jobs WHERE id = ${done}::uuid`)[0]!["status"]).toBe("Abgeschlossen");
    await expect(create(done, payload(), randomUUID(), randomUUID())).rejects.toThrow(/Auftrag nicht gefunden/);
    const [rights] = await sql`
      SELECT has_table_privilege('anon', 'customer_invoice_counters', 'SELECT') AS anon_read,
             has_table_privilege('authenticated', 'customer_invoice_counters', 'DELETE') AS user_delete,
             has_function_privilege('anon', 'create_customer_invoice(uuid, uuid, jsonb)', 'EXECUTE') AS anon_exec
    `;
    expect(rights).toMatchObject({ anon_read: false, user_delete: false, anon_exec: false });
  });

  it("zieht nur freigegebene Akontos ab und sperrt die Freigabe bei Akontoentwürfen", async () => {
    const releaseStored = async (id: string) => {
      const [row] = await sql`SELECT to_jsonb(i) AS snap, job_id FROM customer_invoices i WHERE id = ${id}::uuid`;
      const pdf = `${uid}/${row!["job_id"]}/${id}/a.pdf`;
      await sql`INSERT INTO storage.objects (bucket_id, name) VALUES ('invoice-pdfs', ${pdf})`;
      return asUser((tx) => tx`SELECT release_customer_invoice(${id}::uuid, ${tx.json(row!["snap"] as never)}, ${pdf})`);
    };
    const job = await newJob();
    const paid = await create(job, payload("akonto"));
    const open = await create(job, payload("akonto"));
    const cancelled = await create(job, payload("akonto"));
    const draft = await create(job, payload("akonto"));
    for (const a of [paid, open, cancelled]) await releaseStored(a.id);
    await asUser((tx) => tx`UPDATE customer_invoices SET status = 'bezahlt', paid_at = now() WHERE id = ${paid.id}::uuid`);
    await cancel(cancelled.id);

    await expect(create(job, payload("schluss", { akonto_deducted: 324.3, amount_due: 0 }))).rejects.toThrow(/Akontorechnungen haben sich geändert/);
    const schluss = await create(job, payload("schluss", { akonto_deducted: 216.2, amount_due: 0 }));
    await expect(releaseStored(schluss.id)).rejects.toThrow(/nicht freigegebene Akontorechnungen/);

    await releaseStored(draft.id);
    await expect(releaseStored(schluss.id)).rejects.toThrow(/Akontorechnungen haben sich geändert/);
    await asUser((tx) => tx`UPDATE customer_invoices SET akonto_deducted = 324.3 WHERE id = ${schluss.id}::uuid`);
    await releaseStored(schluss.id);
    expect((await sql`SELECT released_at FROM customer_invoices WHERE id = ${schluss.id}::uuid`)[0]!["released_at"]).not.toBeNull();

    const other = await newJob();
    const leftover = await create(other, payload("akonto"));
    const final = await create(other);
    await asUser((tx) => tx`DELETE FROM customer_invoices WHERE id = ${leftover.id}::uuid`);
    await releaseStored(final.id);
  });

  it("lässt früher freigegebene Schlussrechnungen beim Anwenden unverändert", async () => {
    const job = await newJob();
    await create(job, payload("akonto"));
    const schluss = await create(job);
    await asUser((tx) => tx`UPDATE customer_invoices SET akonto_deducted = 108.1, amount_due = 0 WHERE id = ${schluss.id}::uuid`);
    await release(schluss.id);
    const before = await sql`SELECT * FROM customer_invoices WHERE job_id = ${job}::uuid ORDER BY id`;
    await sql.unsafe(file("drizzle/migrations/0032_deduct_released_akontos.sql"));
    await asUser((tx) => tx`SELECT release_customer_invoice(${schluss.id}::uuid, '{}'::jsonb, 'x')`);
    expect(await sql`SELECT * FROM customer_invoices WHERE job_id = ${job}::uuid ORDER BY id`).toEqual(before);
  });

  it("lässt sich erneut anwenden, ohne Zähler zurückzusetzen", async () => {
    const before = await sql`SELECT prefix, year, last_seq FROM customer_invoice_counters WHERE user_id = ${uid}::uuid ORDER BY prefix, year`;
    await sql.unsafe(file("drizzle/migrations/0030_secure_invoice_creation.sql"));
    expect(await sql`SELECT prefix, year, last_seq FROM customer_invoice_counters WHERE user_id = ${uid}::uuid ORDER BY prefix, year`).toEqual(before);
  });
});
