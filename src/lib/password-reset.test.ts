import { describe, expect, it } from "vitest";
import { validateResetPassword } from "./password-reset";

describe("Passwort zurücksetzen", () => {
  it("verhindert ein zu kurzes Passwort", () => {
    expect(validateResetPassword("kurz", "kurz")).toBe("Das Passwort muss mindestens 6 Zeichen lang sein.");
  });
  it("verhindert unterschiedliche Bestätigungen", () => {
    expect(validateResetPassword("neues-passwort", "anderes-passwort")).toBe("Die Passwörter stimmen nicht überein.");
  });
  it("akzeptiert übereinstimmende Passwörter ab sechs Zeichen", () => {
    expect(validateResetPassword("abcdef", "abcdef")).toBeNull();
  });
});