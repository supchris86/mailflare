"use client";

// Post: Calendar and Contacts on Mailflare are Post's own, over CalDAV/CardDAV. Their app password comes from the
// "Sign in with Mailflare" session Post keeps; when that session is missing or has expired, this card signs in again
// (email, password, 2-step code) instead of falling back to Mailflare's web pages.

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { native, drive, type DriveStatus } from "@/lib/mailflare";
import { DriveSignIn } from "@/components/tasks-notes/tasks-notes-shell";

export function MailflarePimGate({ on, active, what, children }: { on: boolean; active: boolean; what: string; children: React.ReactNode }) {
  const [attached, setAttached] = useState<boolean | null>(null);
  const [status, setStatus] = useState<DriveStatus | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const check = async () => {
      const s = await native<{ attached: boolean }>("MailflareDavStatus").catch(() => ({ attached: false }));
      if (!live) return;
      setAttached(s.attached);
      if (!s.attached) setStatus(await drive.status().catch(() => null));
    };
    void check();
    // Until it's connected, look again every few seconds (the core connects as soon as it has a session).
    const t = setInterval(() => { if (attached !== true) void check(); }, 4000);
    return () => { live = false; clearInterval(t); };
  }, [on, active, attached]);
  if (!on || attached) return <>{children}</>;
  if (attached === null) return null;
  if (status && !status.signedIn) {
    return (
      <DriveSignIn
        email={status.email ?? ""}
        title={what}
        blurb={`Sign in to Mailflare once more to bring your ${what.toLowerCase()} into Post.`}
        onDone={() => { setStatus({ ...status, signedIn: true }); }}
      />
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
      <Loader2 className="size-6 animate-spin" />
      <p className="text-sm">Connecting your Mailflare {what.toLowerCase()}…</p>
    </div>
  );
}
