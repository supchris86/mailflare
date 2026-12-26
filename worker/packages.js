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

import PAGE from "./packages.html";
import { readEmail, detect, carrierForNumber, carrierName, trackingUrl, rank, STATUS_TEXT } from "./packages-detect.js";

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8D6E63"/><stop offset="1" stop-color="#5D4037"/></linearGradient><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#D7B98E"/><stop offset="1" stop-color="#B08A5B"/></linearGradient></defs><rect width="192" height="192" rx="42" fill="url(#g)"/><path d="M96 34 156 64v66l-60 30-60-30V64Z" fill="url(#t)"/><path d="M96 94 156 64M96 94 36 64M96 94v66" stroke="#7A5833" stroke-width="5" fill="none"/><path d="m66 49 60 30v22l-14 7V86L52 56Z" fill="#F5E6C8" opacity=".9"/></svg>`;
const ICON_PNG = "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";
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
    return new Response(Uint8Array.from(atob(ICON_PNG), (c) => c.charCodeAt(0)), { headers: { ...SECURITY_HEADERS, "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "Cross-Origin-Resource-Policy": "same-origin" } });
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
  return { number: String(item.number), status, eta, at, subject: text || null };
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
      p.events.push({ at, status: s.status, text: String(s.subject).slice(0, 160), emailId: s.emailId || null });
      p.events.sort((a, b) => a.at - b.at);
      if (p.events.length > 20) p.events = p.events.slice(-20);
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
