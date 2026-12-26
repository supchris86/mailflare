"use client";

// Post: Outlook-style touches in the web app, like Post for Windows.
//  - Focused / Other tabs over the inbox: Focused is the inbox (Mailflare already keeps promotions out of it),
//    Other is Promotions.
//  - Outlook's keys: Ctrl+R reply, Ctrl+Shift+R reply all, Ctrl+F forward, Ctrl+Q mark read, Ctrl+U mark unread,
//    Delete to trash (with a message open); Ctrl+E search and Ctrl+Shift+M new message (anywhere in mail).
//    They follow the keyboard-shortcuts setting, like Mailflare's own single keys.

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useCompose } from "@mailflare/plugin-sdk/host/components/compose/compose-context";

function typing(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest("[role=dialog]"));
}

/** Calls `map[key]` for Ctrl(+Shift)+key while enabled (keys: "r", "R" for Ctrl+Shift+R, "f", "q", "u", "Delete"). */
function useKeys(enabled: boolean, map: Record<string, (() => void) | undefined>, allowInInputs: string[] = []) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.metaKey || e.repeat) return;
      let name: string | null = null;
      if (e.key === "Delete" && !e.ctrlKey && !e.shiftKey) name = "Delete";
      else if (e.ctrlKey && e.key.length === 1) name = e.shiftKey ? e.key.toUpperCase() : e.key.toLowerCase();
      if (!name) return;
      const run = ref.current[name];
      if (!run || (typing(e) && !allowInInputs.includes(name))) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, allowInInputs]);
}

const SEARCH_KEYS = ["e"];

/** Outlook's keys for the open message. */
export function usePostOutlookMessageKeys(enabled: boolean, a: { reply: () => void; replyAll?: () => void; forward?: () => void; read: () => void; unread: () => void; trash?: () => void }) {
  useKeys(enabled, { r: a.reply, R: a.replyAll, f: a.forward, q: a.read, u: a.unread, Delete: a.trash });
}

/** Focused / Other over the inbox, and Outlook's keys that work anywhere in mail. */
export function PostFocusedTabs({ active, enabled }: { active: "focused" | "other"; enabled: boolean }) {
  const { openComposer } = useCompose();
  useKeys(enabled, {
    e: () => { const s = document.querySelector<HTMLInputElement>("input[data-mail-search-input]"); if (s) { s.focus(); s.select(); } },
    M: () => openComposer(),
  }, SEARCH_KEYS);
  const tab = (key: "focused" | "other", href: string, label: string) => (
    <Link
      href={href}
      aria-current={active === key ? "page" : undefined}
      className={`relative px-1 pb-2 pt-2 text-sm font-medium no-underline ${active === key ? "text-neutral-900" : "text-neutral-500 hover:text-neutral-800"}`}
    >
      {label}
      {active === key && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-blue-600" />}
    </Link>
  );
  return (
    <nav aria-label="Focused and Other" className="flex shrink-0 items-end gap-5 border-b border-neutral-200 pl-4.5 md:pl-6">
      {tab("focused", "/inbox", "Focused")}
      {tab("other", "/promotions", "Other")}
    </nav>
  );
}
