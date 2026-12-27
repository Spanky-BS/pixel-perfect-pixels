/**
 * Turns position descriptions into catalogue search terms and ranks hits by the original properties.
 * Pure: no network and no AI.
 */
import { candidateText, compareFeatures, productFeatures, sameUnit, stripPositionTags, wordCoverage } from "@/lib/product-match";
import type { CatalogHit } from "./catalog";

export const MAX_QUERY = 80;

const FILLER = new Set([
  "und", "oder", "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "einer", "eines", "ca", "circa", "zirka",
  "neu", "neue", "neuer", "neues", "neuen", "bestehend", "bestehende", "bestehender", "bestehenden", "vorhanden", "vorhandene", "vorhandener",
  "lieferung", "liefern", "montage", "montieren", "ersatz", "ersetzen", "ersetzt", "austausch", "austauschen", "tausch", "tauschen",
  "wechsel", "wechseln", "installation", "installieren", "einbau", "einbauen", "anschliessen", "material", "position",
  "komplett", "komplette", "kompletter", "passend", "passende", "passender", "passendes", "diverse", "diverses", "divers", "diverser",
  "breite", "breit", "höhe", "hoch", "tiefe", "tief", "länge", "lang", "durchmesser", "grösse", "dimension", "ausführung", "farbe",
  "typ", "modell", "marke", "stk", "stück", "st", "x", "pro", "je", "im", "in", "am", "an", "auf", "beim", "bei", "zu", "zum", "zur",
  "von", "vom", "als", "sowie", "etc", "usw", "evtl", "eventuell", "ggf", "optional", "ca.", "mm", "cm", "m", "meter", "ml", "cl", "dl", "liter", "kg", "gramm", "kw", "watt", "bar", "grad", "zoll", "dn", "pn", "pkg", "pack",
]);

const CUT = /\s(?:durch|gegen|inkl\.?|inklusive|incl\.?|mit|ohne|für|fuer|aus|gemäss|gemaess|nach|laut|analog|ähnlich|wie|oder|bzw\.?|z\.?\s?b\.?)\s/i;

const BRANDS = new Set([
  "geberit", "laufen", "grohe", "hansgrohe", "kwc", "similor", "viega", "uponor", "kaldewei", "duravit", "hansa", "nussbaum", "jrg",
  "arwa", "hutterer", "leca", "ideal", "standard", "villeroy", "boch", "keramag", "schmidlin", "sanit", "tece", "rehau", "wavin",
  "sanha", "mapress", "mepla", "flowfit", "sanipex", "gf", "+gf+", "ostendorf", "schell", "kemper", "syr", "judo", "bwt", "dornbracht",
  "axor", "kludi", "franke", "blanco", "viega", "roth", "purmo", "zehnder", "buderus", "viessmann", "vaillant", "stiebel", "eltron",
  "hewi", "keuco", "emco", "bodenschatz", "nicoll", "wedi", "schlüter", "otto", "sika", "würth", "fischer", "hilti", "rothenberger",
  "ridgid", "wilo", "grundfos", "danfoss", "heimeier", "oventrop", "caleffi", "watts", "honeywell", "resideo", "belimo", "siemens",
  "aquaclean", "monolith", "duofix", "gis", "sigma", "kombifix",
]);
const SERIES = new Set(["mapress", "mepla", "flowfit", "sanipex", "aquaclean", "monolith", "duofix", "gis", "sigma", "kombifix", "axor"]);

const PROPERTY = /^(weiss|weiß|schwarz|chrom|verchromt|gold|anthrazit|grau|silber|nickel|vernickelt|bronze|messing|kupfer|edelstahl|inox|chromstahl|keramik|acryl|kunststoff|matt|glänzend|gebürstet|poliert|rund|eckig|oval|links|rechts|horizontal|vertikal|wandhängend|wandmontiert|stehend|unterputz|aufputz|up|ap|pe|pp|pvc|pex|klein|gross|groß|modern|klassisch)(e|er|es|en|em)?$/i;

type Parts = { head: string[]; brand: string[]; series: string[]; props: string[]; size: string | null; rest: string[] };

const clean = (s: string) => s.replace(/[«»“”„]/g, " ").replace(/\s+/g, " ").trim();

function sizeToken(text: string): string | null {
  const t = text.replace(/[″”“]/g, '"');
  const inch = t.match(/(?<![\d/])((?:\d\s+)?\d\/\d{1,2})(?![\d/])/);
  if (inch) return inch[1]!;
  const dn = t.match(/\bdn\s*(\d{1,4})\b/i);
  if (dn) return `DN ${dn[1]}`;
  const dim = t.match(/(?:^|[\s(døØ⌀=])(\d{1,4}(?:[.,]\d+)?)\s*(?:[x×]\s*\d+(?:[.,]\d+)?\s*)*(?:mm|cm|m|l|liter|kg|ml)\b/i);
  if (dim) return dim[1]!.replace(",", ".");
  const d = t.match(/\bd(\d{2,3})\b/i);
  if (d) return d[1]!;
  const bare = t.match(/(?:^|\s)(\d{2,4})(?=\s|$|,)/);
  return bare ? bare[1]! : null;
}

function words(text: string) {
  return text
    .replace(/[()[\]{},;:]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}+]+|[^\p{L}\p{N}+]+$/gu, ""))
    .filter((w) => w.length >= 2 && /\p{L}/u.test(w) && !FILLER.has(w.toLowerCase()) && !/^\d/.test(w) && !/^(dn|d|m|g|r)\d/i.test(w));
}

function parts(text: string, brandHint?: string | null): Parts {
  let base = clean(stripPositionTags(text)).replace(/^\d+(?:[.,]\d+)?\s*(?:x|×|stk\.?|stück)\s+/i, "");
  // A trailing note such as "(Kinderzimmer)" is not part of the search term unless it names a property.
  const tail = base.match(/\s*\(([^()]*)\)\s*$/);
  if (tail && tail.index) {
    const f = productFeatures(tail[1]!);
    const known = words(tail[1]!).some((w) => BRANDS.has(w.toLowerCase()) || PROPERTY.test(w));
    if (!known && !Object.keys(f.sizes).length && !Object.keys(f.variants).length && !f.models.size && !f.pack) base = base.slice(0, tail.index).trim();
  }
  const firstClause = base.split(/[,;]|\s[-–]\s/)[0] ?? base;
  const cut = ` ${firstClause} `.split(CUT)[0]!.trim();
  const main = words(cut).length ? cut : base;
  const hint = words(brandHint ?? "");
  const isBrand = (w: string) => BRANDS.has(w.toLowerCase()) || hint.some((h) => h.toLowerCase() === w.toLowerCase());
  const brand: string[] = [...hint];
  const series: string[] = [];
  const head: string[] = [];
  const props: string[] = [];
  for (const w of words(main)) {
    const lw = w.toLowerCase();
    if (SERIES.has(lw)) series.push(w);
    else if (isBrand(w)) { if (!brand.some((b) => b.toLowerCase() === lw)) brand.push(w); }
    else if (PROPERTY.test(lw)) props.push(w);
    else head.push(w);
  }
  const rest = words(base).filter((w) => ![...head, ...brand, ...series, ...props].some((x) => x.toLowerCase() === w.toLowerCase()));
  for (const w of rest) {
    const lw = w.toLowerCase();
    if (SERIES.has(lw)) series.push(w);
    else if (isBrand(w)) brand.push(w);
    else if (PROPERTY.test(lw)) props.push(w);
  }
  return { head, brand, series, props, size: sizeToken(base), rest };
}

const join = (...items: Array<string | null | undefined>) => {
  const seen = new Set<string>();
  return items.filter((x): x is string => !!x && !!x.trim()).filter((x) => {
    const k = x.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).join(" ").slice(0, MAX_QUERY).trim();
};

const looksLikeArticle = (q: string) => /^[\w.\-/]+$/.test(q.trim()) && /\d{4,}/.test(q.replace(/[.\-/]/g, ""));

/** Short search term for an existing position. The position's own description stays untouched. */
export function positionQuery(input: { description: string; brand?: string | null | undefined; dimensions?: string | null | undefined; finish?: string | null | undefined }) {
  const description = clean(input.description);
  if (!description) return "";
  if (looksLikeArticle(description)) return description.slice(0, MAX_QUERY);
  const p = parts(description, input.brand);
  const size = (input.dimensions && sizeToken(` ${input.dimensions}`)) || p.size;
  const head = p.head.slice(0, 2);
  if (!head.length && !p.series.length) return join(p.brand[0], p.rest[0] ?? p.props[0], size) || description.slice(0, MAX_QUERY);
  if (p.series.length) {
    const model = p.head.find((w) => /\d/.test(w));
    return join(p.brand[0], p.series[0], model ?? (p.brand.length ? null : head[0]), model ? null : size);
  }
  return join(p.brand[0], ...head.slice(0, p.brand.length ? 1 : 2), size ?? (head.length < 2 && !p.brand.length ? p.props[0] : null));
}

/** The original term followed by at most two shorter fallbacks. */
export function catalogQueries(q: string): string[] {
  const original = clean(q);
  if (looksLikeArticle(original)) return [original.slice(0, MAX_QUERY)];
  const p = parts(original);
  const core = p.head[0] ?? p.series[0] ?? p.brand[0] ?? p.rest[0] ?? null;
  const first = original.length <= MAX_QUERY ? original : positionQuery({ description: original });
  const out = [first];
  if (!core) return out;
  const lead = p.series[0] ?? core;
  const second = p.series[0] ? (p.brand[0] ?? p.head[0]) : (p.brand[0] ?? p.head[1]);
  const middle = p.size ? join(lead, p.size) : second ? join(lead, second) : p.props[0] ? join(lead, p.props[0]) : null;
  const last = core.length >= 3 ? (p.series[0] ?? core) : null;
  for (const next of [middle, last]) {
    if (!next || next.length < 2) continue;
    const prev = out[out.length - 1]!;
    const key = (v: string) => v.toLowerCase().split(" ").sort().join(" ");
    if (out.some((o) => key(o) === key(next))) continue;
    if (next.split(" ").length > prev.split(" ").length) continue;
    out.push(next);
  }
  return out;
}

/** Puts hits that share the wanted properties first. Nothing is removed or invented. */
export function rankHits<T extends Pick<CatalogHit, "productName" | "description" | "manufacturer"> & Partial<Pick<CatalogHit, "priceUnit">>>(hits: T[], context: string, unit?: string | null): T[] {
  if (!context.trim() || hits.length < 2) return hits;
  const wanted = productFeatures(context);
  const p = parts(context);
  const coreWord = p.head[0] ?? p.series[0] ?? "";
  const core = productFeatures(coreWord).words;
  const wantsAccessory = /\b(für|fuer|zu|zum|zur)\b/i.test(stripPositionTags(context).split(/[,;]/)[0] ?? "");
  return hits
    .map((hit, i) => {
      const name = [hit.productName, hit.manufacturer].filter(Boolean).join(" ");
      const nameF = productFeatures(name);
      const f = productFeatures(candidateText({ name, description: hit.description }));
      const cmp = compareFeatures(wanted, f);
      let score = wordCoverage(wanted.words, nameF.words) * 2 + wordCoverage(wanted.words, f.words) * 0.5 + Math.min(cmp.shared, 4) * 0.4;
      if (core.length) {
        // Accessories name the wanted product only after "für" or inside a compound.
        const [own = "", ...after] = hit.productName.split(/\s(?:für|fuer|zu|zum|zur|auf)\s/i);
        const ownWords = productFeatures(own).words;
        if (wordCoverage(core, ownWords) === 1) {
          score += 3;
          if (wordCoverage(core, ownWords.slice(0, core.length)) === 1) score += 0.5;
          if (!wantsAccessory && ownWords.some((w) => /^(set|sets|element|elemente|zubehoer)$/.test(w) && !wanted.words.includes(w))) score -= 2;
        } else if (core.length === 1 && ownWords.some((w) => w.endsWith(core[0]!) || w.endsWith(`${core[0]}e`))) score += 2;
        else if (after.length && wordCoverage(core, productFeatures(after.join(" ")).words) === 1) score += 0.5;
        else if (wordCoverage(core, f.words) === 1) score += 0.25;
      }
      if (cmp.conflict && cmp.conflict !== "Verpackung") score -= 2;
      else if (cmp.missing === "Dimension" && !cmp.shared) score -= 0.5;
      if (unit && hit.priceUnit && sameUnit(unit, hit.priceUnit)) score += 1;
      return { hit, i, score };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.hit);
}
