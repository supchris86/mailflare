"use client";

/**
 * Post: other email accounts (Gmail, iCloud, Yahoo, work IMAP…) in Settings → Account. They are served by the accounts
 * service inside Post (the czlmail gateway, on this PC only), and show up in the mail list like any other account.
 */

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Loader2, Mail, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { useI18n } from "@/components/locale-provider";
import { Card } from "@/components/settings/ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/api";
import { openExternal } from "@/lib/external";
import { native } from "@/lib/mailflare";

type Tls = "tls" | "starttls" | "none";
/** The gateway's names for connection security: "tls", "starttls", or "plain" (no encryption). */
const gwTls = (t: Tls) => (t === "none" ? "plain" : t);
interface Endpoint {
  host: string;
  port: number;
  tls: Tls;
}
interface Detected {
  imap: Endpoint;
  smtp: Endpoint;
  source: "preset" | "ispdb" | "guess";
  note: string;
}
interface OtherAccount {
  id?: string;
  accountId?: string;
  name?: string;
  email?: string;
  kind?: string;
  status?: { state?: string; code?: number | null; detail?: string; initialSync?: { done?: number; total?: number } | null };
}

const other = {
  list: () => native<OtherAccount[] | { items?: OtherAccount[] }>("OtherAccountsList"),
  detect: (email: string) => native<Detected>("OtherAccountDetect", email),
  test: (body: unknown) => native<Record<string, unknown>>("OtherAccountTest", JSON.stringify(body)),
  add: (body: unknown) => native<OtherAccount>("OtherAccountAdd", JSON.stringify(body)),
  remove: (id: string) => native<void>("OtherAccountRemove", id),
  oauthApps: () => native<OAuthApp[]>("OtherAccountOAuthApps"),
  setOAuthApp: (provider: Provider, body: unknown) => native<void>("OtherAccountSetOAuthApp", provider, JSON.stringify(body)),
  oauthStart: (provider: Provider, email: string) => native<void>("OtherAccountOAuthStart", provider, email),
  msStart: (clientId: string) => native<MsCode>("OtherAccountMicrosoftStart", clientId),
  msPoll: (flow: string) => native<{ done: boolean; password?: string; email?: string }>("OtherAccountMicrosoftPoll", flow),
};

interface MsCode {
  flow: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

/** A Microsoft 365 mailbox over POP3: POP3 from outlook.office365.com, sending through Post's relay on this PC. */
const msPop3Body = (name: string, email: string, key: string) => ({
  name: name.trim() || email.trim(),
  email: email.trim(),
  imap: { host: "127.0.0.1", port: 47824, tls: "plain", username: `${email.trim()}|outlook.office365.com|995|tls`, password: key },
  smtp: { host: "127.0.0.1", port: 47825, tls: "plain", username: email.trim(), password: key },
});

type Provider = "google" | "microsoft";
interface OAuthApp {
  provider: Provider;
  configured: boolean;
  redirectUri?: string;
}

const PROVIDER_NAME: Record<Provider, string> = { google: "Google", microsoft: "Microsoft" };

/** Which provider sign-in fits an address: Microsoft for Outlook.com and friends (no passwords there), Google for Gmail. */
function providerFor(email: string): Provider | null {
  const d = email.trim().toLowerCase().split("@")[1] ?? "";
  if (["outlook.com", "hotmail.com", "live.com", "msn.com"].includes(d)) return "microsoft";
  if (["gmail.com", "googlemail.com"].includes(d)) return "google";
  return null;
}

function statusText(a: OtherAccount): { text: string; bad: boolean } {
  const st = a.status ?? {};
  const sync = st.initialSync;
  if (sync && sync.total) return { text: `Syncing ${sync.done ?? 0} of ${sync.total}`, bad: false };
  switch (st.state ?? "") {
    case "ok":
    case "":
      return { text: "Connected", bad: false };
    case "syncing":
      return { text: "Syncing…", bad: false };
    case "paused":
      return { text: "Paused", bad: false };
    case "unreachable":
      return { text: `Can't reach the server right now${st.detail ? `: ${st.detail}` : ""}`, bad: true };
    case "authRequired":
      return { text: "Sign-in needed: remove it and add it again with a new password", bad: true };
    default:
      return { text: String(st.state), bad: true };
  }
}

export function OtherAccountsCard({ active }: { active: boolean }) {
  useI18n();
  const [accounts, setAccounts] = useState<OtherAccount[]>([]);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [provider, setProvider] = useState<Provider | null>(null);
  const [providerEmail, setProviderEmail] = useState("");

  const load = useCallback(() => {
    other
      .list()
      .then((r) => setAccounts(Array.isArray(r) ? r : r?.items ?? []))
      .catch(() => setAccounts([]));
  }, []);

  useEffect(() => {
    if (!active) return;
    load();
    const id = setInterval(load, 10000);
    return () => clearInterval(id);
  }, [active, load]);

  const remove = async (a: OtherAccount) => {
    const id = a.id ?? a.accountId ?? "";
    if (!id) return;
    setRemoving(id);
    try {
      await other.remove(id);
      toast.success(`Removed ${a.email || a.name}`);
      load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRemoving(null);
    }
  };

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">Other email accounts</div>
          <p className="text-muted-foreground text-xs">
            Gmail, Outlook.com, iCloud, Yahoo, Fastmail or any IMAP or POP3 mailbox. Post connects to them directly from this PC.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => setProvider("google")}>
            Sign in with Google
          </Button>
          <Button size="sm" variant="outline" onClick={() => setProvider("microsoft")}>
            Sign in with Microsoft
          </Button>
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-4" />
            Add account
          </Button>
        </div>
      </div>
      {accounts.length > 0 && (
        <div className="divide-border flex flex-col divide-y">
          {accounts.map((a) => {
            const id = a.id ?? a.accountId ?? a.email ?? "";
            const st = statusText(a);
            return (
              <div key={id} className="flex items-center gap-3 py-2">
                <Mail className="text-muted-foreground size-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">{a.name || a.email}</div>
                  <div className={st.bad ? "text-destructive truncate text-xs" : "text-muted-foreground truncate text-xs"}>
                    {a.email && a.name !== a.email ? `${a.email} · ` : ""}
                    {st.text}
                  </div>
                </div>
                <Button variant="ghost" size="icon" className="size-8" aria-label="Remove" disabled={removing === id} onClick={() => remove(a)}>
                  {removing === id ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                </Button>
              </div>
            );
          })}
        </div>
      )}
      <AddAccountDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={load}
        onProvider={(p, email) => {
          setAdding(false);
          setProvider(p);
          setProviderEmail(email);
        }}
      />
      <ProviderDialog provider={provider} email={providerEmail} onClose={() => { setProvider(null); setProviderEmail(""); load(); }} />
    </Card>
  );
}

type Step = "address" | "details";

function AddAccountDialog({
  open,
  onOpenChange,
  onAdded,
  onProvider,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onAdded: () => void;
  onProvider: (p: Provider, email: string) => void;
}) {
  useI18n();
  const [step, setStep] = useState<Step>("address");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [detected, setDetected] = useState<Detected | null>(null);
  const [imap, setImap] = useState<Endpoint>({ host: "", port: 993, tls: "tls" });
  const [smtp, setSmtp] = useState<Endpoint>({ host: "", port: 465, tls: "tls" });
  const [showServers, setShowServers] = useState(false);
  // POP3 (some work and ISP mailboxes): incoming mail over POP3, kept in Post's store on this PC.
  const [pop3, setPop3] = useState(false);
  const usePop3 = (on: boolean) => {
    setPop3(on);
    const domain = email.trim().split("@")[1] ?? "";
    if (on) {
      setImap((v) => ({
        host: v.host.startsWith("imap.") ? "pop." + v.host.slice(5) : v.host || (domain ? `pop.${domain}` : ""),
        port: v.port === 110 || v.port === 995 ? v.port : 995,
        tls: v.port === 110 || v.port === 995 ? v.tls : "tls",
      }));
    } else {
      setImap((v) => ({ host: v.host.startsWith("pop.") ? "imap." + v.host.slice(4) : v.host, port: v.port === 110 || v.port === 995 ? 993 : v.port, tls: "tls" }));
    }
  };
  const [busy, setBusy] = useState<"" | "detect" | "test" | "add">("");
  const [problem, setProblem] = useState("");
  const [msNeeded, setMsNeeded] = useState(false);
  const [msPop3, setMsPop3] = useState(false);
  const isMicrosoftHost = /(^|\.)office365\.com$|(^|\.)outlook\.com$/i.test(imap.host.trim());

  useEffect(() => {
    if (open) return;
    setStep("address");
    setName("");
    setEmail("");
    setPassword("");
    setDetected(null);
    setShowServers(false);
    setPop3(false);
    setProblem("");
    setMsNeeded(false);
  }, [open]);

  const next = async () => {
    setBusy("detect");
    setProblem("");
    try {
      const d = await other.detect(email.trim());
      setDetected(d);
      setImap(d.imap);
      setSmtp(d.smtp);
      setShowServers(d.source === "guess");
      setStep("details");
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy("");
    }
  };

  const body = () =>
    pop3
      ? {
          // The gateway reads it as IMAP from Post's POP3 store (127.0.0.1:47824), with the POP3 server in the user name.
          name: name.trim() || email.trim(),
          email: email.trim(),
          imap: { host: "127.0.0.1", port: 47824, tls: "plain", username: `${email.trim()}|${imap.host.trim()}|${Number(imap.port)}|${imap.tls}`, password },
          smtp: { host: smtp.host.trim(), port: Number(smtp.port), tls: gwTls(smtp.tls), username: email.trim(), password },
        }
      : {
          name: name.trim() || email.trim(),
          email: email.trim(),
          imap: { host: imap.host.trim(), port: Number(imap.port), tls: gwTls(imap.tls), username: email.trim(), password },
          smtp: { host: smtp.host.trim(), port: Number(smtp.port), tls: gwTls(smtp.tls) },
        };

  /** The gateway's connection test reports IMAP and SMTP separately; the first failure, in words. */
  const testProblem = (r: Record<string, unknown>): string => {
    for (const key of ["imap", "smtp"]) {
      const part = r[key] as { ok?: boolean; msg?: string; detail?: string; code?: number } | undefined;
      if (part && part.ok === false && /application-specific password required/i.test(part.detail ?? "")) {
        return "Gmail turned down your regular Google password: it only accepts an app password. Turn on 2-Step Verification, create one at myaccount.google.com/apppasswords, and paste its 16 letters here.";
      }
      // Microsoft 365 (work and school) and Outlook.com accept no passwords for POP3, IMAP or SMTP any more.
      if (part && part.ok === false && /basic authentication is disabled|AUTHENTICATE failed|5\.7\.139|SmtpClientAuthentication is disabled/i.test(part.detail ?? "")) {
        setMsNeeded(true);
        return "Microsoft turned off password sign-in for this mailbox (Microsoft 365 work and school accounts, and Outlook.com, need Microsoft's own sign-in for POP3, IMAP and SMTP). Use Sign in with Microsoft below; you sign in on Microsoft's page and Post never sees the password." + (pop3 ? " For POP3, Post uses Microsoft's sign-in for reading and sending." : "");
      }
      if (part && part.ok === false) {
        const what = key === "imap" ? (pop3 ? "Reading mail (POP3)" : "Reading mail (IMAP)") : "Sending mail (SMTP)";
        const why =
          part.code === 40110
            ? "the address or password was refused"
            : part.code === 50212
              ? "a secure connection couldn't be made"
              : part.code === 50210
                ? "the server couldn't be reached"
                : part.msg || "it failed";
        return `${what}: ${why}${part.detail ? ` (${part.detail})` : ""}`;
      }
    }
    return "";
  };

  const add = async () => {
    setProblem("");
    setBusy("test");
    try {
      const r = await other.test(body());
      const p = testProblem(r ?? {});
      if (p) {
        setProblem(p);
        setShowServers(true);
        return;
      }
      setBusy("add");
      await other.add(body());
      toast.success(`Added ${email.trim()}. Its mail appears as it syncs.`);
      onAdded();
      onOpenChange(false);
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy("");
    }
  };

  const server = (label: string, v: Endpoint, set: (e: Endpoint) => void) => (
    <div className="grid grid-cols-[1fr_5rem_7rem] items-end gap-2">
      <div className="flex flex-col gap-1">
        <Label className="text-xs">{label} server</Label>
        <Input value={v.host} onChange={(e) => set({ ...v, host: e.target.value })} spellCheck={false} />
      </div>
      <div className="flex flex-col gap-1">
        <Label className="text-xs">Port</Label>
        <Input
          value={String(v.port)}
          inputMode="numeric"
          onChange={(e) => {
            const port = Number(e.target.value.replace(/\D/g, "")) || 0;
            set({ ...v, port });
            if (v === imap && !pop3 && (port === 110 || port === 995)) setPop3(true);
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label className="text-xs">Security</Label>
        <select
          className="border-input bg-background h-9 rounded-md border px-2 text-sm"
          value={v.tls}
          onChange={(e) => set({ ...v, tls: e.target.value as Tls })}
        >
          <option value="tls">SSL/TLS</option>
          <option value="starttls">STARTTLS</option>
          <option value="none">None</option>
        </select>
      </div>
    </div>
  );

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add an email account</DialogTitle>
          <DialogDescription>
            {step === "address" ? "Enter the address of the account to add." : "Enter the password Post should use to sign in."}
          </DialogDescription>
        </DialogHeader>

        {step === "address" ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="oa-email">Email address</Label>
              <Input
                id="oa-email"
                type="email"
                autoFocus
                value={email}
                placeholder="you@example.com"
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && emailOk && next()}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="oa-name">Account name (optional)</Label>
              <Input id="oa-name" value={name} placeholder="Personal, Work…" onChange={(e) => setName(e.target.value)} />
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {detected?.note && (
              <div className="bg-muted flex gap-2 rounded-md p-3 text-xs">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>{detected.note}</span>
              </div>
            )}
            <div className="flex flex-col gap-1">
              <Label htmlFor="oa-pass">Password or app password</Label>
              <Input
                id="oa-pass"
                type="password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && password && add()}
              />
            </div>
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground flex items-center gap-1 self-start text-xs"
              onClick={() => setShowServers((v) => !v)}
            >
              {showServers ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              Server settings
              {detected?.source !== "guess" && !showServers && (
                <span className="flex items-center gap-1">
                  <CheckCircle2 className="size-3.5" /> found automatically
                </span>
              )}
            </button>
            {showServers && (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-muted-foreground mr-auto">Incoming mail</span>
                  <Button size="sm" variant={pop3 ? "ghost" : "secondary"} className="h-7 px-2 text-xs" onClick={() => usePop3(false)}>
                    IMAP
                  </Button>
                  <Button size="sm" variant={pop3 ? "secondary" : "ghost"} className="h-7 px-2 text-xs" onClick={() => usePop3(true)}>
                    POP3
                  </Button>
                </div>
                {server(pop3 ? "Incoming (POP3)" : "Incoming (IMAP)", imap, setImap)}
                {pop3 && (
                  <p className="text-muted-foreground text-xs">
                    POP3 downloads your mail to this PC and leaves it on the server, so your other devices get it too. Folders and read status are kept on this PC.
                  </p>
                )}
                {server("Outgoing (SMTP)", smtp, setSmtp)}
              </div>
            )}
          </div>
        )}

        {problem && <p className="text-destructive text-sm">{problem}</p>}
        <MicrosoftPop3Dialog
          open={msPop3}
          email={email}
          name={name}
          onClose={() => setMsPop3(false)}
          onAdded={() => {
            setMsPop3(false);
            toast.success(`Added ${email.trim()}. Its mail appears as it syncs.`);
            onAdded();
            onOpenChange(false);
          }}
        />
        {step === "details" && (msNeeded || isMicrosoftHost) && (
          <div className="bg-muted/60 flex items-center justify-between gap-3 rounded-xl p-3">
            <p className="text-muted-foreground text-xs">
              {msNeeded ? "Sign in on Microsoft's page instead of typing a password." : "This is a Microsoft mailbox. Microsoft's own sign-in is the way in for most of them."}
            </p>
            <Button size="sm" variant="outline" className="shrink-0" onClick={() => (pop3 ? setMsPop3(true) : onProvider("microsoft", email.trim()))}>
              {pop3 ? "Sign in with Microsoft (POP3)" : "Sign in with Microsoft"}
            </Button>
          </div>
        )}

        <DialogFooter>
          {step === "details" && (
            <Button variant="ghost" disabled={!!busy} onClick={() => setStep("address")}>
              Back
            </Button>
          )}
          {step === "address" && emailOk && providerFor(email) && (
            <Button variant="outline" disabled={!!busy} onClick={() => onProvider(providerFor(email)!, email.trim())}>
              Sign in with {PROVIDER_NAME[providerFor(email)!]}
            </Button>
          )}
          {step === "address" ? (
            <Button disabled={!emailOk || !!busy || providerFor(email) === "microsoft"} onClick={next}>
              {busy === "detect" && <Loader2 className="size-4 animate-spin" />}
              Next
            </Button>
          ) : (
            <Button disabled={!password || !imap.host || !smtp.host || !!busy} onClick={add}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {busy === "test" ? "Checking…" : busy === "add" ? "Adding…" : "Add account"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Microsoft 365 over POP3 (work mail with IMAP turned off): Microsoft takes no passwords there, so the person signs in on
 * Microsoft's page with a short code, and Post adds the mailbox with that sign-in for reading and sending.
 */
function MicrosoftPop3Dialog({ open, email, name, onClose, onAdded }: { open: boolean; email: string; name: string; onClose: () => void; onAdded: () => void }) {
  useI18n();
  const [attempt, setAttempt] = useState(0);
  const [code, setCode] = useState<MsCode | null>(null);
  const [status, setStatus] = useState("");
  const [problem, setProblem] = useState("");
  const [askId, setAskId] = useState(false);
  const [clientId, setClientId] = useState("");

  useEffect(() => {
    if (!open) return;
    let stop = false;
    (async () => {
      setProblem("");
      setCode(null);
      setStatus("Asking Microsoft for a sign-in code…");
      let c: MsCode;
      try {
        c = await other.msStart(clientId);
      } catch (err) {
        const m = errorMessage(err);
        if (/Set up Sign in with Microsoft/.test(m)) setAskId(true);
        setProblem(m);
        setStatus("");
        return;
      }
      if (stop) return;
      setCode(c);
      setStatus("Waiting for you to sign in…");
      const until = Date.now() + c.expiresIn * 1000;
      while (!stop && Date.now() < until) {
        await new Promise((r) => setTimeout(r, Math.max(2, c.interval) * 1000));
        if (stop) return;
        try {
          const r = await other.msPoll(c.flow);
          if (!r.done || !r.password) continue;
          const address = email.trim() || r.email || "";
          setStatus(`Adding ${address}…`);
          const body = msPop3Body(name, address, r.password);
          await other.test(body);
          await other.add(body);
          if (!stop) onAdded();
        } catch (err) {
          setProblem(errorMessage(err));
          setStatus("");
        }
        return;
      }
      if (!stop) {
        setProblem("The code expired before the sign-in finished. Start again.");
        setStatus("");
      }
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, attempt]);

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Sign in with Microsoft</DialogTitle>
          <DialogDescription>
            Microsoft 365 takes no passwords for POP3 or sending. Sign in on Microsoft's page with this code; Post never sees your password.
          </DialogDescription>
        </DialogHeader>
        {code && (
          <div className="flex flex-col items-center gap-3">
            <div className="font-mono text-3xl font-bold tracking-[0.3em] select-all">{code.userCode}</div>
            <Button
              onClick={() => {
                void navigator.clipboard?.writeText(code.userCode).catch(() => {});
                openExternal(code.verificationUri);
              }}
            >
              Copy code and open Microsoft
            </Button>
          </div>
        )}
        {askId && (
          <div className="flex flex-col gap-1">
            <p className="text-muted-foreground text-xs">
              Post needs the sign-in app's Application (client) ID from Microsoft Entra. In the app: API permissions → add POP.AccessAsUser.All and SMTP.Send (Office 365 Exchange Online); Authentication → Allow public client flows: Yes.
            </p>
            <Label htmlFor="ms-client">Application (client) ID</Label>
            <Input id="ms-client" value={clientId} onChange={(e) => setClientId(e.target.value.trim())} />
          </div>
        )}
        {status && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin" /> {status}
          </p>
        )}
        {problem && <p className="text-destructive text-sm">{problem}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {problem && (
            <Button disabled={askId && !clientId} onClick={() => setAttempt((a) => a + 1)}>
              Try again
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Sign in with Google or Microsoft. The first time, Post needs the sign-in app registered with that provider (its
 * client ID and secret); after that it opens the provider's sign-in page in the browser, and the account appears in Post
 * when it is done.
 */
function ProviderDialog({ provider, email, onClose }: { provider: Provider | null; email: string; onClose: () => void }) {
  useI18n();
  const [app, setApp] = useState<OAuthApp | null>(null);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    setApp(null);
    setProblem("");
    setWaiting(false);
    setClientId("");
    setSecret("");
    setExpires("");
    if (!provider) return;
    other
      .oauthApps()
      .then((list) => setApp((Array.isArray(list) ? list : []).find((a) => a.provider === provider) ?? { provider, configured: false }))
      .catch((err) => setProblem(errorMessage(err)));
  }, [provider]);

  if (!provider) return null;
  const name = PROVIDER_NAME[provider];

  const start = async () => {
    setBusy(true);
    setProblem("");
    try {
      await other.oauthStart(provider, email);
      setWaiting(true);
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveApp = async () => {
    setBusy(true);
    setProblem("");
    try {
      const body: Record<string, string> = { clientId: clientId.trim(), clientSecret: secret.trim() };
      if (provider === "microsoft" && expires) body.secretExpiresAt = expires;
      await other.setOAuthApp(provider, body);
      setApp({ ...(app ?? { provider }), configured: true });
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Sign in with {name}</DialogTitle>
          <DialogDescription>
            {waiting
              ? `Finish signing in in your browser. The account appears here when ${name} sends you back.`
              : app && !app.configured
                ? `One-time setup: Post needs its own sign-in app registered with ${name}.`
                : `Post opens ${name}'s sign-in page in your browser.`}
          </DialogDescription>
        </DialogHeader>

        {!app && !problem && <Loader2 className="size-5 animate-spin" />}

        {app && !app.configured && (
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-muted-foreground text-xs">
              {provider === "google"
                ? "In Google Cloud Console: create a project, enable the Gmail API, set up the OAuth consent screen (External, scope https://mail.google.com/, then Publish), and create an OAuth client of type Web application with this redirect URI:"
                : "In Microsoft Entra (entra.microsoft.com → App registrations → New registration): any organization's accounts and personal Microsoft accounts, platform Web, this redirect URI; then add a client secret and the delegated permissions openid, email, profile, offline_access, IMAP.AccessAsUser.All and SMTP.Send:"}
            </p>
            <code className="bg-muted rounded px-2 py-1 text-xs break-all select-all">
              {app.redirectUri || `http://localhost:47823/oauth/${provider}/callback`}
            </code>
            <div className="flex flex-col gap-1">
              <Label className="text-xs">{provider === "google" ? "Client ID" : "Application (client) ID"}</Label>
              <Input value={clientId} onChange={(e) => setClientId(e.target.value)} spellCheck={false} />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs">{provider === "google" ? "Client secret" : "Client secret value"}</Label>
              <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} />
            </div>
            {provider === "microsoft" && (
              <div className="flex flex-col gap-1">
                <Label className="text-xs">Secret expires on (optional, for a reminder)</Label>
                <Input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
              </div>
            )}
          </div>
        )}

        {problem && <p className="text-destructive text-sm">{problem}</p>}

        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {waiting ? "Done" : "Cancel"}
          </Button>
          {app && !app.configured ? (
            <Button disabled={busy || !clientId.trim() || !secret.trim()} onClick={saveApp}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              Save
            </Button>
          ) : (
            app &&
            !waiting && (
              <Button disabled={busy} onClick={start}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                Continue in browser
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
