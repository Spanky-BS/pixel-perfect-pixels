/**
 * Swiss reference prices (CHF, VK excl. MWST) for rough cost estimates.
 * Typical ranges from Swiss wholesale (Sanitas Troesch / Richner for fixtures,
 * Pestalozzi for installation material). Used only for the non-binding Grobkostenschätzung.
 */
export type PriceGuideEntry = {
  label: string;
  keywords: string[];
  section: string;
  low: number;
  high: number;
  /** fixture = complete appliance, part = spare part or accessory, install = installation material, modifier = only decisive alone. */
  kind?: "fixture" | "part" | "install" | "modifier";
  /** Price per metre when the quantity is given in metres. */
  perMeter?: { low: number; high: number };
};

export const PRICE_GUIDE: PriceGuideEntry[] = [
  { label: "Wand-WC komplett", keywords: ["wc", "klosett", "toilette", "wandwc"], section: "Sanitärapparate", low: 650, high: 950, kind: "fixture" },
  { label: "Dusch-WC", keywords: ["duschwc", "aquaclean"], section: "Sanitärapparate", low: 1800, high: 3500, kind: "fixture" },
  { label: "WC-Sitz", keywords: ["sitz", "wcsitz", "toilettensitz", "klosettsitz", "brille", "wcbrille", "wcdeckel", "toilettendeckel"], section: "Sanitärapparate", low: 80, high: 180, kind: "part" },
  { label: "Vorwandelement (z.B. Geberit Duofix)", keywords: ["duofix", "vorwand", "spülkasten", "spuelkasten", "installationselement"], section: "Installationsmaterial", low: 450, high: 650, kind: "fixture" },
  { label: "Vorwandelement (z.B. Geberit Duofix)", keywords: ["unterputz"], section: "Installationsmaterial", low: 450, high: 650, kind: "modifier" },
  { label: "Betätigungsplatte", keywords: ["betätigung", "betaetigung", "drückerplatte", "drueckerplatte", "spültaste"], section: "Sanitärapparate", low: 120, high: 280, kind: "part" },
  { label: "Betätigungsplatte", keywords: ["sigma"], section: "Sanitärapparate", low: 120, high: 280, kind: "modifier" },
  { label: "Waschtisch mit Unterbaumöbel", keywords: ["unterbaumöbel", "unterbaumoebel", "unterbau", "möbel", "moebel", "waschtischmöbel", "waschtischmoebel", "unterschrank"], section: "Sanitärapparate", low: 1200, high: 1900, kind: "fixture" },
  { label: "Waschtisch / Lavabo", keywords: ["waschtisch", "lavabo", "aufsatzbecken", "waschbecken", "becken", "handwaschbecken"], section: "Sanitärapparate", low: 350, high: 750, kind: "fixture" },
  { label: "Spiegelschrank", keywords: ["spiegelschrank"], section: "Sanitärapparate", low: 750, high: 1200, kind: "fixture" },
  { label: "Spiegel", keywords: ["spiegel"], section: "Sanitärapparate", low: 200, high: 500, kind: "fixture" },
  { label: "Dusche bodeneben / Duschwanne", keywords: ["dusche", "duschwanne", "duschtasse", "duschrinne", "duschkabine"], section: "Sanitärapparate", low: 1500, high: 2400, kind: "fixture" },
  { label: "Dusche bodeneben / Duschwanne", keywords: ["bodeneben"], section: "Sanitärapparate", low: 1500, high: 2400, kind: "modifier" },
  { label: "Duschwand Glas", keywords: ["duschwand", "glaswand", "duschtrennwand", "duschabtrennung"], section: "Sanitärapparate", low: 900, high: 1800, kind: "fixture" },
  { label: "Badewanne", keywords: ["badewanne", "wanne"], section: "Sanitärapparate", low: 900, high: 1800, kind: "fixture" },
  { label: "Boiler / Warmwasser", keywords: ["boiler", "wassererwärmer", "wassererwaermer", "warmwasserspeicher"], section: "Sanitärapparate", low: 1400, high: 2800, kind: "fixture" },
  { label: "Duschthermostat / Brause", keywords: ["thermostat", "thermostatmischer", "thermostatarmatur", "thermostatbatterie", "brause", "duschsystem", "regenbrause", "duscharmatur", "duschmischer", "duschbatterie", "brausemischer", "wannenmischer", "badewannenmischer", "wannenarmatur", "badewannenarmatur", "wannenbatterie"], section: "Armaturen", low: 450, high: 750, kind: "part" },
  { label: "Handbrause / Brauseschlauch", keywords: ["handbrause", "brauseschlauch", "duschschlauch", "brausekopf", "brausehalter", "brausestange", "duschstange", "gleitstange"], section: "Armaturen", low: 40, high: 120, kind: "part" },
  { label: "Waschtisch- / Küchenmischer", keywords: ["mischer", "armatur", "einhebel", "batterie", "wasserhahn"], section: "Armaturen", low: 180, high: 350, kind: "part" },
  { label: "Armaturen-Ersatzteil", keywords: ["kartusche", "strahlregler", "perlator", "oberteil"], section: "Armaturen", low: 30, high: 90, kind: "part" },
  { label: "Eckventil", keywords: ["eckventil", "absperr", "ventil", "kugelhahn"], section: "Installationsmaterial", low: 25, high: 45, kind: "part" },
  { label: "Spülkasten-Ersatzteil", keywords: ["füllventil", "fuellventil", "spülventil", "spuelventil", "spülgarnitur", "spuelgarnitur", "ablaufglocke", "heberglocke", "schwimmer"], section: "Installationsmaterial", low: 50, high: 120, kind: "part" },
  { label: "Ablaufgarnitur", keywords: ["ablaufgarnitur", "ablaufventil", "ablaufset", "ablauf", "überlauf", "ueberlauf", "ablaufstopfen"], section: "Installationsmaterial", low: 40, high: 100, kind: "part" },
  { label: "Siphon", keywords: ["siphon", "geruchverschluss", "geruchsverschluss"], section: "Installationsmaterial", low: 35, high: 90, kind: "part" },
  { label: "Anschlussgarnitur / -schlauch", keywords: ["anschlussgarnitur", "anschlussset", "anschlussschlauch", "panzerschlauch", "flexschlauch", "schlauch", "anschlussbogen", "manschette"], section: "Installationsmaterial", low: 20, high: 60, kind: "part" },
  { label: "Komplette Anschlussinstallation", keywords: ["komplettinstallation", "anschlussinstallation", "installationsset", "kompletteinstallation", "kompletteninstallation"], section: "Installationsmaterial", low: 150, high: 300, kind: "install" },
  { label: "Rohre / Leitungsanpassung", keywords: ["rohr", "leitung", "installationsmaterial", "mepla", "mapress", "sanipex", "pex"], section: "Installationsmaterial", low: 80, high: 180, kind: "install", perMeter: { low: 15, high: 35 } },
  { label: "Fitting", keywords: ["fitting", "winkel", "muffe", "kupplung", "übergang", "uebergang", "tstück", "tstueck"], section: "Installationsmaterial", low: 10, high: 30, kind: "part" },
  { label: "Badaccessoire", keywords: ["halter", "handtuchhalter", "papierhalter", "wcrollenhalter", "rollenhalter", "seifenspender", "spender", "bürste", "buerste", "bürstengarnitur", "haken", "accessoire", "ablage", "haltegriff"], section: "Sanitärapparate", low: 30, high: 100, kind: "part" },
  { label: "Ersatzteil", keywords: ["ersatzteil", "reparaturset", "reparatursatz", "anode", "heizstab", "scharnier"], section: "Installationsmaterial", low: 30, high: 100, kind: "part" },
  { label: "Dichtungen / Befestigung", keywords: ["dichtung", "schraube", "befestigung", "dübel", "duebel", "hanf", "silikon", "montageset", "montagematerial", "stockschraube", "rohrschelle", "schelle", "oring"], section: "Kleinmaterial", low: 10, high: 30, kind: "part" },
];

export const FALLBACK = { section: "Installationsmaterial", low: 50, high: 150 };
const FALLBACK_PER_METER = { low: 15, high: 35 };

/** Flat Richtwerte per job when the respective work is mentioned. */
export const FLAT = {
  demontage: { section: "Demontage", low: 600, high: 1100 },
  demontageSmall: { section: "Demontage", low: 60, high: 140 },
};

const norm = (s: string) => s.toLowerCase().replace(/ß/g, "ss");
const tokensOf = (s: string) => norm(s).split(/[^a-z0-9äöüéèà]+/).filter(Boolean);

type Hit = { e: PriceGuideEntry; end: number; len: number };

/** Words that merely contain a keyword by chance. */
const FALSE_FRIENDS = new Set(["apex", "komplex"]);

function keywordHit(token: string, k: string): number {
  if (token === k) return k.length;
  const at = token.lastIndexOf(k);
  if (at < 0) return -1;
  const end = at + k.length;
  const tail = token.slice(end);
  if (k === "sitz" || k === "brille" || k === "haken") return tail === "" || /^(e|en|n)$/.test(tail) ? end : -1;
  if (k.length <= 3) {
    // Short keywords only count as a whole word, a plural or the end of a compound.
    if (at === 0 && /^(s|e|en|n)$/.test(tail)) return end;
    if (k === "wc" && at > 0 && (tail === "" || tail === "s")) return end;
    if (k === "pex" && at === 0 && /^(rohr|leitung)/.test(tail)) return end;
    return -1;
  }
  return end;
}

function tokenHit(token: string): Hit | null {
  if (FALSE_FRIENDS.has(token)) return null;
  let best: Hit | null = null;
  for (const e of PRICE_GUIDE) {
    for (const k of e.keywords) {
      const end = keywordHit(token, k);
      if (end < 0) continue;
      // German compounds: the last part names the object ("Waschtischarmatur" is an Armatur).
      if (!best || end > best.end || (end === best.end && k.length > best.len)) best = { e, end, len: k.length };
    }
  }
  return best;
}

const rank = (e: PriceGuideEntry) => (e.kind === "part" ? 3 : e.kind === "fixture" ? 2 : e.kind === "install" ? 1 : 0);

function matchSegment(segment: string): PriceGuideEntry | null {
  const tokens = tokensOf(segment);
  const hits: Hit[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const next = tokens[i + 1];
    if (next) {
      const joined = t + next;
      const pair = PRICE_GUIDE.find((e) => e.keywords.includes(joined));
      if (pair) {
        hits.push({ e: pair, end: joined.length, len: joined.length });
        i++;
        continue;
      }
    }
    const hit = tokenHit(t);
    if (hit) hits.push(hit);
  }
  if (!hits.length) return null;
  const top = Math.max(...hits.map((h) => rank(h.e)));
  const group = hits.filter((h) => rank(h.e) === top);
  if (top === 2) {
    const furniture = group.find((h) => h.e.label === "Waschtisch mit Unterbaumöbel");
    if (furniture) return furniture.e;
    const specific = group.find((h) => h.e.label === "Dusch-WC" || h.e.label === "Spiegelschrank" || h.e.label === "Duschwand Glas");
    return (specific ?? group[0]!).e;
  }
  if (top === 3) {
    // A spare part for a part ("Dichtung Siphon", "Kartusche Armatur") is the spare part.
    const spare = group.find((h) => SPARE_LABELS.has(h.e.label));
    if (spare) return spare.e;
    const shower = group.find((h) => h.e.label === "Handbrause / Brauseschlauch") ?? group.find((h) => h.e.label === "Duschthermostat / Brause");
    if (shower && group.every((h) => h.e.section === "Armaturen")) return shower.e;
    const valve = group.find((h) => h.e.label === "Spülkasten-Ersatzteil" || h.e.label === "Ablaufgarnitur");
    if (valve && group.every((h) => h.e.label === valve.e.label || h.e.label === "Eckventil")) return valve.e;
    return group[0]!.e;
  }
  return group[0]!.e;
}

const SPARE_LABELS = new Set(["Dichtungen / Befestigung", "Armaturen-Ersatzteil", "Ersatzteil"]);

const ROOM_RE = /\b(bad|badezimmer|gäste|gaeste|gäste-?wc|gaeste-?wc|wc|dusche|küche|kueche|keller|og|eg|dg|ug|obergeschoss|erdgeschoss|dachgeschoss|untergeschoss|stock|etage|wohnung|zimmer|raum|links|rechts|oben|unten)\b/i;
const QUALIFIER_RE = /\s(?:für|fuer|zum|zur|passend\s+(?:zu|für|fuer)|mit|inkl\.?|inklusive|incl\.?|ohne|samt|sowie|und|bei|am|an|im|in|vom|von|des|der)\s|\s[+/&]\s|,|;/;

/** The reference price for the object a description names. */
export function matchGuide(text: string): PriceGuideEntry | null {
  let t = ` ${norm(text).trim()} `;
  // Room labels before or after the object do not decide the price.
  const outside = t.replace(/\([^)]*\)|\[[^\]]*\]/g, " ");
  if (outside !== t && matchSegment(outside)) t = outside;
  const prefix = t.match(/^\s*([^:–—]{1,40}?)\s*(?::|\s[–—-]\s)\s*(.+)$/);
  if (prefix && ROOM_RE.test(prefix[1]!) && matchSegment(prefix[2]!)) t = ` ${prefix[2]!} `;

  const parts = t.split(QUALIFIER_RE).map((p) => p.trim()).filter(Boolean);
  let head: PriceGuideEntry | null = null;
  let headIndex = -1;
  for (let i = 0; i < parts.length; i++) {
    head = matchSegment(parts[i]!);
    if (head) { headIndex = i; break; }
  }
  if (!head) return null;
  const rest = parts.slice(headIndex + 1).map(matchSegment);
  if (head.label === "Waschtisch / Lavabo" && /\s(mit|inkl\.?|inklusive|incl\.?|samt|und)\s|\s\+\s/.test(t)) {
    const furniture = rest.find((e) => e?.label === "Waschtisch mit Unterbaumöbel");
    if (furniture) return furniture;
  }
  if (head.kind === "modifier") {
    const concrete = rest.find((e) => e && e.kind !== "modifier");
    if (concrete) return concrete;
  }
  return head;
}

const entry = (label: string) => PRICE_GUIDE.find((e) => e.label === label)!;

/** Description first; the category only helps when the description names no known object. */
export function guideFor(description: string, category?: string | null): { entry: PriceGuideEntry | null; uncertain: boolean } {
  const cat = norm(category ?? "").trim();
  const own = matchGuide(description);
  if (own) {
    if (own.kind === "fixture" || own.kind === "modifier") {
      if (cat.startsWith("ersatzteil")) return { entry: entry("Ersatzteil"), uncertain: true };
      if (cat.startsWith("befestigung") || cat === "kleinmaterial") return { entry: entry("Dichtungen / Befestigung"), uncertain: true };
    }
    return { entry: own, uncertain: false };
  }
  if (!cat || cat === "sonstiges" || cat === "installation") return { entry: null, uncertain: true };
  if (cat === "kleinmaterial" || cat.startsWith("befestigung")) return { entry: entry("Dichtungen / Befestigung"), uncertain: true };
  if (cat.startsWith("ersatzteil")) return { entry: entry("Ersatzteil"), uncertain: true };
  const byCat = matchGuide(cat);
  return { entry: byCat, uncertain: true };
}

const mid = (r: { low: number; high: number }) => (r.low + r.high) / 2;

export type GuideMaterial = { description: string; quantity: number; unit?: string | null | undefined; category?: string | null | undefined; lowConfidence?: boolean | undefined };
export type GuideLabour = { description: string; hours: number; hourly_rate: number; legacy?: boolean | undefined; lowConfidence?: boolean | undefined };

export type GuideLine = { section: string; label: string; detail: string; amount: number; uncertain?: boolean };

const DEMO_RE = /demont|rückbau|rueckbau|abbruch|entleer|verzapf/i;
const DISPOSAL_RE = /entsorg|abtransport|mulde/i;
/** Work that contains both removal and (re)installation, e.g. "Demontage und Remontage". */
const REMOUNT_RE = /remont|wiedermont|wieder\s*mont|wiederanschl|wieder\s*anschl|neu\s*mont|und\s+montage/i;
/** Share of a combined line that counts as Demontage; the rest is Arbeitsaufwand. */
export const DEMO_SHARE = 0.4;
/** Disposal fees: flat for the usual removal, less for small parts, more for many appliances. */
export const DISPOSAL = { flat: 350, small: 40, included: 2, perExtra: 100 };
/** Vehicle fee per started 8-hour working day. */
export const VEHICLE = { perDay: 50, hoursPerDay: 8 };
/** Kleinmaterial and Reserve as share of the running total. */
export const SMALL_MATERIAL_RATE = 0.05;
export const RESERVE_RATE = 0.1;
export const RESERVE_SECTION = "Reserve / Unvorhergesehenes";

/** "Demontage 2 x WC" -> 2; falls back to 1. */
export function partsIn(text: string): number {
  const m = text.match(/(\d+(?:[.,]\d+)?)\s*(?:x|×|stk|stück)\b/i);
  return m ? Math.max(1, Math.round(Number(m[1]!.replace(",", ".")))) : 1;
}

const q4 = (h: number) => Math.round(h * 4) / 4;
const positive = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/** "Demontage und Remontage von 1 Pissoir" -> "1 Pissoir" */
export function splitObject(description: string): string {
  const von = description.match(/\bvon\s+(.+)$/i);
  if (von?.[1]) return von[1].trim();
  return description
    .replace(/\b(demontage|rückbau|rueckbau|remontage|wiedermontage|montage|wiederanschluss|anschluss|befüllung|und|sowie)\b/gi, "")
    .replace(/[,]+/g, " ").replace(/\s+/g, " ").trim() || description;
}

export type GuideRates = { vehiclePerDay?: number; smallMaterialPct?: number };

const isMeter = (unit?: string | null) => /^(m|lm|lfm|lfdm|meter|laufmeter|mtr)\.?$/i.test((unit ?? "").trim());
const isFlatUnit = (unit?: string | null) => /^(pauschal|pausch|psch|pauschale|global)\.?$/i.test((unit ?? "").trim());

/** Lines the estimate already adds by itself. */
const OWN_VEHICLE_RE = /^(fahrzeugpauschale|fahrzeug|anfahrt|an- und rückfahrt|fahrtkosten|wegpauschale)\b/i;
const OWN_RESERVE_RE = /^(reserve|unvorhergesehenes|reserve\s*\/\s*unvorhergesehenes)\b/i;
const OWN_SMALL_RE = /^(kleinmaterial|kleinteile|verbrauchsmaterial)\b/i;

function removedMaterial(description: string) {
  const d = norm(description).trim();
  if (/demont|rückbau|rueckbau/.test(d)) return true;
  return /^(alt|alte[srn]?)\b/.test(d) || (/\balte[srn]?\b/.test(d) && !/\b(neu|neue[srn]?|ersatz|statt|anstelle)\b/.test(d));
}

/** True when a material only gets a rough guess instead of a fitting reference price. */
export function uncertainPrice(m: GuideMaterial): boolean {
  const d = m.description.trim();
  if (removedMaterial(d) || OWN_VEHICLE_RE.test(d) || OWN_RESERVE_RE.test(d) || OWN_SMALL_RE.test(d)) return false;
  if (DISPOSAL_RE.test(d) && !matchGuide(d)) return false;
  const { entry: g, uncertain } = guideFor(d, m.category);
  return uncertain || (isMeter(m.unit) && !g?.perMeter);
}

/** Every material/labour line with the section and amount it contributes to the estimate. */
export function breakdownFromGuide(materials: GuideMaterial[], labour: GuideLabour[], rates: GuideRates = {}): GuideLine[] {
  const perDay = rates.vehiclePerDay ?? VEHICLE.perDay;
  const smallRate = rates.smallMaterialPct != null ? rates.smallMaterialPct / 100 : SMALL_MATERIAL_RATE;
  const lines: GuideLine[] = [];
  let demolitionMentioned = false;
  let demolitionHours = 0;
  let totalHours = 0;
  let disposalLabour = false;
  let largeMaterial = 0;
  let largeLabour = 0;
  let smallRemoved = 0;
  let unknownRemoved = false;
  const removed = (description: string, count: number, from: "material" | "labour") => {
    const g = matchGuide(description);
    if (!g || g.kind === "install") unknownRemoved = true;
    else if (g.kind === "part") smallRemoved += count;
    else if (from === "material") largeMaterial += count;
    else largeLabour += count;
  };
  for (const m of materials) {
    const description = m.description.trim();
    if (removedMaterial(description)) {
      demolitionMentioned = true;
      removed(description, Math.max(1, Math.round(positive(m.quantity))), "material");
      continue;
    }
    if (OWN_VEHICLE_RE.test(description) || OWN_RESERVE_RE.test(description) || OWN_SMALL_RE.test(description)) continue;
    if (DISPOSAL_RE.test(description) && !matchGuide(description)) {
      disposalLabour = true;
      continue;
    }
    const { entry: g, uncertain } = guideFor(description, m.category);
    const raw = Number(m.quantity);
    const qty = isFlatUnit(m.unit) ? 1 : Number.isFinite(raw) && raw >= 0 ? raw : 1;
    const meter = isMeter(m.unit);
    const range = meter ? g?.perMeter ?? FALLBACK_PER_METER : g ?? FALLBACK;
    const unit = mid(range);
    const unsure = uncertain || (meter && !g?.perMeter) || !!m.lowConfidence;
    const source = !g ? "unsichere Schätzung, kein Richtwert"
      : meter && !g.perMeter ? `unsichere Schätzung je Meter, ${g.label}`
      : uncertain ? `unsicher, nach Kategorie ${g.label}`
      : `Richtwert ${g.label}${m.lowConfidence ? ", Angabe unsicher" : ""}`;
    lines.push({
      section: g?.section ?? FALLBACK.section,
      label: m.description,
      detail: `${qty}${meter ? " m" : ""} × ${Math.round(unit)} CHF (${source})`,
      amount: Math.round(unit * qty),
      ...(unsure ? { uncertain: true } : {}),
    });
  }
  const seen = new Set<string>();
  for (const l of labour) {
    const description = l.description.trim();
    if (OWN_VEHICLE_RE.test(description) || OWN_RESERVE_RE.test(description)) continue;
    // Older projects could hold the same work twice from repeated AI runs.
    if (l.legacy) {
      const key = description.toLowerCase().replace(/[^a-z0-9äöü]+/g, "");
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const hours = positive(l.hours);
    const rate = positive(l.hourly_rate);
    totalHours += hours;
    const note = l.lowConfidence ? " (Angabe unsicher)" : "";
    const flag = l.lowConfidence ? { uncertain: true } : {};
    // Disposal work hours (loading/transport) count as normal labour; fees are the flat Entsorgung.
    const disposal = DISPOSAL_RE.test(description);
    const demo = !disposal && DEMO_RE.test(description);
    if (disposal) {
      disposalLabour = true;
      if (matchGuide(description)) removed(description, partsIn(description), "labour");
    }
    if (demo) {
      demolitionMentioned = true;
      removed(description, partsIn(description), "labour");
    }
    if (demo && REMOUNT_RE.test(description) && hours > 0) {
      const dh = q4(hours * DEMO_SHARE);
      const mh = hours - dh;
      demolitionHours += dh;
      const obj = splitObject(description);
      lines.push({ section: "Demontage", label: `Demontage ${obj}`, detail: `${dh} h × ${rate} CHF (Anteil Demontage von ${hours} h)${note}`, amount: Math.round(dh * rate), ...flag });
      lines.push({ section: "Arbeitsaufwand", label: `Montage ${obj}`, detail: `${mh} h × ${rate} CHF (Anteil Montage von ${hours} h)${note}`, amount: Math.round(mh * rate), ...flag });
      continue;
    }
    const section = demo ? "Demontage" : "Arbeitsaufwand";
    lines.push({ section, label: l.description, detail: `${hours} h × ${rate} CHF${note}`, amount: Math.round(hours * rate), ...flag });
    if (demo && hours > 0) demolitionHours += hours;
  }
  const largeRemoved = Math.max(largeMaterial, largeLabour);
  const onlySmall = smallRemoved > 0 && largeRemoved === 0 && !unknownRemoved;
  if (demolitionMentioned && demolitionHours === 0) {
    lines.push({
      section: FLAT.demontage.section,
      label: onlySmall ? "Demontage bestehender Teile" : "Demontage bestehender Apparate",
      detail: "Pauschale (keine Demontage-Stunden erfasst)",
      amount: mid(onlySmall ? FLAT.demontageSmall : FLAT.demontage),
      uncertain: true,
    });
  }
  if (demolitionMentioned || disposalLabour) {
    const extra = Math.max(0, largeRemoved - DISPOSAL.included);
    const amount = onlySmall ? DISPOSAL.small : DISPOSAL.flat + extra * DISPOSAL.perExtra;
    const detail = onlySmall ? "Pauschale für Kleinteile (Gebühren)" : extra ? `Pauschale ${DISPOSAL.flat} CHF + ${extra} × ${DISPOSAL.perExtra} CHF (Gebühren)` : "Pauschale (Gebühren)";
    lines.push({ section: "Entsorgung", label: "Entsorgung demontierter Teile", detail, amount });
  }
  if (totalHours > 0) {
    const days = Math.ceil(totalHours / VEHICLE.hoursPerDay);
    lines.push({ section: "Fahrzeugpauschale", label: "Fahrzeugpauschale", detail: `${days} Tag(e) × ${perDay} CHF (je ${VEHICLE.hoursPerDay} h, total ${totalHours} h)`, amount: days * perDay });
  }
  const sum = () => lines.reduce((s, x) => s + x.amount, 0);
  const listed = lines.filter((x) => x.section === "Kleinmaterial").reduce((s, x) => s + x.amount, 0);
  const base = sum() - listed;
  if (base > 0) {
    const flat = Math.max(0, Math.round(base * smallRate) - listed);
    if (flat > 0 || !listed) {
      const offset = listed ? `, abzüglich ${listed} CHF erfasstes Kleinmaterial` : "";
      lines.push({ section: "Kleinmaterial", label: "Kleinmaterial pauschal", detail: `${Math.round(smallRate * 1000) / 10}% von CHF ${base}${offset}`, amount: flat });
    }
  }
  const withSmall = sum();
  if (withSmall > 0) {
    lines.push({ section: RESERVE_SECTION, label: "Reserve", detail: `${RESERVE_RATE * 100}% von CHF ${withSmall}`, amount: Math.round(withSmall * RESERVE_RATE) });
  }
  return lines;
}

/** Returns amount per estimate section, pre-filled from reference prices. */
export function estimateFromGuide(materials: GuideMaterial[], labour: GuideLabour[], rates: GuideRates = {}) {
  const out: Record<string, number> = {};
  for (const l of breakdownFromGuide(materials, labour, rates)) out[l.section] = (out[l.section] ?? 0) + l.amount;
  for (const k of Object.keys(out)) out[k] = Math.round(out[k] ?? 0);
  return out;
}
