import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Eye, Loader2, Mail, Minus, Plus, Printer, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { downloadFile } from "@/lib/pdf";
import type { PDFDocumentProxy } from "pdfjs-dist";

type Props = {
  title: string;
  description?: string;
  makeFile: () => Promise<File>;
  onMail?: (file: File) => Promise<void>;
  onDownload?: (file: File) => Promise<void>;
  onPrint?: () => Promise<void>;
  draft?: boolean;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  ready?: boolean;
};

/** Uses the actual export bytes: pagination and QR page match the downloaded PDF. */
export function PdfPreview({ title, description, makeFile, onMail, onDownload, onPrint, draft = false, disabled = false, open: controlledOpen, onOpenChange, ready = true }: Props) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = (value: boolean) => { setLocalOpen(value); onOpenChange?.(value); };
  const [file, setFile] = useState<File | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [width, setWidth] = useState(320);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const makeFileRef = useRef(makeFile);
  useEffect(() => { makeFileRef.current = makeFile; }, [makeFile]);

  useEffect(() => {
    if (!open || !ready) return;
    let cancelled = false;
    let document: PDFDocumentProxy | null = null;
    let task: ReturnType<typeof import("pdfjs-dist")["getDocument"]> | null = null;
    setFile(null); setPdf(null); setPage(1); setZoom(1); setError("");
    void (async () => {
      try {
        // Exporters may flush their hidden document into the DOM; leave React's effect phase first.
        await Promise.resolve();
        if (cancelled) return;
        const result = await makeFileRef.current();
        if (cancelled) return;
        const [viewer, worker] = await Promise.all([
          import("pdfjs-dist"),
          import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
        ]);
        if (cancelled) return;
        viewer.GlobalWorkerOptions.workerSrc = worker.default;
        task = viewer.getDocument({ data: new Uint8Array(await result.arrayBuffer()) });
        document = await task.promise;
        if (cancelled) { await document.destroy(); return; }
        setRendering(true); setFile(result); setPdf(document);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Vorschau konnte nicht geladen werden.");
      }
    })();
    return () => { cancelled = true; void task?.destroy(); };
  }, [open, ready, retry]);

  useEffect(() => {
    const el = viewport.current;
    if (!open || !el) return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(Math.max(240, entry.contentRect.width - 24)); });
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!pdf || !canvas.current || !open) return;
    let cancelled = false;
    let task: ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]> | null = null;
    setRendering(true);
    void (async () => {
      try {
        const p = await pdf.getPage(page);
        if (cancelled || !canvas.current) return;
        const base = p.getViewport({ scale: 1 });
        const cssWidth = Math.min(width, 850) * zoom;
        const scale = (cssWidth / base.width) * Math.min(window.devicePixelRatio, 2);
        const vp = p.getViewport({ scale });
        const el = canvas.current;
        el.width = Math.ceil(vp.width); el.height = Math.ceil(vp.height);
        el.style.width = `${cssWidth}px`; el.style.height = `${cssWidth * base.height / base.width}px`;
        task = p.render({ canvas: el, viewport: vp });
        await task.promise;
        if (!cancelled) setRendering(false);
      } catch (e) {
        if (!cancelled) { setRendering(false); setError(e instanceof Error ? e.message : "Seite konnte nicht angezeigt werden."); }
      }
    })();
    return () => { cancelled = true; task?.cancel(); };
  }, [pdf, page, zoom, width, open]);

  async function exportFile(mode: "download" | "mail" | "print") {
    if (!file || busy) return;
    setBusy(true);
    try {
      if (mode === "print") await onPrint?.();
      else if (mode === "mail") await onMail?.(file);
      else if (onDownload) await onDownload(file);
      else { downloadFile(file); toast.success("PDF gespeichert"); }
    } catch (e) { toast.error(e instanceof Error ? e.message : "PDF konnte nicht ausgegeben werden."); }
    finally { setBusy(false); }
  }

  return <>
    {controlledOpen === undefined && <Button variant="outline" disabled={disabled} className="h-12 w-full gap-2" onClick={() => setOpen(true)}><Eye className="h-4 w-4" />{draft ? "PDF-Entwurf anschauen" : "PDF-Vorschau"}</Button>}
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" className="flex h-[94dvh] flex-col gap-0 rounded-t-2xl p-0" onCloseAutoFocus={(e) => e.preventDefault()}>
        <SheetHeader className="shrink-0 px-4 py-3 pr-12 text-left">
          <SheetTitle>{title} · Vorschau</SheetTitle>
          <SheetDescription>{description ?? (draft ? "Entwurf – Änderungen sind noch nicht gespeichert; keine neue Nummer vergeben." : "Aktueller Stand – wird durch das Anschauen nicht versendet.")}</SheetDescription>
        </SheetHeader>
        <div className="flex shrink-0 items-center justify-center gap-1 border-y bg-card px-2 py-1">
          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Vorherige PDF-Seite" disabled={!pdf || page <= 1} onClick={() => { setRendering(true); setPage(page - 1); }}><ChevronLeft className="h-4 w-4" /></Button>
          <span className="min-w-20 text-center text-sm tabular" aria-live="polite">{pdf ? `Seite ${page} / ${pdf.numPages}` : "Lädt…"}</span>
          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Nächste PDF-Seite" disabled={!pdf || page >= pdf.numPages} onClick={() => { setRendering(true); setPage(page + 1); }}><ChevronRight className="h-4 w-4" /></Button>
          <span className="mx-1 h-5 border-l" />
          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="PDF verkleinern" disabled={!pdf || zoom <= 1} onClick={() => { setRendering(true); setZoom(Math.max(1, zoom - 0.25)); }}><Minus className="h-4 w-4" /></Button>
          <span className="text-xs tabular">{Math.round(zoom * 100)}%</span>
          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="PDF vergrössern" disabled={!pdf || zoom >= 2.5} onClick={() => { setRendering(true); setZoom(Math.min(2.5, zoom + 0.25)); }}><Plus className="h-4 w-4" /></Button>
        </div>
        <div ref={viewport} className="min-h-0 flex-1 overflow-auto bg-muted p-3">
          {error ? <div role="alert" className="mx-auto max-w-md space-y-3 rounded-xl bg-card p-4 text-sm"><p>Die PDF-Vorschau konnte nicht angezeigt werden.</p><p className="break-words text-muted-foreground">{error}</p><Button variant="outline" onClick={() => setRetry(retry + 1)}><RotateCcw className="h-4 w-4" />Erneut versuchen</Button></div> : <>
            {(!pdf || rendering) && <p role="status" className="flex items-center justify-center gap-2 py-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Vorschau wird vorbereitet…</p>}
            <canvas ref={canvas} role="img" aria-label={`PDF-Seite ${page}`} className={`mx-auto bg-white shadow-sm ${!pdf || rendering ? "hidden" : "block"}`} />
          </>}
        </div>
        <div className="shrink-0 border-t bg-card px-3 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
          {draft ? <Button variant="outline" className="h-12 w-full" onClick={() => setOpen(false)}>Zurück zum Bearbeiten</Button> : <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" className={`h-12 ${!onMail ? "col-span-2" : ""}`} disabled={!file || !!error || busy} onClick={() => void exportFile("download")}><Download className="h-4 w-4" />PDF speichern</Button>
            {onMail && <Button variant="outline" className="h-12" disabled={!file || !!error || busy} onClick={() => void exportFile("mail")}><Mail className="h-4 w-4" />E-Mail / Teilen</Button>}
            {onPrint && <Button variant="ghost" className="col-span-2 h-11" disabled={!file || !!error || busy} onClick={() => void exportFile("print")}><Printer className="h-4 w-4" />Drucken</Button>}
          </div>}
        </div>
      </SheetContent>
    </Sheet>
  </>;
}