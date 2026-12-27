"use client";

// Post for Windows: like Gmail, a shipping email shows its package on top: live status, when it arrives and a Track
// button (clicking the card opens Packages). The Worker reads the email the same way it reads arriving shipping
// mail; only email that looks like shipping mail is asked about, once per email per session.

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";

import { Button } from "@/components/ui/button";
import { send } from "@/lib/app-bus";
import { openExternal } from "@/lib/external";
import { htmlToText } from "@/lib/html";
import type { EmailDetail } from "@/lib/api";
import { cn } from "@/lib/utils";
import { BADGE, EtaHero, STATUS_COLOR, dayText, packagesCall, type Pkg } from "./packages-shell";

const SHIPPY = /track|ship|deliver|package|parcel|order|ups|usps|fedex|dhl|amazon/i;
const seen = new Map<string, Pkg[]>();

export function PackageEmailCard({ email }: { email: EmailDetail }) {
  const [list, setList] = useState<Pkg[]>(() => seen.get(email.id) ?? []);
  useEffect(() => {
    if (seen.has(email.id)) { setList(seen.get(email.id)!); return; }
    const subject = email.subject || "";
    const text = (email.bodyText || htmlToText(email.bodyHtml || "")).slice(0, 60000);
    if (!SHIPPY.test(subject + "\n" + text.slice(0, 20000))) return;
    const f = email.from?.[0];
    const from = f ? [f.name, f.email ? `<${f.email}>` : ""].filter(Boolean).join(" ") : "";
    let gone = false;
    packagesCall<{ packages: Pkg[] }>("match", { subject, from, text })
      .then((r) => { seen.set(email.id, r.packages ?? []); if (!gone) setList(r.packages ?? []); })
      .catch(() => { /* not signed in to Mailflare, or offline: no card */ });
    return () => { gone = true; };
  }, [email.id, email.subject, email.bodyText, email.bodyHtml, email.from]);

  if (!list.length) return null;
  return (
    <div className="mb-3 flex flex-col gap-2">
      {list.slice(0, 3).map((p) => {
        const [label, bg, fg] = BADGE[p.carrier] ?? ["?", "#5f6368", "#fff"];
        const line = p.status === "delivered" ? `Delivered ${dayText(p.deliveredAt ?? p.updated)}` : p.status === "out_for_delivery" ? "Arriving today" : p.eta ? `Arriving ${dayText(p.eta)}` : p.status === "exception" ? "There's a delay" : p.statusText;
        const step = p.status === "exception" ? 1 : Math.max(0, ["ordered", "in_transit", "out_for_delivery", "delivered"].indexOf(p.status));
        return (
          <div
            key={p.id}
            role="button"
            tabIndex={0}
            onClick={() => send("navigate", { module: "packages" })}
            onKeyDown={(e) => { if (e.key === "Enter") send("navigate", { module: "packages" }); }}
            className="bg-card border-border hover:bg-accent/40 cursor-pointer rounded-2xl border p-3"
          >
            <div className="flex items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl text-[11px] font-bold" style={{ background: bg, color: fg }}>{label}</div>
              <div className="min-w-0 flex-1">
                <div className={cn("truncate text-sm font-semibold", p.status === "exception" && "text-red-600")}>{line}</div>
                <div className="text-muted-foreground truncate text-xs">{[p.title, p.carrierName].filter(Boolean).join(" · ")}</div>
              </div>
              <span className={cn("bg-muted hidden shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold sm:inline", STATUS_COLOR[p.status])}>{p.statusText}</span>
              {p.url && (
                <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); void openExternal(p.url); }}>
                  <ExternalLink className="size-3.5" /> Track
                </Button>
              )}
            </div>
            <EtaHero p={p} compact />
            <div className="bg-muted mt-2.5 h-1.5 overflow-hidden rounded-full">
              <div className={cn("h-full rounded-full", p.status === "exception" ? "bg-red-500" : p.status === "delivered" ? "bg-green-600" : "bg-primary")} style={{ width: `${((step + 1) / 4) * 100}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
