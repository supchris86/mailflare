"use client";

// Post for Windows and Mac: Messages, natively. Your Google Messages texts (SMS, RCS, group chats, reactions,
// pictures) from the phone, through the Worker's /messages/api (mautrix-gmessages and messages-api on the VPS). The
// same chats as mail.williamsfyi.com/messages. New texts also show as system notifications while Post runs
// (rust-core/src/app/messages_api.rs); clicking one opens its chat here.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Loader2, Sparkles, MessageSquarePlus, Paperclip, Reply, Search, SendHorizontal, Users, X, FileText, Smartphone } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { openExternal } from "@/lib/external";
import { native } from "@/lib/mailflare";
import { cn } from "@/lib/utils";
import { MessagesAssistant } from "@/components/messages/messages-assistant";

interface Last { text: string; ts: number; fromMe: boolean; kind: string; sender: string }
export interface Chat { id: string; name: string; avatar: string | null; group: boolean; people: string[]; last: Last | null; ts: number; unread: number; read: string | null; typing?: string[] }
interface Media { url: string | null; thumb: string | null; mime: string; size: number; w: number; h: number; name: string }
interface Reaction { key: string; count: number; mine: boolean; myId?: string }
export interface Msg { id: string; ts: number; fromMe: boolean; sender: string; senderName: string; kind: string; text: string; media?: Media; replyTo?: string; edited?: boolean; reactions?: Reaction[]; pending?: boolean; failed?: boolean }
interface Status { paired: boolean; unreachable?: boolean; state?: string; message?: string; phone?: string; error?: string; live?: { state: string; message: string } }
interface Step { loginId: string; stepId: string; type?: string; display?: string; data?: string; qr?: string; instructions?: string; done?: boolean; cookies?: { url: string; fields: { id: string; required: boolean }[]; browserOnly: boolean; extractJs?: string } }
const GOOGLE_SIGNIN = "https://accounts.google.com/AccountChooser?continue=https://messages.google.com/web/config";
interface Contact { name: string; numbers: string[] }

const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const COLORS = ["#1a73e8", "#7c4dff", "#e8710a", "#188038", "#d93025", "#9334e6", "#00897b", "#c2185b", "#5f6368", "#f9ab00"];
const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^\d+\s*/, "");
const room = (id: string) => encodeURIComponent(id);
export const messagesCall = <T,>(verb: "GET" | "POST", path: string, body?: unknown) => native<T>("MessagesCall", verb, path, body === undefined ? "" : JSON.stringify(body));

// A chat to open when Messages mounts (a notification clicked while it wasn't open yet).
let pendingChat = "";
// The Messages web app's "Sign in with Google" opened Post (czlmail://messages/pair): start the sign-in.
let pairRequested = false;
export function requestOpenChat(id: string) {
  if (id === "pair") {
    pairRequested = true;
    window.dispatchEvent(new CustomEvent("post:messages-pair"));
    return;
  }
  pendingChat = id;
  window.dispatchEvent(new CustomEvent("post:open-chat", { detail: id }));
}

const mediaCache = new Map<string, Promise<string>>();
function useMedia(path: string | null | undefined, thumb?: number) {
  const key = path ? path + "|" + (thumb ?? "") : "";
  const [got, setGot] = useState<{ key: string; src: string } | null>(null);
  useEffect(() => {
    if (!path) return;
    let p = mediaCache.get(key);
    if (!p) { p = native<string>("MessagesMedia", path, thumb ? String(thumb) : ""); mediaCache.set(key, p); p.catch(() => mediaCache.delete(key)); }
    let live = true;
    p.then((src) => { if (live) setGot({ key, src }); }).catch(() => {});
    return () => { live = false; };
  }, [key, path, thumb]);
  return got && got.key === key ? got.src : null;
}

function colorFor(s: string) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return COLORS[h % COLORS.length]; }
function initials(name: string) {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/);
  return ((parts[0] ?? "")[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "");
}

function ChatAvatar({ chat, size = 44 }: { chat: Pick<Chat, "id" | "name" | "avatar" | "group">; size?: number }) {
  const img = useMedia(chat.avatar, 96);
  const ini = initials(chat.name).toUpperCase();
  return (
    <span className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white" style={{ width: size, height: size, background: colorFor(chat.id || chat.name), fontSize: size * 0.38 }}>
      {img ? <img src={img} alt="" className="size-full object-cover" /> : chat.group ? <Users className="size-1/2" /> : ini && !/^[+\d]/.test(chat.name) ? ini : <Smartphone className="size-1/2" />}
    </span>
  );
}

function timeShort(ts: number) {
  if (!ts) return "";
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if ((+now - +d) / 86400000 < 6) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
function dayLabel(ts: number) {
  const d = new Date(ts), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

function Linkified({ text }: { text: string }) {
  const parts: (string | { url: string })[] = [];
  const re = /\bhttps?:\/\/[^\s<>"']+/gi;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const url = m[0].replace(/[).,!?]+$/, "");
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push({ url });
    last = m.index + url.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts.map((p, i) => typeof p === "string" ? <span key={i}>{p}</span> : <a key={i} className="underline" href={p.url} onClick={(e) => { e.preventDefault(); void openExternal(p.url); }}>{p.url}</a>)}</>;
}

function MediaView({ m }: { m: Msg }) {
  const isImage = m.kind === "image";
  const thumb = useMedia(isImage ? (m.media?.thumb ?? m.media?.url) : null, 640);
  const [full, setFull] = useState(false);
  const fullSrc = useMedia(full || m.kind === "video" || m.kind === "audio" ? m.media?.url : null);
  if (!m.media) return null;
  if (isImage) {
    const w = Math.min(320, m.media.w || 320);
    return (
      <>
        <button className="block overflow-hidden rounded-2xl bg-muted" style={{ width: w, aspectRatio: m.media.w && m.media.h ? `${m.media.w} / ${m.media.h}` : undefined }} onClick={() => setFull(true)}>
          {thumb ? <img src={thumb} alt={m.media.name} className="size-full object-cover" /> : <Loader2 className="m-6 size-5 animate-spin text-muted-foreground" />}
        </button>
        {full && (
          <div className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/85" onClick={() => setFull(false)}>
            {fullSrc ? <img src={fullSrc} alt="" className="max-h-[92vh] max-w-[94vw]" /> : <Loader2 className="size-8 animate-spin text-white" />}
          </div>
        )}
      </>
    );
  }
  if (m.kind === "video") return fullSrc ? <video src={fullSrc} controls className="max-h-[360px] max-w-[320px] rounded-2xl" /> : <div className="flex h-40 w-64 items-center justify-center rounded-2xl bg-muted"><Loader2 className="size-5 animate-spin" /></div>;
  if (m.kind === "audio") return fullSrc ? <audio src={fullSrc} controls className="w-64" /> : <Loader2 className="size-5 animate-spin" />;
  return (
    <button className="inline-flex items-center gap-2 rounded-2xl bg-muted px-3 py-2 text-left text-sm" onClick={async () => {
      try {
        const data = await native<string>("MessagesMedia", m.media!.url!, "");
        const a = document.createElement("a"); a.href = data; a.download = m.media!.name || "file"; a.click();
      } catch (e) { toast.error(errText(e)); }
    }}>
      <FileText className="size-5" /> {m.media.name || "File"}{m.media.size ? ` · ${m.media.size > 1048576 ? (m.media.size / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(m.media.size / 1024)) + " KB"}` : ""}
    </button>
  );
}

/**
 * Pairing. Google Messages now pairs with the Google account (QR codes are gone in the US): sign in to Google in a
 * private browser window, paste that session here, then tap the matching emoji on the phone. A QR code is still offered.
 */
/**
 * Pairing with Google Messages. With [repair], the pairing that's there gets a fresh Google sign-in instead (after
 * Google ended its session): same phone, same chats, nothing to tap on the phone.
 */
function Pairing({ onDone, repair = false, onCancel }: { onDone: () => void; repair?: boolean; onCancel?: () => void }) {
  const [flow, setFlow] = useState<"google" | "qr">("google");
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(0);
  // Waits on the phone (a QR code being scanned, or the emoji being tapped) until paired.
  const waitFrom = useCallback(async (s: Step, token: number) => {
    while (live.current === token) {
      setStep(s);
      if (s.done) { toast(repair ? "Messages is connected again" : "Paired with your phone"); onDone(); return; }
      if (s.type === "cookies") return;
      s = await messagesCall<Step>("POST", "pair/wait", { loginId: s.loginId, stepId: s.stepId });
    }
  }, [onDone]);
  useEffect(() => {
    const token = ++live.current;
    setStep(null); setError(""); setPasted("");
    messagesCall<Step>("POST", "pair/start", { flow, repair }).then((s) => waitFrom(s, token)).catch((e) => { if (live.current === token) setError(errText(e)); });
    return () => { live.current++; };
  }, [flow, attempt, waitFrom, repair]);
  const rt = (window as unknown as { runtime?: { GoogleSignIn?: () => Promise<Record<string, string>>; GoogleBotGuard?: (script: string) => Promise<string>; GoogleClose?: () => Promise<void> } }).runtime;
  // Google's security check: the step after the cookies, when Google asks for it.
  const check = step?.type === "cookies" && !!step.cookies?.extractJs;
  const submit = async (values?: Record<string, string>) => {
    if (!step || (!values && !pasted.trim())) { setError(check ? "Paste the result of the security check first." : "Paste the copied request first."); return; }
    const token = live.current;
    setBusy(true); setError("");
    try {
      const body = values ? { loginId: step.loginId, stepId: step.stepId, values }
        : check ? { loginId: step.loginId, stepId: step.stepId, values: { botguard_token: pasted.trim() } }
        : { loginId: step.loginId, stepId: step.stepId, fields: step.cookies?.fields.map((f) => f.id), pasted };
      let next = await messagesCall<Step>("POST", "pair/cookies", body);
      setPasted("");
      if (next.type === "cookies" && next.cookies?.extractJs) {
        if (values && rt?.GoogleBotGuard) {
          // Post's sign-in window is still open on Messages for web: the check runs there by itself.
          const result = await rt.GoogleBotGuard(next.cookies.extractJs);
          next = await messagesCall<Step>("POST", "pair/cookies", { loginId: next.loginId, stepId: next.stepId, values: { botguard_token: result } });
        } else { setStep(next); return; }
      }
      if (values) void rt?.GoogleClose?.();
      if (next.type === "cookies") throw new Error("Google turned the security check down. Start again.");
      void waitFrom(next, token).catch((e) => { if (live.current === token) setError(errText(e)); });
    } catch (e) {
      if (values) void rt?.GoogleClose?.();
      const msg = errText(e);
      setError(msg);
      if (!/sign-in cookies were found|reply, not the request/.test(msg)) setAttempt((a) => a + 1);
    } finally { setBusy(false); }
  };
  const copyCheck = () => {
    const js = step?.cookies?.extractJs;
    if (!js) return;
    const wrapped = `(async () => { const r = await (${js}); const t = r && r.botguard_token; try { copy(t); } catch (e) {} console.log(t); console.log("%cCopied. Go back to Messages and paste it.", "font-size:16px;color:#1a73e8"); })();`;
    void navigator.clipboard.writeText(wrapped).then(() => toast("Security check copied"));
  };
  // Post's own Google sign-in window (Windows and Mac): reads the sign-in itself, nothing to copy or paste.
  const signIn = rt?.GoogleSignIn;
  const [manual, setManual] = useState(false);
  const googleSignIn = async () => {
    if (!signIn) return;
    setBusy(true); setError("");
    try { const values = await signIn(); setBusy(false); await submit(values); }
    catch (e) { setBusy(false); setError(errText(e)); }
  };
  // Asked for by the web app's button: go straight to Google's sign-in once the pairing step is ready.
  const [asked, setAsked] = useState(() => pairRequested);
  useEffect(() => {
    const on = () => setAsked(true);
    window.addEventListener("post:messages-pair", on);
    return () => window.removeEventListener("post:messages-pair", on);
  }, []);
  useEffect(() => {
    if (!asked || !signIn || manual || busy || !step || step.type !== "cookies" || step.cookies?.extractJs) return;
    pairRequested = false;
    setAsked(false);
    void googleSignIn();
  }, [asked, signIn, manual, busy, step]); // eslint-disable-line react-hooks/exhaustive-deps
  const copyLink = () => { void navigator.clipboard.writeText(GOOGLE_SIGNIN).then(() => toast("Link copied")); };
  const emoji = step && (step.display === "emoji" || step.display === "code");
  const lead = repair && !emoji && !check && flow !== "qr" ? "Google ended Messages’ sign-in. Sign in to Google again: your chats stay, and there’s usually nothing to tap on your phone."
    : emoji ? "Last step: confirm it's you on your phone."
    : check ? "Google wants a quick security check from the window you signed in with."
    : flow === "qr" ? "Pair your phone once. Your texts keep coming from your number, and you can read and reply here."
    : signIn && !manual ? "Google Messages pairs with your Google account now. Sign in once, then confirm on your phone."
    : "Google Messages pairs with your Google account now. Sign in once in a private window, bring that sign-in here, and confirm on your phone.";
  const steps: React.ReactNode[] = check ? [
    <>Go back to the private window (still on Messages for web), press <b>F12</b> and open <b>Console</b>.</>,
    <>Press <b>Copy check</b>, paste it into the Console and press <b>Enter</b>. (Chrome may ask you to type <b>allow pasting</b> first.) After a few seconds it says <b>Copied</b>.</>,
    <>Paste the result here and press <b>Continue</b>.</>,
  ] : emoji ? [
    <>Google Messages on your phone shows a few emoji (open it if it doesn’t).</>,
    <>Tap the one that matches the emoji here.</>,
  ] : flow === "qr" ? [
    <>Open <b>Google Messages</b> on your Android phone.</>,
    <>Tap your profile picture, then <b>Device pairing</b>.</>,
    <>Tap <b>QR code scanner</b> and point your phone at the code. (No scanner? Your phone uses account pairing: sign in with Google instead.)</>,
  ] : signIn && !manual ? [
    <>Press <b>Sign in with Google</b> and sign in with the Google account your phone’s Google Messages uses.</>,
    <>Post reads the sign-in from that window and closes it. Nothing to copy or paste.</>,
    repair ? <>Texts that came in meanwhile catch up by themselves.</> : <>Tap the matching emoji in Google Messages on your phone.</>,
  ] : [
    <>Open a private window in your browser (<b>Ctrl+Shift+N</b>, or <b>⌘+Shift+N</b> on a Mac), paste the sign-in link and sign in with the Google account your phone’s Google Messages uses. <Button size="sm" variant="outline" className="ml-1 h-7 rounded-full px-3 align-middle" onClick={copyLink}>Copy link</Button></>,
    <>When Messages for web opens, press <b>F12</b>, open <b>Network</b>, type <b>config</b> in the filter box and reload. Right-click the <b>config</b> row and choose <b>Copy › Copy as cURL</b> (not Copy response).</>,
    <>Paste it here and press <b>Continue</b>. Then close the private window (don’t sign out).</>,
  ];
  return (
    <div className="flex min-h-full items-center justify-center p-8">
      <div className="grid w-full max-w-[920px] overflow-hidden rounded-[28px] border bg-card shadow-[0_1px_2px_rgba(0,0,0,.06),0_12px_32px_rgba(0,0,0,.12)] md:grid-cols-[1fr_auto]">
        <div className="flex flex-col gap-5 p-11 pb-9">
          <img src="/app-icons/messages.png" alt="" className="size-14" />
          <h2 className="text-[28px] leading-tight font-semibold tracking-tight">{repair ? "Sign in to Google again" : "Use Messages on this computer"}</h2>
          <p className="max-w-[440px] text-base leading-relaxed text-muted-foreground">{lead}</p>
          <ol className="flex flex-col gap-3.5">
            {steps.map((text, i) => (
              <li key={i} className="flex items-start gap-3.5 text-[15px] leading-snug">
                <span className="-mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">{i + 1}</span>
                <span>{text}</span>
              </li>
            ))}
          </ol>
          <div className="mt-auto flex gap-2.5 border-t pt-4 text-[13px] leading-normal text-muted-foreground">
            <Smartphone className="mt-px size-[18px] shrink-0" />
            <span>Keep your phone on and connected to the internet: texts reach Post through it.{" "}
              {!emoji && !repair && <button className="text-primary underline" onClick={() => setFlow(flow === "qr" ? "google" : "qr")}>{flow === "qr" ? "Sign in with your Google account instead" : "Pair with a QR code instead"}</button>}
              {onCancel && <button className="ml-2 text-primary underline" onClick={onCancel}>Not now</button>}
            </span>
          </div>
        </div>
        <div className="flex flex-col items-center justify-center gap-4 bg-muted/60 p-11">
          {emoji ? (
            <>
              <div className="flex size-[200px] items-center justify-center rounded-[28px] bg-card text-[112px] leading-none shadow-sm">{step?.data}</div>
              <p className="max-w-[280px] text-center text-[13px] text-muted-foreground">Waiting for you to tap it on your phone…</p>
            </>
          ) : flow === "qr" ? (
            <>
              <div className="flex size-[280px] items-center justify-center rounded-[20px] bg-white p-3.5 shadow-sm">
                {step?.qr ? <img src={step.qr} alt="QR code to scan with Google Messages" className="size-full [image-rendering:pixelated]" /> : <Loader2 className="size-6 animate-spin text-neutral-500" />}
              </div>
              <p className="max-w-[280px] text-center text-[13px] text-muted-foreground">The code refreshes by itself until you scan it.</p>
            </>
          ) : check ? (
            <div className="flex w-[320px] max-w-full flex-col gap-2.5">
              <Button variant="outline" className="self-start rounded-full px-5" onClick={copyCheck}>Copy check</Button>
              <label htmlFor="mf-google-check" className="text-sm font-semibold">The result</label>
              <Textarea id="mf-google-check" value={pasted} onChange={(e) => setPasted(e.target.value)} rows={5} spellCheck={false} autoComplete="off"
                placeholder="Paste what the check copied" className="min-h-[110px] resize-y rounded-2xl font-mono text-xs" />
              <Button className="self-start rounded-full px-6" onClick={() => void submit()} disabled={busy}>{busy && <Loader2 className="size-4 animate-spin" />}Continue</Button>
            </div>
          ) : signIn && !manual ? (
            <div className="flex w-[300px] max-w-full flex-col items-center gap-4 text-center">
              <Button size="lg" className="h-12 w-full rounded-full text-base" onClick={() => void googleSignIn()} disabled={busy || !step}>
                {busy ? <Loader2 className="size-5 animate-spin" /> : <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true"><path fill="currentColor" d="M21.35 11.1H12v2.98h5.35c-.23 1.4-1.66 4.1-5.35 4.1-3.22 0-5.85-2.67-5.85-5.96S8.78 6.26 12 6.26c1.84 0 3.07.78 3.77 1.45l2.57-2.47C16.69 3.7 14.55 2.75 12 2.75 6.89 2.75 2.75 6.89 2.75 12S6.89 21.25 12 21.25c5.34 0 8.88-3.75 8.88-9.04 0-.61-.07-1.07-.15-1.53z"/></svg>}
                Sign in with Google
              </Button>
              <p className="text-[13px] text-muted-foreground">Google’s own sign-in opens in a private window. Only the sign-in cookies are kept, on your own server, to link Google Messages.</p>
              <button className="text-[13px] text-primary underline" onClick={() => setManual(true)}>Paste a sign-in instead</button>
            </div>
          ) : (
            <div className="flex w-[320px] max-w-full flex-col gap-2.5">
              <label htmlFor="mf-google-paste" className="text-sm font-semibold">Your Google sign-in</label>
              <Textarea id="mf-google-paste" value={pasted} onChange={(e) => setPasted(e.target.value)} rows={7} spellCheck={false} autoComplete="off"
                placeholder="Paste the copied cURL command here" className="min-h-[150px] resize-y rounded-2xl font-mono text-xs" />
              <Button className="self-start rounded-full px-6" onClick={() => void submit()} disabled={busy || !step}>{busy && <Loader2 className="size-4 animate-spin" />}Continue</Button>
              <p className="text-[13px] text-muted-foreground">Only the Google sign-in cookies are kept, on your own server, to link Google Messages.</p>
            </div>
          )}
          {error && <p className="max-w-[300px] text-center text-sm text-red-500">{error} <button className="underline" onClick={() => { setError(""); setAttempt((a) => a + 1); }}>Try again</button></p>}
        </div>
      </div>
    </div>
  );
}

export function MessagesShell({ active }: { active: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [chats, setChats] = useState<Chat[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [read, setRead] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [text, setText] = useState("");
  const [assistant, setAssistant] = useState(false);
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [starting, setStarting] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const openRef = useRef<string | null>(null);
  useEffect(() => { openRef.current = open; }, [open]);
  /** Opens a chat (or none), starting it fresh. */
  const select = useCallback((id: string | null) => {
    openRef.current = id;
    setOpen(id); setMsgs([]); setNext(null); setReplyTo(null); setText("");
  }, []);

  const loadStatus = useCallback(async () => {
    try { setStatus(await messagesCall<Status>("GET", "status")); setError(""); } catch (e) { setError(errText(e)); }
  }, []);
  const loadChats = useCallback(async () => {
    try { const r = await messagesCall<{ chats: Chat[] }>("GET", "chats"); setChats(r.chats ?? []); } catch { /* keep the last list */ }
  }, []);
  const loadMsgs = useCallback(async (id: string, keepOlder: boolean) => {
    try {
      const r = await messagesCall<{ messages: Msg[]; next: string | null; read: string | null }>("GET", `chats/${room(id)}/messages`);
      if (openRef.current !== id) return;
      setMsgs((old) => {
        const fresh = r.messages ?? [];
        const ids = new Set(fresh.map((m) => m.id));
        const older = keepOlder && fresh.length ? old.filter((m) => !ids.has(m.id) && !m.pending && !m.failed && m.ts < fresh[0].ts) : [];
        const waiting = old.filter((m) => (m.pending || m.failed) && !ids.has(m.id));
        return [...older, ...fresh, ...waiting];
      });
      if (!keepOlder) setNext(r.next);
      setRead(r.read);
    } catch (e) { if (!keepOlder) toast.error(errText(e)); }
  }, []);

  useEffect(() => { if (active) void loadStatus(); }, [active, loadStatus]);
  // The bridge on the server was restarting or slow: look again shortly (the chats stay on screen meanwhile).
  useEffect(() => {
    if (!active || !status?.unreachable) return;
    const t = setTimeout(() => void loadStatus(), 10000);
    return () => clearTimeout(t);
  }, [active, status, loadStatus]);
  useEffect(() => {
    if (!active || !status?.paired) return;
    void loadChats();
    // Quicker while a chat is open, so "… is typing…" shows up (and goes away) about when it does on the phone.
    const t = setInterval(() => void loadChats(), open ? 1500 : 4000);
    return () => clearInterval(t);
  }, [active, status?.paired, loadChats, open]);
  // Tell the core which chat is on screen (no notification for it) — only while Post is in front: a chat left
  // open in a minimised or background window still gets its notifications.
  useEffect(() => {
    const tell = () => {
      const seen = active && open && document.visibilityState === "visible" && document.hasFocus();
      void messagesCall("GET", `open/${seen ? open : ""}`).catch(() => {});
    };
    tell();
    window.addEventListener("focus", tell);
    window.addEventListener("blur", tell);
    document.addEventListener("visibilitychange", tell);
    return () => { window.removeEventListener("focus", tell); window.removeEventListener("blur", tell); document.removeEventListener("visibilitychange", tell); };
  }, [active, open]);
  useEffect(() => {
    const go = (e: Event) => { const id = (e as CustomEvent<string>).detail; if (id) { select(id); pendingChat = ""; } };
    window.addEventListener("post:open-chat", go);
    const waiting = pendingChat;
    pendingChat = "";
    if (waiting) queueMicrotask(() => select(waiting));
    return () => window.removeEventListener("post:open-chat", go);
  }, [select]);

  // The web app's "Sign in with Google" while this account is already paired: nothing to do but say so.
  const paired = !!status?.paired;
  // If Google ended the pairing's sign-in, the button means "sign in again": that repairs it in place.
  const needsSignIn = !!status?.paired && ["BAD_CREDENTIALS", "LOGGED_OUT"].includes((status.live ?? { state: status.state ?? "" }).state);
  useEffect(() => {
    const on = () => {
      if (!paired) return;
      if (needsSignIn) { setRepairing(true); return; }  // pairRequested stays set: the sign-in opens by itself
      pairRequested = false; toast.success("Messages is already linked to your phone");
    };
    window.addEventListener("post:messages-pair", on);
    if (paired && pairRequested) on();
    return () => window.removeEventListener("post:messages-pair", on);
  }, [paired, needsSignIn]);

  // Tell the other side you're typing (Google Messages shows it), at most every 6 seconds while typing.
  const lastTyping = useRef(0);
  const typingNow = () => {
    const now = Date.now();
    if (!open || now - lastTyping.current < 6000) return;
    lastTyping.current = now;
    void messagesCall("POST", `chats/${room(open)}/typing`, { on: true }).catch(() => {});
  };

  const current = chats.find((c) => c.id === open) ?? null;
  // A new message or receipt in the open chat: reload it.
  const marker = current ? `${current.ts}|${current.read}|${(current.last?.text ?? "").length}` : "";
  useEffect(() => { if (open) void loadMsgs(open, true); }, [open, marker, loadMsgs]);
  useEffect(() => { if (open) void loadMsgs(open, false); }, [open, loadMsgs]);
  useEffect(() => { const el = scroller.current; if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 200) el.scrollTop = el.scrollHeight; }, [msgs]);
  // Mark read when looking.
  useEffect(() => {
    if (!active || !open || !current?.unread) return;
    const last = [...msgs].reverse().find((m) => !m.pending && !m.id.startsWith("pending-"));
    if (!last) return;
    const id = open;
    void messagesCall("POST", `chats/${room(id)}/read`, { eventId: last.id })
      .then(() => setChats((cs) => cs.map((c) => c.id === id ? { ...c, unread: 0 } : c)))
      .catch(() => {});
  }, [active, open, current?.unread, msgs]);

  async function loadOlder() {
    if (!open || !next) return;
    const id = open, el = scroller.current, before = el?.scrollHeight ?? 0;
    try {
      const r = await messagesCall<{ messages: Msg[]; next: string | null }>("GET", `chats/${room(id)}/messages?from=${encodeURIComponent(next)}`);
      if (openRef.current !== id) return;
      setMsgs((old) => { const ids = new Set(old.map((m) => m.id)); return [...(r.messages ?? []).filter((m) => !ids.has(m.id)), ...old]; });
      setNext(r.next);
      requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
    } catch { /* try again on the next scroll */ }
  }

  async function sendText() {
    const t = text.trim(); if (!t || !open) return;
    const id = open, reply = replyTo?.id;
    const temp: Msg = { id: "pending-" + Date.now(), ts: Date.now(), fromMe: true, sender: "", senderName: "", kind: "text", text: t, pending: true, replyTo: reply };
    setMsgs((m) => [...m, temp]); setText(""); setReplyTo(null);
    requestAnimationFrame(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; });
    try {
      const r = await messagesCall<{ id: string }>("POST", `chats/${room(id)}/send`, { text: t, replyTo: reply });
      setMsgs((m) => m.map((x) => x.id === temp.id ? { ...x, id: r.id, pending: false } : x));
    } catch (e) {
      setMsgs((m) => m.map((x) => x.id === temp.id ? { ...x, pending: false, failed: true } : x));
      toast.error("Not sent: " + errText(e));
    }
  }
  async function upload(files: FileList | File[] | null) {
    if (!files || !open) return;
    for (const f of Array.from(files)) {
      if (f.size > 100 * 1024 * 1024) { toast.error(`${f.name} is too big (100 MB at most)`); continue; }
      const b64 = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1] ?? ""); r.onerror = reject; r.readAsDataURL(f); });
      const t = toast.loading(`Sending ${f.name}…`);
      try { await native("MessagesUpload", open, f.name, f.type || "application/octet-stream", b64); toast.success(`Sent ${f.name}`, { id: t }); void loadChats(); }
      catch (e) { toast.error(`Couldn't send ${f.name}: ${errText(e)}`, { id: t }); }
    }
  }
  async function toggleReaction(m: Msg, key: string) {
    if (!open) return;
    const mine = m.reactions?.find((r) => r.key === key && r.mine);
    try {
      if (mine?.myId) await messagesCall("POST", `chats/${room(open)}/unreact`, { reactionId: mine.myId });
      else await messagesCall("POST", `chats/${room(open)}/react`, { eventId: m.id, key });
      void loadMsgs(open, true);
    } catch (e) { toast.error(errText(e)); }
  }

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? chats.filter((c) => c.name.toLowerCase().includes(q) || c.people.join(" ").toLowerCase().includes(q) || (c.last?.text ?? "").toLowerCase().includes(q)) : chats;
  }, [chats, filter]);

  if (error) return <div className="flex h-full items-center justify-center p-8 text-center text-muted-foreground"><div><p className="mb-3">{error}</p><Button variant="outline" onClick={() => void loadStatus()}>Try again</Button></div></div>;
  if (!status) return <div className="flex h-full items-center justify-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>;
  if (!status.paired) return <div className="h-full overflow-auto"><Pairing onDone={() => void loadStatus()} /></div>;
  if (repairing) return <div className="h-full overflow-auto"><Pairing repair onDone={() => { setRepairing(false); void loadStatus(); }} onCancel={() => { pairRequested = false; setRepairing(false); }} /></div>;

  const live = status.live ?? { state: status.state ?? "", message: status.message ?? "" };
  const problem = live.state && !["CONNECTED", "BACKFILLING", "CONNECTING"].includes(live.state);
  const lastMine = [...msgs].reverse().find((m) => m.fromMe)?.id;
  const readIdx = read ? msgs.findIndex((m) => m.id === read) : -1;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {problem && (
        // A top row (titlebar): on Windows it makes room for the window's minimize / maximize / close buttons.
        <div className="titlebar px-3 pt-3">
        <div className="flex items-center gap-3 rounded-xl bg-red-500/10 px-4 py-2 text-sm">
          <span className="flex-1">{live.state === "BAD_CREDENTIALS" || live.state === "LOGGED_OUT" ? "Google ended Messages’ sign-in. Sign in again to keep texting here: your chats stay." : live.state === "TRANSIENT_DISCONNECT" ? "Your phone can't be reached right now. Texts catch up when it's online again." : live.state === "BRIDGE_UNREACHABLE" ? "Reconnecting to Messages on your server…" : `Your phone isn't connected (${live.message || live.state}).`}</span>
          {(live.state === "BAD_CREDENTIALS" || live.state === "LOGGED_OUT") && <Button size="sm" variant="outline" onClick={() => { pairRequested = true; setRepairing(true); }}>Sign in again</Button>}
        </div>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className={cn("flex w-[340px] shrink-0 flex-col border-r", open && "max-md:hidden")}>
          <div className="titlebar flex items-center gap-2 p-3">
            <label className="flex flex-1 items-center gap-2 rounded-full bg-muted px-3">
              <Search className="size-4 text-muted-foreground" />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search conversations" className="h-9 flex-1 bg-transparent text-sm outline-none" />
            </label>
            <Button size="icon" title="Start chat" onClick={() => setStarting(true)}><MessageSquarePlus className="size-4" /></Button>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-3">
            {shown.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">{filter ? "No conversations match." : "No conversations yet. They appear here as Google Messages sends them over."}</p>}
            {shown.map((c) => {
              const last = c.typing?.length ? "typing…" : c.last ? (c.last.fromMe ? "You: " : c.last.sender ? c.last.sender.split(" ")[0] + ": " : "") + c.last.text : "";
              return (
                <button key={c.id} onClick={() => select(c.id)} className={cn("flex w-full items-center gap-3 rounded-2xl p-2.5 text-left hover:bg-muted", c.id === open && "bg-primary/10")}>
                  <ChatAvatar chat={c} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className={cn("flex-1 truncate", c.unread ? "font-bold" : "font-medium")}>{c.name}</span>
                      <span className={cn("shrink-0 text-xs", c.unread ? "font-bold" : "text-muted-foreground")}>{timeShort(c.ts)}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className={cn("flex-1 truncate text-sm", c.unread ? "font-semibold" : "text-muted-foreground")}>{last}</span>
                      {c.unread > 0 && <span className="rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">{c.unread > 99 ? "99+" : c.unread}</span>}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </aside>
        <section className={cn("flex min-w-0 flex-1 flex-col", !open && "max-md:hidden")}
          onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void upload(e.dataTransfer.files); }}>
          {!current ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-muted-foreground">
              <img src="/app-icons/messages.png" alt="" className="size-20" />
              <h2 className="text-xl font-semibold text-foreground">Messages</h2>
              <p className="max-w-sm">Your texts from Google Messages on your phone{status.phone ? ` (${status.phone})` : ""}: SMS, RCS, group chats, reactions and pictures.</p>
            </div>
          ) : (
            <>
              <header className="titlebar flex items-center gap-3 border-b px-4 py-2.5">
                <Button size="icon" variant="ghost" className="md:hidden" onClick={() => select(null)}><ArrowLeft className="size-4" /></Button>
                <ChatAvatar chat={current} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{current.name}</div>
                  {current.group && <div className="truncate text-xs text-muted-foreground">{current.people.join(", ")}</div>}
                </div>
                <Button size="icon" variant={assistant ? "secondary" : "ghost"} className="rounded-full" title="Assistant" aria-pressed={assistant} onClick={() => setAssistant((a) => !a)}><Sparkles className={cn("size-5", assistant && "text-primary")} /></Button>
              </header>
              <div ref={scroller} className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-4 py-3" onScroll={(e) => { if (e.currentTarget.scrollTop < 120) void loadOlder(); }}>
                {next && <div className="self-center py-2 text-xs text-muted-foreground">Scroll up for older messages</div>}
                {msgs.map((m, i) => {
                  const prev = msgs[i - 1];
                  const newDay = !prev || new Date(prev.ts).toDateString() !== new Date(m.ts).toDateString();
                  const firstOfRun = newDay || !prev || prev.sender !== m.sender;
                  const quoted = m.replyTo ? msgs.find((x) => x.id === m.replyTo) : null;
                  return (
                    <div key={m.id} className="contents">
                      {newDay && <div className="my-3 self-center text-xs font-medium text-muted-foreground">{dayLabel(m.ts)}</div>}
                      <div className={cn("group relative flex max-w-[78%] flex-col", m.fromMe ? "items-end self-end" : "items-start self-start")} title={new Date(m.ts).toLocaleString()}>
                        {current.group && !m.fromMe && firstOfRun && <div className="mx-3 mt-2 mb-0.5 text-xs text-muted-foreground">{m.senderName}</div>}
                        {m.replyTo && <div className="mb-1 max-w-[280px] truncate rounded-lg border-l-[3px] border-primary bg-muted px-2.5 py-1 text-xs text-muted-foreground">{quoted ? `${quoted.fromMe ? "You" : quoted.senderName}: ${quoted.text || "Attachment"}` : "Reply"}</div>}
                        {m.kind === "deleted" ? (
                          <div className="rounded-[20px] border border-dashed px-3 py-2 text-sm italic text-muted-foreground">Message deleted</div>
                        ) : m.media ? (
                          <>
                            <MediaView m={m} />
                            {m.text && <div className={cn("mt-1 rounded-[20px] px-3.5 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]", m.fromMe ? "bg-primary text-primary-foreground" : "bg-muted")}><Linkified text={m.text} /></div>}
                          </>
                        ) : (
                          <div className={cn("rounded-[20px] px-3.5 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]", m.kind === "notice" ? "text-sm text-muted-foreground" : m.fromMe ? "bg-primary text-primary-foreground" : "bg-muted", m.failed && "opacity-60")}><Linkified text={m.text} /></div>
                        )}
                        {!!m.reactions?.length && (
                          <div className="-mt-1.5 mx-2 flex flex-wrap gap-1">
                            {m.reactions.map((r) => <button key={r.key} onClick={() => void toggleReaction(m, r.key)} className={cn("rounded-full border bg-background px-1.5 text-xs transition-transform hover:scale-110 animate-in zoom-in-50 fade-in duration-300 ease-out", r.mine && "border-primary bg-primary/10")}>{r.key}{r.count > 1 ? ` ${r.count}` : ""}</button>)}
                          </div>
                        )}
                        {(m.id === lastMine || m.edited) && (
                          <div className="mx-3 mt-0.5 mb-1.5 text-[11px] text-muted-foreground">
                            {[m.edited ? "Edited" : "", m.id === lastMine ? (m.pending ? "Sending…" : m.failed ? "Not sent" : readIdx >= i ? "Read" : "Sent") : "", new Date(m.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })].filter(Boolean).join(" · ")}
                          </div>
                        )}
                        {m.kind !== "deleted" && !m.pending && (
                          // The bar sits beside the bubble; the padding (not a margin) between them keeps the pointer "inside" while it
                          // moves across, and a short delay before hiding forgives a wobble on the way.
                          <div className={cn("absolute top-1/2 z-10 -translate-y-1/2", m.fromMe ? "right-full pr-2" : "left-full pl-2",
                            "pointer-events-none invisible opacity-0 transition-[opacity,visibility] delay-200 duration-150 group-focus-within:pointer-events-auto group-focus-within:visible group-focus-within:opacity-100 group-focus-within:delay-0 group-hover:pointer-events-auto group-hover:visible group-hover:opacity-100 group-hover:delay-0")}>
                            <div className={cn("flex items-center gap-0.5 rounded-full border bg-background px-1.5 py-1 shadow-md transition-transform duration-200 ease-out scale-90 group-hover:scale-100 group-focus-within:scale-100", m.fromMe ? "origin-right" : "origin-left")}>
                              {REACTIONS.map((k, i) => (
                                <button key={k} aria-label={`React ${k}`} onClick={() => void toggleReaction(m, k)}
                                  style={{ animationDelay: `${i * 25}ms` }}
                                  className="rounded-full px-1 text-lg leading-7 transition-transform duration-150 ease-out hover:-translate-y-1 hover:scale-125 active:scale-95 group-hover:animate-in group-hover:fade-in group-hover:zoom-in-50 group-hover:slide-in-from-bottom-1 fill-mode-both">{k}</button>
                              ))}
                              <button aria-label="Reply" className="rounded-full p-1 text-muted-foreground transition-transform duration-150 hover:scale-110 hover:bg-muted hover:text-foreground" onClick={() => setReplyTo(m)}><Reply className="size-4" /></button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="min-h-5 px-5 text-xs text-muted-foreground">{current.typing?.length ? `${current.typing.join(", ")} ${current.typing.length > 1 ? "are" : "is"} typing…` : ""}</div>
              <div className="flex items-end gap-2 px-3 pb-3">
                <Button size="icon" variant="ghost" title="Attach a picture or file" onClick={() => fileInput.current?.click()}><Paperclip className="size-5" /></Button>
                <div className="flex flex-1 flex-col rounded-3xl bg-muted px-4 py-1">
                  {replyTo && (
                    <div className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                      <Reply className="size-3.5" /><span className="flex-1 truncate">Replying to {replyTo.fromMe ? "yourself" : replyTo.senderName || "message"}: {replyTo.text || "Attachment"}</span>
                      <button onClick={() => setReplyTo(null)} title="Cancel reply"><X className="size-3.5" /></button>
                    </div>
                  )}
                  <textarea
                    value={text}
                    rows={1}
                    placeholder="Text message"
                    className="max-h-40 resize-none bg-transparent py-2 outline-none [field-sizing:content]"
                    onChange={(e) => { setText(e.target.value); typingNow(); }}
                    onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void upload(e.clipboardData.files); } }}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void sendText(); } }}
                  />
                </div>
                <Button size="icon" className="size-11 rounded-full" disabled={!text.trim()} onClick={() => void sendText()} title="Send"><SendHorizontal className="size-5" /></Button>
              </div>
              <input ref={fileInput} type="file" multiple hidden onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
            </>
          )}
        </section>
        {current && assistant && (
          <MessagesAssistant key={current.id} chat={current} msgs={msgs} draft={text} onClose={() => setAssistant(false)}
            onUse={(t) => { setText(t); requestAnimationFrame(() => (document.querySelector('textarea[placeholder="Text message"]') as HTMLTextAreaElement | null)?.focus()); }} />
        )}
      </div>
      <NewChat key={starting ? "new" : "closed"} open={starting} onClose={() => setStarting(false)} onOpened={(id) => { setStarting(false); void loadChats().then(() => select(id)); }} />
    </div>
  );
}

function NewChat({ open, onClose, onOpened }: { open: boolean; onClose: () => void; onOpened: (id: string) => void }) {
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [picked, setPicked] = useState<{ name: string; number: string }[]>([]);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [first, setFirst] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open && !contacts) messagesCall<{ contacts: Contact[] }>("GET", "contacts").then((r) => setContacts(r.contacts ?? [])).catch(() => setContacts([]));
  }, [open, contacts]);
  const q = query.trim().toLowerCase();
  const isNumber = /^[+\d][\d\s().-]{2,}$/.test(q);
  const matches = q && contacts ? contacts.filter((c) => c.name.toLowerCase().includes(q) || c.numbers.some((n) => n.replace(/\D/g, "").includes(q.replace(/\D/g, "") || "x"))).slice(0, 10) : [];
  const pick = (n: string, number: string) => { setPicked((p) => p.some((x) => x.number === number) ? p : [...p, { name: n, number }]); setQuery(""); };
  async function start() {
    const list = [...picked];
    if (isNumber) list.push({ name: "", number: q.replace(/[^\d+]/g, "") });
    if (!list.length) { toast.error("Add someone to text"); return; }
    setBusy(true);
    try {
      const r = await messagesCall<{ id: string }>("POST", "new", { numbers: list.map((p) => p.number), name: name.trim() || undefined, text: first.trim() || undefined });
      onOpened(r.id);
    } catch (e) { toast.error(errText(e)); } finally { setBusy(false); }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Start chat</DialogTitle></DialogHeader>
        {picked.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {picked.map((p, i) => <span key={p.number} className="inline-flex items-center gap-1 rounded-full bg-primary/10 py-1 pr-1 pl-3 text-sm">{p.name || p.number}<button onClick={() => setPicked((x) => x.filter((_, j) => j !== i))}><X className="size-3.5" /></button></span>)}
          </div>
        )}
        <Input autoFocus placeholder="Name or phone number" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (isNumber) pick("", q.replace(/[^\d+]/g, "")); else if (matches[0]) pick(matches[0].name, matches[0].numbers[0]); } }} />
        {(isNumber || matches.length > 0) && (
          <div className="max-h-56 overflow-y-auto">
            {isNumber && <button className="w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => pick("", q.replace(/[^\d+]/g, ""))}>Send to {query}</button>}
            {matches.flatMap((c) => c.numbers.map((n) => (
              <button key={c.name + n} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-muted" onClick={() => pick(c.name, n)}>
                <ChatAvatar chat={{ id: c.name, name: c.name, avatar: null, group: false }} size={30} />
                <span><span className="block text-sm">{c.name || n}</span><span className="block text-xs text-muted-foreground">{n}</span></span>
              </button>
            )))}
          </div>
        )}
        {picked.length > 1 && <Input placeholder="Group name (optional)" value={name} onChange={(e) => setName(e.target.value)} />}
        <Textarea rows={3} placeholder="Message" value={first} onChange={(e) => setFirst(e.target.value)} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void start()} disabled={busy}>{busy && <Loader2 className="size-4 animate-spin" />}Start</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
