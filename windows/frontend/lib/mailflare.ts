// Post for Windows: what Post knows about the Mailflare it's signed in to: its plugins (shown in the left rail and
// opened inside Post) and Mailflare Drive (for the native Tasks & Notes).

import { BookingAppIcon, CalendarAppIcon, CallsAppIcon, ClockAppIcon, ContactsAppIcon, DriveAppIcon } from "@/lib/app-icons";
import { useEffect, useState } from "react";
import { LayoutGrid, type LucideIcon } from "lucide-react";
import { api, hasRuntime } from "@/lib/api";

type NativeApp = Record<string, (...args: unknown[]) => Promise<unknown>>;

/** Calls a method on the shell or core by name (window.go.main.App forwards any name). */
export function native<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
  const app = (globalThis as unknown as { go?: { main?: { App?: NativeApp } } }).go?.main?.App;
  if (!app) return Promise.reject(new Error("Post's runtime isn't available"));
  return app[method](...args) as Promise<T>;
}

export interface MailflarePlugin {
  id: string;
  label: string;
  path: string;
  icon: LucideIcon;
}

/** Mailflare's plugins, in the order of its apps menu. Each opens at <server><path> inside Post. */
export const MAILFLARE_PLUGINS: MailflarePlugin[] = [
  { id: "calendar", label: "Calendar", path: "/calendar", icon: CalendarAppIcon },
  { id: "contacts", label: "Contacts", path: "/contacts", icon: ContactsAppIcon },
  { id: "drive", label: "Drive", path: "/drive", icon: DriveAppIcon },
  { id: "clock", label: "Clock", path: "/clock", icon: ClockAppIcon },
  { id: "calls", label: "Calls", path: "/calls", icon: CallsAppIcon },
  { id: "booking", label: "Booking", path: "/booking", icon: BookingAppIcon },
  { id: "apps", label: "All apps", path: "/launch", icon: LayoutGrid },
];

/** The Files module's account id for Mailflare Drive (answered by the core from Drive's API). */
export const DRIVE_ACCOUNT = "mailflare-drive";

export const pluginById = (id: string) => MAILFLARE_PLUGINS.find((p) => p.id === id);

/** The signed-in Mailflare's https origin, or "" when the primary sign-in isn't Mailflare. */
export function useMailflareOrigin(): string {
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    if (!hasRuntime()) return;
    let live = true;
    const read = () =>
      api
        .getSessionStatus()
        .then((st) => {
          const host = (st?.server ?? "").trim().replace(/\/+$/, "");
          if (!live) return;
          setOrigin(st?.authMethod === "mailflare" && host ? (host.startsWith("http") ? host : `https://${host}`) : "");
        })
        .catch(() => {});
    void read();
    const t = setInterval(read, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return origin;
}

// ── Mailflare Drive (through the core, which keeps the Drive sign-in) ──

export interface DriveStatus {
  available: boolean;
  signedIn?: boolean;
  origin?: string;
  email?: string;
}

export interface DriveStep {
  needsCode?: boolean;
  challengeToken?: string;
  signedIn?: boolean;
}

export class DriveSignedOut extends Error {
  constructor() {
    super("Signed out of Mailflare Drive");
  }
}

export const drive = {
  status: () => native<DriveStatus>("MailflareDriveStatus"),
  signIn: (password: string) => native<DriveStep>("MailflareDriveSignIn", password),
  verify: (challenge: string, code: string) => native<DriveStep>("MailflareDriveVerify", challenge, code),
  signOut: () => native<void>("MailflareDriveSignOut"),

  async call(method: string, path: string, body?: unknown, contentType = ""): Promise<string> {
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    const r = await native<{ status: number; body: string }>("MailflareDriveCall", method, path, text, contentType);
    if (r.status === 401) throw new DriveSignedOut();
    if (r.status < 200 || r.status > 299) throw new Error(`Mailflare Drive answered ${r.status}`);
    return r.body;
  },
};
