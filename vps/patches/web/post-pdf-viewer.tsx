"use client";

/**
 * Post: a PDF viewer for Drive's preview (and shared links), like Post for Windows and Post Drive (after GrapheneOS
 * PdfViewer): pdf.js draws the pages, with PDF JavaScript and XFA forms off and links not followed. Phones and the
 * installed app get a real viewer instead of a download. Pages scroll continuously and are drawn as they come into
 * view; text can be selected; zoom, fit width, rotate, go to page and find.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";

const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const ASSETS = "/post-pdfjs";

// pdf.js's text layer (selectable text over each page), from pdfjs-dist/web/pdf_viewer.css.
const TEXT_LAYER_CSS = `
.postTextLayer{position:absolute;text-align:initial;inset:0;overflow:clip;opacity:1;line-height:1;letter-spacing:normal;word-spacing:normal;text-size-adjust:none;forced-color-adjust:none;transform-origin:0 0;caret-color:CanvasText;z-index:0;
--min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor) * var(--min-font-size));--min-font-size-inv:calc(1 / var(--min-font-size))}
.postTextLayer :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%;user-select:text}
.postTextLayer > :not(.markedContent),.postTextLayer .markedContent span:not(.markedContent){z-index:1;--font-height:0;font-size:calc(var(--text-scale-factor) * var(--font-height));--scale-x:1;--rotate:0deg;transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv))}
.postTextLayer .markedContent{display:contents}
.postTextLayer span[role=img]{user-select:none;cursor:default}
.postTextLayer ::selection{background:rgba(0,100,255,.25)}
.postTextLayer br::selection{background:transparent}
.postTextLayer .endOfContent{display:block;position:absolute;inset:100% 0 0;z-index:0;cursor:default;user-select:none}
`;

function Icon({ d, label }: { d: string; label?: string }) {
	return (
		<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden={label ? undefined : true} aria-label={label}>
			<path d={d} />
		</svg>
	);
}
const I = {
	zoomIn: "M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14m.5-7H9v2H7v1h2v2h1v-2h2V9h-2z",
	zoomOut: "M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14M7 9h5v1H7z",
	width: "M9 19 2 12l7-7 1.4 1.4L5.83 11h12.34l-4.57-4.6L15 5l7 7-7 7-1.4-1.4 4.57-4.6H5.83l4.57 4.6z",
	rotate: "M15.55 5.55 11 1v3.07C7.06 4.56 4 7.92 4 12s3.05 7.44 7 7.93v-2.02c-2.84-.48-5-2.94-5-5.91s2.16-5.43 5-5.91V10zM19.93 11a7.9 7.9 0 0 0-1.62-3.89l-1.42 1.42c.54.75.88 1.6 1.02 2.47zM13 17.9v2.02c1.39-.17 2.74-.71 3.9-1.61l-1.44-1.44c-.75.54-1.59.89-2.46 1.03m3.89-2.42 1.42 1.41A7.9 7.9 0 0 0 19.93 13h-2.02a5.9 5.9 0 0 1-1.02 2.48",
	search: "M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14",
	up: "M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6z",
	down: "M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z",
	download: "M19 9h-4V3H9v6H5l7 7zM5 18v2h14v-2z",
};

function btn(active = false) {
	return `inline-flex h-8 min-w-8 items-center justify-center rounded-full px-1.5 text-[#e8eaed] hover:bg-white/10 disabled:opacity-40 ${active ? "bg-white/15" : ""}`;
}

export function PostPdfViewer({ src, name, downloadHref }: { src: string; name: string; downloadHref?: string }) {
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
	const [width, setWidth] = useState(800);
	const scroller = useRef<HTMLDivElement>(null);
	const texts = useRef<Map<number, string>>(new Map());

	useEffect(() => {
		let disposed = false;
		let task: import("pdfjs-dist").PDFDocumentLoadingTask | undefined;
		setDoc(null);
		setError("");
		(async () => {
			try {
				const res = await fetch(src, { credentials: "same-origin" });
				if (!res.ok) throw new Error(`The file couldn't be loaded (${res.status}).`);
				const data = new Uint8Array(await res.arrayBuffer());
				if (disposed) return;
				const pdf = await import("pdfjs-dist");
				pdf.GlobalWorkerOptions.workerSrc = `${ASSETS}/pdf.worker.min.mjs`;
				task = pdf.getDocument({
					data,
					cMapUrl: `${ASSETS}/cmaps/`,
					cMapPacked: true,
					standardFontDataUrl: `${ASSETS}/standard_fonts/`,
					wasmUrl: `${ASSETS}/wasm/`,
					enableXfa: false,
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
					const v = (await d.getPage(i)).getViewport({ scale: 1 });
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
	}, [src]);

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
	const scale = zoom === "width" ? Math.max(0.25, Math.min(4, (width - 24) / widest)) : zoom;

	const onScroll = useCallback(() => {
		const el = scroller.current;
		if (!el) return;
		const mid = el.scrollTop + el.clientHeight / 3;
		let y = 12;
		for (let i = 0; i < sizes.length; i++) {
			const h = (rotated ? sizes[i].w : sizes[i].h) * scale + 12;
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
			let y = 12;
			for (let i = 0; i < p - 1; i++) y += (rotated ? sizes[i].w : sizes[i].h) * scale + 12;
			el.scrollTo({ top: y - 6 });
			setPage(p);
			setPageInput(String(p));
		},
		[sizes, scale, rotated],
	);

	const zoomStep = useCallback(
		(dir: 1 | -1) => {
			const next = dir > 0 ? ZOOMS.find((z) => z > scale + 0.01) : [...ZOOMS].reverse().find((z) => z < scale - 0.01);
			if (next) setZoom(next);
		},
		[scale],
	);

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
					setFindNote(`Page ${n}`);
					return;
				}
			}
			setFindNote("Not found");
		},
		[doc, query, page, goTo],
	);

	// Ctrl + wheel and Ctrl +/- zoom inside the viewer.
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
		<div className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-lg bg-[#2a2b2f] text-[#e8eaed]">
			<style>{TEXT_LAYER_CSS}</style>
			{doc && (
				<div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-white/10 px-2 py-1 text-sm">
					<input
						className="h-8 w-12 rounded-md bg-white/10 text-center outline-none"
						value={pageInput}
						inputMode="numeric"
						aria-label="Page"
						onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
						onKeyDown={(e) => e.key === "Enter" && goTo(Number(pageInput) || 1)}
						onBlur={() => setPageInput(String(page))}
					/>
					<span className="mr-2 text-[#9aa0a6]">/ {doc.numPages}</span>
					<button type="button" className={btn()} aria-label="Zoom out" onClick={() => zoomStep(-1)}><Icon d={I.zoomOut} /></button>
					<span className="w-11 text-center text-xs tabular-nums text-[#9aa0a6]">{Math.round(scale * 100)}%</span>
					<button type="button" className={btn()} aria-label="Zoom in" onClick={() => zoomStep(1)}><Icon d={I.zoomIn} /></button>
					<button type="button" className={btn(zoom === "width")} aria-label="Fit width" title="Fit width" onClick={() => setZoom("width")}><Icon d={I.width} /></button>
					<button type="button" className={btn()} aria-label="Rotate" title="Rotate" onClick={() => setRotation((r) => (r + 90) % 360)}><Icon d={I.rotate} /></button>
					<button type="button" className={btn(findOpen)} aria-label="Find" title="Find" onClick={() => setFindOpen((v) => !v)}><Icon d={I.search} /></button>
					<span className="flex-1" />
					{downloadHref && <a className={btn()} href={downloadHref} aria-label="Download" title="Download"><Icon d={I.download} /></a>}
				</div>
			)}
			{findOpen && doc && (
				<div className="flex shrink-0 items-center gap-1 border-b border-white/10 px-2 py-1">
					<input
						autoFocus
						className="h-8 min-w-0 max-w-xs flex-1 rounded-md bg-white/10 px-2 text-sm outline-none"
						placeholder="Find in document"
						value={query}
						onChange={(e) => {
							setQuery(e.target.value);
							setFindNote("");
						}}
						onKeyDown={(e) => e.key === "Enter" && void find(e.shiftKey ? -1 : 1)}
					/>
					<button type="button" className={btn()} aria-label="Previous match" onClick={() => void find(-1)}><Icon d={I.up} /></button>
					<button type="button" className={btn()} aria-label="Next match" onClick={() => void find(1)}><Icon d={I.down} /></button>
					<span className="text-xs text-[#9aa0a6]">{findNote}</span>
				</div>
			)}
			<div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-auto">
				{!doc && !error && !needPassword && <div className="flex h-full items-center justify-center text-sm text-[#9aa0a6]">Opening…</div>}
				{needPassword && (
					<div className="flex h-full items-center justify-center p-4">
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
							<input type="password" autoFocus placeholder="Password" className="h-9 rounded-md bg-white/10 px-2 outline-none" value={password} onChange={(e) => setPassword(e.target.value)} />
							{error && <p className="text-xs text-[#f28b82]">{error}</p>}
							<button type="submit" disabled={!password} className="h-9 rounded-full bg-[#8ab4f8] font-medium text-[#202124] disabled:opacity-40">Open</button>
						</form>
					</div>
				)}
				{error && !needPassword && (
					<div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-sm">
						<p className="text-[#f28b82]">{error}</p>
						{downloadHref && <a href={downloadHref} className="rounded-full bg-[#e8eaed] px-4 py-2 font-medium text-[#202124]">Download</a>}
					</div>
				)}
				{doc && (
					<div className="flex flex-col items-center gap-3 py-3" style={{ minWidth: widest * scale + 24 }}>
						{sizes.map((s, i) => (
							<PdfPage key={i} doc={doc} n={i + 1} base={s} scale={scale} rotation={rotation} root={scroller} />
						))}
					</div>
				)}
			</div>
			<span className="sr-only">{name}</span>
		</div>
	);
}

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
			} catch {
				/* a cancelled render (scrolled away, zoomed): drawn again when needed */
			}
		})();
		return () => {
			disposed = true;
			render?.cancel();
			text?.cancel();
		};
	}, [near, doc, n, scale, rotation]);

	return (
		<div ref={box} className="relative shrink-0 bg-white shadow-lg" style={{ width: w, height: h }}>
			{near && (
				<>
					<canvas ref={canvas} className="absolute inset-0" />
					<div ref={textBox} className="postTextLayer" />
				</>
			)}
		</div>
	);
}
