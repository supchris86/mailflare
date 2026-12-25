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
import { native } from "@/lib/mailflare";

type Tls = "tls" | "starttls";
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
};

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
            Gmail, iCloud, Yahoo, Fastmail or any IMAP mailbox. Post connects to them directly from this PC.
          </p>
        </div>
        <Button size="sm" onClick={() => setAdding(true)}>
          <Plus className="size-4" />
          Add account
        </Button>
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
      <AddAccountDialog open={adding} onOpenChange={setAdding} onAdded={load} />
    </Card>
  );
}

type Step = "address" | "details";

function AddAccountDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (v: boolean) => void; onAdded: () => void }) {
  useI18n();
  const [step, setStep] = useState<Step>("address");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [detected, setDetected] = useState<Detected | null>(null);
  const [imap, setImap] = useState<Endpoint>({ host: "", port: 993, tls: "tls" });
  const [smtp, setSmtp] = useState<Endpoint>({ host: "", port: 465, tls: "tls" });
  const [showServers, setShowServers] = useState(false);
  const [busy, setBusy] = useState<"" | "detect" | "test" | "add">("");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (open) return;
    setStep("address");
    setName("");
    setEmail("");
    setPassword("");
    setDetected(null);
    setShowServers(false);
    setProblem("");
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

  const body = () => ({
    name: name.trim() || email.trim(),
    email: email.trim(),
    imap: { host: imap.host.trim(), port: Number(imap.port), tls: imap.tls, username: email.trim(), password },
    smtp: { host: smtp.host.trim(), port: Number(smtp.port), tls: smtp.tls },
  });

  /** The gateway's connection test reports IMAP and SMTP separately; the first failure, in words. */
  const testProblem = (r: Record<string, unknown>): string => {
    for (const key of ["imap", "smtp"]) {
      const part = r[key] as { ok?: boolean; msg?: string; detail?: string; code?: number } | undefined;
      if (part && part.ok === false && /application-specific password required/i.test(part.detail ?? "")) {
        return "Gmail turned down your regular Google password: it only accepts an app password. Turn on 2-Step Verification, create one at myaccount.google.com/apppasswords, and paste its 16 letters here.";
      }
      if (part && part.ok === false) {
        const what = key === "imap" ? "Reading mail (IMAP)" : "Sending mail (SMTP)";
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
        <Input value={String(v.port)} inputMode="numeric" onChange={(e) => set({ ...v, port: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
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
                {server("Incoming (IMAP)", imap, setImap)}
                {server("Outgoing (SMTP)", smtp, setSmtp)}
              </div>
            )}
          </div>
        )}

        {problem && <p className="text-destructive text-sm">{problem}</p>}

        <DialogFooter>
          {step === "details" && (
            <Button variant="ghost" disabled={!!busy} onClick={() => setStep("address")}>
              Back
            </Button>
          )}
          {step === "address" ? (
            <Button disabled={!emailOk || !!busy} onClick={next}>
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
