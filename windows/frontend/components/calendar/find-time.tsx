"use client";

import { t } from "@/lib/i18n";
import { useI18n } from "@/components/locale-provider";

import { useState } from "react";
import { CalendarSearch, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api } from "@/lib/api";
import { dateLocale } from "@/lib/i18n";

const pad = (n: number) => String(n).padStart(2, "0");
const rfc = (d: Date) => d.toISOString();

/**
 * Find a time (Outlook's scheduling assistant, for the calendars Post can see): the next open slots of the event's
 * length on weekdays between 8:00 and 18:00, avoiding everything already on your calendars (and any shared ones).
 */
export function FindTime({ minutes, onPick }: { minutes: number; onPick: (startDate: string, startTime: string, endDate: string, endTime: string) => void }) {
  useI18n();
  const [slots, setSlots] = useState<Date[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function look() {
    setBusy(true);
    try {
      const from = new Date(); from.setMinutes(Math.ceil(from.getMinutes() / 30) * 30, 0, 0);
      const to = new Date(from.getTime() + 14 * 86_400_000);
      const events = ((await api.listEvents(rfc(from), rfc(to))) ?? [])
        .filter((e) => !e.allDay && e.status !== "cancelled" && e.status !== "free")
        .map((e) => [new Date(e.start).getTime(), new Date(e.end).getTime()] as const);
      const len = Math.max(15, minutes) * 60_000;
      const found: Date[] = [];
      for (let t0 = from.getTime(); t0 < to.getTime() && found.length < 8; t0 += 30 * 60_000) {
        const s = new Date(t0), e = new Date(t0 + len);
        const day = s.getDay();
        if (day === 0 || day === 6) continue;
        if (s.getHours() < 8 || e.getHours() + e.getMinutes() / 60 > 18 || e.getDate() !== s.getDate()) continue;
        if (events.some(([a, b]) => a < e.getTime() && b > s.getTime())) continue;
        // One suggestion per hour keeps the list varied.
        if (found.length && t0 - found[found.length - 1].getTime() < 60 * 60_000) continue;
        found.push(s);
      }
      setSlots(found);
    } finally {
      setBusy(false);
    }
  }

  const fmt = new Intl.DateTimeFormat(dateLocale(), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  return (
    <Popover onOpenChange={(o) => { if (o) void look(); }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="w-fit"><CalendarSearch className="size-4" />{t("查找时间")}</Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-2">
        <div className="text-muted-foreground px-2 pb-1 text-xs">{t("工作日 8:00–18:00 内你有空的时间")}</div>
        {busy || slots === null ? (
          <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin" /></div>
        ) : slots.length === 0 ? (
          <div className="p-3 text-sm">{t("接下来两周没有空闲时间")}</div>
        ) : slots.map((s) => {
          const e = new Date(s.getTime() + Math.max(15, minutes) * 60_000);
          return (
            <button key={s.getTime()} type="button" className="hover:bg-accent w-full rounded-md px-2 py-1.5 text-left text-sm"
              onClick={() => onPick(ymd(s), hm(s), ymd(e), hm(e))}>
              {fmt.format(s)}
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
