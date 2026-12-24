import { createFileRoute, useNavigate, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable/index";
import { Brand } from "@/components/Brand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const Route = createFileRoute("/auth")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>): { next?: string | undefined } => ({
    next: ((n) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") ? n : undefined))(s["next"]) as string | undefined,
  }),
  head: () => ({
    meta: [
      { title: "Anmelden – Haustechnik Nordwestschweiz" },
      { name: "description", content: "Anmeldung zur Baustellen-App von Haustechnik Nordwestschweiz." },
      { property: "og:title", content: "Anmelden – Haustechnik Nordwestschweiz" },
      { property: "og:description", content: "Anmeldung zur Baustellen-App von Haustechnik Nordwestschweiz." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  beforeLoad: async ({ search }) => {
    if (new URLSearchParams(window.location.hash.slice(1)).get("type") === "recovery") {
      throw redirect({ to: "/reset-password", hash: window.location.hash.slice(1) });
    }
    const { data } = await supabase.auth.getSession();
    if (data.session) {
      if (search.next) throw redirect({ href: search.next });
      throw redirect({ to: "/uebersicht" });
    }
  },
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const { next } = Route.useSearch();
  const back = () => next ? window.location.origin + next : window.location.origin;
  const done = () => (next ? window.location.assign(next) : navigate({ to: "/uebersicht" }));
  const [mode, setMode] = useState<"login" | "signup" | "forgot">("login");
  const [resetSent, setResetSent] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === "forgot") {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;
        setResetSent(true);
      } else if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        done();
      } else {
        const { error } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: back() },
        });
        if (error) throw error;
        toast.success("Bitte E-Mail bestätigen – Link wurde gesendet.");
        setMode("login");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Fehler bei der Anmeldung");
    } finally {
      setBusy(false);
    }
  }

  async function google() {
    const r = await lovable.auth.signInWithOAuth("google", { redirect_uri: back() });
    if (r.error) toast.error("Google-Anmeldung fehlgeschlagen");
    else if (!r.redirected) done();
  }

  return (
    <div className="flex min-h-screen flex-col bg-card px-6 pt-safe">
      <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
        <div className="mb-10">
          <Brand large />
        </div>
        <h1 className="mb-1 text-xl font-bold">{mode === "forgot" ? "Passwort zurücksetzen" : mode === "login" ? "Anmelden" : "Konto erstellen"}</h1>
        <p className="mb-6 text-sm text-muted-foreground">{mode === "forgot" ? "Gib die E-Mail-Adresse deines bestehenden Kontos ein." : "Baustellenaufnahme & Materiallisten"}</p>
        {resetSent ? (
          <div role="status" className="rounded-lg border bg-muted p-4 text-sm">
            Falls ein Konto mit dieser Adresse besteht, erhältst du eine E-Mail mit einem Link. Prüfe auch den Spam-Ordner und öffne den neuesten Link, um dein neues Passwort festzulegen.
          </div>
        ) : <form onSubmit={submit} className="space-y-4">
          <div>
            <label htmlFor="auth-email" className="field-label">E-Mail</label>
            <Input id="auth-email" className="h-12 text-base" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {mode !== "forgot" && <div>
            <label htmlFor="auth-password" className="field-label">Passwort</label>
            <Input
              id="auth-password"
              className="h-12 text-base"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>}
          <Button type="submit" disabled={busy} className="h-12 w-full text-base font-semibold">
            {busy ? "Bitte warten …" : mode === "forgot" ? "Link zum Zurücksetzen senden" : mode === "login" ? "Anmelden" : "Registrieren"}
          </Button>
        </form>}
        {mode === "login" && <button type="button" disabled={busy} onClick={() => { setMode("forgot"); setResetSent(false); }} className="mt-2 min-h-11 text-sm font-medium text-primary">Passwort vergessen?</button>}
        {mode !== "forgot" && <>
        <Button variant="outline" onClick={google} className="mt-3 h-12 w-full text-base">
          Weiter mit Google
        </Button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setMode(mode === "login" ? "signup" : "login")}
          className="mt-6 h-11 text-sm font-medium text-primary"
        >
          {mode === "login" ? "Noch kein Konto? Registrieren" : "Bereits registriert? Anmelden"}
        </button>
        </>}
        {mode === "forgot" && <button type="button" disabled={busy} onClick={() => { setMode("login"); setResetSent(false); }} className="mt-4 min-h-11 text-sm font-medium text-primary">Zurück zur Anmeldung</button>}
      </div>
    </div>
  );
}
