// Package Tracking: one of the Worker's apps inside Mailflare (beside Clock and Tasks & Notes), at
// mail.williamsfyi.com/packages. Shipping emails are read as they arrive (the Worker relays all inbound mail), and the
// packages found are kept per family member in a Durable Object (PackageStore). The first visit also looks back
// through the last weeks of mail. Status comes from the emails themselves for now; carriers' own APIs can be added
// later without changing the data.
//
//   GET  /packages                   the app (packages.html)
//   GET  /packages/icon.svg          its icon (Mailflare's apps menu)
//   GET  /packages/api/list          { packages, scannedAt }
//   POST /packages/api/scan          look back through recent mail (also done once on first visit)
//   POST /packages/api/add           { number, title? }   add one by hand
//   POST /packages/api/update        { id, title?, archived? }
//   POST /packages/api/delete        { id }
// The API takes Mailflare's own sign-in: the web app's session cookie, or `Authorization: Bearer <session>` (Post for
// Windows), checked with Mailflare's /api/auth/me like every other app route.

import PAGE_SOURCE from "./packages.html";
// The shared header (search, apps menu, account menu): see mf-chrome.js.
import { MF_CHROME_SCRIPT } from "./mf-chrome.js";
const PAGE = PAGE_SOURCE.replace("<!--MF_CHROME-->", () => MF_CHROME_SCRIPT);
import { readEmail, detect, carrierForNumber, carrierName, trackingUrl, rank, STATUS_TEXT } from "./packages-detect.js";

// Post's picture icon for Packages (the same one as in Mailflare's apps menu and Post for Windows).
import ICON from "./packages-icons/icon.svg";
import ICON_PNG from "./packages-icons/icon-192.png";
const SCAN_TERMS = ["tracking", "shipped", "out for delivery", "delivered", "order confirmation"];
const SCAN_DAYS = 45;
const MAX_SCAN_MESSAGES = 80;
const KEEP_DELIVERED_DAYS = 30;

/** The packages app and its API on mail.williamsfyi.com. `deps` are the Worker's own helpers. */
export async function handlePackages(request, env, url, deps) {
  const { json, deny, notFound, methodNotAllowed, SECURITY_HEADERS } = deps;
  const path = url.pathname.replace(/\/+$/, "") || "/packages";
  if (path === "/packages/icon-192.png") {
    // A real PNG: notification icons (Android, Windows) can't be SVG.
    return new Response(ICON_PNG, { headers: { ...SECURITY_HEADERS, "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "Cross-Origin-Resource-Policy": "same-origin" } });
  }
  if (path === "/packages/icon.svg") {
    return new Response(ICON, { headers: { ...SECURITY_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400", "Cross-Origin-Resource-Policy": "same-origin" } });
  }
  if (path === "/packages") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return new Response(PAGE, {
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        "X-Frame-Options": "DENY",
      },
    });
  }
  if (path === "/packages/hook/17track") return track17Hook(request, env, deps);
  if (!path.startsWith("/packages/api/")) return notFound();

  const who = await signedIn(request, deps);
  if (!who) return deny();
  if (request.method !== "GET" && request.method !== "POST") return methodNotAllowed("GET, POST");
  // A web page elsewhere must not be able to change someone's packages with their cookie.
  if (request.method === "POST" && !request.headers.get("Authorization")) {
    if (request.headers.get("Origin") !== deps.APP_ORIGIN) return json({ error: "Forbidden" }, 403);
  }
  if (!env.PACKAGES) return json({ error: "Package Tracking needs the PACKAGES binding" }, 503);
  const store = env.PACKAGES.get(env.PACKAGES.idFromName(who.address));
  const call = async (op, body) => {
    const r = await store.fetch("https://packages/" + op, { method: "POST", body: JSON.stringify(body || {}) });
    return r.json();
  };
  const op = path.slice("/packages/api/".length);
  if (op === "list" && request.method === "GET") {
    // Post for Windows and Post for Android say who they are: while one is looking, it notifies the person itself.
    const client = (request.headers.get("X-Post-Client") || "").toLowerCase();
    if (client === "windows" || client === "android") await call("client", { client });
    let state = await call("list");
    // The first visit looks back through recent mail, so the list isn't empty on day one.
    if (!state.scannedAt) {
      await scanMail(request, deps, call);
      state = await call("list");
    }
    // Live status from 17TRACK: newly found packages are registered, and the latest is fetched (at most every
    // 10 minutes; 17TRACK also pushes changes to /packages/hook/17track as they happen).
    if (env.TRACK17_KEY) {
      const live = await track17Sync(env, who.address, state, call, deps).catch((err) => { console.error("17TRACK sync failed:", err && err.message); return null; });
      if (live) state = live;
    }
    return json(state);
  }
  if (request.method !== "POST") return methodNotAllowed("POST");
  const body = await request.json().catch(() => ({}));
  if (op === "match") {
    // The package card on an email (Post for Android and Windows): which packages this email is about. A shipment
    // found here that isn't in the list yet is added, like an arriving shipping email.
    const subject = String(body.subject || "").slice(0, 300);
    const text = String(body.text || "").slice(0, 60000);
    const from = String(body.from || "").slice(0, 300);
    const email = { subject, text, fromName: (from.match(/^\s*"?([^"<]+?)"?\s*</) || [, from.replace(/<.*>/, "")])[1].trim(), fromAddress: ((from.match(/<([^>]+)>/) || [, from])[1] || "").trim().toLowerCase(), date: Number(body.date) || Date.now() };
    const found = detect(email);
    if (!found.length) return json({ packages: [] });
    const state = await call("merge", { shipments: found.map((x) => ({ ...x, at: email.date, subject, source: "mail" })) });
    const numbers = new Set(found.map((x) => x.number));
    return json({ packages: (state.packages || []).filter((p) => numbers.has(p.number)) });
  }
  if (op === "scan") {
    const added = await scanMail(request, deps, call);
    return json({ ...(await call("list")), added });
  }
  if (op === "add") {
    const number = String(body.number || "").toUpperCase().replace(/\s+/g, "");
    // With 17TRACK (TRACK17_KEY) any carrier's number can be followed; without it, only the ones Package Tracking knows.
    const carrier = (typeof body.carrier === "string" && body.carrier) || carrierForNumber(number) || (env.TRACK17_KEY && /^[A-Z0-9-]{5,40}$/.test(number) ? "other" : null);
    if (!number || number.length > 40 || !carrier) return json({ error: "That doesn't look like a UPS, USPS, FedEx, DHL or Amazon tracking number." }, 400);
    return json(await call("add", { carrier, number, title: String(body.title || "").slice(0, 100), status: "in_transit", source: "manual", at: Date.now() }));
  }
  if (op === "update") return json(await call("update", { id: String(body.id || ""), title: body.title, archived: body.archived }));
  if (op === "delete") return json(await call("delete", { id: String(body.id || "") }));
  return notFound();
}

// Post for Android signs in with a JMAP device key, not a web session: who owns a key is asked of Mailflare's JMAP
// session (cached briefly by a hash of the key, never the key itself).
const keyOwners = new Map();
const KEY_CACHE_MS = 5 * 60 * 1000;

async function jmapKeyOwner(auth, deps) {
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(auth))), (b) => b.toString(16).padStart(2, "0")).join("");
  const hit = keyOwners.get(hash);
  if (hit && hit.until > Date.now()) return hit.address;
  try {
    const res = await fetch(deps.APP_ORIGIN + "/.well-known/jmap", { headers: { Authorization: auth, Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(10000) });
    if (res.status !== 200) return null;
    const session = await res.json();
    const primary = session && session.primaryAccounts && session.primaryAccounts["urn:ietf:params:jmap:mail"];
    const names = [session && session.username, primary && session.accounts && session.accounts[primary] && session.accounts[primary].name];
    const route = names.map((n) => (typeof n === "string" ? deps.getFamilyRoute({}, n) : null)).find(Boolean);
    if (!route) return null;
    if (keyOwners.size > 200) keyOwners.clear();
    keyOwners.set(hash, { address: route.address, until: Date.now() + KEY_CACHE_MS });
    return route.address;
  } catch { return null; }
}

/** Who is asking: the family mailbox behind the Mailflare session (cookie or Bearer) or JMAP device key, or null. */
async function signedIn(request, deps) {
  const auth = request.headers.get("Authorization") || "";
  if (/^Bearer [A-Za-z0-9._~+\/=-]{16,512}$/.test(auth)) {
    try {
      const res = await fetch(deps.APP_ORIGIN + "/api/auth/me", { headers: { Authorization: auth, Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(10000) });
      if (res.status === 200) {
        const me = await res.json();
        const route = deps.getFamilyRoute({}, me && me.user && me.user.email);
        return route ? { address: route.address, auth: { Authorization: auth } } : null;
      }
      if (res.status !== 401) return null;
    } catch { return null; }
    // Not a web session: maybe a JMAP device key (Post for Android). It can list packages but not look back
    // through mail (that uses Mailflare's web API), so `jmap` marks it.
    const address = await jmapKeyOwner(auth, deps);
    return address ? { address, auth: { Authorization: auth }, jmap: true } : null;
  }
  const user = await deps.verifyAppUser(request, deps.env);
  return user ? { address: user, auth: { Cookie: request.headers.get("Cookie") || "" } } : null;
}

/** Looks back through recent mail for shipping emails, with the person's own Mailflare sign-in. Returns how many were added. */
async function scanMail(request, deps, call) {
  const who = await signedIn(request, deps);
  if (!who || who.jmap) return 0;
  const headers = { ...who.auth, Accept: "application/json" };
  const since = Date.now() - SCAN_DAYS * 86400000;
  const ids = new Map();
  for (const term of SCAN_TERMS) {
    try {
      const r = await fetch(deps.APP_ORIGIN + "/api/messages?status=received&limit=50&q=" + encodeURIComponent(term), { headers, signal: AbortSignal.timeout(15000) });
      if (!r.ok) continue;
      const body = await r.json();
      for (const m of body.messages || []) {
        const at = Date.parse(m.createdAt) || Number(m.createdAt) || 0;
        if (at >= since && m.id && !ids.has(m.id)) ids.set(m.id, at);
      }
    } catch {}
  }
  const list = [...ids].sort((a, b) => a[1] - b[1]).slice(-MAX_SCAN_MESSAGES);
  const found = [];
  for (const [id] of list) {
    try {
      const r = await fetch(deps.APP_ORIGIN + "/api/messages/" + encodeURIComponent(id) + "/original", { headers: { ...who.auth }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) continue;
      const email = readEmail(await r.text());
      for (const s of detect(email)) found.push({ ...s, at: email.date, emailId: id, subject: email.subject, source: "mail" });
    } catch {}
  }
  const res = await call("merge", { shipments: found, scanned: true });
  return res.added || 0;
}

/**
 * Inbound mail: any shipments in it go to the recipient's packages, and going out for delivery, delivered or delayed
 * is told to the person (notifyPackages). Returns the changes.
 */
export async function packagesOnInbound(env, address, raw, getFamilyRoute, notifyDeps) {
  try {
    const route = getFamilyRoute(env, address);
    if (!route || !env.PACKAGES) return [];
    const email = readEmail(raw);
    const shipments = detect(email).map((s) => ({ ...s, at: email.date, subject: email.subject, source: "mail" }));
    if (!shipments.length) return [];
    const store = env.PACKAGES.get(env.PACKAGES.idFromName(route.address));
    const r = await store.fetch("https://packages/merge", { method: "POST", body: JSON.stringify({ shipments }) });
    const out = await r.json();
    const changes = out.changes || [];
    if (notifyDeps && changes.length) await notifyPackages(env, route.address, changes, { getFamilyRoute, ...notifyDeps });
    return changes;
  } catch (err) {
    console.error("Package Tracking couldn't read an email:", err && err.message);
    return [];
  }
}

// ----- telling the person: notifications and Pebble pins -----

const ALERTS = {
  out_for_delivery: { title: "Out for delivery", body: (t, c) => t + (c ? " · " + c : "") + " · arriving today" },
  delivered: { title: "Delivered", body: (t, c) => t + " was delivered" + (c ? " (" + c + ")" : "") },
  exception: { title: "Package delayed", body: (t, c) => t + " is delayed" + (c ? " · check with " + c : "") },
};

/** The notifications a set of changes (from a merge) calls for: going out for delivery, delivered, or delayed. */
export function packageAlerts(changes) {
  return (changes || []).filter((c) => c && ALERTS[c.status]).map((c) => {
    const carrier = carrierName(String(c.id).split(":")[0]);
    const a = ALERTS[c.status];
    return {
      tag: "package-" + String(c.id).replace(/[^a-z0-9]/gi, "-").slice(0, 60),
      title: a.title,
      body: a.body(c.title || "Your package", carrier && carrier !== String(c.id).split(":")[0] ? carrier : ""),
      status: c.status,
    };
  });
}

/**
 * Sends each alert as a native Chrome notification (through Clock's browser subscriptions, the Worker's one set of
 * Chrome push devices: phone, computer, and the Pebble through the phone), and through ntfy only when no browser took
 * it. Tapping it opens Packages. `deps`: { getFamilyRoute, ntfyBase, clockStub } from the Worker.
 */
export async function notifyPackages(env, address, changes, deps) {
  const alerts = packageAlerts(changes);
  if (!alerts.length) return;
  const route = deps.getFamilyRoute(env, address);
  if (!route) return;
  // A Post app (Windows checks every few minutes, Android every 15) tells the person itself: no second alert.
  if (await nativeActive(env, route.address)) return;
  for (const a of alerts) {
    let delivered = 0;
    try {
      if (env.CLOCK) {
        const r = await deps.clockStub(env, route.address).fetch("https://clock/push-note", {
          method: "POST",
          body: JSON.stringify({ user: route.address, tag: a.tag, title: a.title, body: a.body, url: "/packages", icon: "/packages/icon-192.png" }),
        });
        delivered = (await r.json().catch(() => ({}))).devices || 0;
      }
    } catch (err) { console.error("Package Chrome push failed:", err && err.message); }
    if (delivered) continue;
    const ntfy = deps.ntfyBase(env);
    if (!ntfy || !env.NTFY_TOKEN) continue;
    try {
      const res = await fetch(ntfy, {
        method: "POST",
        headers: { Authorization: "Bearer " + env.NTFY_TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ topic: route.topic, sequence_id: a.tag.slice(0, 64), title: a.title, message: a.body, priority: a.status === "delivered" ? 3 : 4, tags: ["package"], click: "https://mail.williamsfyi.com/packages" }),
      });
      if (!res.ok) console.error("Package ntfy push failed:", res.status);
    } catch (err) { console.error("Package ntfy push failed:", err && err.message); }
  }
}

// How long after a Post app last looked it still counts as there (Android looks at least every 15 minutes).
const NATIVE_FRESH_MS = 60 * 60 * 1000;

async function nativeActive(env, address) {
  try {
    if (!env.PACKAGES) return false;
    const r = await env.PACKAGES.get(env.PACKAGES.idFromName(address)).fetch("https://packages/list", { method: "POST", body: "{}" });
    const clients = (await r.json()).clients || {};
    return Object.values(clients).some((at) => Date.now() - Number(at) < NATIVE_FRESH_MS);
  } catch { return false; }
}

const PIN_DAY_MS = 86400000;
// An ETA is a calendar day (UTC midnight of it); its pin goes at noon in Chicago.
const ETA_PIN_OFFSET_MS = 18 * 3600000;

/** Pebble timeline pins: what arrives in the next two days, what's out for delivery, and what came in the last day. */
export function packagePins(packages, now = Date.now()) {
  const pins = [];
  for (const p of packages || []) {
    if (p.archived) continue;
    const carrier = carrierName(p.carrier);
    const id = "mailflare-pkg-" + String(p.id).replace(/[^a-z0-9]/gi, "-").slice(0, 40);
    if (p.status === "delivered") {
      const at = p.deliveredAt || p.updated;
      if (at && now - at < PIN_DAY_MS) {
        pins.push({ id, time: new Date(at).toISOString(), layout: { type: "genericPin", title: "Delivered", subtitle: p.title || "Package", body: carrier ? "Delivered by " + carrier : "", tinyIcon: "system://images/GENERIC_CONFIRMATION" } });
      }
      continue;
    }
    let at = null;
    if (p.eta) at = Number(p.eta) + ETA_PIN_OFFSET_MS;
    if (p.status === "out_for_delivery" && (!at || at < now - PIN_DAY_MS)) at = p.updated || now;
    if (!at || at < now - PIN_DAY_MS || at > now + 2 * PIN_DAY_MS) continue;
    const out = p.status === "out_for_delivery";
    pins.push({
      id, time: new Date(at).toISOString(),
      layout: { type: "genericPin", title: out ? "Out for delivery" : "Arriving", subtitle: p.title || "Package", body: [carrier, STATUS_TEXT[p.status] || ""].filter(Boolean).join(" · "), tinyIcon: "system://images/SCHEDULED_EVENT" },
    });
  }
  return pins.sort((a, b) => (a.time < b.time ? -1 : 1)).slice(0, 10);
}

/** The person's package pins, for the Worker's /timeline-pins (empty if anything is missing). */
export async function packagePinsFor(env, address) {
  try {
    if (!env.PACKAGES || !address) return [];
    const r = await env.PACKAGES.get(env.PACKAGES.idFromName(address)).fetch("https://packages/list", { method: "POST", body: "{}" });
    return packagePins((await r.json()).packages);
  } catch (err) {
    console.error("Package pins failed:", err && err.message);
    return [];
  }
}

/** One family member's packages. Stored as one JSON list: a person has dozens of packages, not thousands. */
// ----- live status from 17TRACK (TRACK17_KEY, a Worker secret) -----

const TRACK17 = "https://api.17track.net/track/v2.4/";
const LIVE_EVERY_MS = 10 * 60 * 1000;
const LIVE_REGISTER_DAYS = 30;
// 17TRACK's statuses, in Package Tracking's words.
const TRACK17_STATUS = {
  NotFound: null, InfoReceived: "ordered", InTransit: "in_transit", AvailableForPickup: "in_transit",
  OutForDelivery: "out_for_delivery", Delivered: "delivered", DeliveryFailure: "exception", Exception: "exception", Expired: null,
};

async function track17(env, op, items) {
  const res = await fetch(TRACK17 + op, {
    method: "POST",
    headers: { "Content-Type": "application/json", "17token": env.TRACK17_KEY },
    body: JSON.stringify(items),
    signal: AbortSignal.timeout(15000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.code !== 0) throw new Error("17TRACK " + op + " answered " + res.status + " " + (out.code ?? ""));
  return out.data || {};
}

/** One 17TRACK tracking result as a shipment update for the store, or null when it says nothing new. */
export function track17Update(item) {
  const info = item && item.track_info;
  if (!info || !item.number) return null;
  const status = TRACK17_STATUS[info.latest_status && info.latest_status.status];
  if (!status) return null;
  const ev = info.latest_event || {};
  const at = Date.parse(ev.time_utc || ev.time_iso || "") || Date.now();
  const edd = info.time_metrics && info.time_metrics.estimated_delivery_date;
  const day = edd && (edd.to || edd.from);
  const eta = day ? Date.parse(String(day).slice(0, 10) + "T00:00:00Z") || null : null;
  const text = [ev.description, ev.location].filter(Boolean).join(" · ").slice(0, 160);
  // Every scan 17TRACK has (newest first there), for the timeline and Porch's map: when, what, where.
  const history = [];
  for (const prov of (info.tracking && info.tracking.providers) || []) {
    for (const e of prov.events || []) {
      const t = Date.parse(e.time_utc || e.time_iso || "");
      if (!t || !e.description) continue;
      history.push({ at: t, text: String(e.description).slice(0, 160), place: String(e.location || "").slice(0, 80) });
    }
  }
  return { number: String(item.number), status, eta, at, subject: text || null, place: String(ev.location || "").slice(0, 80), history };
}

/** Which family mailbox each registered number belongs to (17TRACK's pushes name only the number). */
async function track17Index(env, op, body) {
  const r = await env.PACKAGES.get(env.PACKAGES.idFromName("__17track-index")).fetch("https://packages/" + op, { method: "POST", body: JSON.stringify(body) });
  return r.json();
}

/**
 * Registers the person's packages that are still on their way (once each; registering uses 17TRACK quota), then
 * fetches the latest for those not yet delivered. Returns the new list, or null if nothing was asked.
 */
async function track17Sync(env, address, state, call, deps) {
  const now = Date.now();
  const open = (state.packages || []).filter((p) => !p.archived && p.status !== "delivered");
  const fresh = open.filter((p) => !p.live && now - (p.updated || p.created || 0) < LIVE_REGISTER_DAYS * 86400000);
  const due = now - (state.liveAt || 0) > LIVE_EVERY_MS;
  if (!fresh.length && !(due && open.some((p) => p.live === "17track"))) return null;
  const registered = [];
  const unsupported = [];
  for (let i = 0; i < fresh.length; i += 40) {
    const batch = fresh.slice(i, i + 40).map((p) => ({ number: p.number, auto_detection: true, lang: "en" }));
    const data = await track17(env, "register", batch);
    for (const a of data.accepted || []) registered.push(String(a.number));
    // Already registered (an earlier try, or another family member's package) counts as registered; any other
    // refusal (a number 17TRACK can't read) isn't tried again.
    for (const r of data.rejected || []) (/already/i.test((r.error && r.error.message) || "") ? registered : unsupported).push(String(r.number));
  }
  if (registered.length) await track17Index(env, "index-add", { address, numbers: registered });
  const watch = open.filter((p) => p.live === "17track" || registered.includes(p.number)).map((p) => ({ number: p.number }));
  const updates = [];
  for (let i = 0; i < watch.length; i += 40) {
    const data = await track17(env, "gettrackinfo", watch.slice(i, i + 40));
    for (const item of data.accepted || []) { const u = track17Update(item); if (u) updates.push(u); }
  }
  const out = await call("live", { updates, registered, unsupported, checked: true });
  if (out.changes && out.changes.length && deps.ctx) deps.ctx.waitUntil(notifyPackages(env, address, out.changes, deps));
  return out;
}

async function sha256Hex(text) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 17TRACK's push: signed with the key (sha256 of body + "/" + key), applied to whoever owns the number. */
async function track17Hook(request, env, deps) {
  if (request.method !== "POST") return deps.methodNotAllowed("POST");
  if (!env.TRACK17_KEY || !env.PACKAGES) return new Response("Not set up", { status: 503 });
  const raw = await request.text();
  const sign = (request.headers.get("sign") || "").toLowerCase();
  const want = await sha256Hex(raw + "/" + env.TRACK17_KEY);
  let same = sign.length === want.length;
  for (let i = 0; i < want.length; i++) same = same && sign.charCodeAt(i) === want.charCodeAt(i);
  if (!same) return new Response("Bad signature", { status: 401 });
  let body;
  try { body = JSON.parse(raw); } catch { return new Response("OK"); }
  const u = body && body.event === "TRACKING_UPDATED" ? track17Update(body.data) : null;
  if (!u) return new Response("OK");
  const { addresses } = await track17Index(env, "index-get", { number: u.number });
  for (const address of addresses || []) {
    const r = await env.PACKAGES.get(env.PACKAGES.idFromName(address)).fetch("https://packages/live", { method: "POST", body: JSON.stringify({ updates: [u] }) });
    const out = await r.json().catch(() => ({}));
    if (out.changes && out.changes.length && deps.ctx) deps.ctx.waitUntil(notifyPackages(env, address, out.changes, deps));
  }
  return new Response("OK");
}

/** Applies shipments (from a shipping email, a typed number or 17TRACK) to the packages. */
function applyShipments(state, shipments) {
  let added = 0;
  const changes = [];
  for (const s of shipments) {
    if (!s || !s.number || !s.carrier) continue;
    const id = s.carrier + ":" + s.number;
    const at = Number(s.at) || Date.now();
    let p = state.packages.find((x) => x.id === id);
    if (!p) {
      p = { id, carrier: s.carrier, number: s.number, title: s.title || "Package", store: s.store || "", status: s.status || "ordered", eta: s.eta || null, created: at, updated: at, events: [], source: s.source || "mail" };
      state.packages.push(p);
      added++;
      changes.push({ id, title: p.title, status: p.status, isNew: true });
    } else {
      const moves = rank(s.status) >= rank(p.status) || s.status === "exception";
      if (moves && s.status !== p.status && at >= (p.updated || 0) - 3600000) {
        p.status = s.status;
        changes.push({ id, title: p.title, status: p.status, isNew: false });
      }
      if (s.eta && p.status !== "delivered") p.eta = s.eta;
      if ((!p.title || p.title === "Package" || /^Package from /.test(p.title)) && s.title) p.title = s.title;
      if (!p.store && s.store) p.store = s.store;
      p.updated = Math.max(p.updated || 0, at);
    }
    if (p.status === "delivered" && !p.deliveredAt) p.deliveredAt = at;
    if (s.subject && !p.events.some((e) => e.at === at && e.text === s.subject)) {
      p.events.push({ at, status: s.status, text: String(s.subject).slice(0, 160), emailId: s.emailId || null, place: s.place || "" });
    }
    // 17TRACK's full history: each scan once (by time and words), with its place kept apart for maps.
    for (const h of Array.isArray(s.history) ? s.history : []) {
      const words = h.place ? h.text + " · " + h.place : h.text;
      if (p.events.some((e) => Math.abs(e.at - h.at) < 60000 && (e.text === words || e.text === h.text))) continue;
      p.events.push({ at: h.at, status: null, text: words.slice(0, 160), place: h.place || "" });
    }
    if (s.subject || (Array.isArray(s.history) && s.history.length)) {
      p.events.sort((a, b) => a.at - b.at);
      if (p.events.length > 40) p.events = p.events.slice(-40);
    }
  }
  return { added, changes };
}

export class PackageStore {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async load() {
    return (await this.ctx.storage.get("state")) || { packages: [], scannedAt: 0 };
  }

  async save(state) {
    // Delivered packages go after a month; archived ones a month after they were archived.
    const cut = Date.now() - KEEP_DELIVERED_DAYS * 86400000;
    state.packages = state.packages.filter((p) => !((p.status === "delivered" && (p.deliveredAt || p.updated) < cut) || (p.archived && (p.archivedAt || p.updated) < cut)));
    await this.ctx.storage.put("state", state);
  }

  view(state) {
    return {
      scannedAt: state.scannedAt || 0,
      liveAt: state.liveAt || 0,
      clients: state.clients || {},
      packages: state.packages
        .map((p) => ({ ...p, carrierName: carrierName(p.carrier), statusText: STATUS_TEXT[p.status] || p.status, url: trackingUrl(p.carrier, p.number) }))
        .sort((a, b) => (a.updated < b.updated ? 1 : -1)),
    };
  }

  async fetch(request) {
    const op = new URL(request.url).pathname.slice(1);
    const body = await request.json().catch(() => ({}));
    const state = await this.load();
    const reply = (extra) => new Response(JSON.stringify({ ...this.view(state), ...extra }), { headers: { "Content-Type": "application/json" } });

    if (op === "list") return reply();

    if (op === "index-add" || op === "index-get") {
      // Only in the "__17track-index" store: number -> family mailboxes (kept 90 days).
      const index = (await this.ctx.storage.get("index")) || {};
      if (op === "index-get") return new Response(JSON.stringify({ addresses: (index[body.number] || {}).a || [] }), { headers: { "Content-Type": "application/json" } });
      const cut = Date.now() - 90 * 86400000;
      for (const n of Object.keys(index)) if (index[n].at < cut) delete index[n];
      for (const n of body.numbers || []) {
        const e = index[n] || { a: [], at: 0 };
        if (!e.a.includes(body.address)) e.a.push(body.address);
        e.at = Date.now();
        index[n] = e;
      }
      await this.ctx.storage.put("index", index);
      return new Response("{}", { headers: { "Content-Type": "application/json" } });
    }

    if (op === "client") {
      state.clients = { ...(state.clients || {}), [body.client]: Date.now() };
      await this.save(state);
      return reply();
    }

    if (op === "live") {
      // 17TRACK's latest for these numbers, applied like a shipping email (to whichever package has that number).
      const shipments = [];
      for (const u of Array.isArray(body.updates) ? body.updates : []) {
        for (const p of state.packages.filter((x) => x.number === u.number)) shipments.push({ ...u, carrier: p.carrier, source: "17track" });
      }
      const { changes } = applyShipments(state, shipments);
      if (Array.isArray(body.registered)) {
        for (const p of state.packages) if (body.registered.includes(p.number)) p.live = "17track";
      }
      if (Array.isArray(body.unsupported)) {
        for (const p of state.packages) if (body.unsupported.includes(p.number) && !p.live) p.live = "none";
      }
      if (body.checked) state.liveAt = Date.now();
      await this.save(state);
      return reply({ changes });
    }

    if (op === "merge" || op === "add") {
      const shipments = op === "add" ? [body] : Array.isArray(body.shipments) ? body.shipments : [];
      const { added, changes } = applyShipments(state, shipments);
      if (body.scanned) state.scannedAt = Date.now();
      await this.save(state);
      return reply({ added, changes });
    }

    if (op === "update") {
      const p = state.packages.find((x) => x.id === body.id);
      if (!p) return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      if (typeof body.title === "string" && body.title.trim()) p.title = body.title.trim().slice(0, 100);
      if (typeof body.archived === "boolean") { p.archived = body.archived; p.archivedAt = body.archived ? Date.now() : null; }
      await this.save(state);
      return reply();
    }

    if (op === "delete") {
      state.packages = state.packages.filter((x) => x.id !== body.id);
      await this.save(state);
      return reply();
    }

    return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
  }
}
