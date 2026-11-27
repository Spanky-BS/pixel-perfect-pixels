import { describe, expect, it } from "vitest";
import { buildServiceNotes } from "./service-billing";

describe("buildServiceNotes", () => {
  it("adds finding and recommendations to the report", () => {
    expect(buildServiceNotes({ abschlussnotiz: "Wasser abgestellt.", befund: "Eckventil undicht.", empfehlungen: ["Trocknungsfirma aufbieten"] }))
      .toBe("Wasser abgestellt.\n\nBefund: Eckventil undicht.\n\nEmpfehlungen:\n- Trocknungsfirma aufbieten");
  });
  it("skips empty parts", () => {
    expect(buildServiceNotes({ befund: " ", empfehlungen: [""] })).toBe("");
  });
});
