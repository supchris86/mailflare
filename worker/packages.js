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
const SCAN_TERMS = ["tracking", "shipped", "out for delivery", "delivered", "order confirmation"];
const SCAN_DAYS = 45;
const MAX_SCAN_MESSAGES = 80;
const KEEP_DELIVERED_DAYS = 30;

/** The packages app and its API on mail.williamsfyi.com. `deps` are the Worker's own helpers. */
export async function handlePackages(request, env, url, deps) {
  const { json, deny, notFound, methodNotAllowed, SECURITY_HEADERS } = deps;
  const path = url.pathname.replace(/\/+$/, "") || "/packages";
  if (path === "/packages/icon.svg" || path === "/packages/icon-192.png") {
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
    let state = await call("list");
    // The first visit looks back through recent mail, so the list isn't empty on day one.
    if (!state.scannedAt) {
      await scanMail(request, deps, call);
      state = await call("list");
    }
    return json(state);
  }
  if (request.method !== "POST") return methodNotAllowed("POST");
  const body = await request.json().catch(() => ({}));
  if (op === "scan") {
    const added = await scanMail(request, deps, call);
    return json({ ...(await call("list")), added });
  }
  if (op === "add") {
    const number = String(body.number || "").toUpperCase().replace(/\s+/g, "");
    const carrier = (typeof body.carrier === "string" && body.carrier) || carrierForNumber(number);
    if (!number || number.length > 40 || !carrier) return json({ error: "That doesn't look like a UPS, USPS, FedEx, DHL or Amazon tracking number." }, 400);
    return json(await call("add", { carrier, number, title: String(body.title || "").slice(0, 100), status: "in_transit", source: "manual", at: Date.now() }));
  }
  if (op === "update") return json(await call("update", { id: String(body.id || ""), title: body.title, archived: body.archived }));
  if (op === "delete") return json(await call("delete", { id: String(body.id || "") }));
  return notFound();
}

/** Who is asking: the family mailbox behind the Mailflare session (cookie or Bearer), or null. */
async function signedIn(request, deps) {
  const auth = request.headers.get("Authorization") || "";
  if (/^Bearer [A-Za-z0-9._~+\/=-]{16,512}$/.test(auth)) {
    try {
      const res = await fetch(deps.APP_ORIGIN + "/api/auth/me", { headers: { Authorization: auth, Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(10000) });
      if (res.status !== 200) return null;
      const me = await res.json();
      const route = deps.getFamilyRoute({}, me && me.user && me.user.email);
      return route ? { address: route.address, auth: { Authorization: auth } } : null;
    } catch { return null; }
  }
  const user = await deps.verifyAppUser(request, deps.env);
  return user ? { address: user, auth: { Cookie: request.headers.get("Cookie") || "" } } : null;
}

/** Looks back through recent mail for shipping emails, with the person's own Mailflare sign-in. Returns how many were added. */
async function scanMail(request, deps, call) {
  const who = await signedIn(request, deps);
  if (!who) return 0;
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
 * Inbound mail: any shipments in it go to the recipient's packages. Returns the changes, so the caller can tell the
 * person (out for delivery, delivered) when notifications are wired.
 */
export async function packagesOnInbound(env, address, raw, getFamilyRoute) {
  try {
    const route = getFamilyRoute(env, address);
    if (!route || !env.PACKAGES) return [];
    const email = readEmail(raw);
    const shipments = detect(email).map((s) => ({ ...s, at: email.date, subject: email.subject, source: "mail" }));
    if (!shipments.length) return [];
    const store = env.PACKAGES.get(env.PACKAGES.idFromName(route.address));
    const r = await store.fetch("https://packages/merge", { method: "POST", body: JSON.stringify({ shipments }) });
    const out = await r.json();
    return out.changes || [];
  } catch (err) {
    console.error("Package Tracking couldn't read an email:", err && err.message);
    return [];
  }
}

/** One family member's packages. Stored as one JSON list: a person has dozens of packages, not thousands. */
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

    if (op === "merge" || op === "add") {
      const shipments = op === "add" ? [body] : Array.isArray(body.shipments) ? body.shipments : [];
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
