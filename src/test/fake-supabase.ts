/** Minimal in-memory stand-in for the Supabase client, for server-side AI tests. */
type Row = Record<string, unknown>;

export function fakeSupabase(tables: Record<string, Row[]>, files: Record<string, Blob | null> = {}) {
  let seq = 0;
  let clock = Date.parse("2026-12-27T10:00:00Z");
  const tick = () => new Date((clock += 1000)).toISOString();
  const downloads: string[] = [];

  function from(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: unknown;
    let order: { col: string; asc: boolean } | null = null;
    let max = Infinity;
    let single = false;
    const rows = () => (tables[table] ??= []);
    const exec = () => {
      let hit = rows().filter((r) => filters.every((f) => f(r)));
      if (op === "insert") {
        const list = (Array.isArray(payload) ? payload : [payload]) as Row[];
        hit = list.map((r) => ({ id: `${table}-${++seq}`, created_at: tick(), ...structuredClone(r) }));
        rows().push(...hit);
      } else if (op === "update") {
        for (const r of hit) {
          Object.assign(r, payload);
          if (table === "voice_notes") r["updated_at"] = tick();
        }
      } else if (op === "delete") {
        tables[table] = rows().filter((r) => !hit.includes(r));
      } else {
        if (order) {
          const { col, asc } = order;
          hit = [...hit].sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (asc ? 1 : -1));
        }
        hit = hit.slice(0, max);
      }
      const data = structuredClone(hit);
      return { data: single ? (data[0] ?? null) : data, error: null };
    };
    const chain = {
      select: () => chain,
      insert: (p: unknown) => ((op = "insert"), (payload = p), chain),
      update: (p: unknown) => ((op = "update"), (payload = p), chain),
      delete: () => ((op = "delete"), chain),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), chain),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), chain),
      in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), chain),
      order: (col: string, o?: { ascending?: boolean }) => ((order ??= { col, asc: o?.ascending !== false }), chain),
      limit: (n: number) => ((max = n), chain),
      range: () => chain,
      maybeSingle: () => ((single = true), chain),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve().then(exec).then(resolve, reject),
    };
    return chain;
  }

  const storage = {
    from: () => ({
      download: async (path: string) => {
        downloads.push(path);
        const file = files[path];
        return file ? { data: file, error: null } : { data: null, error: { message: "not found" } };
      },
    }),
  };
  return { client: { from, storage } as never, tables, files, downloads };
}
