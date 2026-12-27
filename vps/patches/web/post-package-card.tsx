"use client";

// Post: like Gmail (and Post for Android and Windows), a shipping email shows its package on top: live status, when
// it arrives and a Track button; the card opens Packages. The Worker reads the email the same way it reads arriving
// shipping mail (/packages/api/match). Only email that looks like shipping mail is asked about, once per message.

import { useEffect, useState } from "react";

interface Pkg { id: string; carrier: string; carrierName: string; title: string; status: string; statusText: string; eta: number | null; updated: number; deliveredAt?: number; url: string }

const SHIPPY = /track|ship|deliver|package|parcel|order|ups|usps|fedex|dhl|amazon/i;
const seen = new Map<string, Pkg[]>();
const STEPS = ["ordered", "in_transit", "out_for_delivery", "delivered"];

function day(ms?: number | null) {
  if (!ms) return "";
  const d = new Date(ms), now = new Date();
  const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((+local - +today) / 86400000);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  return local.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}
/** The ETA in large type with a calendar tile (like the Packages page). */
function eta(p: Pkg): { color: string; kicker: string; big: string; low: string; day: Date } | null {
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = (d: Date) => Math.round((+d - +today) / 86400000);
  const wk = (d: Date) => d.toLocaleDateString([], { weekday: "long" });
  const long = (d: Date) => d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
  const short = (d: Date) => d.toLocaleDateString([], { month: "short", day: "numeric" });
  if (p.status === "delivered") {
    const t = new Date(p.deliveredAt ?? p.updated), d = new Date(t.getFullYear(), t.getMonth(), t.getDate()), n = diff(d);
    return { color: "#16a34a", kicker: "Delivered", big: n === 0 ? "Today" : n === -1 ? "Yesterday" : n > -7 ? wk(d) : short(d), low: long(d), day: d };
  }
  if (p.status === "out_for_delivery") return { color: "#2563eb", kicker: "Arriving", big: "Today", low: "Out for delivery", day: today };
  if (!p.eta) return null;
  const u = new Date(p.eta), d = new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate()), k = diff(d);
  if (k < 0) return { color: "#dc2626", kicker: "Was expected", big: short(d), low: p.status === "exception" ? p.statusText || "There's a delay" : "Running late", day: d };
  if (k === 0) return { color: "#2563eb", kicker: "Arriving", big: "Today", low: long(d), day: d };
  return { color: "#2563eb", kicker: "Arriving", big: k === 1 ? "Tomorrow" : k < 7 ? wk(d) : short(d), low: `${k < 7 ? short(d) : wk(d)} · in ${k} day${k === 1 ? "" : "s"}`, day: d };
}

function EtaHero({ p }: { p: Pkg }) {
  const e = eta(p);
  if (!e) return null;
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 10, padding: 12, borderRadius: 16, background: `linear-gradient(135deg, ${e.color}26, ${e.color}0a)` }}>
      <span aria-hidden style={{ flex: "none", width: 60, borderRadius: 12, overflow: "hidden", background: "#fff", textAlign: "center", boxShadow: "0 1px 3px rgba(0,0,0,.12), 0 4px 14px rgba(0,0,0,.08)" }}>
        <span style={{ display: "block", background: e.color, color: "#fff", fontSize: 10, fontWeight: 700, letterSpacing: ".12em", padding: "3px 0" }}>{e.day.toLocaleDateString([], { month: "short" }).toUpperCase()}</span>
        <span style={{ display: "block", fontSize: 26, fontWeight: 700, lineHeight: 1.1, color: "#171717" }}>{e.day.getDate()}</span>
        <span style={{ display: "block", fontSize: 10, fontWeight: 600, letterSpacing: ".08em", color: "#737373", paddingBottom: 5 }}>{e.day.toLocaleDateString([], { weekday: "short" }).toUpperCase()}</span>
      </span>
      <span style={{ minWidth: 0, display: "block" }}>
        <span style={{ display: "block", fontSize: 11, fontWeight: 700, letterSpacing: ".14em", textTransform: "uppercase", color: e.color }}>{e.kicker}</span>
        <span style={{ display: "block", fontSize: 30, fontWeight: 700, lineHeight: 1.1, letterSpacing: "-.02em", color: "#171717", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.big}</span>
        <span style={{ display: "block", fontSize: 13, color: "#737373", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.low}</span>
      </span>
    </span>
  );
}

const strip = (html: string) => html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<a[^>]*href="([^"]+)"[^>]*>/gi, " $1 ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

export function PostPackageCard({ messageId, subject, from, text, html, className }: { messageId: string; subject?: string | null; from?: string | null; text?: string | null; html?: string | null; className?: string }) {
  const [list, setList] = useState<Pkg[]>(() => seen.get(messageId) ?? []);
  useEffect(() => {
    if (seen.has(messageId)) { setList(seen.get(messageId)!); return; }
    const body = ((text || "") + "\n" + (html ? strip(html) : "")).slice(0, 60000);
    if (!SHIPPY.test((subject || "") + "\n" + body.slice(0, 20000))) return;
    let gone = false;
    void fetch("/packages/api/match", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subject: subject || "", from: from || "", text: body }) })
      .then((r) => (r.ok ? r.json() : { packages: [] }))
      .then((v: { packages?: Pkg[] }) => { seen.set(messageId, v.packages ?? []); if (!gone) setList(v.packages ?? []); })
      .catch(() => {});
    return () => { gone = true; };
  }, [messageId, subject, from, text, html]);

  if (!list.length) return null;
  return (
    <div className={className}>
      {list.slice(0, 3).map((p) => {
        const line = p.status === "delivered" ? `Delivered ${day(p.deliveredAt ?? p.updated)}` : p.status === "out_for_delivery" ? "Arriving today" : p.eta ? `Arriving ${day(p.eta)}` : p.status === "exception" ? "There's a delay" : p.statusText;
        const step = p.status === "exception" ? 1 : Math.max(0, STEPS.indexOf(p.status));
        const bar = p.status === "exception" ? "#dc2626" : p.status === "delivered" ? "#16a34a" : "#2563eb";
        return (
          <a key={p.id} href="/packages" className="mb-2 block rounded-2xl border border-neutral-200 p-3 no-underline hover:bg-neutral-50">
            <div className="flex items-center gap-3">
              <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-xl">📦</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-neutral-900" style={p.status === "exception" ? { color: "#dc2626" } : undefined}>{line}</span>
                <span className="block truncate text-xs text-neutral-500">{[p.title, p.carrierName, p.statusText].filter(Boolean).join(" · ")}</span>
              </span>
              {p.url && (
                <span
                  role="link"
                  tabIndex={0}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); window.open(p.url, "_blank", "noopener"); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); window.open(p.url, "_blank", "noopener"); } }}
                  className="shrink-0 rounded-full bg-neutral-100 px-3 py-1 text-xs font-medium text-neutral-800 hover:bg-neutral-200"
                >
                  Track
                </span>
              )}
            </div>
            <EtaHero p={p} />
            <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-neutral-100">
              <span className="block h-full rounded-full" style={{ width: `${((step + 1) / 4) * 100}%`, background: bar }} />
            </span>
          </a>
        );
      })}
    </div>
  );
}
