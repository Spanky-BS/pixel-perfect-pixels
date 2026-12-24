import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Brand } from "@/components/Brand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { validateResetPassword } from "@/lib/password-reset";

export const Route = createFileRoute("/reset-password")({
  ssr: false,
  head: () => ({ meta: [
    { title: "Neues Passwort – Haustechnik Nordwestschweiz" },
    { name: "description", content: "Passwort für dein bestehendes Haustechnik-Konto sicher zurücksetzen." },
    { property: "og:title", content: "Neues Passwort – Haustechnik Nordwestschweiz" },
    { property: "og:description", content: "Passwort für dein bestehendes Haustechnik-Konto sicher zurücksetzen." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
    { name: "robots", content: "noindex, nofollow" },
  ] }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const [state, setState] = useState<"checking" | "ready" | "invalid" | "done">("checking");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const hash = new URLSearchParams(window.location.hash.slice(1));
    // The SDK validates the recovery tokens and may already have cleared the hash.
    // Never accept an error callback or a different kind of email link.
    if (hash.has("error") || hash.has("error_code") || (hash.has("type") && hash.get("type") !== "recovery")) {
      setState("invalid");
      return;
    }
    supabase.auth.getSession().then(({ data, error }) => {
      if (active) setState(!error && data.session ? "ready" : "invalid");
    }).catch(() => { if (active) setState("invalid"); });
    return () => { active = false; };
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const validation = validateResetPassword(password, confirmation);
    if (validation) { setError(validation); return; }
    if (state !== "ready" || busy) return;
    setBusy(true);
    setError("");
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setPassword("");
      setConfirmation("");
      setState("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passwort konnte nicht gespeichert werden. Fordere bitte einen neuen Link an.");
    } finally { setBusy(false); }
  }

  return (
    <div className="flex min-h-screen flex-col bg-card px-6 pt-safe">
      <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
        <div className="mb-10"><Brand large /></div>
        <h1 className="mb-2 text-xl font-bold">Neues Passwort festlegen</h1>
        {state === "checking" && <p role="status" className="text-sm text-muted-foreground">Link wird geprüft …</p>}
        {state === "invalid" && <>
          <p role="alert" className="text-sm text-muted-foreground">Dieser Link ist ungültig oder abgelaufen. Fordere unter «Passwort vergessen?» einen neuen Link an.</p>
          <Link to="/auth" className="mt-6 inline-flex min-h-12 items-center justify-center rounded-lg bg-primary px-4 font-semibold text-primary-foreground">Zur Anmeldung</Link>
        </>}
        {state === "done" && <>
          <p role="status" className="text-sm">Dein neues Passwort ist gespeichert. Deine Baustellen und Kundendaten bleiben unverändert.</p>
          <Link to="/uebersicht" className="mt-6 inline-flex min-h-12 items-center justify-center rounded-lg bg-primary px-4 font-semibold text-primary-foreground">Zur Übersicht</Link>
        </>}
        {state === "ready" && <form onSubmit={submit} className="mt-4 space-y-4">
          <p className="text-sm text-muted-foreground">Wähle ein neues Passwort mit mindestens 6 Zeichen.</p>
          <div><label htmlFor="new-password" className="field-label">Neues Passwort</label><Input id="new-password" className="h-12 text-base" type="password" autoComplete="new-password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          <div><label htmlFor="confirm-password" className="field-label">Passwort bestätigen</label><Input id="confirm-password" className="h-12 text-base" type="password" autoComplete="new-password" required minLength={6} value={confirmation} onChange={(e) => setConfirmation(e.target.value)} /></div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={busy} className="h-12 w-full text-base font-semibold">{busy ? "Wird gespeichert …" : "Neues Passwort speichern"}</Button>
        </form>}
      </div>
    </div>
  );
}