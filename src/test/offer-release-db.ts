/* eslint-disable @typescript-eslint/no-explicit-any */
const canonical = (v: any): string => Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
  : JSON.stringify(v ?? null);

const content = (s: any) => { const { issued_at: _i, version: _v, ...rest } = s; return canonical(rest); };

/** Mirrors release_offer from migration 0026. */
export function releaseOfferInDb(rows: any[], args: any, write: { insert: (row: any) => any; update: (id: string, patch: any) => void; stamp: () => string }) {
  const { p_job_id: jobId, p_action: action, p_expected_version: expected = 0, p_snapshot: snapshot, p_quotation_id: qid } = args;
  const mine = rows.filter((q) => q.job_id === jobId);
  const versions = mine.filter((q) => q.version != null).sort((a, b) => b.version - a.version);
  const latest = versions[0];
  const confirmed = versions.find((q) => q.status === "Bestätigt");
  const legacy = mine.some((q) => q.version == null && q.status === "Bestätigt");
  const confirm = (q: any) => {
    if (q.status !== "Versendet") throw new Error("Ungültiger Statuswechsel der Offertversion");
    write.update(q.id, { status: "Bestätigt", confirmed_at: write.stamp() });
    return q;
  };
  if (qid) {
    const target = versions.find((q) => q.id === qid);
    if (!target) throw new Error("Offertversion nicht gefunden");
    if (action === "send" || target.status === "Bestätigt") return target;
    if (confirmed || legacy) throw new Error("Offerte ist bereits bestätigt");
    if ((latest?.version ?? 0) !== expected) throw new Error("Offerte wurde inzwischen geändert");
    return confirm(target);
  }
  if (!snapshot?.rows || typeof snapshot.totals?.total !== "number") throw new Error("Offertstand unvollständig");
  if (confirmed) {
    if (action !== "send" && content(confirmed.snapshot) === content(snapshot)) return confirmed;
    throw new Error("Offerte ist bereits bestätigt");
  }
  if (action === "secure") {
    if (!legacy || latest) throw new Error("Offerte wurde inzwischen geändert");
  } else if (legacy) throw new Error("Offerte ist bereits bestätigt");
  if (latest?.status === "Versendet" && content(latest.snapshot) === content(snapshot)) return action === "confirm" ? confirm(latest) : latest;
  if ((latest?.version ?? 0) !== expected) throw new Error("Offerte wurde inzwischen geändert");
  const version = (latest?.version ?? 0) + 1;
  const now = write.stamp();
  return write.insert({
    job_id: jobId, status: action === "send" ? "Versendet" : "Bestätigt", total: snapshot.totals.total, version,
    snapshot: { ...snapshot, version }, sent_at: null, confirmed_at: action === "send" ? null : now,
    pdf_path: null, pdf_issued_at: now,
  });
}
