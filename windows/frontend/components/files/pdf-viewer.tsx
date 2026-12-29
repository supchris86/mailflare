"use client";

/**
 * Post's PDF viewer for Drive (and local) files, after GrapheneOS PdfViewer (github.com/GrapheneOS/PdfViewer): the
 * document is drawn by the bundled pdf.js with everything active turned off: no PDF JavaScript, no XFA forms, no
 * eval, and links aren't followed. Pages scroll continuously and are drawn as they come into view; text can be
 * selected and copied; there's zoom (and fit width), rotation, go to page, find, and the document's properties.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  Hand,
  Info,
  Loader2,
  Maximize,
  MoveHorizontal,
  PanelLeft,
  RotateCw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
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
  const [zoom, setZoomRaw] = useState<number | "width" | "page">("width");
  const [height, setHeight] = useState(600);
  const [thumbs, setThumbs] = useState(false);
  const [hand, setHand] = useState(false);
  // Zooming keeps the point under the pointer (or the middle of the view) where it was.
  const anchor = useRef<{ x: number; y: number; scale: number } | null>(null);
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
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      setHeight(el.clientHeight);
    });
    ro.observe(el);
    setWidth(el.clientWidth);
    setHeight(el.clientHeight);
    // Arrow keys and Space scroll the document at once.
    el.focus({ preventScroll: true });
    return () => ro.disconnect();
  }, [doc]);

  const rotated = rotation % 180 !== 0;
  const widest = useMemo(() => Math.max(1, ...sizes.map((s) => (rotated ? s.h : s.w))), [sizes, rotated]);
  const tallest = useMemo(() => Math.max(1, ...sizes.map((s) => (rotated ? s.w : s.h))), [sizes, rotated]);
  const scale =
    zoom === "width"
      ? Math.max(0.25, Math.min(4, (width - 48) / widest))
      : zoom === "page"
        ? Math.max(0.1, Math.min(4, (width - 48) / widest, (height - 32) / tallest))
        : zoom;
  const scaleRef = useRef(scale);

  const setZoom = useCallback((z: number | "width" | "page", at?: { x: number; y: number }) => {
    const el = scroller.current;
    if (el) anchor.current = { x: at?.x ?? el.clientWidth / 2, y: at?.y ?? el.clientHeight / 2, scale: scaleRef.current };
    setZoomRaw(z);
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    const a = anchor.current;
    anchor.current = null;
    if (!el || !a || a.scale === scale) return;
    const r = scale / a.scale;
    el.scrollLeft = (el.scrollLeft + a.x) * r - a.x;
    el.scrollTop = (el.scrollTop + a.y) * r - a.y;
  }, [scale]);
  useLayoutEffect(() => {
    scaleRef.current = scale;
  }, [scale]);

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
    (dir: 1 | -1, at?: { x: number; y: number }) => {
      const cur = scaleRef.current;
      const next = dir > 0 ? ZOOMS.find((z) => z > cur + 0.01) : [...ZOOMS].reverse().find((z) => z < cur - 0.01);
      if (next) setZoom(next, at);
    },
    [setZoom],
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
      } else if (!typing && e.key === " " && (e.target as HTMLElement) !== scroller.current) {
        scroller.current?.scrollBy({ top: (e.shiftKey ? -1 : 1) * (scroller.current.clientHeight - 48) });
        e.preventDefault();
      } else if (!typing && e.key === "Home") {
        goTo(1);
      } else if (!typing && e.key === "End") {
        goTo(sizes.length);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, zoomStep, setZoom, goTo, page, sizes.length, findOpen, info]);

  // Ctrl + wheel zooms.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomStep(e.deltaY < 0 ? 1 : -1, { x: e.clientX - r.left, y: e.clientY - r.top });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomStep, doc]);

  return (
    <div className="bg-background fixed inset-0 z-50 flex flex-col" role="dialog" aria-label={name}>
      <div className="titlebar border-border bg-background/95 flex h-14 shrink-0 items-center gap-1 border-b px-2 backdrop-blur [&_button]:shrink-0">
        <Button variant="ghost" size="icon" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          <X className="size-4" />
        </Button>
        {doc && sizes.length > 1 && (
          <Button variant={thumbs ? "secondary" : "ghost"} size="icon" aria-label="Pages" title="Pages" onClick={() => setThumbs((v) => !v)}>
            <PanelLeft className="size-4" />
          </Button>
        )}
        <span className="mx-2 min-w-0 flex-1 truncate text-sm font-medium" title={name}>
          {name}
        </span>
        {doc && (
          <>
            <div className="bg-muted/60 flex shrink-0 items-center rounded-full p-0.5">
              <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label="Previous page" title="Previous page" disabled={page <= 1} onClick={() => goTo(page - 1)}>
                <ChevronLeft className="size-4" />
              </Button>
              <input
                className="focus:bg-background h-7 w-9 rounded-md bg-transparent text-center text-sm tabular-nums outline-none"
                value={pageInput}
                inputMode="numeric"
                aria-label="Page"
                onFocus={(e) => e.target.select()}
                onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    goTo(Number(pageInput) || 1);
                    scroller.current?.focus({ preventScroll: true });
                  }
                }}
                onBlur={() => setPageInput(String(page))}
              />
              <span className="text-muted-foreground pr-1 text-sm tabular-nums">of {doc.numPages}</span>
              <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label="Next page" title="Next page" disabled={page >= doc.numPages} onClick={() => goTo(page + 1)}>
                <ChevronRight className="size-4" />
              </Button>
            </div>
            <div className="bg-muted/60 ml-2 flex shrink-0 items-center rounded-full p-0.5">
              <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label="Zoom out" title="Zoom out (Ctrl −)" onClick={() => zoomStep(-1)}>
                <ZoomOut className="size-4" />
              </Button>
              <button
                type="button"
                className="hover:bg-background w-14 rounded-md text-center text-xs tabular-nums"
                title="Actual size"
                onClick={() => setZoom(1)}
              >
                {Math.round(scale * 100)}%
              </button>
              <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label="Zoom in" title="Zoom in (Ctrl +)" onClick={() => zoomStep(1)}>
                <ZoomIn className="size-4" />
              </Button>
              <Button variant={zoom === "width" ? "secondary" : "ghost"} size="icon" className="size-8 rounded-full" aria-label="Fit width" title="Fit width (Ctrl 0)" onClick={() => setZoom("width")}>
                <MoveHorizontal className="size-4" />
              </Button>
              <Button variant={zoom === "page" ? "secondary" : "ghost"} size="icon" className="size-8 rounded-full" aria-label="Fit page" title="Whole page" onClick={() => setZoom("page")}>
                <Maximize className="size-4" />
              </Button>
            </div>
            <div className="ml-2 flex shrink-0 items-center gap-0.5">
              <Button variant={hand ? "secondary" : "ghost"} size="icon" aria-label="Hand tool" title="Hand tool: drag to move around" onClick={() => setHand((v) => !v)}>
                <Hand className="size-4" />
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
            </div>
          </>
        )}
        {(onSaveAs || onOpenExternally) && <div className="bg-border mx-1 h-5 w-px shrink-0" />}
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

      <div className="flex min-h-0 flex-1">
      {thumbs && doc && (
        <div className="border-border bg-background w-40 shrink-0 overflow-y-auto border-r p-3">
          {sizes.map((sz, i) => (
            <button
              key={i}
              type="button"
              onClick={() => goTo(i + 1)}
              className={cn("mb-3 flex w-full flex-col items-center gap-1 rounded-lg p-1.5 text-xs", page === i + 1 ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted")}
            >
              <PdfPage doc={doc} n={i + 1} base={sz} scale={112 / Math.max(1, rotated ? sz.h : sz.w)} rotation={rotation} root={scroller} thumb />
              {i + 1}
            </button>
          ))}
        </div>
      )}
      <div
        ref={scroller}
        tabIndex={0}
        onScroll={onScroll}
        onPointerDown={(e) => {
          // The hand tool, or the middle button: drag to move around.
          if (!(hand && e.button === 0) && e.button !== 1) return;
          const el = scroller.current;
          if (!el) return;
          e.preventDefault();
          const start = { x: e.clientX, y: e.clientY, l: el.scrollLeft, t: el.scrollTop };
          el.setPointerCapture(e.pointerId);
          const move = (m: PointerEvent) => {
            el.scrollLeft = start.l - (m.clientX - start.x);
            el.scrollTop = start.t - (m.clientY - start.y);
          };
          const up = () => {
            el.removeEventListener("pointermove", move);
            el.removeEventListener("pointerup", up);
            el.removeEventListener("pointercancel", up);
          };
          el.addEventListener("pointermove", move);
          el.addEventListener("pointerup", up);
          el.addEventListener("pointercancel", up);
        }}
        className={cn("bg-muted/40 min-h-0 flex-1 overflow-auto outline-none", hand && "cursor-grab select-none active:cursor-grabbing")}
      >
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
          // A box at least as wide as the view, so wide pages scroll all the way to their left edge.
          <div className="mx-auto flex w-max min-w-full flex-col gap-4 px-4 py-4 [&>*]:mx-auto">
            {sizes.map((s, i) => (
              <PdfPage key={i} doc={doc} n={i + 1} base={s} scale={scale} rotation={rotation} root={scroller} />
            ))}
          </div>
        )}
      </div>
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
function PdfPage({
  doc,
  n,
  base,
  scale,
  rotation,
  root,
  thumb = false,
}: {
  doc: PDFDocumentProxy;
  n: number;
  base: { w: number; h: number };
  scale: number;
  rotation: number;
  root: React.RefObject<HTMLDivElement | null>;
  thumb?: boolean;
}) {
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
    // Thumbnails are in their own list: watched against the window.
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root: thumb ? null : root.current, rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [root, thumb]);

  useEffect(() => {
    if (!near || !canvas.current || (!thumb && !textBox.current)) return;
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
        if (disposed || thumb || !t) return;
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
  }, [near, doc, n, scale, rotation, thumb]);

  return (
    <div ref={box} className={cn("relative shrink-0 bg-white", thumb ? "rounded-sm shadow-sm ring-1 ring-black/10" : "shadow-md")} style={{ width: w, height: h }} data-page={thumb ? undefined : n}>
      {near && (
        <>
          <canvas ref={canvas} className="absolute inset-0" />
          {!thumb && <div ref={textBox} className="textLayer" />}
        </>
      )}
    </div>
  );
}
