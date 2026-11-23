/** Extracts worked hours and a short rapport from a spoken sentence (German, Swiss). */
const WORDS: Record<string, number> = {
  ein: 1, eine: 1, einen: 1, eins: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7,
  acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, halbe: 0.5, halb: 0.5,
};

export function parseVoiceTime(text: string): { hours: number | null; note: string } {
  const src = text.trim();
  const unit = "(?:stunden|stunde|std\\.?|h)\\b";
  const num = `(\\d+(?:[.,]\\d+)?|${Object.keys(WORDS).join("|")})`;
  const re = new RegExp(`${num}(?:\\s*(?:und\\s*)?(einhalb|eineinhalb|halb|\\d+\\s*minuten))?\\s*${unit}(?:\\s*(?:und\\s*)?(\\d+)\\s*minuten)?`, "i");
  const m = re.exec(src);
  if (!m) return { hours: null, note: clean(src) };
  const raw = m[1]!.toLowerCase();
  let h = WORDS[raw] ?? Number(raw.replace(",", "."));
  if (raw === "eineinhalb") h = 1.5;
  const extra = m[2]?.toLowerCase();
  if (extra === "einhalb" || extra === "halb") h += 0.5;
  else if (extra === "eineinhalb") h += 1.5;
  else if (extra) h += Number(extra.replace(/\D/g, "")) / 60;
  if (m[3]) h += Number(m[3]) / 60;
  h = Math.round(h * 4) / 4;
  const rest = (src.slice(0, m.index) + " " + src.slice(m.index + m[0].length));
  return { hours: h > 0 && h <= 24 ? h : null, note: clean(rest) };
}

function clean(s: string) {
  let t = s.replace(/\b(heute|ich habe|habe ich|hab|gearbeitet|gemacht)\b/gi, " ").replace(/\s+/g, " ").replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "").trim();
  t = t.replace(/^(und|,)\s*/i, "");
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}
