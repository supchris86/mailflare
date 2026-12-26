/**
 * Post for Windows: the display size. By default ("auto") Post scales itself to the screen it's on, so everything fits
 * on a small laptop (rail buttons, Settings) and isn't tiny on a big monitor. Settings → Appearance can fix a size.
 * The zoom is applied to the window's WebView2 (the shell's SetUiZoom), so layout, popovers and plugin views stay right.
 */
import { useEffect, useState } from "react";

export type DisplaySize = "auto" | "0.85" | "1" | "1.15";
const KEY = "post-display-size";
/** The screen Post's layout is designed for, in Windows' own (scaled) pixels: 1920×1080 at 125%. */
const DESIGN_W = 1536;
const DESIGN_H = 824;

let current = 1;
const listeners = new Set<() => void>();

function shell(): Record<string, (...a: unknown[]) => Promise<unknown>> | undefined {
  const root = document.documentElement;
  if (!root.classList.contains("win")) return undefined;
  return (window as unknown as { go?: { main?: { App?: Record<string, (...a: unknown[]) => Promise<unknown>> } } }).go?.main?.App;
}

export function displaySize(): DisplaySize {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "0.85" || v === "1" || v === "1.15") return v;
  } catch {
    /* storage off */
  }
  return "auto";
}

/** The rail's full height in CSS pixels (every module button plus Settings), measured by the app shell. */
let railNeed = 0;
export function setRailNeed(px: number) {
  if (Math.abs(px - railNeed) < 2) return;
  railNeed = px;
  apply();
}

/** The zoom that fits this screen (the screen's size without Post's own zoom), and the whole rail in the window. */
export function autoZoom(): number {
  const w = (window.screen?.availWidth || window.innerWidth) * current;
  const h = (window.screen?.availHeight || window.innerHeight) * current;
  let fit = Math.min(w / DESIGN_W, h / DESIGN_H);
  // Every rail button (Settings included) must fit in the window's height, so the rail never has to scroll.
  if (railNeed > 0) fit = Math.min(fit, (window.innerHeight * current) / railNeed);
  const z = Math.min(1.2, Math.max(0.7, fit));
  return Math.floor(z * 20) / 20;
}

export function effectiveZoom(): number {
  const pref = displaySize();
  return pref === "auto" ? autoZoom() : Number(pref);
}

function apply() {
  const app = shell();
  if (!app?.SetUiZoom) return;
  const z = effectiveZoom();
  if (Math.abs(z - current) < 0.001) return;
  current = z;
  app.SetUiZoom(z).catch(() => {});
  listeners.forEach((l) => l());
}

export function setDisplaySize(v: DisplaySize) {
  try {
    if (v === "auto") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, v);
  } catch {
    /* storage off */
  }
  apply();
  listeners.forEach((l) => l());
}

let started = false;
/** Applies the size now and again when the window moves to another screen (or the screen's scaling changes). */
export function startDisplaySize() {
  if (started || typeof window === "undefined") return;
  started = true;
  apply();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const again = () => {
    clearTimeout(timer);
    timer = setTimeout(apply, 250);
  };
  window.addEventListener("resize", again);
  window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`)?.addEventListener?.("change", again);
}

/** For Settings: the chosen size and the zoom in use. */
export function useDisplaySize(): [DisplaySize, number, (v: DisplaySize) => void] {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return [displaySize(), effectiveZoom(), setDisplaySize];
}
