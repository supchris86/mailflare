"use client";

// Post: Mailflare's assistant in Messages. The same assistant as in Mail and on Post's home page (/api/agent/chat
// through the core's AgentAsk), with the open conversation handed over as context each time. Replies it writes for you
// come back in a ```reply block and get a "Use as reply" button that puts them in the text box; nothing is sent until
// you send it.
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, CornerDownLeft, Loader2, MessageSquareText, PenLine, RotateCcw, Sparkles, Square, Languages, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { onEvent } from "@/lib/api";
import { native } from "@/lib/mailflare";
import { cn } from "@/lib/utils";
import type { Chat, Msg } from "@/components/messages/messages-shell";

interface Turn { role: "user" | "assistant"; text: string; pending?: boolean; tools: { name: string; state: string }[] }

const HERE = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const MAX_CONTEXT = 8000;

/** The conversation as plain lines, oldest first, newest kept when it's long. */
function transcript(chat: Chat, msgs: Msg[]): string {
  const lines = msgs
    .filter((m) => !m.pending && m.kind !== "deleted" && m.kind !== "notice")
    .map((m) => {
      const who = m.fromMe ? "Me" : m.senderName || chat.name;
      const what = m.text || (m.media ? `[${m.kind === "image" ? "photo" : m.kind === "video" ? "video" : m.kind === "audio" ? "voice message" : "attachment"}]` : "");
      return `${new Date(m.ts).toLocaleString()} — ${who}: ${what}`;
    });
  let out = "";
  for (let i = lines.length - 1; i >= 0; i--) {
    if (out.length + lines[i].length > MAX_CONTEXT) break;
    out = lines[i] + "\n" + out;
  }
  return out.trim();
}

function withContext(chat: Chat, msgs: Msg[], ask: string): string {
  const who = chat.group ? `the group "${chat.name}" (${chat.people.join(", ")})` : chat.name;
  return [
    `[Context from Post's Messages app: my text conversation (SMS/RCS through Google Messages) with ${who}. Transcript, oldest first:`,
    transcript(chat, msgs) || "(no messages yet)",
    "]",
    "When you write a text message for me to send, put just that message inside a ```reply block. Keep texts short and natural, like a text message, not an email.",
    "",
    ask,
  ].join("\n");
}

/** Splits an answer into text and ```reply blocks. */
function parts(text: string): { kind: "text" | "reply"; value: string }[] {
  const out: { kind: "text" | "reply"; value: string }[] = [];
  const re = /```(?:reply|text)?\s*\n?([\s\S]*?)(?:```|$)/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) out.push({ kind: "text", value: text.slice(at, m.index) });
    if (m[1].trim()) out.push({ kind: "reply", value: m[1].trim() });
    at = re.lastIndex;
  }
  if (at < text.length) out.push({ kind: "text", value: text.slice(at) });
  return out.filter((p) => p.value.trim());
}

const PROMPTS = (chat: Chat, draft: string) => [
  { icon: CornerDownLeft, label: "Suggest a reply", detail: "Three short options", ask: `Suggest three short replies I could send next, each in its own reply block.` },
  { icon: MessageSquareText, label: "Catch me up", detail: "Summarize this chat", ask: `Summarize this conversation${chat.group ? " and who said what" : ""} in a few lines, and tell me if anything needs an answer from me.` },
  draft.trim()
    ? { icon: PenLine, label: "Improve my draft", detail: "Friendlier and clearer", ask: `Rewrite my draft so it reads clearly and warmly, keeping it short: "${draft.trim()}"` }
    : { icon: PenLine, label: "Help me write", detail: "Tell it what to say", ask: "Help me write a text for this conversation. Ask me what I want to say." },
  { icon: Languages, label: "Translate the last message", detail: "Into English", ask: "Translate the last message I received into English, and if it isn't English, suggest a reply in its language too." },
];

export function MessagesAssistant({ chat, msgs, draft, onUse, onClose }: { chat: Chat; msgs: Msg[]; draft: string; onUse: (text: string) => void; onClose: () => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const conversation = useRef("");
  const scroller = useRef<HTMLDivElement>(null);

  // (A new chat starts a new assistant conversation: the parent keys this panel by the chat.)
  useEffect(() => onEvent("agent:event", (m: { reqId: string; ev?: Record<string, unknown>; done?: boolean; error?: string; conversationId?: string }) => {
    if (!m || m.reqId !== asking) return;
    if (m.done) {
      if (m.conversationId) conversation.current = m.conversationId;
      if (m.error) toast.error(m.error.replace(/^\d+\s*/, ""));
      setTurns((c) => c.map((x, i) => (i === c.length - 1 ? { ...x, pending: false } : x)));
      setAsking(null);
      return;
    }
    const ev = m.ev ?? {};
    setTurns((c) => {
      const last = c[c.length - 1];
      if (!last || last.role !== "assistant") return c;
      let next = last;
      if (ev.type === "text") next = { ...last, text: last.text + String(ev.text ?? "") };
      else if (ev.type === "reclassify" && last.text.endsWith(String(ev.text ?? ""))) next = { ...last, text: last.text.slice(0, -String(ev.text).length) };
      else if (ev.type === "tool") {
        const name = String(ev.name ?? "tool"), state = String(ev.state ?? "");
        next = { ...last, tools: last.tools.some((t) => t.name === name) ? last.tools.map((t) => (t.name === name ? { name, state } : t)) : [...last.tools, { name, state }] };
      } else if (ev.type === "error") toast.error(String(ev.message ?? "The assistant ran into a problem."));
      return [...c.slice(0, -1), next];
    });
  }), [asking]);

  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [turns]);

  async function ask(text: string, shown?: string) {
    const question = text.trim();
    if (!question || asking) return;
    const id = uid();
    setAsking(id);
    setTurns((c) => [...c, { role: "user", text: shown || question, tools: [] }, { role: "assistant", text: "", tools: [], pending: true }]);
    setInput("");
    try {
      await native("AgentAsk", id, withContext(chat, msgs, question), conversation.current, HERE);
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, ""));
      setTurns((c) => c.slice(0, -2));
      setAsking(null);
    }
  }
  const stop = () => { if (asking) void native("AgentStop", asking).catch(() => {}); };
  const restart = () => { stop(); setTurns([]); conversation.current = ""; setAsking(null); };
  const prompts = useMemo(() => PROMPTS(chat, draft), [chat, draft]);

  return (
    <aside className="flex w-[360px] shrink-0 flex-col border-l bg-card/40 animate-in slide-in-from-right-4 fade-in duration-200" aria-label="Assistant">
      <div className="titlebar flex h-14 items-center gap-2 border-b px-4">
        <Sparkles className="size-5 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">Assistant</div>
          <div className="truncate text-xs text-muted-foreground">Reading your chat with {chat.name}</div>
        </div>
        {turns.length > 0 && <Button variant="ghost" size="icon" className="size-8" title="New conversation" onClick={restart}><RotateCcw className="size-4" /></Button>}
        <Button variant="ghost" size="icon" className="size-8" title="Close" onClick={onClose}><X className="size-4" /></Button>
      </div>
      <div ref={scroller} className="flex-1 space-y-4 overflow-y-auto p-4">
        {turns.length === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Ask about this conversation, or let the assistant draft your next text. Nothing is sent until you send it.</p>
            {prompts.map((p) => (
              <button key={p.label} onClick={() => void ask(p.ask, p.label)} className="flex w-full items-start gap-3 rounded-2xl border bg-background p-3 text-left transition hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-sm">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary"><p.icon className="size-4" /></span>
                <span className="min-w-0"><span className="block text-sm font-medium">{p.label}</span><span className="block text-xs text-muted-foreground">{p.detail}</span></span>
              </button>
            ))}
          </div>
        ) : turns.map((t, i) => t.role === "user" ? (
          <div key={i} className="ml-8 rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap text-primary-foreground">{t.text}</div>
        ) : (
          <div key={i} className="space-y-2 text-sm">
            {t.tools.map((x) => <div key={x.name} className="text-xs text-muted-foreground">{x.state === "running" ? "Working…" : "Done"} · {x.name.replace(/_/g, " ")}</div>)}
            {parts(t.text).map((p, j) => p.kind === "reply" ? (
              <div key={j} className="rounded-2xl border bg-background p-3">
                <div className="whitespace-pre-wrap">{p.value}</div>
                <Button size="sm" variant="secondary" className="mt-2 h-7 rounded-full px-3" onClick={() => { onUse(p.value); toast.success("Put in your text box"); }}>Use as reply</Button>
              </div>
            ) : <div key={j} className="leading-relaxed whitespace-pre-wrap">{p.value.trim()}</div>)}
            {t.pending && !t.text && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Thinking…</div>}
          </div>
        ))}
      </div>
      <div className="border-t p-3">
        <div className="flex items-end gap-2 rounded-2xl border bg-background p-1.5 pl-3 focus-within:border-primary/60">
          <Textarea value={input} onChange={(e) => setInput(e.target.value)} rows={1} placeholder="Ask about this chat"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(input); } }}
            className="max-h-32 min-h-8 resize-none border-0 bg-transparent p-1 text-sm shadow-none focus-visible:ring-0" />
          {asking
            ? <Button size="icon" variant="secondary" className={cn("size-8 shrink-0 rounded-full")} title="Stop" onClick={stop}><Square className="size-3.5" /></Button>
            : <Button size="icon" className="size-8 shrink-0 rounded-full" title="Ask" disabled={!input.trim()} onClick={() => void ask(input)}><ArrowUp className="size-4" /></Button>}
        </div>
      </div>
    </aside>
  );
}
