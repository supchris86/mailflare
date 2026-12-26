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
            <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-neutral-100">
              <span className="block h-full rounded-full" style={{ width: `${((step + 1) / 4) * 100}%`, background: bar }} />
            </span>
          </a>
        );
      })}
    </div>
  );
}
