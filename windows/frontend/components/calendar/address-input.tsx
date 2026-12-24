"use client";

import { useEffect, useRef, useState } from "react";
import { Map as MapIcon, MapPin, UserRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { openExternal } from "@/lib/external";
import { t } from "@/lib/i18n";
import { native } from "@/lib/mailflare";

type Suggestion = { label: string; name: string; lat?: number; lon?: number; contact?: boolean };

/** Post: the event's location, with real addresses suggested as you type and a button to see it on a map. */
export function AddressInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const typed = useRef(false);
  const seq = useRef(0);

  useEffect(() => {
    if (!typed.current) return;
    const q = value.trim();
    if (q.length < 2) {
      setItems([]);
      return;
    }
    const n = ++seq.current;
    const timer = setTimeout(() => {
      native<Suggestion[]>("SearchAddresses", q)
        .then((list) => {
          if (n !== seq.current) return;
          setItems(Array.isArray(list) ? list : []);
          setActive(-1);
          setOpen(true);
        })
        .catch(() => {});
    }, 300);
    return () => clearTimeout(timer);
  }, [value]);

  function pick(s: Suggestion) {
    typed.current = false;
    onChange(s.label);
    setOpen(false);
    setItems([]);
  }

  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(value.trim())}`;

  return (
    <div className="relative flex min-w-0 flex-1 items-center gap-2">
      <Input
        placeholder={placeholder}
        value={value}
        autoComplete="off"
        onChange={(e) => {
          typed.current = true;
          onChange(e.target.value);
        }}
        onFocus={() => items.length > 0 && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!open || items.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => (i + 1) % items.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => (i <= 0 ? items.length - 1 : i - 1));
          } else if (e.key === "Enter" && active >= 0) {
            e.preventDefault();
            pick(items[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
      />
      {value.trim() && (
        <Button type="button" variant="ghost" size="icon" title={t("Show on map")} onClick={() => openExternal(mapUrl)}>
          <MapIcon className="size-4" />
        </Button>
      )}
      {open && items.length > 0 && (
        <div
          role="listbox"
          className="bg-popover border-border absolute top-full right-0 left-0 z-50 mt-1 overflow-hidden rounded-lg border p-1 shadow-lg"
        >
          {items.map((s, i) => (
            <button
              key={`${s.label}-${i}`}
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(s)}
              className={`flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left text-sm ${i === active ? "bg-accent" : "hover:bg-accent"}`}
            >
              {s.contact ? <UserRound className="text-primary mt-0.5 size-4 shrink-0" /> : <MapPin className="text-muted-foreground mt-0.5 size-4 shrink-0" />}
              <span className="min-w-0">
                <span className="block truncate font-medium">{s.name}</span>
                {s.label !== s.name && <span className="text-muted-foreground block truncate text-xs">{s.label}</span>}
              </span>
            </button>
          ))}
          <p className="text-muted-foreground px-2.5 pt-1 pb-0.5 text-[10px]">© OpenStreetMap contributors</p>
        </div>
      )}
    </div>
  );
}
