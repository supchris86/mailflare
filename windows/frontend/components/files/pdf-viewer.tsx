"use client";

/**
 * Post's PDF viewer for Drive (and local) files, after GrapheneOS PdfViewer (github.com/GrapheneOS/PdfViewer): the
 * document is drawn by the bundled pdf.js with everything active turned off: no PDF JavaScript, no XFA forms, no
 * eval, and links aren't followed. Pages scroll continuously and are drawn as they come into view; text can be
 * selected and copied; there's zoom (and fit width), rotation, go to page, find, and the document's properties.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { ChevronDown, ChevronUp, Download, ExternalLink, Info, Loader2, RotateCw, Search, X, ZoomIn, ZoomOut, MoveHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Props = {
  name: string;
  /** The file's bytes. */
  load: () => Promise<Uint8Array>;
  onClose: () => void;
  onOpenExternally?: () => void;
  onSaveAs?: () => void;
};

const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

export function PdfViewer({ name, load, onClose, onOpenExternally, onSaveAs }: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState("");
  const [needPassword, setNeedPassword] = useState<null | ((p: string) => void)>(null);
  const [password, setPassword] = useState("");
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [zoom, setZoom] = useState<number | "width">("width");
  const [rotation, setRotation] = useState(0);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [findNote, setFindNote] = useState("");
  const [info, setInfo] = useState<Record<string, string> | null>(null);
  const [bytes, setBytes] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const texts = useRef<Map<number, string>>(new Map());

  // Open the document.
  useEffect(() => {
    let disposed = false;
    let task: import("pdfjs-dist").PDFDocumentLoadingTask | undefined;
    (async () => {
      try {
        const data = await load();
        if (disposed) return;
        setBytes(data.length);
        const pdf = await import("pdfjs-dist");
        pdf.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
        task = pdf.getDocument({
          data,
          cMapUrl: "/pdfjs/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/pdfjs/standard_fonts/",
          wasmUrl: "/pdfjs/wasm/",
          enableXfa: false,
          disableAutoFetch: true,
        });
        task.onPassword = (update: (p: string) => void, reason: number) => {
          setError(reason === 2 ? "That password didn't work." : "");
          setNeedPassword(() => update);
        };
        const d = await task.promise;
        if (disposed) return;
        setNeedPassword(null);
        const s: { w: number; h: number }[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const p = await d.getPage(i);
          const v = p.getViewport({ scale: 1 });
          s.push({ w: v.width, h: v.height });
        }
        if (disposed) return;
        setSizes(s);
        setDoc(d);
      } catch (e) {
        if (!disposed) setError(e instanceof Error && e.name === "InvalidPDFException" ? "This file isn't a readable PDF." : e instanceof Error ? e.message : "Couldn't open this PDF.");
      }
    })();
    return () => {
      disposed = true;
      void task?.destroy();
    };
  }, [load]);

  // The scroller's width, for fit width.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [doc]);

  const rotated = rotation % 180 !== 0;
  const widest = useMemo(() => Math.max(1, ...sizes.map((s) => (rotated ? s.h : s.w))), [sizes, rotated]);
  const scale = zoom === "width" ? Math.max(0.25, Math.min(4, (width - 48) / widest)) : zoom;

  // Which page is in view.
  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    let y = 16;
    for (let i = 0; i < sizes.length; i++) {
      const h = (rotated ? sizes[i].w : sizes[i].h) * scale + 16;
      if (mid < y + h) {
        if (page !== i + 1) {
          setPage(i + 1);
          setPageInput(String(i + 1));
        }
        return;
      }
      y += h;
    }
  }, [sizes, scale, rotated, page]);

  const goTo = useCallback(
    (n: number) => {
      const el = scroller.current;
      if (!el || !sizes.length) return;
      const p = Math.max(1, Math.min(sizes.length, n));
      let y = 16;
      for (let i = 0; i < p - 1; i++) y += (rotated ? sizes[i].w : sizes[i].h) * scale + 16;
      el.scrollTo({ top: y - 8 });
      setPage(p);
      setPageInput(String(p));
    },
    [sizes, scale, rotated],
  );

  const zoomStep = useCallback(
    (dir: 1 | -1) => {
      const cur = scale;
      const next = dir > 0 ? ZOOMS.find((z) => z > cur + 0.01) : [...ZOOMS].reverse().find((z) => z < cur - 0.01);
      if (next) setZoom(next);
    },
    [scale],
  );

  // Find: the next page (after this one) whose text has the words.
  const find = useCallback(
    async (dir: 1 | -1) => {
      if (!doc || !query.trim()) return;
      const q = query.trim().toLowerCase();
      setFindNote("Searching…");
      for (let k = 1; k <= doc.numPages; k++) {
        const n = ((page - 1 + dir * k + doc.numPages * 2) % doc.numPages) + 1;
        let text = texts.current.get(n);
        if (text === undefined) {
          const c = await (await doc.getPage(n)).getTextContent();
          text = c.items.map((i) => ("str" in i ? i.str : "")).join(" ").toLowerCase();
          texts.current.set(n, text);
        }
        if (text.includes(q)) {
          goTo(n);
          setFindNote(`Found on page ${n}`);
          return;
        }
      }
      setFindNote("Not found");
    },
    [doc, query, page, goTo],
  );

  const showInfo = useCallback(async () => {
    if (!doc) return;
    const m = await doc.getMetadata().catch(() => null);
    const i = (m?.info ?? {}) as Record<string, unknown>;
    const date = (v: unknown) => {
      const s = typeof v === "string" ? v : "";
      const x = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(s);
      if (!x) return s;
      const d = new Date(Number(x[1]), Number(x[2] ?? 1) - 1, Number(x[3] ?? 1), Number(x[4] ?? 0), Number(x[5] ?? 0));
      return d.toLocaleString();
    };
    const out: Record<string, string> = {
      "File name": name,
      "File size": bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`,
      Pages: String(doc.numPages),
    };
    for (const [k, label] of [["Title", "Title"], ["Author", "Author"], ["Subject", "Subject"], ["Keywords", "Keywords"], ["Creator", "Created with"], ["Producer", "PDF producer"]] as const) {
      if (typeof i[k] === "string" && (i[k] as string).trim()) out[label] = (i[k] as string).trim();
    }
    if (i.CreationDate) out["Created"] = date(i.CreationDate);
    if (i.ModDate) out["Modified"] = date(i.ModDate);
    if (typeof i.PDFFormatVersion === "string") out["PDF version"] = i.PDFFormatVersion;
    setInfo(out);
  }, [doc, name, bytes]);

  // Keyboard: arrows and Page Up/Down, Ctrl +/-/0, Ctrl+F, Esc.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === "INPUT";
      if (e.key === "Escape") {
        if (info) setInfo(null);
        else if (findOpen) setFindOpen(false);
        else onClose();
        e.preventDefault();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === "+" || e.key === "=")) {
        zoomStep(1);
        e.preventDefault();
      } else if ((e.ctrlKey || e.metaKey) && e.key === "-") {
        zoomStep(-1);
        e.preventDefault();
      } else if ((e.ctrlKey || e.metaKey) && e.key === "0") {
        setZoom("width");
        e.preventDefault();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        setFindOpen(true);
        e.preventDefault();
      } else if (!typing && (e.key === "PageDown" || (e.key === "ArrowRight" && !e.ctrlKey))) {
        goTo(page + 1);
        e.preventDefault();
      } else if (!typing && (e.key === "PageUp" || (e.key === "ArrowLeft" && !e.ctrlKey))) {
        goTo(page - 1);
        e.preventDefault();
      } else if (!typing && e.key === "Home") {
        goTo(1);
      } else if (!typing && e.key === "End") {
        goTo(sizes.length);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, zoomStep, goTo, page, sizes.length, findOpen, info]);

  // Ctrl + wheel zooms.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomStep(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomStep, doc]);

  return (
    <div className="bg-background fixed inset-0 z-50 flex flex-col" role="dialog" aria-label={name}>
      <div className="border-border flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
          <X className="size-4" />
        </Button>
        <span className="mr-2 min-w-0 flex-1 truncate text-sm font-medium" title={name}>
          {name}
        </span>
        {doc && (
          <>
            <div className="flex items-center gap-1 text-sm">
              <Input
                className="h-8 w-14 text-center"
                value={pageInput}
                inputMode="numeric"
                aria-label="Page"
                onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
                onKeyDown={(e) => e.key === "Enter" && goTo(Number(pageInput) || 1)}
                onBlur={() => setPageInput(String(page))}
              />
              <span className="text-muted-foreground">/ {doc.numPages}</span>
            </div>
            <div className="bg-border mx-1 h-5 w-px" />
            <Button variant="ghost" size="icon" aria-label="Zoom out" onClick={() => zoomStep(-1)}>
              <ZoomOut className="size-4" />
            </Button>
            <span className="text-muted-foreground w-12 text-center text-xs tabular-nums">{Math.round(scale * 100)}%</span>
            <Button variant="ghost" size="icon" aria-label="Zoom in" onClick={() => zoomStep(1)}>
              <ZoomIn className="size-4" />
            </Button>
            <Button variant={zoom === "width" ? "secondary" : "ghost"} size="icon" aria-label="Fit width" title="Fit width" onClick={() => setZoom("width")}>
              <MoveHorizontal className="size-4" />
            </Button>
            <Button variant="ghost" size="icon" aria-label="Rotate" title="Rotate" onClick={() => setRotation((r) => (r + 90) % 360)}>
              <RotateCw className="size-4" />
            </Button>
            <Button variant={findOpen ? "secondary" : "ghost"} size="icon" aria-label="Find" title="Find (Ctrl+F)" onClick={() => setFindOpen((v) => !v)}>
              <Search className="size-4" />
            </Button>
            <Button variant="ghost" size="icon" aria-label="Document properties" title="Document properties" onClick={() => void showInfo()}>
              <Info className="size-4" />
            </Button>
          </>
        )}
        {onSaveAs && (
          <Button variant="ghost" size="icon" aria-label="Save a copy" title="Save a copy" onClick={onSaveAs}>
            <Download className="size-4" />
          </Button>
        )}
        {onOpenExternally && (
          <Button variant="ghost" size="icon" aria-label="Open in another app" title="Open in another app" onClick={onOpenExternally}>
            <ExternalLink className="size-4" />
          </Button>
        )}
      </div>

      {findOpen && doc && (
        <div className="border-border flex items-center gap-2 border-b px-3 py-1.5">
          <Input
            autoFocus
            className="h-8 max-w-xs"
            placeholder="Find in document"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setFindNote("");
            }}
            onKeyDown={(e) => e.key === "Enter" && void find(e.shiftKey ? -1 : 1)}
          />
          <Button variant="ghost" size="icon" aria-label="Previous match" onClick={() => void find(-1)}>
            <ChevronUp className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Next match" onClick={() => void find(1)}>
            <ChevronDown className="size-4" />
          </Button>
          <span className="text-muted-foreground text-xs">{findNote}</span>
        </div>
      )}

      <div ref={scroller} onScroll={onScroll} className="bg-muted/40 min-h-0 flex-1 overflow-auto">
        {!doc && !error && !needPassword && (
          <div className="text-muted-foreground flex h-full items-center justify-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin" /> Opening…
          </div>
        )}
        {needPassword && (
          <div className="flex h-full items-center justify-center">
            <form
              className="flex w-72 flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                needPassword(password);
                setNeedPassword(null);
                setPassword("");
              }}
            >
              <p className="text-sm font-medium">This PDF is protected</p>
              <Input type="password" autoFocus placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
              {error && <p className="text-destructive text-xs">{error}</p>}
              <Button type="submit" disabled={!password}>
                Open
              </Button>
            </form>
          </div>
        )}
        {error && !needPassword && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm">
            <p className="text-destructive">{error}</p>
            {onOpenExternally && (
              <Button variant="outline" onClick={onOpenExternally}>
                Open in another app
              </Button>
            )}
          </div>
        )}
        {doc && (
          <div className="flex flex-col items-center gap-4 py-4" style={{ minWidth: widest * scale + 32 }}>
            {sizes.map((s, i) => (
              <PdfPage key={i} doc={doc} n={i + 1} base={s} scale={scale} rotation={rotation} root={scroller} />
            ))}
          </div>
        )}
      </div>

      {info && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setInfo(null)}>
          <div className="bg-background w-[28rem] max-w-[92vw] rounded-xl p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h2 className="mb-3 font-semibold">Document properties</h2>
            <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1.5 text-sm">
              {Object.entries(info).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="break-words">{v}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-4 flex justify-end">
              <Button variant="outline" size="sm" onClick={() => setInfo(null)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** One page: a placeholder of the right size, drawn (canvas and selectable text) when near the screen. */
function PdfPage({ doc, n, base, scale, rotation, root }: { doc: PDFDocumentProxy; n: number; base: { w: number; h: number }; scale: number; rotation: number; root: React.RefObject<HTMLDivElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const textBox = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const rotated = rotation % 180 !== 0;
  const w = (rotated ? base.h : base.w) * scale;
  const h = (rotated ? base.w : base.h) * scale;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root: root.current, rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    if (!near || !canvas.current || !textBox.current) return;
    let disposed = false;
    let render: import("pdfjs-dist").RenderTask | undefined;
    let text: import("pdfjs-dist").TextLayer | undefined;
    const c = canvas.current;
    const t = textBox.current;
    (async () => {
      try {
        const pdf = await import("pdfjs-dist");
        const p = await doc.getPage(n);
        if (disposed) return;
        const ratio = Math.min(window.devicePixelRatio || 1, 2.5);
        const viewport = p.getViewport({ scale, rotation });
        c.width = Math.floor(viewport.width * ratio);
        c.height = Math.floor(viewport.height * ratio);
        c.style.width = `${viewport.width}px`;
        c.style.height = `${viewport.height}px`;
        render = p.render({ canvas: c, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
        await render.promise;
        if (disposed) return;
        t.replaceChildren();
        t.style.setProperty("--total-scale-factor", String(scale));
        text = new pdf.TextLayer({ textContentSource: p.streamTextContent(), container: t, viewport });
        await text.render();
      } catch (e) {
        if (!(e instanceof Error && e.name === "RenderingCancelledException")) console.warn("pdf page", n, e);
      }
    })();
    return () => {
      disposed = true;
      render?.cancel();
      text?.cancel();
    };
  }, [near, doc, n, scale, rotation]);

  return (
    <div ref={box} className={cn("relative shrink-0 bg-white shadow-md")} style={{ width: w, height: h }} data-page={n}>
      {near && (
        <>
          <canvas ref={canvas} className="absolute inset-0" />
          <div ref={textBox} className="textLayer" />
        </>
      )}
    </div>
  );
}
