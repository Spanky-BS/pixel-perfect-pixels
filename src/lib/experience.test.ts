import { describe, expect, it } from "vitest";
import { NO_EXPERIENCE, buildPastJobs, experienceBlock, experienceLine, rankSimilar } from "./experience";

const rows = {
  jobs: [
    { id: "p1", title: "Badsanierung Müller", job_type: "project" },
    { id: "p2", title: "Küche Meier", job_type: "project" },
    { id: "s1", title: "Boiler entkalken", job_type: "service" },
    { id: "s2", title: "Siphon verstopft", job_type: "service" },
  ],
  labourItems: [
    { id: "l1", job_id: "p1", description: "Montage 1 x Wand-WC", hours: 2, source: "ai" },
    { id: "l2", job_id: "p1", description: "Demontage Badewanne", hours: 2, source: "ai" },
    { id: "l3", job_id: "p1", description: "Leitung im Schacht ersetzen", hours: 0, source: "execution" },
    { id: "l4", job_id: "p2", description: "Küchenmischer montieren", hours: 1, source: "manual" },
  ],
  timeEntries: [
    { job_id: "p1", hours: 5, labour_item_id: null },
    { job_id: "p1", hours: 1.5, labour_item_id: "l3" },
  ],
  serviceLabour: [{ job_id: "s1", description: "Boiler entkalkt und Anode ersetzt", hours: 2.5 }],
};

describe("Erfahrung aus abgeschlossenen Aufträgen", () => {
  const past = buildPastJobs(rows);

  it("zählt nur Aufträge mit effektiv erfassten Stunden", () => {
    expect(past.map((j) => j.id)).toEqual(["p1", "s1"]);
  });

  it("stellt offerierte und effektive Stunden gegenüber und führt Zusatzarbeit separat", () => {
    const p1 = past[0]!;
    expect(p1.plannedHours).toBe(4);
    expect(p1.actualHours).toBe(6.5);
    expect(p1.extras).toEqual([{ description: "Leitung im Schacht ersetzen", hours: 1.5 }]);
    const line = experienceLine({ ...p1, ref: "A1", score: 1 });
    expect(line).toContain("offeriert 4 h, effektiv gearbeitet 6.5 h (+63 %)");
    expect(line).toContain("Leitung im Schacht ersetzen 1.5 h");
  });

  it("findet vergleichbare Aufträge über den Gegenstand, nicht über Wörter wie Montage", () => {
    expect(rankSimilar("Neues Wand-WC und Badewanne raus", past).map((j) => j.id)).toEqual(["p1"]);
    expect(rankSimilar("Montage Heizkörper im Keller", past)).toEqual([]);
    expect(rankSimilar("Boiler entkalken bei Familie Keller", past)[0]?.ref).toBe("A1");
  });

  it("behauptet ohne vergleichbaren Auftrag keinen Vergleich", () => {
    expect(experienceBlock([])).toBe(NO_EXPERIENCE);
    expect(experienceBlock(rankSimilar("Gartenventil", past))).toBe(NO_EXPERIENCE);
  });
});
