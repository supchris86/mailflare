"use client";

import { t } from "@/lib/i18n";
import { useI18n } from "@/components/locale-provider";

import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";

import { api, type Recipient } from "@/lib/api";

/**
 * @mentions (as in Outlook): typing @ and a name in the body suggests people; picking one writes "@Name" as a mailto
 * link and adds them to To if they aren't on the email yet.
 */
export function MentionHelper({ editor, onMention }: { editor: Editor | null; onMention: (r: Recipient) => void }) {
  useI18n();
  const [query, setQuery] = useState<{ text: string; from: number; to: number; x: number; y: number } | null>(null);
  const [found, setFound] = useState<Recipient[]>([]);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!editor) return;
    const look = () => {
      const { state, view } = editor;
      const sel = state.selection;
      if (!sel.empty) { setQuery(null); return; }
      const before = state.doc.textBetween(Math.max(0, sel.from - 40), sel.from, "\n", "\n");
      const m = /(?:^|\s)@([\p{L}\p{N}._-]{1,30})$/u.exec(before);
      if (!m) { setQuery(null); return; }
      const start = sel.from - m[1].length - 1;
      const c = view.coordsAtPos(sel.from);
      setQuery({ text: m[1], from: start, to: sel.from, x: c.left, y: c.bottom });
    };
    editor.on("update", look);
    editor.on("selectionUpdate", look);
    return () => { editor.off("update", look); editor.off("selectionUpdate", look); };
  }, [editor]);

  useEffect(() => {
    if (!query) { setFound([]); return; }
    let live = true;
    api.searchRecipients(query.text).then((r) => { if (live) { setFound((r ?? []).slice(0, 6)); setActive(0); } }).catch(() => {});
    return () => { live = false; };
  }, [query?.text]); // eslint-disable-line react-hooks/exhaustive-deps

  function pick(r: Recipient) {
    if (!editor || !query) return;
    const name = r.name || r.email.split("@")[0];
    editor.chain().focus().deleteRange({ from: query.from, to: query.to })
      .insertContent([
        { type: "text", text: `@${name}`, marks: [{ type: "link", attrs: { href: `mailto:${r.email}` } }] },
        { type: "text", text: " " },
      ]).run();
    onMention(r);
    setQuery(null);
  }

  useEffect(() => {
    if (!editor || !query || found.length === 0) return;
    const dom = editor.view.dom;
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % found.length); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a - 1 + found.length) % found.length); }
      else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); pick(found[active]); }
      else if (e.key === "Escape") setQuery(null);
    };
    dom.addEventListener("keydown", key, true);
    return () => dom.removeEventListener("keydown", key, true);
  });

  if (!query || found.length === 0) return null;
  return (
    <div className="bg-popover text-popover-foreground fixed z-50 w-72 overflow-hidden rounded-lg border shadow-lg"
      style={{ left: Math.min(query.x, window.innerWidth - 300), top: query.y + 4 }}>
      <div className="text-muted-foreground px-3 pt-2 pb-1 text-xs">{t("提及")}</div>
      {found.map((r, i) => (
        <button key={r.email} type="button" onMouseDown={(e) => { e.preventDefault(); pick(r); }}
          className={`flex w-full flex-col items-start px-3 py-1.5 text-left text-sm ${i === active ? "bg-accent" : ""}`}>
          <span className="font-medium">{r.name || r.email}</span>
          {r.name && <span className="text-muted-foreground text-xs">{r.email}</span>}
        </button>
      ))}
    </div>
  );
}
