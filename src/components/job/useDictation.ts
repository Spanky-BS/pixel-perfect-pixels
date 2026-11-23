import { useEffect, useRef, useState } from "react";

type SR = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null; start: () => void; stop: () => void;
};

/** Browser speech dictation (de-CH) that appends final phrases via onText. */
export function useDictation(onText: (t: string) => void) {
  const [supported, setSupported] = useState(false);
  const [active, setActive] = useState(false);
  const rec = useRef<SR | null>(null);
  const cb = useRef(onText);
  cb.current = onText;

  useEffect(() => {
    const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
    setSupported(!!(w.SpeechRecognition ?? w.webkitSpeechRecognition));
    return () => { try { rec.current?.stop(); } catch { /* ignore */ } };
  }, []);

  function toggle() {
    if (active) { try { rec.current?.stop(); } catch { /* ignore */ } setActive(false); return; }
    const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
    const C = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!C) return;
    const r = new C();
    r.lang = "de-CH"; r.continuous = true; r.interimResults = false;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) cb.current(res[0].transcript.trim());
      }
    };
    r.onend = () => setActive(false);
    try { r.start(); rec.current = r; setActive(true); } catch { setActive(false); }
  }
  return { supported, active, toggle };
}
