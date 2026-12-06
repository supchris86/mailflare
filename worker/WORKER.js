/**
 * Mailflare Worker — inbound relay, ntfy push, PWA gestures, cross-device sync, Pebble pins,
 * and Workers AI for Mailflare's assistant.
 *
 * SECURITY MODEL: deny by default.
 *  - Every route that reads or changes mail must prove who is asking. Anything that cannot is refused.
 *  - Web app routes (/load-more, /pwa-action) require a valid Mailflare login: the Worker asks Mailflare
 *    (/api/auth/me) who owns the request's ep_session cookie, so Mailflare's own sign-in and 2-factor are
 *    the gate. The mailbox comes from that verified login, never from a URL parameter.
 *    (A Cloudflare Access JWT is also accepted if Access is ever put back in front of the app.)
 *  - Notification buttons carry a per-message HMAC signature that expires. The shared secret never
 *    leaves the Worker.
 *  - Pebble timeline pins use a per-mailbox token, so one leaked token exposes one mailbox's pins only.
 *  - The Mailflare webhook uses its own secret, separate from every other secret.
 *  - The AI endpoint (/ai/v1/*) uses its own secret, known only to Mailflare's AI settings, and runs
 *    only allowlisted models, so nobody else can spend the account's Workers AI.
 *  - Missing configuration fails closed: the route answers 503 instead of running unprotected.
 *  - Secrets are compared in constant time and never logged or returned to the client.
 */

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

const APP_HOST = "mail.williamsfyi.com";
const APP_ORIGIN = "https://" + APP_HOST;
const DEFAULT_MAILFLARE_URL = "https://williamsfyi.com";

const STORAGE_THRESHOLD_BYTES = 4_000_000;
const MAX_RAW_BYTES = 25 * 1024 * 1024;
const MAX_WEBHOOK_BYTES = 64 * 1024;
const PAGE_SIZE = 20; // emails loaded per pull-up (labels in the page script follow this)
const MAX_OFFSET = 10_000;

// Mailflare's assistant, served by Workers AI through the AI binding (see handleAi).
// Allowlist: nothing else can be billed to the account. Both run on the Workers Free plan and support tool calling.
// (Kimi K2.5/K2.6 were retired by Cloudflare on 2026-11-20.) The first one is the default.
const AI_MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/qwen/qwen3.8-27b"];
// Per-model settings applied when Mailflare does not set them. Qwen reasons at "xhigh" by default, which is slow
// and spends far more tokens than an email assistant needs.
const AI_MODEL_DEFAULTS = { "@cf/qwen/qwen3.8-27b": { reasoning_effort: "low" } };
const AI_MAX_BODY_BYTES = 2 * 1024 * 1024;
const AI_FIELDS = [
  "messages", "tools", "tool_choice", "parallel_tool_calls", "stream", "stream_options",
  "max_tokens", "max_completion_tokens", "temperature", "top_p", "stop", "seed",
  "frequency_penalty", "presence_penalty", "response_format", "reasoning_effort"
];
const BUTTON_TTL_SECONDS = 30 * 24 * 60 * 60; // notification buttons work for 30 days
const ACCESS_CERT_TTL_MS = 60 * 60 * 1000; // re-fetch Access signing keys hourly
const CLOCK_SKEW_SECONDS = 60;
const SESSION_COOKIE = "ep_session"; // Mailflare's login cookie
const SESSION_RE = /^[A-Za-z0-9._~+\/=-]{16,512}$/;
const SESSION_CACHE_MS = 60 * 1000; // re-ask Mailflare at most once a minute per session
const SESSION_CHECK_TIMEOUT_MS = 5000;
const SESSION_GRACE_MS = 30 * 60 * 1000; // a confirmed session survives a slow or failed check for this long

const EMAIL_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const ACTIONS = ["archive", "delete", "read"]; // notification buttons
const PWA_ACTIONS = ["archive", "delete", "read", "unread"]; // swipes in the web app

// Family mailboxes. Add a mailbox here and give it a JMAP token secret.
const FAMILY = [
  { address: "chris@williamsfyi.com", topicEnv: "NTFY_TOPIC", topicDefault: "mail-chris", jmapEnv: "MAILFLARE_JMAP_TOKEN" },
  { address: "sarah@williamsfyi.com", topicDefault: "mail-sarah", jmapEnv: "JMAP_TOKEN_SARAH" },
  { address: "olivia@williamsfyi.com", topicDefault: "mail-olivia", jmapEnv: "JMAP_TOKEN_OLIVIA" },
  { address: "dom@williamsfyi.com", topicDefault: "mail-dom", jmapEnv: "JMAP_TOKEN_DOM" }
];

// Headers added to every response the Worker builds itself.
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Cache-Control": "no-store"
};

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const enc = new TextEncoder();

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8", ...extra }
  });
}

function text(body, status, extra = {}) {
  return new Response(body, {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", ...extra }
  });
}

const deny = () => json({ error: "Unauthorized" }, 401);
const forbidden = () => json({ error: "Forbidden" }, 403);
const notFound = () => json({ error: "Not found" }, 404);
const badRequest = () => json({ error: "Bad request" }, 400);
const methodNotAllowed = (allow) => json({ error: "Method not allowed" }, 405, { Allow: allow });
const notConfigured = () => json({ error: "Service not configured" }, 503);
const serverError = () => json({ error: "Something went wrong" }, 500);

function trimSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

function mailflareBase(env) {
  const raw = env.MAILFLARE_URL || DEFAULT_MAILFLARE_URL;
  const url = new URL(raw.startsWith("http") ? raw : "https://" + raw);
  if (url.protocol !== "https:") throw new Error("MAILFLARE_URL must use https");
  return trimSlash(url.origin + url.pathname);
}

/**
 * ntfy carries the Pebble's three buttons (Archive, Delete, Mark Read). Emails must always buzz, and watches skip
 * silent notifications, so ntfy never goes below normal priority (3). NTFY_PRIORITY can raise it to 4 (high) or
 * 5 (urgent); lower or invalid values are ignored.
 */
const DEFAULT_NTFY_PRIORITY = 3;

function ntfyPriority(env) {
  const n = Number.parseInt(env.NTFY_PRIORITY || "", 10);
  return Number.isInteger(n) && n >= DEFAULT_NTFY_PRIORITY && n <= 5 ? n : DEFAULT_NTFY_PRIORITY;
}

function ntfyBase(env) {
  if (!env.NTFY_URL || !env.NTFY_TOKEN) return null;
  const url = new URL(env.NTFY_URL);
  if (url.protocol !== "https:") return null;
  return trimSlash(url.origin + url.pathname);
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(buffer) {
  let s = "";
  for (const b of new Uint8Array(buffer)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value) {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Constant-time string comparison. Lengths are not secret (all tokens have fixed lengths). */
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function hmacHex(secret, message) {
  return toHex(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(message)));
}

async function hmacB64Url(secret, message) {
  return toBase64Url(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(message)));
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function seqIdFor(emailId) {
  return String(emailId).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
}

/** Bearer token from the Authorization header, falling back to ?token= only where a caller cannot set headers. */
function presentedToken(request, url, allowQuery) {
  const auth = request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  if (m) return m[1];
  return allowQuery ? url.searchParams.get("token") : null;
}

// ---------------------------------------------------------------------------------------------
// Family routing
// ---------------------------------------------------------------------------------------------

function getFamilyRoute(env, recipient) {
  const address = String(recipient || "").toLowerCase().trim();
  const entry = FAMILY.find((f) => f.address === address);
  if (!entry) return null;
  return {
    address: entry.address,
    topic: (entry.topicEnv && env[entry.topicEnv]) || entry.topicDefault,
    jmapToken: env[entry.jmapEnv] || null
  };
}

// ---------------------------------------------------------------------------------------------
// Mailflare session verification (the app's own login, including its 2-factor)
// ---------------------------------------------------------------------------------------------

const sessionCache = new Map(); // sha256(token) -> { user, expires }

function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/**
 * Returns the family mailbox address that owns this request's Mailflare session, or null.
 * Asks Mailflare's own /api/auth/me with only the session cookie, so a session that is not fully signed in
 * (wrong password, unfinished 2-factor, expired, signed out) is refused by Mailflare itself.
 */
async function verifyMailflareSession(request) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || !SESSION_RE.test(token)) return null;

  const key = toHex(await crypto.subtle.digest("SHA-256", enc.encode(token)));
  const cached = sessionCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.user;

  let user = null;
  try {
    const res = await fetch(APP_ORIGIN + "/api/auth/me", {
      method: "GET",
      headers: { Cookie: SESSION_COOKIE + "=" + token, Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(SESSION_CHECK_TIMEOUT_MS)
    });
    if (res.status === 200) {
      const body = await res.json();
      const route = getFamilyRoute({}, body && body.user && body.user.email);
      user = route ? route.address : null;
      if (!route && body && body.user) console.error("Signed-in Mailflare user is not a family mailbox");
    }
  } catch (err) {
    // Mailflare can be slow while its inbox is busy. A session Mailflare confirmed in the last 30 minutes keeps
    // working through a slow or failed check, instead of bouncing the person to the login page.
    if (cached && cached.user && cached.verifiedAt > Date.now() - SESSION_GRACE_MS) {
      console.warn("Mailflare session check failed, using the recent confirmation:", err && err.message);
      return cached.user;
    }
    console.error("Mailflare session check failed:", err && err.message);
    return null; // do not cache failures
  }

  if (sessionCache.size > 500) sessionCache.clear();
  sessionCache.set(key, { user, expires: Date.now() + SESSION_CACHE_MS, verifiedAt: Date.now() });
  return user;
}

/** Who is signed in to the web app: Mailflare's session first, Cloudflare Access as a fallback. */
async function verifyAppUser(request, env) {
  const fromSession = await verifyMailflareSession(request);
  if (fromSession) return fromSession;
  if (request.headers.get("Cf-Access-Jwt-Assertion")) {
    const access = await verifyAccess(request, env);
    if (access.configured && access.user) return access.user;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Cloudflare Access verification (RS256 JWT)
// ---------------------------------------------------------------------------------------------

let accessKeyCache = { team: null, fetchedAt: 0, keys: new Map() };

async function getAccessKey(team, kid) {
  const fresh = accessKeyCache.team === team && Date.now() - accessKeyCache.fetchedAt < ACCESS_CERT_TTL_MS;
  if (!fresh || !accessKeyCache.keys.has(kid)) {
    const res = await fetch("https://" + team + "/cdn-cgi/access/certs");
    if (!res.ok) throw new Error("Access certs fetch failed: " + res.status);
    const { keys = [] } = await res.json();
    const map = new Map();
    for (const jwk of keys) {
      if (jwk.kty !== "RSA" || !jwk.kid) continue;
      map.set(jwk.kid, await crypto.subtle.importKey(
        "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
      ));
    }
    accessKeyCache = { team, fetchedAt: Date.now(), keys: map };
  }
  return accessKeyCache.keys.get(kid) || null;
}

/**
 * Returns the verified family mailbox address for this request, or null.
 * Requires ACCESS_TEAM_DOMAIN (e.g. williams.cloudflareaccess.com) and ACCESS_AUD (the app's AUD tag).
 */
async function verifyAccess(request, env) {
  const team = String(env.ACCESS_TEAM_DOMAIN || "").trim().toLowerCase();
  const aud = String(env.ACCESS_AUD || "").trim();
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !aud) return { configured: false };

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return { configured: true, user: null };
  const parts = token.split(".");
  if (parts.length !== 3) return { configured: true, user: null };

  try {
    const header = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0])));
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])));
    if (header.alg !== "RS256" || !header.kid) return { configured: true, user: null };

    const key = await getAccessKey(team, header.kid);
    if (!key) return { configured: true, user: null };
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", key, fromBase64Url(parts[2]), enc.encode(parts[0] + "." + parts[1])
    );
    if (!ok) return { configured: true, user: null };

    const now = nowSeconds();
    const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!audList.includes(aud)) return { configured: true, user: null };
    if (payload.iss !== "https://" + team) return { configured: true, user: null };
    if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_SECONDS < now) return { configured: true, user: null };
    if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_SECONDS > now) return { configured: true, user: null };

    const route = getFamilyRoute(env, payload.email);
    return { configured: true, user: route ? route.address : null };
  } catch (err) {
    console.error("Access verification error:", err && err.message);
    return { configured: true, user: null };
  }
}

// ---------------------------------------------------------------------------------------------
// Signed notification buttons
// ---------------------------------------------------------------------------------------------

function buttonMessage(action, user, emailId, exp) {
  return ["v1", action, user, emailId, String(exp)].join("\n");
}

async function signButton(env, action, user, emailId) {
  const exp = nowSeconds() + BUTTON_TTL_SECONDS;
  const sig = await hmacB64Url(env.ACTION_SECRET, buttonMessage(action, user, emailId, exp));
  return { exp, sig };
}

async function verifyButton(env, action, user, emailId, exp, sig) {
  if (!env.ACTION_SECRET || !sig || !/^\d{1,12}$/.test(String(exp || ""))) return false;
  if (Number(exp) < nowSeconds()) return false;
  const expected = await hmacB64Url(env.ACTION_SECRET, buttonMessage(action, user, emailId, exp));
  return safeEqual(expected, sig);
}

// ---------------------------------------------------------------------------------------------
// Inbound mail signing (Mailflare's v2 scheme)
// ---------------------------------------------------------------------------------------------

/** HMAC-SHA256 over "v2\ntimestamp\nfrom\nto\nheaders\n" + raw body */
async function sign(secret, raw, from, to, headers, timestamp) {
  const prefix = enc.encode("v2\n" + timestamp + "\n" + from + "\n" + to + "\n" + headers + "\n");
  const data = new Uint8Array(prefix.byteLength + raw.byteLength);
  data.set(prefix, 0);
  data.set(new Uint8Array(raw), prefix.byteLength);
  return toHex(await crypto.subtle.sign("HMAC", await hmacKey(secret), data));
}

/** Escape non-ASCII characters in JSON headers so signatures match server-side */
function asciiJson(value) {
  return JSON.stringify(value).replace(
    /[^\x00-\x7e]/g,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0")
  );
}

async function uploadToStorage(base, secret, raw) {
  const timestamp = String(nowSeconds());
  const signature = await hmacHex(secret, "upload\n" + timestamp + "\n" + raw.byteLength);

  const response = await fetch(base + "/api/inbound/upload", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Mailflare-Timestamp": timestamp,
      "X-Mailflare-Signature": signature
    },
    body: JSON.stringify({ size: raw.byteLength })
  });

  if (response.status === 404 || response.status === 405) return null;
  if (!response.ok) throw new Error("Mailflare answered " + response.status + " to the upload request");

  const ticket = await response.json();
  const target = new URL(ticket.url);
  if (target.protocol !== "https:") throw new Error("Storage upload URL must use https");
  const put = await fetch(target.toString(), { method: "PUT", headers: ticket.headers, body: raw });
  if (!put.ok) throw new Error("Storage answered " + put.status);
  return ticket.key;
}

// ---------------------------------------------------------------------------------------------
// Worker entry points
// ---------------------------------------------------------------------------------------------

export default {
  // 1. INBOUND EMAIL: Mailflare relay -> ntfy push with signed action buttons
  async email(message, env, ctx) {
    if (!env.INBOUND_WEBHOOK_SECRET) {
      // Fail closed: never relay unsigned mail. Cloudflare retries temporary failures.
      throw new Error("INBOUND_WEBHOOK_SECRET is not set");
    }
    if (message.rawSize > MAX_RAW_BYTES) {
      message.setReject("Message rejected: raw email exceeds the 25 MiB receiving limit. Send a download link instead.");
      return;
    }

    const raw = await new Response(message.raw).arrayBuffer();
    const headers = asciiJson(Object.fromEntries(message.headers));
    const base = mailflareBase(env);
    let decision;

    try {
      const uploadKey =
        raw.byteLength > STORAGE_THRESHOLD_BYTES
          ? await uploadToStorage(base, env.INBOUND_WEBHOOK_SECRET, raw)
          : null;

      const post = async (headerMap) => {
        const timestamp = String(nowSeconds());
        return fetch(base + "/api/inbound", {
          method: "POST",
          headers: {
            "Content-Type": "message/rfc822",
            "X-Mailflare-From": message.from,
            "X-Mailflare-To": message.to,
            "X-Mailflare-Headers": headerMap,
            "X-Mailflare-Timestamp": timestamp,
            "X-Mailflare-Signature": await sign(env.INBOUND_WEBHOOK_SECRET, raw, message.from, message.to, headerMap, timestamp),
            ...(uploadKey ? { "X-Mailflare-Upload": uploadKey } : {})
          },
          body: uploadKey ? undefined : raw
        });
      };

      let response = await post(headers);
      if (response.status === 431 || response.status === 494) response = await post("{}");
      if (response.status === 413) {
        message.setReject("Message rejected: receiving server says the email is too large. Send a download link instead.");
        return;
      }
      if (!response.ok) throw new Error("Mailflare answered " + response.status);
      decision = await response.json();
    } catch (error) {
      console.error("Relay to Mailflare failed:", error && error.message);
      throw error;
    }

    if (decision.action === "reject") {
      message.setReject(String(decision.reason || "Message rejected"));
      return;
    }

    const destinations = decision.forwardToAll ?? (decision.forwardTo ? [decision.forwardTo] : []);
    for (const destination of destinations) {
      try {
        await message.forward(destination, new Headers(decision.forwardHeaders ?? {}));
      } catch (error) {
        console.error("Forward failed:", error && error.message);
      }
    }

    if (decision.action === "store" && ntfyBase(env)) {
      ctx.waitUntil(sendNtfyNotification(message, env, base));
    }
  },

  // 2. HTTP: web app proxy + gestures, notification buttons, Mailflare webhook, Pebble pins
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.protocol !== "https:") return text("HTTPS required", 400);

    // No cross-origin callers are expected: refuse preflights instead of answering with wildcard CORS.
    if (request.method === "OPTIONS") return methodNotAllowed("GET, POST");

    try {
      if (url.hostname === APP_HOST) return await handleAppHost(request, env, url);

      switch (url.pathname) {
        case "/open":
          return await handleOpen(request, env, url);
        case "/mail-action":
          return await handleMailAction(request, env, url);
        case "/mailflare-sync":
          return await handleMailflareSync(request, env, url);
        case "/timeline-pins":
          return await handleTimelinePins(request, env, url);
        case "/ai/v1/models":
        case "/ai/v1/chat/completions":
          return await handleAi(request, env, url);
        default:
          return notFound();
      }
    } catch (err) {
      console.error("Unhandled error on " + url.pathname + ":", err && err.message);
      return serverError();
    }
  },

  // 3. CRON: clear stale notifications (cleanup only, never sends)
  async scheduled(event, env, ctx) {
    ctx.waitUntil(reconcileFamilyInbox(env, 10));
  }
};

// ---------------------------------------------------------------------------------------------
// mail.williamsfyi.com: proxy, /load-more, /pwa-action
// ---------------------------------------------------------------------------------------------

async function handleAppHost(request, env, url) {
  if (url.pathname === "/load-more" || url.pathname === "/pwa-action") {
    const user = await verifyAppUser(request, env);
    if (!user) return deny();

    if (url.pathname === "/load-more") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      return loadMore(env, url, user);
    }

    if (request.method !== "POST") return methodNotAllowed("POST");
    // CSRF: only the app's own pages may call this.
    if (request.headers.get("Origin") !== APP_ORIGIN) return forbidden();
    if ((request.headers.get("Sec-Fetch-Site") || "same-origin") !== "same-origin") return forbidden();
    return pwaAction(env, url, user);
  }

  if (url.pathname === "/manifest.webmanifest" && request.method === "GET") return proxyManifest(request);
  if (url.pathname === "/sw.js" && request.method === "GET") return proxyServiceWorker(request);
  if (url.pathname === "/tasks-notes" || url.pathname === "/tasks-notes/") {
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET");
    return handleTasksNotes(request, env);
  }

  return proxyApp(request);
}

/**
 * Mailflare's manifest asks Android for a white system bar (background_color #ffffff, theme_color #f6f8fc),
 * which shows as a white strip under the dark app. Serve it with the dark surface colour instead.
 */
const APP_SURFACE = "#202124";

async function proxyManifest(request) {
  let response;
  try {
    response = await fetch(request);
  } catch (err) {
    console.error("Manifest proxy error:", err && err.message);
    return text("Mail is temporarily unavailable.", 502);
  }
  if (!response.ok) return hardenProxied(response);

  let manifest;
  try {
    manifest = await response.clone().json();
  } catch {
    return hardenProxied(response);
  }
  if (!manifest || typeof manifest !== "object") return hardenProxied(response);

  manifest.background_color = APP_SURFACE;
  manifest.theme_color = APP_SURFACE;
  const res = new Response(JSON.stringify(manifest), {
    status: 200,
    headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache" }
  });
  return hardenProxied(res);
}

/**
 * Mailflare's service worker shows its Web Push notifications. Put a small patch in front of it so new-mail
 * notifications carry "Archive" and "Delete" buttons (Chrome allows two). Android shows those buttons on the phone and on a
 * paired Pebble. A button calls /pwa-action from the service worker, so it needs the same Mailflare login
 * and same-origin checks as a swipe; nothing new is exposed. Mailflare's own code runs unchanged after it.
 */
// ---------------------------------------------------------------------------------------------
// mail.williamsfyi.com/tasks-notes — Tasks & Notes
// ---------------------------------------------------------------------------------------------

/**
 * Tasks & Notes: iOS 6 Notes and Reminders, in Mailflare's look. The Worker only serves the page, to signed-in
 * family members. Everything is saved in Mailflare's own Drive through Mailflare's API and the person's Mailflare
 * session ("Tasks & Notes" folder each, plus a "Tasks & Notes (Family)" folder shared with the family), so no
 * data is kept by the Worker. The page source is worker/tasks-notes.html; tools/build-tasks-notes.mjs embeds it.
 */
async function handleTasksNotes(request, env) {
  const user = await verifyMailflareSession(request);
  if (!user) return new Response(null, { status: 302, headers: { ...SECURITY_HEADERS, Location: "/login" } });
  // The page is embedded by tools/build-tasks-notes.mjs. A WORKER.js copied from somewhere that leaves it out
  // (such as the shortened listing in the project write-up) says so instead of showing a blank page.
  if (typeof TASKS_NOTES_HTML !== "string" || TASKS_NOTES_HTML.length < 1000) {
    console.error("Tasks & Notes page missing from this deploy");
    return text("Tasks & Notes isn't included in this deploy. Deploy worker/WORKER.js from the Mailflare folder with `npx wrangler deploy` (the listing in the project write-up leaves the page out).", 503);
  }

  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const boot = JSON.stringify({ user, family: FAMILY.map((f) => f.address) }).replace(/</g, "\\u003c");
  const fontCss = await mailflareFontCss();
  const html = TASKS_NOTES_HTML
    .split("__NONCE__").join(nonce)
    .replace("__FONT__", () => fontCss)
    .replace("__BOOT__", () => boot);
  return new Response(request.method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": [
        "default-src 'none'",
        "script-src 'nonce-" + nonce + "'",
        "style-src 'nonce-" + nonce + "'",
        "style-src-attr 'unsafe-inline'",
        "connect-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "manifest-src 'self'",
        "worker-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'"
      ].join("; ")
    }
  });
}

/**
 * Mailflare's own Geist font: every Geist @font-face from the stylesheets of Mailflare's public login page,
 * with their relative font URLs made absolute, so Tasks & Notes renders exactly like Mailflare.
 */
let fontCssCache = { css: "", expires: 0 };
async function mailflareFontCss() {
  if (fontCssCache.expires > Date.now()) return fontCssCache.css;
  const faces = [];
  try {
    const page = await fetch(APP_ORIGIN + "/login", { signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? r.text() : ""));
    const sheets = [...page.matchAll(/href="(\/_next\/static\/[^"]+\.css)"/g)].map((m) => m[1]).slice(0, 6);
    for (const sheet of sheets) {
      const body = await fetch(APP_ORIGIN + sheet, { signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? r.text() : ""));
      for (const face of body.match(/@font-face\{[^}]+\}/g) || []) {
        const family = /font-family:\s*['"]?([^;'"}]+?)['"]?\s*[;}]/.exec(face);
        if (!family || !/^Geist( Fallback)?$/.test(family[1].trim())) continue;
        faces.push(face.replace(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g, (all, ref) => {
          const abs = new URL(ref, APP_ORIGIN + sheet);
          return abs.origin === APP_ORIGIN && /^\/_next\/static\/media\/[A-Za-z0-9._-]+\.woff2$/.test(abs.pathname) ? "url(" + abs.pathname + ")" : "url(about:invalid)";
        }));
      }
      if (faces.length) break;
    }
  } catch (err) {
    console.error("Mailflare font lookup failed:", err && err.message);
  }
  const css = faces.join("\n");
  fontCssCache = { css, expires: Date.now() + (css ? 6 * 3600e3 : 300e3) };
  return css;
}

async function proxyServiceWorker(request) {
  let response;
  try {
    response = await fetch(request);
  } catch (err) {
    console.error("Service worker proxy error:", err && err.message);
    return text("Mail is temporarily unavailable.", 502);
  }
  const type = response.headers.get("Content-Type") || "";
  if (!response.ok || !/javascript/i.test(type)) return hardenProxied(response);

  const original = await response.text();
  const res = new Response(SW_PATCH + "\n" + original, { status: 200, headers: response.headers });
  res.headers.delete("Content-Length");
  res.headers.delete("ETag");
  res.headers.set("Cache-Control", "no-cache");
  return hardenProxied(res);
}

const SW_PATCH = [
  "/* Mailflare Worker: Archive / Delete buttons on new-mail push notifications (phone and Pebble). */",
  "(function () {",
  "  var ID_RE = /^\\/inbox\\/([A-Za-z0-9_-]{1,128})$/;",
  "  var LABELS = { archive: 'Archive', delete: 'Delete' };",
  "  var FAILED = { archive: 'Could not archive', delete: 'Could not delete' };",
  "  function emailIdFrom(data) {",
  "    try {",
  "      var m = ID_RE.exec(new URL((data && data.url) || '', self.location.origin).pathname);",
  "      return m ? m[1] : null;",
  "    } catch (e) { return null; }",
  "  }",
  "  var reg = self.registration;",
  "  var show = reg.showNotification.bind(reg);",
  "  reg.showNotification = function (title, options) {",
  "    options = options || {};",
  "    if (!options.actions && emailIdFrom(options.data)) {",
  "      var max = (typeof Notification !== 'undefined' && Notification.maxActions) || 2;",
  "      var actions = [{ action: 'mf-archive', title: LABELS.archive }, { action: 'mf-delete', title: LABELS.delete }].slice(0, max);",
  "      options = Object.assign({}, options, { actions: actions });",
  "    }",
  "    return show(title, options);",
  "  };",
  "  function isOurs(event) { return !!(event && event.action && event.action.indexOf('mf-') === 0); }",
  "  var add = self.addEventListener.bind(self);",
  "  // Mailflare's own click handler opens the app; skip it when one of our buttons was pressed.",
  "  self.addEventListener = function (type, listener, options) {",
  "    if (type !== 'notificationclick' || typeof listener !== 'function') return add(type, listener, options);",
  "    return add(type, function (event) { if (isOurs(event)) return; return listener.call(this, event); }, options);",
  "  };",
  "  add('notificationclick', function (event) {",
  "    if (!isOurs(event)) return;",
  "    var act = event.action.slice(3);",
  "    var emailId = emailIdFrom(event.notification.data);",
  "    event.notification.close();",
  "    if (!emailId || !LABELS[act]) return;",
  "    event.waitUntil(fetch('/pwa-action?id=' + encodeURIComponent(emailId) + '&action=' + act, { method: 'POST', credentials: 'same-origin' })",
  "      .then(function (res) {",
  "        if (!res.ok) throw new Error('status ' + res.status);",
  "        if (typeof syncAppBadge === 'function') return syncAppBadge();",
  "      })",
  "      .catch(function () {",
  "        return show(FAILED[act], {",
  "          body: 'Open Mailflare and try again.', icon: '/icon-192.png', badge: '/icon-96.png',",
  "          tag: 'mf-action-failed', data: { url: '/inbox/' + emailId }",
  "        });",
  "      }));",
  "  });",
  "})();"
].join("\n");

async function loadMore(env, url, user) {
  const offset = Number.parseInt(url.searchParams.get("offset") || String(PAGE_SIZE), 10);
  if (!Number.isFinite(offset) || offset < 0 || offset > MAX_OFFSET) return badRequest();

  const route = getFamilyRoute(env, user);
  if (!route || !route.jmapToken) return notConfigured();

  const { accountId, apiUrl } = await getJmapSession(mailflareBase(env), route.jmapToken);
  const mailboxes = await getMailboxes(apiUrl, route.jmapToken, accountId);
  const inbox = mailboxes.find((m) => m.role === "inbox");
  if (!inbox) return serverError();

  const data = await jmapCall(apiUrl, route.jmapToken, [
    ["Email/query", {
      accountId,
      filter: { inMailbox: inbox.id },
      sort: [{ property: "receivedAt", isAscending: false }],
      position: offset,
      limit: PAGE_SIZE
    }, "qMore"],
    ["Email/get", {
      accountId,
      "#ids": { resultOf: "qMore", name: "Email/query", path: "/ids" },
      properties: ["id", "from", "subject", "preview", "receivedAt", "keywords"]
    }, "gMore"]
  ]);

  const emails = data.methodResponses?.at(1)?.at(1)?.list || [];
  return json({ ok: true, emails });
}

async function pwaAction(env, url, user) {
  const action = url.searchParams.get("action");
  const emailId = url.searchParams.get("id") || "";
  if (!PWA_ACTIONS.includes(action) || !EMAIL_ID_RE.test(emailId)) return badRequest();

  const route = getFamilyRoute(env, user);
  if (!route || !route.jmapToken) return notConfigured();

  const { accountId, apiUrl } = await getJmapSession(mailflareBase(env), route.jmapToken);
  await applyEmailAction(apiUrl, route.jmapToken, accountId, emailId, action);
  if (action !== "unread") await syncNotification(env, route.topic, emailId, action === "delete");
  return json({ ok: true, action, emailId });
}

async function proxyApp(request) {
  let response;
  try {
    response = await fetch(request);
  } catch (err) {
    console.error("Mailflare proxy error:", err && err.message);
    return text("Mail is temporarily unavailable.", 502);
  }

  const contentType = response.headers.get("Content-Type") || "";
  if (!response.ok || !contentType.includes("text/html")) return hardenProxied(response);

  const transformed = new HTMLRewriter()
    // Send the Access cookie with the manifest request, so the browser can read the dark manifest.
    .on('link[rel="manifest"]', { element(el) { el.setAttribute("crossorigin", "use-credentials"); } })
    .on("body", { element(el) { el.append(PWA_SCRIPT, { html: true }); } })
    .transform(response);
  return hardenProxied(transformed);
}

/** Keep Mailflare's own CSP (the injected script relies on its 'unsafe-inline'); tighten the rest. */
function hardenProxied(response) {
  const res = new Response(response.body, response);
  res.headers.delete("X-Powered-By");
  res.headers.set("Strict-Transport-Security", SECURITY_HEADERS["Strict-Transport-Security"]);
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "same-origin");
  res.headers.set("Permissions-Policy", SECURITY_HEADERS["Permissions-Policy"]);
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  return res;
}

// ---------------------------------------------------------------------------------------------
// Signed routes: /open, /mail-action
// ---------------------------------------------------------------------------------------------

async function readSignedParams(env, url, allowedActions) {
  const action = url.searchParams.get("action");
  const emailId = url.searchParams.get("id") || "";
  const user = (url.searchParams.get("user") || "").toLowerCase().trim();
  const exp = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");

  if (!allowedActions.includes(action) || !EMAIL_ID_RE.test(emailId)) return null;
  const route = getFamilyRoute(env, user);
  if (!route) return null;
  if (!(await verifyButton(env, action, route.address, emailId, exp, sig))) return null;
  return { action, emailId, route };
}

async function handleOpen(request, env, url) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  if (!env.ACTION_SECRET) return notConfigured();

  const signed = await readSignedParams(env, url, ["read"]);
  if (signed && signed.route.jmapToken) {
    try {
      const { accountId, apiUrl } = await getJmapSession(mailflareBase(env), signed.route.jmapToken);
      await applyEmailAction(apiUrl, signed.route.jmapToken, accountId, signed.emailId, "read");
      await syncNotification(env, signed.route.topic, signed.emailId, false);
    } catch (err) {
      console.error("Sync on open failed:", err && err.message);
    }
  }
  // Always redirect to the app's fixed origin (never to a URL from the request).
  return new Response(null, { status: 302, headers: { ...SECURITY_HEADERS, Location: APP_ORIGIN + "/" } });
}

async function handleMailAction(request, env, url) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  if (!env.ACTION_SECRET) return notConfigured();

  const signed = await readSignedParams(env, url, ACTIONS);
  if (!signed) return deny();
  if (!signed.route.jmapToken) return notConfigured();

  const { accountId, apiUrl } = await getJmapSession(mailflareBase(env), signed.route.jmapToken);
  await applyEmailAction(apiUrl, signed.route.jmapToken, accountId, signed.emailId, signed.action);
  await syncNotification(env, signed.route.topic, signed.emailId, signed.action === "delete");
  return json({ ok: true, action: signed.action, emailId: signed.emailId });
}

// ---------------------------------------------------------------------------------------------
// /mailflare-sync: outbound Mailflare webhook (own secret)
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// actions host: /ai/v1/*  — Workers AI for Mailflare's assistant
// ---------------------------------------------------------------------------------------------

/**
 * An OpenAI-compatible endpoint that Mailflare's own AI settings point at ("Custom endpoint"), backed by
 * the Worker's AI binding. Deny by default: only Mailflare's server holds AI_PROXY_SECRET, only the models
 * in AI_MODELS run, only known Chat Completions fields are passed on, and bodies are capped. Never on the
 * app host, never with CORS, and nothing about the request or the mail inside it is logged.
 */
async function handleAi(request, env, url) {
  if (url.hostname === APP_HOST) return notFound();
  // env.AI must be the Workers AI binding (Settings > Bindings), not a variable or secret that happens to be named AI.
  if (!env.AI || typeof env.AI.run !== "function") {
    console.error("Workers AI binding missing: add a Workers AI binding named AI (a secret or variable called AI does not work)");
    return json({ error: { message: "Workers AI binding missing on the Worker", type: "server_error" } }, 503);
  }
  if (!env.AI_PROXY_SECRET || env.AI_PROXY_SECRET.length < 32) return notConfigured();

  const auth = request.headers.get("Authorization") || "";
  const presented = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!safeEqual(presented, env.AI_PROXY_SECRET)) return deny();

  if (url.pathname === "/ai/v1/models") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return json({ object: "list", data: AI_MODELS.map((id) => ({ id, object: "model", owned_by: "cloudflare" })) });
  }

  if (request.method !== "POST") return methodNotAllowed("POST");
  if (!(request.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json")) return badRequest();
  const length = Number(request.headers.get("Content-Length") || "0");
  if (length > AI_MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
  const raw = await request.text();
  if (enc.encode(raw).length > AI_MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return badRequest();
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequest();
  if (!AI_MODELS.includes(body.model)) {
    return json({ error: { message: "Model not allowed here. In Mailflare's AI settings choose one of: " + AI_MODELS.join(", "), type: "invalid_request_error" } }, 400);
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) return badRequest();

  const input = { ...(AI_MODEL_DEFAULTS[body.model] || {}) };
  for (const key of AI_FIELDS) if (body[key] !== undefined) input[key] = body[key];

  let result;
  try {
    result = await env.AI.run(body.model, input);
  } catch (err) {
    const failure = describeAiError(err);
    console.error("Workers AI error:", failure.code || "-", failure.detail);
    return json({ error: { message: failure.message, type: failure.type, code: failure.code || null } }, failure.status);
  }

  if (result instanceof ReadableStream) {
    return new Response(result, {
      status: 200,
      headers: { ...SECURITY_HEADERS, "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" }
    });
  }
  return json(toChatCompletion(result, body.model));
}

/**
 * Turn a Workers AI failure into an answer Mailflare can show and act on. Workers AI messages start with a
 * numeric code (for example "3040: Capacity temporarily exceeded"). Only the code and a short, single-line
 * message go back to Mailflare's server and the log; never the request or the mail in it.
 */
function describeAiError(err) {
  const raw = String((err && err.message) || "").replace(/\s+/g, " ").trim();
  const match = /^(?:[A-Za-z]+Error:\s*)?(\d{4})\s*:?\s*(.*)$/.exec(raw);
  const code = match ? match[1] : "";
  const detail = (match ? match[2] : raw).slice(0, 200);
  const out = (status, type, message) => ({ status, type, message, code, detail });

  if (code === "4006" || /free allocation|neurons/i.test(raw))
    return out(429, "insufficient_quota", "Workers AI daily free allowance (10,000 Neurons) is used up. It resets at 00:00 UTC, or move the Cloudflare account to Workers Paid.");
  if (code === "3040" || /capacity/i.test(raw))
    return out(503, "server_error", "Workers AI is busy right now (capacity). Try again in a minute.");
  if (code === "3036" || code === "3007" || /rate limit|too many requests/i.test(raw))
    return out(429, "rate_limit_exceeded", "Workers AI rate limit reached. Try again in a minute.");
  if (/timed? ?out|timeout/i.test(raw))
    return out(504, "server_error", "Workers AI took too long to answer. Try again.");
  if (code === "5028" || /deprecated/i.test(raw))
    return out(410, "invalid_request_error", "Cloudflare retired this model (" + code + "). Update AI_MODELS in the Worker and the model in Mailflare's AI settings.");
  if (code && code.startsWith("5"))
    return out(400, "invalid_request_error", "Workers AI refused the request (" + code + "): " + detail);
  return out(502, "server_error", "The model is unavailable right now" + (code ? " (" + code + ")" : "") + (detail ? ": " + detail : ""));
}

/** Chat models on the binding answer in Chat Completions shape; older shapes ({ response, tool_calls }) are converted. */
function toChatCompletion(result, model) {
  if (result && typeof result === "object" && Array.isArray(result.choices)) {
    if (!result.model) result.model = model;
    return result;
  }
  const toolCalls = Array.isArray(result && result.tool_calls)
    ? result.tool_calls.map((c, i) => ({
        id: c.id || "call_" + i,
        type: "function",
        function: { name: c.name || (c.function && c.function.name), arguments: typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments || (c.function && c.function.arguments) || {}) }
      }))
    : [];
  return {
    id: "chatcmpl-" + crypto.randomUUID(),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: { role: "assistant", content: result && typeof result.response === "string" ? result.response : null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
      finish_reason: toolCalls.length ? "tool_calls" : "stop"
    }],
    ...(result && result.usage ? { usage: result.usage } : {})
  };
}

async function handleMailflareSync(request, env, url) {
  if (request.method !== "POST") return methodNotAllowed("POST");
  if (!env.SYNC_SECRET) return notConfigured();
  if (!safeEqual(presentedToken(request, url, true) || "", env.SYNC_SECRET)) return deny();

  const length = Number(request.headers.get("Content-Length") || "0");
  if (length > MAX_WEBHOOK_BYTES) return json({ error: "Payload too large" }, 413);
  const body = await request.text();
  if (body.length > MAX_WEBHOOK_BYTES) return json({ error: "Payload too large" }, 413);

  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return badRequest();
  }
  if (!payload || typeof payload !== "object") return badRequest();

  const eventType = String(payload.event || payload.type || payload.action || "").toLowerCase();
  const data = (payload.data && typeof payload.data === "object") ? payload.data
    : (payload.message && typeof payload.message === "object") ? payload.message
    : payload;

  const toField = Array.isArray(data.to) ? (data.to[0]?.email || data.to[0]) : data.to;
  const recipient = String(data.user || data.account || data.owner || data.recipient || toField || "").toLowerCase().trim();
  const route = getFamilyRoute(env, recipient);
  const emailId = String(data.emailId || data.messageId || data.id || "");
  if (!route || !EMAIL_ID_RE.test(emailId)) return json({ ok: true, ignored: true });

  const targetFolder = String(data.mailbox || data.folder || data.destination || "").toLowerCase();
  const shouldDelete = ["delete", "trash", "expunge"].some((w) => eventType.includes(w)) || targetFolder.includes("trash");
  const shouldClear =
    data.isRead === true ||
    data.seen === true ||
    data.keywords?.["$seen"] === true ||
    ["read", "seen", "archive", "move", "spam", "junk"].some((w) => eventType.includes(w)) ||
    ["archive", "junk", "spam"].some((w) => targetFolder.includes(w));

  if (shouldDelete || shouldClear) await syncNotification(env, route.topic, emailId, shouldDelete);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------------------------
// /timeline-pins: Pebble (per-mailbox token)
// ---------------------------------------------------------------------------------------------

async function handleTimelinePins(request, env, url) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  if (!env.PINS_SECRET) return notConfigured();

  const route = getFamilyRoute(env, url.searchParams.get("user"));
  const token = presentedToken(request, url, true) || "";
  // Check the token even when the user is unknown, so timing does not reveal valid addresses.
  const expected = await hmacHex(env.PINS_SECRET, "pins\n" + (route ? route.address : "unknown"));
  if (!HEX64_RE.test(token) || !safeEqual(token, expected) || !route) return deny();
  if (!route.jmapToken) return notConfigured();

  const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") || "10", 10) || 10, 1), 25);
  const { accountId, apiUrl } = await getJmapSession(mailflareBase(env), route.jmapToken);
  return json(await getTimelinePins(apiUrl, route.jmapToken, accountId, limit));
}

// ---------------------------------------------------------------------------------------------
// ntfy
// ---------------------------------------------------------------------------------------------

async function syncNotification(env, topic, emailId, remove) {
  const base = ntfyBase(env);
  if (!base) return;
  const target = base + "/" + encodeURIComponent(topic) + "/" + encodeURIComponent(seqIdFor(emailId));
  const res = await fetch(remove ? target : target + "/clear", {
    method: remove ? "DELETE" : "PUT",
    headers: { Authorization: "Bearer " + env.NTFY_TOKEN }
  });
  if (!res.ok) console.error("ntfy sync failed:", res.status);
}

async function sendNtfyNotification(message, env, base) {
  try {
    const route = getFamilyRoute(env, message.to);
    const ntfy = ntfyBase(env);
    if (!route || !ntfy) return;

    const subject = String(message.headers.get("subject") || "(No Subject)").slice(0, 250);
    const from = String(message.headers.get("from") || message.from).slice(0, 250);
    const messageIdHeader = message.headers.get("message-id");

    let emailId = null;
    if (route.jmapToken) {
      try {
        const { accountId, apiUrl } = await getJmapSession(base, route.jmapToken);
        emailId = await findStoredEmailId(apiUrl, route.jmapToken, accountId, messageIdHeader);
      } catch (jmapErr) {
        console.error("JMAP lookup failed, sending without buttons:", jmapErr && jmapErr.message);
      }
    }

    let actions = [];
    const workerOrigin = workerOriginFor(env);
    if (!emailId) console.warn("ntfy buttons off for this email: Mailflare had not stored it yet");
    else if (!workerOrigin || !env.ACTION_SECRET) console.warn("ntfy buttons off: WORKER_ORIGIN or ACTION_SECRET missing");
    if (emailId && EMAIL_ID_RE.test(emailId) && workerOrigin && env.ACTION_SECRET) {
      const button = async (label, action) => {
        const { exp, sig } = await signButton(env, action, route.address, emailId);
        const q = new URLSearchParams({ id: emailId, user: route.address, action, exp: String(exp), sig });
        return { action: "http", label, url: workerOrigin + "/mail-action?" + q.toString(), method: "POST", clear: true };
      };
      actions = [await button("Archive", "archive"), await button("Delete", "delete"), await button("Mark Read", "read")];
    }

    const seqId = emailId ? seqIdFor(emailId) : null;
    const res = await fetch(ntfy, {
      method: "POST",
      headers: { Authorization: "Bearer " + env.NTFY_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({
        topic: route.topic,
        ...(seqId ? { sequence_id: seqId } : {}),
        title: from,
        message: subject,
        priority: ntfyPriority(env),
        actions
      })
    });
    if (!res.ok) console.error("ntfy push failed:", res.status);
  } catch (err) {
    console.error("Notification pipeline error:", err && err.message);
  }
}

function workerOriginFor(env) {
  if (!env.WORKER_ORIGIN) return null;
  try {
    const url = new URL(env.WORKER_ORIGIN);
    if (url.protocol !== "https:" || url.hostname === APP_HOST) return null; // buttons must not sit behind Access
    // A typo such as "https://actions//williamsfyi.com" parses as host "actions"; refuse it rather than send broken buttons.
    if (!url.hostname.includes(".") || (url.pathname !== "/" && url.pathname !== "")) {
      console.error("WORKER_ORIGIN is not a plain https://host address; notification buttons are off until it is fixed");
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// JMAP
// ---------------------------------------------------------------------------------------------

function getJmapAuth(token) {
  return token.includes(":") ? "Basic " + btoa(token) : "Bearer " + token;
}

async function getJmapSession(base, jmapToken) {
  const res = await fetch(base + "/.well-known/jmap", { headers: { Authorization: getJmapAuth(jmapToken) } });
  if (!res.ok) throw new Error("JMAP session failed: " + res.status);
  const session = await res.json();
  const accountId = session.primaryAccounts?.["urn:ietf:params:jmap:mail"];
  if (!accountId) throw new Error("JMAP session has no mail account");

  // Only follow an apiUrl on Mailflare's own origin, so a bad session answer cannot leak the token elsewhere.
  let apiUrl = base + "/jmap";
  if (session.apiUrl) {
    const candidate = new URL(session.apiUrl, base);
    if (candidate.origin === new URL(base).origin) apiUrl = candidate.toString();
  }
  return { accountId, apiUrl };
}

async function jmapCall(apiUrl, jmapToken, methodCalls) {
  const res = await fetch(apiUrl, {
    method: "POST",
    headers: { Authorization: getJmapAuth(jmapToken), "Content-Type": "application/json" },
    body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"], methodCalls })
  });
  if (!res.ok) throw new Error("JMAP call failed: " + res.status);
  return res.json();
}

async function getMailboxes(apiUrl, jmapToken, accountId) {
  const res = await jmapCall(apiUrl, jmapToken, [["Mailbox/get", { accountId, properties: ["id", "role"] }, "m1"]]);
  return res.methodResponses?.at(0)?.at(1)?.list || [];
}

/** Finds the stored copy of this message: by Message-ID in the inbox, else the newest inbox message. */
async function findStoredEmailId(apiUrl, jmapToken, accountId, messageIdHeader) {
  const mailboxes = await getMailboxes(apiUrl, jmapToken, accountId);
  const inbox = mailboxes.find((m) => m.role === "inbox");
  const inboxFilter = inbox ? { inMailbox: inbox.id } : {};
  const msgId = messageIdHeader ? String(messageIdHeader).trim().replace(/^<|>$/g, "") : "";

  // Mailflare can take several seconds to store a new email; wait up to about 12 s before giving up on buttons.
  for (let attempt = 0; attempt < 6; attempt++) {
    await new Promise((r) => setTimeout(r, attempt === 0 ? 1000 : 2000));
    const filter = msgId
      ? { operator: "AND", conditions: [inboxFilter, { header: ["Message-ID", msgId] }] }
      : inboxFilter;
    const data = await jmapCall(apiUrl, jmapToken, [
      ["Email/query", { accountId, filter, sort: [{ property: "receivedAt", isAscending: false }], limit: 1 }, "q1"]
    ]);
    const ids = data.methodResponses?.at(0)?.at(1)?.ids || [];
    if (ids.length > 0) return ids.at(0);
  }
  return null;
}

async function applyEmailAction(apiUrl, jmapToken, accountId, emailId, action) {
  const mailboxes = await getMailboxes(apiUrl, jmapToken, accountId);
  const byRole = Object.fromEntries(mailboxes.filter((m) => m.role).map((m) => [m.role, m.id]));
  let updatePatch;
  if (action === "read") {
    updatePatch = { "keywords/$seen": true };
  } else if (action === "unread") {
    updatePatch = { "keywords/$seen": null };
  } else if (action === "archive") {
    if (!byRole.archive || !byRole.inbox) throw new Error("Archive mailbox not found");
    updatePatch = { ["mailboxIds/" + byRole.inbox]: null, ["mailboxIds/" + byRole.archive]: true, "keywords/$seen": true };
  } else if (action === "delete") {
    if (!byRole.trash || !byRole.inbox) throw new Error("Trash mailbox not found");
    updatePatch = { ["mailboxIds/" + byRole.inbox]: null, ["mailboxIds/" + byRole.trash]: true, "keywords/$seen": true };
  } else {
    throw new Error("Unknown action");
  }

  const setRes = await jmapCall(apiUrl, jmapToken, [["Email/set", { accountId, update: { [emailId]: updatePatch } }, "s1"]]);
  const notUpdated = setRes.methodResponses?.at(0)?.at(1)?.notUpdated;
  if (notUpdated && notUpdated[emailId]) throw new Error("Email/set failed");
}

async function getTimelinePins(apiUrl, jmapToken, accountId, limit) {
  const mailboxes = await getMailboxes(apiUrl, jmapToken, accountId);
  const inbox = mailboxes.find((m) => m.role === "inbox");
  if (!inbox) return [];
  const data = await jmapCall(apiUrl, jmapToken, [
    ["Email/query", { accountId, filter: { inMailbox: inbox.id }, sort: [{ property: "receivedAt", isAscending: false }], limit }, "q1"],
    ["Email/get", {
      accountId,
      "#ids": { resultOf: "q1", name: "Email/query", path: "/ids" },
      properties: ["id", "from", "subject", "preview", "receivedAt", "keywords"]
    }, "g1"]
  ]);
  const emails = data.methodResponses?.at(1)?.at(1)?.list || [];
  return emails.map((email) => {
    const sender = email.from?.at(0) ? email.from.at(0).name || email.from.at(0).email : "Unknown Sender";
    const isUnread = !(email.keywords && email.keywords["$seen"]);
    return {
      id: "mailflare-" + String(email.id).slice(0, 32),
      time: email.receivedAt,
      layout: {
        type: "genericPin",
        title: (isUnread ? "[New] " : "") + sender,
        subtitle: email.subject || "(No Subject)",
        body: email.preview || "",
        tinyIcon: "system://images/GENERIC_EMAIL"
      }
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Cron cleanup
// ---------------------------------------------------------------------------------------------

async function reconcileFamilyInbox(env, limit = 10) {
  const ntfy = ntfyBase(env);
  if (!ntfy) return { error: "Missing NTFY config" };
  const base = mailflareBase(env);
  const results = {};

  for (const member of FAMILY) {
    const route = getFamilyRoute(env, member.address);
    if (!route || !route.jmapToken) continue;
    try {
      const { accountId, apiUrl } = await getJmapSession(base, route.jmapToken);
      const mailboxes = await getMailboxes(apiUrl, route.jmapToken, accountId);
      const inboxId = mailboxes.find((m) => m.role === "inbox")?.id;
      const trashId = mailboxes.find((m) => m.role === "trash")?.id;
      const data = await jmapCall(apiUrl, route.jmapToken, [
        ["Email/query", { accountId, sort: [{ property: "receivedAt", isAscending: false }], limit }, "q1"],
        ["Email/get", {
          accountId,
          "#ids": { resultOf: "q1", name: "Email/query", path: "/ids" },
          properties: ["id", "keywords", "mailboxIds"]
        }, "g1"]
      ]);
      const emails = data.methodResponses?.at(1)?.at(1)?.list || [];
      let cleared = 0;
      for (const email of emails) {
        const isRead = Boolean(email.keywords && email.keywords["$seen"]);
        const inInbox = inboxId ? Boolean(email.mailboxIds && email.mailboxIds[inboxId]) : true;
        const inTrash = trashId ? Boolean(email.mailboxIds && email.mailboxIds[trashId]) : false;
        if (inTrash) {
          await syncNotification(env, route.topic, email.id, true);
          cleared++;
        } else if (isRead || !inInbox) {
          await syncNotification(env, route.topic, email.id, false);
          cleared++;
        }
      }
      results[route.address] = { cleared };
    } catch (err) {
      results[route.address] = { error: "failed" };
      console.error("Cleanup failed:", err && err.message);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------------------------
// Script injected into the Mailflare web app (pull down, pull up, swipe)
// The mailbox is never sent from the page: the Worker takes it from the verified Mailflare login.
// ---------------------------------------------------------------------------------------------

const PWA_SCRIPT = [
  "<style>",
  "html, body, main, .overflow-y-auto, .overflow-auto { overscroll-behavior-y: auto !important; }",
  "#ptr-top { position: fixed; top: -56px; left: 50%; transform: translateX(-50%); background: #2563eb; color: #fff; padding: 8px 18px; border-radius: 999px; font: 600 13px system-ui, sans-serif; z-index: 99999; box-shadow: 0 4px 12px rgba(0,0,0,0.3); transition: top 0.15s ease; pointer-events: none; white-space: nowrap; }",
  "html.dark { background-color: #202124 !important; } html:not(.dark) { background-color: #f6f8fc !important; }",
  ".mf-swipe-bg { position: absolute; z-index: 0; display: flex; align-items: center; padding: 0 20px; box-sizing: border-box; pointer-events: none; font: 500 16px Geist, system-ui, sans-serif; color: #fff; }",
  ".mf-swipe-bg[data-act=read], .mf-swipe-bg[data-act=unread] { justify-content: flex-start; background: #155dfc; }",
  ".mf-swipe-bg[data-act=archive] { justify-content: flex-end; background: #00d492; }",
  ".mf-swipe-label { display: inline-flex; align-items: center; gap: 12px; white-space: nowrap; }",
  ".mf-swipe-icon { display: inline-flex; }",
  "/* Mailflare's undo toast (Marked as read / Archived ...): same look as the pull pills. Failed and partial toasts keep Mailflare's own colours. */",
  "[data-undo-toast-id][class*='bg-neutral-900'] { background: #2563eb !important; color: #fff !important; border-radius: 999px !important; padding: 8px 8px 8px 18px !important; align-items: center !important; font: 600 13px system-ui, sans-serif !important; box-shadow: 0 4px 12px rgba(0,0,0,0.3) !important; --tw-ring-color: transparent !important; backdrop-filter: none !important; }",
  "[data-undo-toast-id][class*='bg-neutral-900'] p { color: #fff !important; }",
  "[data-undo-toast-id][class*='bg-neutral-900'] p + p { color: rgba(255,255,255,0.85) !important; font-weight: 400 !important; font-size: 12px !important; }",
  "[data-undo-toast-id][class*='bg-neutral-900'] button { color: #fff !important; }",
  "[data-undo-toast-id][class*='bg-neutral-900'] button:not([data-undo-dismiss]):not([aria-label]) { background: rgba(255,255,255,0.2) !important; border-radius: 999px !important; padding: 4px 12px !important; font: 600 13px system-ui, sans-serif !important; }",
  "[data-undo-toast-id][class*='bg-neutral-900'] button:not([data-undo-dismiss]):not([aria-label]):hover { background: rgba(255,255,255,0.3) !important; }",
  "[data-undo-toast-id][class*='bg-neutral-900'] button[data-undo-dismiss], [data-undo-toast-id][class*='bg-neutral-900'] button[aria-label] { background: transparent !important; color: rgba(255,255,255,0.85) !important; border-radius: 999px !important; }",
  "/* Archive keeps the same green as the Archive swipe; tagged by the script below. */",
  "[data-undo-toast-id][data-mf-act='archive'][class*='bg-neutral-900'] { background: #00d492 !important; }",
  "#ptr-indicator { position: fixed; bottom: -56px; left: 50%; transform: translateX(-50%); background: #2563eb; color: #fff; padding: 8px 18px; border-radius: 999px; font: 600 13px system-ui, sans-serif; z-index: 99999; box-shadow: 0 4px 12px rgba(0,0,0,0.3); transition: bottom 0.15s ease; pointer-events: none; max-width: 90vw; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
  "</style>",
  '<div id="ptr-top" role="status" aria-live="polite">Pull down to refresh</div>',
  '<div id="ptr-indicator" role="status" aria-live="polite">Pull up to load ' + PAGE_SIZE + ' more</div>',
  "<script>",
  "(function() {",
  "  'use strict';",
  "  let isLoading = false, startX = 0, startY = 0, mode = null, loadedOffset = null, rowSwiping = false;",
  "  const threshold = 85;",
  "  const topPill = document.getElementById('ptr-top');",
  "  const botPill = document.getElementById('ptr-indicator');",
  "  function getActiveScroller() {",
  "    const candidates = Array.from(document.querySelectorAll('main, .overflow-y-auto, .overflow-auto'));",
  "    for (const el of candidates) { if (el.scrollHeight > el.clientHeight + 10) return el; }",
  "    return document.scrollingElement || document.documentElement;",
  "  }",
  "  function isAtTop() { return getActiveScroller().scrollTop <= 2; }",
  "  function isAtBottom() { const el = getActiveScroller(); return Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 15; }",
  "  function isRowLink(a) { return (a.getAttribute('href') || '').indexOf('/inbox/') === 0; }",
  "  function getRowLinks() { return Array.from(document.querySelectorAll('a')).filter(isRowLink); }",
  "  function isUnreadRow(w) { const sr = w.querySelector('.sr-only'); return !!(sr && sr.textContent.indexOf('Unread') !== -1); }",
  "  function findListContainer() {",
  "    const rows = getRowLinks().map(function(a) { return a.parentElement && a.parentElement.parentElement; }).filter(Boolean);",
  "    if (rows.length === 0) return { container: null, rows: [] };",
  "    return { container: rows[rows.length - 1].parentElement, rows: rows };",
  "  }",
  "  function setLabel(el, text) {",
  "    Array.from(el.childNodes).forEach(function(n) { if (n.nodeType === 3) n.remove(); });",
  "    el.appendChild(document.createTextNode(text));",
  "  }",
  "  function buildRow(rows, em) {",
  "    const unread = !(em.keywords && em.keywords['$seen']);",
  "    const sample = rows.filter(function(w) { return isUnreadRow(w) === unread; })[0] || rows[rows.length - 1];",
  "    const row = sample.cloneNode(true);",
  "    row.removeAttribute('style');",
  "    row.style.touchAction = 'pan-y';",
  "    row.setAttribute('data-email-id', em.id);",
  "    const a = Array.from(row.querySelectorAll('a')).filter(isRowLink)[0];",
  "    a.setAttribute('href', a.getAttribute('href').replace(/[^/]+$/, encodeURIComponent(em.id)));",
  "    const top = a.children[0], subjEl = a.children[1], prevEl = a.children[2];",
  "    const senderEl = top.children[0], dateEl = top.children[1];",
  "    const sender = (em.from && em.from[0] && (em.from[0].name || em.from[0].email)) || 'Unknown';",
  "    setLabel(senderEl, sender);",
  "    dateEl.textContent = new Date(em.receivedAt).toLocaleDateString('en-US', { month: 'short', day: '2-digit' });",
  "    subjEl.textContent = em.subject || '(No Subject)';",
  "    prevEl.textContent = em.preview || ' ';",
  "    const sr = senderEl.querySelector('.sr-only');",
  "    if (unread && !sr) { const s = document.createElement('span'); s.className = 'sr-only'; s.textContent = 'Unread '; senderEl.insertBefore(s, senderEl.firstChild); }",
  "    if (!unread && sr) sr.remove();",
  "    if (isUnreadRow(sample) !== unread) {",
  "      [senderEl, subjEl].forEach(function(el) { el.classList.toggle('font-bold', unread); el.classList.toggle('text-neutral-900', unread); });",
  "    }",
  "    const cb = row.querySelector('input[type=checkbox]');",
  "    if (cb) { cb.checked = false; cb.setAttribute('aria-label', 'Select message from ' + sender); }",
  "    const dr = row.querySelector('[draggable]');",
  "    if (dr) dr.setAttribute('draggable', 'false');",
  "    attachRowSwipe(row, em.id);",
  "    return row;",
  "  }",
  "  var ICON_READ = '<svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z\"/><path d=\"m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10\"/></svg>';",
  "  var ICON_UNREAD = '<svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect width=\"20\" height=\"16\" x=\"2\" y=\"4\" rx=\"2\"/><path d=\"m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7\"/></svg>';",
  "  var ICON_ARCHIVE = '<svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect width=\"18\" height=\"16\" x=\"3\" y=\"5\" rx=\"3\"/><path d=\"M3 9h18\"/><path d=\"M12 12v6\"/><path d=\"m9 15 3 3 3-3\"/></svg>';",
  "  var SWIPE_AT = 100;",
  "  function surfaceColor(el) {",
  "    while (el && el !== document.documentElement) {",
  "      var c = getComputedStyle(el).backgroundColor;",
  "      if (c && c !== 'transparent' && c !== 'rgba(0, 0, 0, 0)') return c;",
  "      el = el.parentElement;",
  "    }",
  "    return document.documentElement.classList.contains('dark') ? '#292a2d' : '#ffffff';",
  "  }",
  "  function setRowUnread(row, unread) {",
  "    var a = Array.from(row.querySelectorAll('a')).filter(isRowLink)[0];",
  "    if (!a || !a.children[0]) return;",
  "    var senderEl = a.children[0].children[0], subjEl = a.children[1];",
  "    var sr = senderEl.querySelector('.sr-only');",
  "    if (unread && !sr) { var s = document.createElement('span'); s.className = 'sr-only'; s.textContent = 'Unread '; senderEl.insertBefore(s, senderEl.firstChild); }",
  "    if (!unread && sr) sr.remove();",
  "    [senderEl, subjEl].forEach(function(el) { if (el) { el.classList.toggle('font-bold', unread); el.classList.toggle('text-neutral-900', unread); } });",
  "  }",
  "  function makeSwipeBg(row) {",
  "    var host = row.parentElement;",
  "    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';",
  "    var bg = document.createElement('div');",
  "    bg.className = 'mf-swipe-bg';",
  "    bg.setAttribute('aria-hidden', 'true');",
  "    bg.style.left = row.offsetLeft + 'px';",
  "    bg.style.top = row.offsetTop + 'px';",
  "    bg.style.width = row.offsetWidth + 'px';",
  "    bg.style.height = row.offsetHeight + 'px';",
  "    bg.innerHTML = '<span class=\"mf-swipe-label\"><span class=\"mf-swipe-icon\"></span><span class=\"mf-swipe-text\"></span></span>';",
  "    host.insertBefore(bg, row);",
  "    row.style.position = 'relative';",
  "    row.style.zIndex = '1';",
  "    row.style.backgroundColor = surfaceColor(host);",
  "    return bg;",
  "  }",
  "  function swipeAction(row, dx) {",
  "    if (dx < 0) return 'archive';",
  "    return isUnreadRow(row) ? 'read' : 'unread';",
  "  }",
  "  function paintSwipeBg(bg, act) {",
  "    if (bg.getAttribute('data-act') === act) return;",
  "    bg.setAttribute('data-act', act);",
  "    bg.querySelector('.mf-swipe-icon').innerHTML = act === 'archive' ? ICON_ARCHIVE : act === 'read' ? ICON_READ : ICON_UNREAD;",
  "    bg.querySelector('.mf-swipe-text').textContent = act === 'archive' ? 'Archive' : act === 'read' ? 'Mark read' : 'Mark unread';",
  "  }",
  "  function collapse(row, bg) {",
  "    var h = row.offsetHeight;",
  "    [row, bg].forEach(function(el) { el.style.overflow = 'hidden'; el.style.height = h + 'px'; });",
  "    requestAnimationFrame(function() {",
  "      [row, bg].forEach(function(el) { el.style.transition = 'height 0.2s ease, opacity 0.2s ease'; el.style.height = '0px'; el.style.opacity = '0'; });",
  "      setTimeout(function() { row.remove(); bg.remove(); }, 220);",
  "    });",
  "  }",
  "  function attachRowSwipe(row, emailId) {",
  "    var sx = 0, sy = 0, dx = 0, tracking = false, horizontal = null, wasArmed = false, bg = null;",
  "    row.style.touchAction = 'pan-y';",
  "    row.addEventListener('touchstart', function(e) {",
  "      if (e.touches.length !== 1 || row.getAttribute('data-busy')) return;",
  "      sx = e.touches[0].clientX; sy = e.touches[0].clientY; dx = 0;",
  "      tracking = true; horizontal = null; wasArmed = false;",
  "      row.style.transition = 'none';",
  "    }, { passive: true });",
  "    row.addEventListener('touchmove', function(e) {",
  "      if (!tracking) return;",
  "      var mx = e.touches[0].clientX - sx, my = e.touches[0].clientY - sy;",
  "      if (horizontal === null && (Math.abs(mx) > 12 || Math.abs(my) > 12)) horizontal = Math.abs(mx) > Math.abs(my);",
  "      if (!horizontal) return;",
  "      rowSwiping = true;",
  "      dx = mx;",
  "      if (!bg) bg = makeSwipeBg(row);",
  "      paintSwipeBg(bg, swipeAction(row, dx));",
  "      var armed = Math.abs(dx) >= SWIPE_AT;",
  "      if (armed !== wasArmed) { wasArmed = armed; if (armed && navigator.vibrate) navigator.vibrate(8); }",
  "      row.style.transform = 'translateX(' + dx + 'px)';",
  "    }, { passive: true });",
  "    function reset(after) {",
  "      row.style.transition = 'transform 0.2s ease';",
  "      row.style.transform = 'translateX(0)';",
  "      var old = bg; bg = null;",
  "      setTimeout(function() { if (old) old.remove(); row.style.zIndex = ''; row.style.transition = ''; if (after) after(); }, 200);",
  "    }",
  "    row.addEventListener('touchcancel', function() { rowSwiping = false; if (tracking) { tracking = false; reset(); } });",
  "    row.addEventListener('touchend', async function() {",
  "      rowSwiping = false;",
  "      if (!tracking) return;",
  "      tracking = false;",
  "      if (!horizontal || !bg) return;",
  "      if (Math.abs(dx) < SWIPE_AT) { reset(); return; }",
  "      var act = swipeAction(row, dx);",
  "      row.setAttribute('data-busy', '1');",
  "      if (act === 'archive') {",
  "        row.style.transition = 'transform 0.2s ease';",
  "        row.style.transform = 'translateX(-100%)';",
  "      } else {",
  "        reset();",
  "      }",
  "      var ok = false;",
  "      try {",
  "        var res = await fetch('/pwa-action?id=' + encodeURIComponent(emailId) + '&action=' + act, { method: 'POST', credentials: 'same-origin' });",
  "        ok = res.ok;",
  "        if (ok) clearPush(emailId);",
  "      } catch (err) { ok = false; }",
  "      row.removeAttribute('data-busy');",
  "      if (ok && act === 'archive') {",
  "        collapse(row, bg);",
  "        if (loadedOffset !== null && loadedOffset > 0) loadedOffset -= 1;",
  "      } else if (ok) {",
  "        setRowUnread(row, act === 'unread');",
  "      } else {",
  "        if (act === 'archive') reset();",
  "        botPill.textContent = act === 'archive' ? 'Could not archive - try again' : 'Could not update - try again';",
  "        botPill.style.bottom = '24px';",
  "        setTimeout(function() { botPill.style.bottom = '-56px'; }, 2000);",
  "      }",
  "    });",
  "  }",
  "  async function fetchNextPage() {",
  "    if (isLoading) return 'Already loading...';",
  "    isLoading = true;",
  "    try {",
  "      const found = findListContainer();",
  "      if (!found.container) return 'List not found';",
  "      if (loadedOffset === null) loadedOffset = found.rows.length;",
  "      const res = await fetch('/load-more?offset=' + loadedOffset, { credentials: 'same-origin' });",
  "      if (res.status === 401) return 'Sign in again to load more';",
  "      if (!res.ok) return 'Could not load more';",
  "      const data = await res.json();",
  "      const emails = data.emails || [];",
  "      if (emails.length === 0) return 'No older messages';",
  "      loadedOffset += emails.length;",
  "      const existing = {};",
  "      getRowLinks().forEach(function(a) { existing[decodeURIComponent(a.getAttribute('href').split('/').pop())] = true; });",
  "      let added = 0;",
  "      emails.forEach(function(em) {",
  "        if (existing[em.id]) return;",
  "        found.container.appendChild(buildRow(found.rows, em));",
  "        added++;",
  "      });",
  "      return added ? 'Loaded ' + added + ' more' : 'No new messages';",
  "    } catch (err) { return 'Could not load more'; } finally { isLoading = false; }",
  "  }",
  "  window.addEventListener('touchstart', function(e) {",
  "    if (e.touches.length !== 1) return;",
  "    startX = e.touches[0].clientX; startY = e.touches[0].clientY;",
  "    if (isAtTop()) mode = 'down';",
  "    else if (isAtBottom()) mode = 'up';",
  "    else mode = null;",
  "  }, { passive: true });",
  "  window.addEventListener('touchmove', function(e) {",
  "    if (!mode) return;",
  "    const dy = e.touches[0].clientY - startY, dxPage = e.touches[0].clientX - startX;",
  "    if (rowSwiping || Math.abs(dxPage) > Math.abs(dy)) { topPill.style.top = '-56px'; botPill.style.bottom = '-56px'; if (rowSwiping || Math.abs(dxPage) > 20) mode = null; return; }",
  "    if (mode === 'down' && dy > 20 && isAtTop()) {",
  "      topPill.style.top = Math.min(dy - 56, 24) + 'px';",
  "      topPill.textContent = dy > threshold ? 'Release to refresh' : 'Pull down to refresh';",
  "    } else if (mode === 'up' && -dy > 20 && isAtBottom()) {",
  "      botPill.style.bottom = Math.min(-dy - 56, 24) + 'px';",
  "      botPill.textContent = -dy > threshold ? 'Release to load " + PAGE_SIZE + " more' : 'Pull up to load " + PAGE_SIZE + " more';",
  "    } else {",
  "      topPill.style.top = '-56px';",
  "      botPill.style.bottom = '-56px';",
  "    }",
  "  }, { passive: true });",
  "  window.addEventListener('touchend', async function(e) {",
  "    if (!mode) return;",
  "    const dy = e.changedTouches[0].clientY - startY;",
  "    const activeMode = mode; mode = null;",
  "    if (activeMode === 'down' && dy > threshold && isAtTop()) {",
  "      topPill.textContent = 'Refreshing...'; topPill.style.top = '24px';",
  "      window.location.reload();",
  "    } else if (activeMode === 'up' && -dy > threshold && isAtBottom()) {",
  "      botPill.textContent = 'Loading " + PAGE_SIZE + " more...'; botPill.style.bottom = '24px';",
  "      const resultMsg = await fetchNextPage();",
  "      botPill.textContent = resultMsg;",
  "      setTimeout(function() { botPill.style.bottom = '-56px'; }, 2000);",
  "    } else {",
  "      topPill.style.top = '-56px';",
  "      botPill.style.bottom = '-56px';",
  "    }",
  "  });",
  "  // Keep Mailflare's push notifications in step with the inbox: once an email is opened or swiped here,",
  "  // its notification (tagged with the email id) is removed from the phone, and so from the Pebble.",
  "  function clearPush(emailId) {",
  "    if (!emailId || !('serviceWorker' in navigator)) return;",
  "    navigator.serviceWorker.getRegistration().then(function(reg) {",
  "      if (!reg || !reg.getNotifications) return;",
  "      return reg.getNotifications({ tag: emailId }).then(function(list) { list.forEach(function(n) { n.close(); }); });",
  "    }).catch(function() {});",
  "  }",
  "  var lastPath = '';",
  "  function watchOpened() {",
  "    if (location.pathname === lastPath) return;",
  "    lastPath = location.pathname;",
  "    var m = /^\\/inbox\\/([A-Za-z0-9_-]{1,128})$/.exec(lastPath);",
  "    if (m) clearPush(m[1]);",
  "  }",
  "  setInterval(watchOpened, 1000);",
  "  document.addEventListener('visibilitychange', function() { if (!document.hidden) { lastPath = ''; watchOpened(); } });",
  "  function tagToasts() {",
  "    document.querySelectorAll('[data-undo-toast-id]').forEach(function(t) {",
  "      const p = t.querySelector('p');",
  "      const act = p && /^Archived\\b/.test(p.textContent.trim()) ? 'archive' : 'other';",
  "      if (t.getAttribute('data-mf-act') !== act) t.setAttribute('data-mf-act', act);",
  "    });",
  "  }",
  "  // Tasks & Notes in Mailflare's apps menu (Inbox, Calendar, Drive, Contacts), styled like its own items.",
  "  function addTasksNotesLink() {",
  "    document.querySelectorAll('a[href=\"/contacts\"]').forEach(function(a) {",
  "      var menu = a.parentElement;",
  "      if (!menu || !/\\babsolute\\b/.test(menu.className) || !/\\bz-90\\b/.test(menu.className)) return;",
  "      if (menu.querySelector('a[href=\"/tasks-notes\"]')) return;",
  "      var link = a.cloneNode(true);",
  "      link.setAttribute('href', '/tasks-notes');",
  "      var svg = link.querySelector('svg');",
  "      if (svg) {",
  "        svg.setAttribute('viewBox', '0 0 24 24');",
  "        svg.innerHTML = '<rect x=\"3.5\" y=\"3.5\" width=\"17\" height=\"17\" rx=\"3.5\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"m8 12.2 2.8 2.8L16 9\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>';",
  "      }",
  "      var walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);",
  "      var node, first = true;",
  "      while ((node = walker.nextNode())) { if (node.nodeValue.trim()) { node.nodeValue = first ? 'Tasks & Notes' : ''; first = false; } }",
  "      menu.appendChild(link);",
  "    });",
  "  }",
  "  new MutationObserver(function() { tagToasts(); addTasksNotesLink(); }).observe(document.body, { childList: true, subtree: true, characterData: true });",
  "  tagToasts();",
  "  addTasksNotesLink();",
  "})();",
  "</script>"
].join("\n");

// <tasks-notes-html> (generated by tools/build-tasks-notes.mjs from worker/tasks-notes.html; do not edit here)
const TASKS_NOTES_HTML = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<title>Tasks &amp; Notes · Mailflare</title>\n<link rel=\"manifest\" href=\"/manifest.webmanifest\">\n<link rel=\"icon\" href=\"/icon-192.png\">\n<meta name=\"theme-color\" content=\"#202124\">\n<script nonce=\"__NONCE__\">\n(function () {\n  try {\n    var saved = localStorage.getItem(\"mailflare-theme\");\n    var pref = saved === \"light\" || saved === \"dark\" ? saved : \"system\";\n    var dark = pref === \"dark\" || (pref === \"system\" && matchMedia(\"(prefers-color-scheme: dark)\").matches);\n    document.documentElement.classList.toggle(\"dark\", dark);\n    document.documentElement.classList.toggle(\"light\", !dark);\n  } catch (e) {}\n})();\n</script>\n<style nonce=\"__NONCE__\">\n__FONT__\n:root {\n  --bg: #f6f8fc; --fg: #202124; --card: #ffffff; --muted: #eef3fb; --border: #dadce0; --primary: #0b57d0;\n  --on-primary: #ffffff; --sub: #5f6368; --hover: #f2f6fc; --sel: #d3e3fd; --danger: #d93025; --check: #0b57d0;\n  --compose: #c2e7ff; --compose-fg: #001d35; --shadow: 0 8px 28px rgba(32,33,36,.18);\n  color-scheme: light;\n}\n.dark {\n  --bg: #202124; --fg: #e8eaed; --card: #292a2d; --muted: #303134; --border: #3c4043; --primary: #8ab4f8;\n  --on-primary: #202124; --sub: #9aa0a6; --hover: #35363a; --sel: #2c4a73; --danger: #f28b82; --check: #8ab4f8;\n  --compose: #2c4a73; --compose-fg: #e8eaed; --shadow: 0 8px 28px rgba(0,0,0,.5);\n  color-scheme: dark;\n}\n* { box-sizing: border-box; }\nhtml, body { margin: 0; height: 100%; }\nbody { background: var(--bg); color: var(--fg); font: 14px/1.45 Geist, \"Geist Fallback\", ui-sans-serif, system-ui, sans-serif; -webkit-font-smoothing: antialiased; overflow: hidden; }\nbutton, input, textarea, select { font: inherit; color: inherit; }\nbutton { cursor: pointer; background: none; border: 0; padding: 0; }\nsvg { flex: none; }\n.app { display: grid; grid-template-rows: 64px 1fr; height: 100dvh; }\nheader.top { display: flex; align-items: center; gap: 12px; padding: 0 12px 0 16px; min-width: 0; }\n.app { width: 100%; overflow: hidden; }\n.icon-btn { width: 40px; height: 40px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; color: var(--sub); }\n.icon-btn:hover { background: var(--hover); color: var(--fg); }\n.icon-btn:disabled { opacity: .35; cursor: default; background: none; }\n.brand { display: flex; align-items: center; gap: 10px; font-size: 18px; font-weight: 600; min-width: 210px; text-decoration: none; color: var(--fg); }\n.search { flex: 1; min-width: 0; max-width: 720px; height: 46px; border-radius: 999px; background: var(--muted); display: flex; align-items: center; gap: 10px; padding: 0 16px; color: var(--sub); }\n.search input { flex: 1; border: 0; outline: 0; background: transparent; font-size: 15px; color: var(--fg); }\n.search input::placeholder { color: var(--sub); }\n.spacer { flex: 1; }\n.apps { position: relative; }\n.menu { position: absolute; right: 0; top: 48px; z-index: 50; min-width: 224px; background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 8px; box-shadow: var(--shadow); }\n.menu a, .menu button { display: flex; align-items: center; gap: 12px; width: 100%; padding: 9px 12px; border-radius: 12px; text-decoration: none; color: var(--fg); font-weight: 500; text-align: left; }\n.menu a:hover, .menu button:hover, .menu .on { background: var(--hover); }\n.menu svg { color: var(--sub); }\n.main { display: grid; grid-template-columns: 256px 380px 1fr; min-height: 0; padding: 0 16px 16px 0; }\naside.side { display: flex; flex-direction: column; min-height: 0; overflow: auto; padding: 4px 12px 12px; }\n.compose { display: inline-flex; align-items: center; gap: 10px; height: 48px; padding: 0 20px; border-radius: 16px; background: var(--compose); color: var(--compose-fg); font-weight: 600; margin: 0 0 12px; align-self: flex-start; box-shadow: 0 1px 3px rgba(0,0,0,.2); }\n.compose:hover { filter: brightness(1.06); }\n.nav-h { display: flex; align-items: center; justify-content: space-between; margin: 14px 4px 4px 12px; font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--sub); }\n.nav-h .icon-btn { width: 28px; height: 28px; }\n.nav { display: flex; align-items: center; gap: 14px; height: 36px; padding: 0 12px 0 14px; border-radius: 999px; color: var(--fg); font-weight: 500; width: 100%; text-align: left; }\n.nav:hover { background: var(--hover); }\n.nav.on { background: var(--sel); font-weight: 700; }\n.nav .count { margin-left: auto; font-size: 13px; font-weight: 600; }\n.nav .label { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }\n.nav svg { color: var(--sub); }\n.nav.on svg { color: var(--fg); }\n.nav .mini { width: 26px; height: 26px; border-radius: 50%; display: none; align-items: center; justify-content: center; color: var(--sub); }\n.editing .nav .mini { display: inline-flex; }\n.editing .nav .mini:hover { background: var(--hover); color: var(--fg); }\n.newlist { display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 4px 4px 12px; align-items: center; }\n.newlist input { flex: 1 1 100%; }\n.newlist input { flex: 1 1 100%; min-width: 0; height: 32px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); padding: 0 10px; outline: 0; }\n.newlist input:focus { border-color: var(--primary); }\n.seg { display: inline-flex; border: 1px solid var(--border); border-radius: 999px; overflow: hidden; }\n.seg button { padding: 4px 10px; font-size: 12px; font-weight: 600; color: var(--sub); }\n.seg button.on { background: var(--sel); color: var(--fg); }\n.status { margin-top: auto; padding: 12px 12px 0; font-size: 12px; color: var(--sub); display: flex; align-items: center; gap: 6px; }\n.status.err { color: var(--danger); }\n.pane { background: var(--card); min-height: 0; display: flex; flex-direction: column; }\n.pane.list { border-radius: 16px 0 0 16px; border-right: 1px solid var(--border); }\n.pane.detail { border-radius: 0 16px 16px 0; }\n.pane-h { display: flex; align-items: center; gap: 8px; height: 52px; padding: 0 8px 0 18px; border-bottom: 1px solid var(--border); flex: none; }\n.pane-h h1 { font-size: 16px; font-weight: 600; margin: 0; flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }\n.pane-h .sub { font-size: 12px; color: var(--sub); }\n.back { display: none; }\n.scroll { overflow: auto; flex: 1; min-height: 0; }\n.row { position: relative; display: block; width: 100%; text-align: left; padding: 12px 18px; border-bottom: 1px solid var(--border); background: var(--card); cursor: pointer; overflow: hidden; touch-action: pan-y; }\n.row:hover { background: var(--hover); }\n.row.on { background: var(--sel); }\n.row .line1 { display: flex; gap: 10px; align-items: baseline; }\n.row .t { flex: 1; font-weight: 600; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }\n.row .d { font-size: 12px; color: var(--sub); white-space: nowrap; }\n.row .p { font-size: 13px; color: var(--sub); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; margin-top: 2px; }\n.row .tag { font-size: 11px; color: var(--sub); border: 1px solid var(--border); border-radius: 999px; padding: 0 6px; margin-left: 6px; font-weight: 500; }\n.row .del { position: absolute; top: 0; bottom: 0; right: 0; width: 84px; background: var(--danger); color: #fff; font-weight: 600; transform: translateX(100%); transition: transform .15s; }\n.row.swiped .del { transform: translateX(0); }\n.row .hdel { position: absolute; right: 8px; bottom: 4px; width: 32px; height: 32px; display: none; }\n.row:hover .hdel { display: inline-flex; }\n@media (hover: none) { .row:hover .hdel { display: none; } }\n.empty { display: flex; flex: 1; align-items: center; justify-content: center; color: var(--sub); padding: 24px; text-align: center; }\n.note-meta { text-align: center; font-size: 12px; color: var(--sub); padding: 14px 0 0; }\n.note-text { flex: 1; width: 100%; border: 0; outline: 0; resize: none; background: transparent; padding: 14px 28px 28px; font-size: 16px; line-height: 1.6; color: var(--fg); }\n.toolbar { display: flex; align-items: center; justify-content: space-between; padding: 6px 12px; border-top: 1px solid var(--border); flex: none; }\n.rem { display: flex; align-items: flex-start; gap: 12px; padding: 10px 14px 10px 16px; border-bottom: 1px solid var(--border); }\n.rem:hover { background: var(--hover); }\n.rem.on { background: var(--sel); }\n.chk { width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--sub); margin-top: 1px; display: inline-flex; align-items: center; justify-content: center; flex: none; }\n.chk.done { border-color: var(--check); background: var(--check); color: var(--on-primary); }\n.rem .body { flex: 1; min-width: 0; }\n.rem input.title { width: 100%; border: 0; outline: 0; background: transparent; padding: 0; font-size: 15px; }\n.rem.done input.title { color: var(--sub); text-decoration: line-through; }\n.rem .meta { font-size: 12px; color: var(--sub); margin-top: 2px; }\n.rem .meta.late { color: var(--danger); }\n.prio { color: var(--primary); font-weight: 700; margin-right: 4px; }\n.rem .info { width: 30px; height: 30px; }\n.rem.new .chk { border-style: dashed; opacity: .6; }\n.group-h { padding: 12px 16px 6px; font-size: 12px; font-weight: 700; color: var(--sub); text-transform: uppercase; letter-spacing: .04em; border-bottom: 1px solid var(--border); }\n.form { padding: 18px 22px; display: flex; flex-direction: column; gap: 16px; overflow: auto; }\n.field label, .field .lbl { display: block; font-size: 12px; font-weight: 600; color: var(--sub); margin-bottom: 6px; }\n.field input[type=text], .field input[type=datetime-local], .field select, .field textarea { width: 100%; border: 1px solid var(--border); background: var(--bg); border-radius: 10px; padding: 9px 12px; outline: 0; }\n.field input:focus, .field select:focus, .field textarea:focus { border-color: var(--primary); }\n.field textarea { min-height: 110px; resize: vertical; }\n.switch { display: flex; align-items: center; justify-content: space-between; }\n.toggle { width: 42px; height: 24px; border-radius: 999px; background: var(--border); position: relative; transition: background .15s; }\n.toggle::after { content: \"\"; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform .15s; }\n.toggle.on { background: var(--primary); }\n.toggle.on::after { transform: translateX(18px); }\n.danger-btn { color: var(--danger); font-weight: 600; padding: 10px; border-radius: 10px; border: 1px solid var(--border); }\n.danger-btn:hover { background: var(--hover); }\n.cal { padding: 12px 16px; border-bottom: 1px solid var(--border); }\n.cal-h { display: flex; align-items: center; justify-content: space-between; font-weight: 600; margin-bottom: 8px; }\n.cal-g { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; text-align: center; }\n.cal-g .wd { font-size: 11px; color: var(--sub); padding: 4px 0; }\n.cal-g button { height: 36px; border-radius: 50%; position: relative; font-size: 13px; }\n.cal-g button:hover { background: var(--hover); }\n.cal-g button.other { color: var(--sub); opacity: .5; }\n.cal-g button.today { color: var(--primary); font-weight: 700; }\n.cal-g button.sel { background: var(--primary); color: var(--on-primary); }\n.cal-g button.dot::after { content: \"\"; position: absolute; bottom: 4px; left: 50%; width: 4px; height: 4px; margin-left: -2px; border-radius: 50%; background: currentColor; }\n.overlay { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; z-index: 100; padding: 20px; }\n.dialog { background: var(--card); border-radius: 20px; padding: 22px; width: 100%; max-width: 360px; box-shadow: var(--shadow); }\n.dialog h2 { margin: 0 0 8px; font-size: 18px; }\n.dialog p { margin: 0 0 18px; color: var(--sub); }\n.dialog .acts { display: flex; justify-content: flex-end; gap: 8px; }\n.btn { display: inline-flex; align-items: center; justify-content: center; height: 38px; padding: 0 18px; border-radius: 999px; font-weight: 600; }\n.btn.plain { color: var(--primary); }\n.btn.plain:hover { background: var(--hover); }\n.btn.red { background: var(--danger); color: #fff; }\n.toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); background: #2563eb; color: #fff; padding: 10px 18px; border-radius: 999px; font: 600 13px system-ui, sans-serif; box-shadow: 0 4px 12px rgba(0,0,0,.3); z-index: 120; }\n.signin { margin: auto; text-align: center; padding: 40px; }\n.signin a { color: var(--primary); font-weight: 600; }\n.only-mobile { display: none !important; }\n.print { display: none; }\n@media (max-width: 1100px) { .main { grid-template-columns: 220px 320px 1fr; } .brand { min-width: 0; } }\n@media (max-width: 760px) {\n  .app { grid-template-rows: 56px 1fr; }\n  header.top { gap: 6px; padding: 0 6px 0 10px; }\n  .brand span { display: none; }\n  .brand { min-width: 0; }\n  .search { height: 40px; }\n  .main { grid-template-columns: minmax(0, 1fr); padding: 0; }\n  .spacer { display: none; }\n  .search input { min-width: 0; }\n  .main > * { display: none !important; }\n  .main.v-side > aside.side, .main.v-list > .pane.list, .main.v-detail > .pane.detail { display: flex !important; }\n  .pane.list, .pane.detail { border-radius: 0; border-right: 0; }\n  .back { display: inline-flex; }\n  .only-mobile { display: inline-flex !important; }\n  .row .hdel { display: none !important; }\n  .note-text { padding: 12px 18px 24px; }\n}\n@media print {\n  body { overflow: visible; background: #fff; color: #000; }\n  .app, .overlay, .toast { display: none !important; }\n  .print { display: block; white-space: pre-wrap; font: 14px/1.6 Georgia, serif; padding: 24px; }\n}\n</style>\n</head>\n<body>\n<div class=\"app\" id=\"app\"></div>\n<div class=\"print\" id=\"print\"></div>\n<script nonce=\"__NONCE__\" id=\"boot\" type=\"application/json\">__BOOT__</script>\n<script nonce=\"__NONCE__\">\n(function () {\n  \"use strict\";\n\n  // -------------------------------------------------------------------------------------------\n  // Boot data (from the Worker) and small helpers\n  // -------------------------------------------------------------------------------------------\n  var BOOT = JSON.parse(document.getElementById(\"boot\").textContent || \"{}\");\n  var ME = String(BOOT.user || \"\").toLowerCase();\n  var FAMILY = (BOOT.family || []).map(function (e) { return String(e).toLowerCase(); });\n  var MY_FOLDER = \"Tasks & Notes\";\n  var FAM_FOLDER = \"Tasks & Notes (Family)\";\n  var FILES = { notes: \"Notes.json\", reminders: \"Reminders.json\" };\n  var SAVE_AFTER_MS = 1000;     // autosave once typing has stopped for this long\n  var POLL_MS = 30000;          // pick up changes from other devices and family members\n  var TOMBSTONE_DAYS = 30;\n  var REPEATS = [[\"never\", \"Never\"], [\"daily\", \"Every Day\"], [\"weekly\", \"Every Week\"], [\"biweekly\", \"Every 2 Weeks\"], [\"monthly\", \"Every Month\"], [\"yearly\", \"Every Year\"]];\n\n  function $(sel, root) { return (root || document).querySelector(sel); }\n  function uid() { var a = new Uint8Array(12); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return (\"0\" + b.toString(16)).slice(-2); }).join(\"\"); }\n  function now() { return Date.now(); }\n  function h(tag, attrs) {\n    var el = document.createElement(tag);\n    if (attrs) for (var k in attrs) {\n      var v = attrs[k];\n      if (v == null || v === false) continue;\n      if (k === \"class\") el.className = v;\n      else if (k === \"text\") el.textContent = v;\n      else if (k === \"html\") el.innerHTML = v; // only ever used with the fixed icon strings below\n      else if (k.slice(0, 2) === \"on\") el.addEventListener(k.slice(2), v);\n      else if (k === \"value\") el.value = v;\n      else el.setAttribute(k, v === true ? \"\" : v);\n    }\n    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);\n    return el;\n  }\n  function add(el, c) {\n    if (c == null || c === false) return;\n    if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }\n    el.appendChild(typeof c === \"string\" ? document.createTextNode(c) : c);\n  }\n  function icon(name, size) {\n    var s = size || 20;\n    var p = ICONS[name] || \"\";\n    var span = document.createElement(\"span\");\n    span.style.display = \"inline-flex\";\n    span.innerHTML = '<svg width=\"' + s + '\" height=\"' + s + '\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\">' + p + \"</svg>\";\n    return span;\n  }\n  var ICONS = {\n    menu: '<path d=\"M4 6h16M4 12h16M4 18h16\"/>',\n    search: '<circle cx=\"11\" cy=\"11\" r=\"7\"/><path d=\"m20 20-3.5-3.5\"/>',\n    grid: '<circle cx=\"6\" cy=\"6\" r=\"1.4\"/><circle cx=\"12\" cy=\"6\" r=\"1.4\"/><circle cx=\"18\" cy=\"6\" r=\"1.4\"/><circle cx=\"6\" cy=\"12\" r=\"1.4\"/><circle cx=\"12\" cy=\"12\" r=\"1.4\"/><circle cx=\"18\" cy=\"12\" r=\"1.4\"/><circle cx=\"6\" cy=\"18\" r=\"1.4\"/><circle cx=\"12\" cy=\"18\" r=\"1.4\"/><circle cx=\"18\" cy=\"18\" r=\"1.4\"/>',\n    inbox: '<path d=\"M3 13h5l2 3h4l2-3h5\"/><path d=\"M5 5h14l2 8v6H3v-6z\"/>',\n    calendar: '<rect x=\"3.5\" y=\"5\" width=\"17\" height=\"15.5\" rx=\"2.5\"/><path d=\"M8 3v4M16 3v4M3.5 10h17\"/>',\n    drive: '<path d=\"M4 15h16\"/><rect x=\"3\" y=\"11\" width=\"18\" height=\"9\" rx=\"2.5\"/><path d=\"M6 11 8.5 4.5h7L18 11\"/><circle cx=\"7\" cy=\"17.5\" r=\".8\"/>',\n    contacts: '<circle cx=\"12\" cy=\"8.5\" r=\"3.5\"/><path d=\"M5 20a7 7 0 0 1 14 0\"/>',\n    tasks: '<rect x=\"3.5\" y=\"3.5\" width=\"17\" height=\"17\" rx=\"3\"/><path d=\"m8 12 3 3 5-6\"/>',\n    note: '<path d=\"M6 3.5h9l4 4v13H6z\"/><path d=\"M15 3.5v4h4M9 12h7M9 15.5h7M9 8.5h3\"/>',\n    notes: '<path d=\"M5 4h14v16H5z\"/><path d=\"M8.5 8h7M8.5 12h7M8.5 16h4\"/>',\n    family: '<circle cx=\"9\" cy=\"8.5\" r=\"3\"/><circle cx=\"17\" cy=\"9.5\" r=\"2.3\"/><path d=\"M3.5 19a5.5 5.5 0 0 1 11 0M14.5 15.2A4.4 4.4 0 0 1 21 19\"/>',\n    list: '<path d=\"M9 6h11M9 12h11M9 18h11\"/><circle cx=\"4.5\" cy=\"6\" r=\"1\"/><circle cx=\"4.5\" cy=\"12\" r=\"1\"/><circle cx=\"4.5\" cy=\"18\" r=\"1\"/>',\n    done: '<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"m8.5 12 2.5 2.5 4.5-5\"/>',\n    sched: '<rect x=\"3.5\" y=\"5\" width=\"17\" height=\"15.5\" rx=\"2.5\"/><path d=\"M8 3v4M16 3v4M3.5 10h17M8 14h3\"/>',\n    plus: '<path d=\"M12 5v14M5 12h14\"/>',\n    pencil: '<path d=\"m4 20 4-1 11-11-3-3L5 16z\"/>',\n    trash: '<path d=\"M4.5 7h15M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3\"/>',\n    share: '<path d=\"M12 15V4M8 8l4-4 4 4\"/><path d=\"M5 12v7h14v-7\"/>',\n    left: '<path d=\"m15 5-7 7 7 7\"/>',\n    right: '<path d=\"m9 5 7 7-7 7\"/>',\n    up: '<path d=\"m6 15 6-6 6 6\"/>',\n    down: '<path d=\"m6 9 6 6 6-6\"/>',\n    info: '<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"M12 11v5M12 8h.01\"/>',\n    x: '<path d=\"M6 6l12 12M18 6 6 18\"/>',\n    check: '<path d=\"m6 12.5 4 4 8-9\"/>',\n    mail: '<rect x=\"3.5\" y=\"5.5\" width=\"17\" height=\"13\" rx=\"2\"/><path d=\"m4 7 8 6 8-6\"/>',\n    print: '<path d=\"M7 9V4h10v5\"/><rect x=\"4\" y=\"9\" width=\"16\" height=\"7\" rx=\"2\"/><path d=\"M7 14h10v6H7z\"/>',\n    copy: '<rect x=\"8\" y=\"8\" width=\"12\" height=\"12\" rx=\"2\"/><path d=\"M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3\"/>',\n    logo: '<path d=\"M3 7.5 12 13l9-5.5\" stroke=\"#fff\"/><rect x=\"2.5\" y=\"5\" width=\"19\" height=\"14\" rx=\"3\" fill=\"#4285f4\" stroke=\"none\"/><path d=\"m3.5 7 8.5 6 8.5-6\" stroke=\"#fff\" stroke-width=\"1.8\"/>'\n  };\n\n  // -------------------------------------------------------------------------------------------\n  // Mailflare Drive storage. Everything lives in Mailflare's own Drive, through Mailflare's API and\n  // the signed-in Mailflare session. A doc is a JSON file; saving uploads a new copy and removes the\n  // old ones, merging item by item (newest edit wins) so devices and family members never overwrite\n  // each other's changes.\n  // -------------------------------------------------------------------------------------------\n  function api(path, opts) {\n    opts = opts || {};\n    var init = { method: opts.method || \"GET\", credentials: \"same-origin\", headers: {} };\n    if (opts.json !== undefined) { init.body = JSON.stringify(opts.json); init.headers[\"Content-Type\"] = \"application/json\"; }\n    if (opts.body !== undefined) { init.body = opts.body; init.headers[\"Content-Type\"] = \"application/octet-stream\"; }\n    return fetch(path, init).then(function (res) {\n      if (res.status === 401) { var e = new Error(\"signed-out\"); e.status = 401; throw e; }\n      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) { var e = new Error(b.error || (\"HTTP \" + res.status)); e.status = res.status; throw e; });\n      return opts.raw ? res.text() : res.json();\n    });\n  }\n  function driveList(query) { return api(\"/api/drive/items\" + (query || \"\")).then(function (r) { return r.items || []; }); }\n  function driveCreateFolder(name, parentId) { return api(\"/api/drive/items\", { method: \"POST\", json: { name: name, parentId: parentId || null } }).then(function (r) { return r.item; }); }\n  function driveRead(id) { return api(\"/api/drive/items/\" + encodeURIComponent(id) + \"/content\", { raw: true }); }\n  function driveUpload(name, text, parentId) {\n    var bytes = new TextEncoder().encode(text);\n    return api(\"/api/drive/upload\", { method: \"POST\", json: { name: name, size: bytes.length, contentType: \"application/json\", parentId: parentId } }).then(function (start) {\n      if (start.complete) return start.item;\n      return api(\"/api/drive/upload/\" + encodeURIComponent(start.id) + \"?part=1\", { method: \"PUT\", body: bytes }).then(function () {\n        return api(\"/api/drive/upload/\" + encodeURIComponent(start.id), { method: \"POST\" });\n      }).then(function (r) { return r.item; });\n    });\n  }\n  function driveRemove(id) {\n    return api(\"/api/drive/items/\" + encodeURIComponent(id), { method: \"PATCH\", json: { trashed: true } })\n      .then(function () { return api(\"/api/drive/items/\" + encodeURIComponent(id), { method: \"DELETE\" }).catch(function () {}); })\n      .catch(function () {});\n  }\n  function driveShare(id, email) { return api(\"/api/drive/items/\" + encodeURIComponent(id) + \"/shares\", { method: \"POST\", json: { email: email, role: \"edit\" } }).catch(function () {}); }\n  function driveShares(id) { return api(\"/api/drive/items/\" + encodeURIComponent(id) + \"/shares\").then(function (r) { return r.shares || []; }).catch(function () { return []; }); }\n\n  function pickFolder(list, name) {\n    var c = list.filter(function (i) { return i.kind === \"folder\" && i.name === name && !i.trashedAt; });\n    c.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }); // every device and person picks the same one\n    return c[0] || null;\n  }\n\n  function setupSpaces() {\n    return driveList(\"\").then(function (root) {\n      var mine = pickFolder(root, MY_FOLDER);\n      var ready = mine ? Promise.resolve(mine) : driveCreateFolder(MY_FOLDER);\n      return ready.then(function (my) {\n        S.spaces.my = { folder: my.id, label: \"My\" };\n        if (FAMILY.indexOf(ME) < 0) return;\n        return driveList(\"?view=shared\").then(function (shared) {\n          var fam = pickFolder(shared.concat(root), FAM_FOLDER);\n          var get = fam ? Promise.resolve(fam) : driveCreateFolder(FAM_FOLDER);\n          return get.then(function (f) {\n            S.spaces.fam = { folder: f.id, label: \"Family\" };\n            if (f.ownerId && f.role === \"owner\") {\n              // The owner keeps the family folder shared with everyone in the family.\n              return driveShares(f.id).then(function (shares) {\n                var have = shares.map(function (s) { return String(s.email || \"\").toLowerCase(); });\n                return Promise.all(FAMILY.filter(function (e) { return e !== ME && have.indexOf(e) < 0; }).map(function (e) { return driveShare(f.id, e); }));\n              });\n            } else if (!fam) {\n              return Promise.all(FAMILY.filter(function (e) { return e !== ME; }).map(function (e) { return driveShare(f.id, e); }));\n            }\n          });\n        });\n      });\n    });\n  }\n\n  function emptyDoc(kind) { return kind === \"notes\" ? { v: 1, notes: [] } : { v: 1, lists: [], items: [] }; }\n  function mergeInto(local, remote) {\n    [\"notes\", \"lists\", \"items\"].forEach(function (coll) {\n      if (!remote || !Array.isArray(remote[coll])) return;\n      if (!Array.isArray(local[coll])) local[coll] = [];\n      var byId = {};\n      local[coll].forEach(function (x) { byId[x.id] = x; });\n      remote[coll].forEach(function (r) {\n        if (!r || !r.id) return;\n        var l = byId[r.id];\n        if (!l) { local[coll].push(r); byId[r.id] = r; }\n        else if ((r.updated || 0) > (l.updated || 0)) { for (var k in l) if (!(k in r)) delete l[k]; for (var k2 in r) l[k2] = r[k2]; }\n      });\n      var cutoff = now() - TOMBSTONE_DAYS * 864e5;\n      local[coll] = local[coll].filter(function (x) { return !(x.deleted && (x.updated || 0) < cutoff); });\n    });\n    return local;\n  }\n  function readRemote(space, kind) {\n    var sp = S.spaces[space];\n    return driveList(\"?parent=\" + encodeURIComponent(sp.folder)).then(function (items) {\n      var files = items.filter(function (i) { return i.kind === \"file\" && i.name === FILES[kind]; });\n      return Promise.all(files.map(function (f) {\n        return driveRead(f.id).then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } }).catch(function () { return null; });\n      })).then(function (docs) {\n        var merged = emptyDoc(kind);\n        docs.forEach(function (d) { if (d) mergeInto(merged, d); });\n        return { doc: merged, ids: files.map(function (f) { return f.id; }) };\n      });\n    });\n  }\n\n  // -------------------------------------------------------------------------------------------\n  // Autosave: every change marks its doc dirty; once typing stops for SAVE_AFTER_MS the doc is\n  // merged with the latest copy in Drive and uploaded.\n  // -------------------------------------------------------------------------------------------\n  var timers = {}, edits = {}, saving = {}, pending = {};\n  function key(space, kind) { return space + \":\" + kind; }\n  function docOf(space, kind) { var k = key(space, kind); if (!S.docs[k]) S.docs[k] = emptyDoc(kind); return S.docs[k]; }\n  function touch(space, kind) {\n    var k = key(space, kind);\n    edits[k] = (edits[k] || 0) + 1;\n    setStatus(\"Editing…\");\n    clearTimeout(timers[k]);\n    timers[k] = setTimeout(function () { save(k); }, SAVE_AFTER_MS);\n    scheduleAlerts();\n  }\n  function anyDirty() { for (var k in edits) if (edits[k]) return true; return false; }\n  function flushAll() { for (var k in edits) if (edits[k]) { clearTimeout(timers[k]); save(k); } }\n  function save(k) {\n    if (saving[k]) { pending[k] = true; return Promise.resolve(); }\n    var parts = k.split(\":\"), space = parts[0], kind = parts[1];\n    if (!S.spaces[space]) return Promise.resolve();\n    var startEdits = edits[k] || 0;\n    saving[k] = true;\n    setStatus(\"Saving…\");\n    return readRemote(space, kind).then(function (remote) {\n      var local = docOf(space, kind);\n      mergeInto(local, remote.doc);\n      return driveUpload(FILES[kind], JSON.stringify(local), S.spaces[space].folder).then(function (item) {\n        S.fileIds[k] = [item.id];\n        return Promise.all(remote.ids.filter(function (id) { return id !== item.id; }).map(driveRemove));\n      });\n    }).then(function () {\n      saving[k] = false;\n      edits[k] = Math.max(0, (edits[k] || 0) - startEdits);\n      if (edits[k] || pending[k]) { pending[k] = false; clearTimeout(timers[k]); timers[k] = setTimeout(function () { save(k); }, 200); }\n      else if (!anyDirty()) setStatus(\"Saved to Mailflare Drive\");\n      renderLight();\n    }).catch(function (err) {\n      saving[k] = false;\n      if (err && err.status === 401) return signedOut();\n      setStatus(\"Couldn't save. Retrying…\", true);\n      clearTimeout(timers[k]);\n      timers[k] = setTimeout(function () { save(k); }, 5000);\n    });\n  }\n  function refresh() {\n    if (document.hidden || !S.ready) return Promise.resolve();\n    var jobs = [];\n    Object.keys(S.spaces).forEach(function (space) {\n      [\"notes\", \"reminders\"].forEach(function (kind) {\n        var k = key(space, kind);\n        if (edits[k] || saving[k]) return;\n        jobs.push(readRemote(space, kind).then(function (r) { mergeInto(docOf(space, kind), r.doc); S.fileIds[k] = r.ids; }));\n      });\n    });\n    return Promise.all(jobs).then(function () { renderLight(); scheduleAlerts(); }).catch(function (err) { if (err && err.status === 401) signedOut(); });\n  }\n\n  // -------------------------------------------------------------------------------------------\n  // State\n  // -------------------------------------------------------------------------------------------\n  var S = {\n    ready: false, spaces: {}, docs: {}, fileIds: {},\n    section: \"notes\", scope: \"all\", listId: null, day: null, month: null,\n    noteId: null, remId: null, q: \"\", editLists: false, view: \"list\", newListSpace: \"my\", sessionDone: {}\n  };\n  function spacesOrder() { return S.spaces.fam ? [\"my\", \"fam\"] : [\"my\"]; }\n  function allNotes() {\n    var out = [];\n    spacesOrder().forEach(function (sp) { (docOf(sp, \"notes\").notes || []).forEach(function (n) { if (!n.deleted) out.push({ n: n, sp: sp }); }); });\n    return out;\n  }\n  function allLists() {\n    var out = [];\n    spacesOrder().forEach(function (sp) { (docOf(sp, \"reminders\").lists || []).forEach(function (l) { if (!l.deleted) out.push({ l: l, sp: sp }); }); });\n    out.sort(function (a, b) { return (a.sp === b.sp ? 0 : a.sp === \"my\" ? -1 : 1) || (a.l.pos || 0) - (b.l.pos || 0); });\n    return out;\n  }\n  function allItems() {\n    var out = [];\n    spacesOrder().forEach(function (sp) { (docOf(sp, \"reminders\").items || []).forEach(function (i) { if (!i.deleted) out.push({ i: i, sp: sp }); }); });\n    return out;\n  }\n  function findNote(id) { var r = null; allNotes().forEach(function (x) { if (x.n.id === id) r = x; }); return r; }\n  function findList(id) { var r = null; allLists().forEach(function (x) { if (x.l.id === id) r = x; }); return r; }\n  function findItem(id) { var r = null; allItems().forEach(function (x) { if (x.i.id === id) r = x; }); return r; }\n\n  // -------------------------------------------------------------------------------------------\n  // Dates (iOS 6 style)\n  // -------------------------------------------------------------------------------------------\n  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }\n  function timeStr(d) { return d.toLocaleTimeString([], { hour: \"numeric\", minute: \"2-digit\" }); }\n  function listDate(ts) {\n    var d = new Date(ts), t = new Date(), y = new Date(t.getTime() - 864e5);\n    if (sameDay(d, t)) return timeStr(d);\n    if (sameDay(d, y)) return \"Yesterday\";\n    if (t - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: \"long\" });\n    return d.toLocaleDateString([], { month: \"numeric\", day: \"numeric\", year: \"2-digit\" });\n  }\n  function longDate(ts) {\n    var d = new Date(ts), t = new Date();\n    if (sameDay(d, t)) return \"Today \" + timeStr(d);\n    return d.toLocaleDateString([], { month: \"short\", day: \"numeric\", year: \"numeric\" }) + \" \" + timeStr(d);\n  }\n  function dueStr(ts) {\n    var d = new Date(ts), t = new Date(), tm = new Date(t.getTime() + 864e5);\n    if (sameDay(d, t)) return \"Today, \" + timeStr(d);\n    if (sameDay(d, tm)) return \"Tomorrow, \" + timeStr(d);\n    return d.toLocaleDateString([], { weekday: \"short\", month: \"short\", day: \"numeric\" }) + \", \" + timeStr(d);\n  }\n  function toLocalInput(ts) { var d = new Date(ts); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }\n  function nextDue(ts, rep) {\n    var d = new Date(ts);\n    if (rep === \"daily\") d.setDate(d.getDate() + 1);\n    else if (rep === \"weekly\") d.setDate(d.getDate() + 7);\n    else if (rep === \"biweekly\") d.setDate(d.getDate() + 14);\n    else if (rep === \"monthly\") d.setMonth(d.getMonth() + 1);\n    else if (rep === \"yearly\") d.setFullYear(d.getFullYear() + 1);\n    return d.getTime();\n  }\n\n  // -------------------------------------------------------------------------------------------\n  // Notes\n  // -------------------------------------------------------------------------------------------\n  function noteTitle(n) { var line = (n.text || \"\").split(\"\\n\").map(function (s) { return s.trim(); }).filter(Boolean)[0]; return line ? line.slice(0, 80) : \"New Note\"; }\n  function notePreview(n) { var lines = (n.text || \"\").split(\"\\n\").map(function (s) { return s.trim(); }).filter(Boolean); return lines[1] || \"\"; }\n  function visibleNotes() {\n    var q = S.q.trim().toLowerCase();\n    return allNotes().filter(function (x) {\n      if (S.scope !== \"all\" && x.sp !== S.scope) return false;\n      if (q && (x.n.text || \"\").toLowerCase().indexOf(q) < 0) return false;\n      return true;\n    }).sort(function (a, b) { return (b.n.updated || 0) - (a.n.updated || 0); });\n  }\n  function newNote() {\n    leaveNote();\n    var sp = S.scope === \"fam\" && S.spaces.fam ? \"fam\" : \"my\";\n    var n = { id: uid(), text: \"\", created: now(), updated: now() };\n    docOf(sp, \"notes\").notes.push(n);\n    S.section = \"notes\"; S.noteId = n.id; S.remId = null; S.view = \"detail\";\n    render();\n    var ta = $(\".note-text\"); if (ta) ta.focus();\n  }\n  function leaveNote() {\n    // iOS discards a note that was left empty.\n    if (!S.noteId) return;\n    var x = findNote(S.noteId);\n    if (x && !(x.n.text || \"\").trim()) {\n      var arr = docOf(x.sp, \"notes\").notes;\n      var idx = arr.indexOf(x.n);\n      if (idx >= 0) { x.n.deleted = true; x.n.text = \"\"; x.n.updated = now(); touch(x.sp, \"notes\"); }\n    }\n  }\n  function openNote(id) { if (S.noteId !== id) leaveNote(); S.section = \"notes\"; S.noteId = id; S.remId = null; S.view = \"detail\"; render(); }\n  function deleteNote(id, ask) {\n    var x = findNote(id); if (!x) return;\n    var go = function () {\n      var list = visibleNotes(), i = list.map(function (y) { return y.n.id; }).indexOf(id);\n      x.n.deleted = true; x.n.text = \"\"; x.n.updated = now(); touch(x.sp, \"notes\");\n      if (S.noteId === id) { var nxt = list[i + 1] || list[i - 1]; S.noteId = nxt ? nxt.n.id : null; if (!S.noteId) S.view = \"list\"; }\n      render();\n    };\n    if (ask) confirmBox(\"Delete Note\", \"This note will be removed from all your devices.\", \"Delete\", go); else go();\n  }\n\n  // -------------------------------------------------------------------------------------------\n  // Reminders\n  // -------------------------------------------------------------------------------------------\n  function ensureDefaults() {\n    var my = docOf(\"my\", \"reminders\");\n    if (!my.lists.some(function (l) { return !l.deleted; }) && !(S.fileIds[key(\"my\", \"reminders\")] || []).length) {\n      my.lists.push({ id: uid(), name: \"Reminders\", pos: 0, created: now(), updated: now() });\n      touch(\"my\", \"reminders\");\n    }\n    if (S.spaces.fam) {\n      var fam = docOf(\"fam\", \"reminders\");\n      if (!fam.lists.some(function (l) { return !l.deleted; }) && !(S.fileIds[key(\"fam\", \"reminders\")] || []).length) {\n        fam.lists.push({ id: uid(), name: \"Family\", pos: 0, created: now(), updated: now() });\n        touch(\"fam\", \"reminders\");\n      }\n    }\n  }\n  function openCount(listId) { return allItems().filter(function (x) { return x.i.listId === listId && !x.i.done; }).length; }\n  function listItems(listId) {\n    var q = S.q.trim().toLowerCase();\n    return allItems().filter(function (x) {\n      if (listId && x.i.listId !== listId) return false;\n      if (q && ((x.i.title || \"\") + \" \" + (x.i.notes || \"\")).toLowerCase().indexOf(q) < 0) return false;\n      if (!q && x.i.done && !S.sessionDone[x.i.id]) return false;\n      return true;\n    }).sort(function (a, b) { return (a.i.pos || 0) - (b.i.pos || 0) || (a.i.created || 0) - (b.i.created || 0); });\n  }\n  function addItem(listId, title) {\n    var L = findList(listId); if (!L) return null;\n    var items = docOf(L.sp, \"reminders\").items;\n    var pos = items.reduce(function (m, i) { return Math.max(m, i.pos || 0); }, 0) + 1;\n    var it = { id: uid(), listId: listId, title: title, notes: \"\", due: null, repeat: \"never\", priority: 0, done: false, pos: pos, created: now(), updated: now() };\n    items.push(it); touch(L.sp, \"reminders\");\n    return it;\n  }\n  function setDone(x, done) {\n    x.i.done = done; x.i.doneAt = done ? now() : null; x.i.updated = now();\n    if (done) S.sessionDone[x.i.id] = true;\n    if (done && x.i.due && x.i.repeat && x.i.repeat !== \"never\") {\n      // Completing a repeating reminder schedules the next one, as Reminders does.\n      var copy = {}; for (var k in x.i) copy[k] = x.i[k];\n      copy.id = uid(); copy.done = false; copy.doneAt = null; copy.due = nextDue(x.i.due, x.i.repeat); copy.created = now(); copy.updated = now();\n      docOf(x.sp, \"reminders\").items.push(copy);\n      x.i.repeat = \"never\";\n    }\n    touch(x.sp, \"reminders\");\n  }\n  function moveItem(x, listId) {\n    var L = findList(listId); if (!L || L.l.id === x.i.listId) return;\n    if (L.sp === x.sp) { x.i.listId = listId; x.i.updated = now(); touch(x.sp, \"reminders\"); return; }\n    var copy = {}; for (var k in x.i) copy[k] = x.i[k];\n    copy.id = uid(); copy.listId = listId; copy.created = now(); copy.updated = now();\n    docOf(L.sp, \"reminders\").items.push(copy);\n    x.i.deleted = true; x.i.updated = now();\n    touch(L.sp, \"reminders\"); touch(x.sp, \"reminders\");\n    S.remId = copy.id;\n  }\n  function deleteItem(x) { x.i.deleted = true; x.i.updated = now(); touch(x.sp, \"reminders\"); if (S.remId === x.i.id) { S.remId = null; S.view = \"list\"; } render(); }\n  function createList(name, sp) {\n    name = name.trim(); if (!name) return;\n    var doc = docOf(sp, \"reminders\");\n    var pos = doc.lists.reduce(function (m, l) { return Math.max(m, l.pos || 0); }, 0) + 1;\n    var l = { id: uid(), name: name.slice(0, 80), pos: pos, created: now(), updated: now() };\n    doc.lists.push(l); touch(sp, \"reminders\");\n    S.section = \"reminders\"; S.listId = l.id; S.remId = null; S.view = \"list\";\n    render();\n  }\n  function deleteList(x) {\n    confirmBox(\"Delete List\", \"“\" + x.l.name + \"” and all of its reminders will be deleted.\", \"Delete\", function () {\n      x.l.deleted = true; x.l.updated = now();\n      docOf(x.sp, \"reminders\").items.forEach(function (i) { if (i.listId === x.l.id && !i.deleted) { i.deleted = true; i.updated = now(); } });\n      touch(x.sp, \"reminders\");\n      if (S.listId === x.l.id) { S.listId = null; S.remId = null; }\n      render();\n    });\n  }\n  function moveList(x, dir) {\n    var same = allLists().filter(function (y) { return y.sp === x.sp; });\n    var i = same.indexOf(x), j = i + dir;\n    if (j < 0 || j >= same.length) return;\n    var a = same[i].l, b = same[j].l, t = a.pos || i; a.pos = b.pos || j; b.pos = t;\n    if (a.pos === b.pos) { a.pos = j; b.pos = i; }\n    a.updated = b.updated = now(); touch(x.sp, \"reminders\"); render();\n  }\n  function renameList(x) {\n    promptBox(\"Rename List\", x.l.name, function (v) { v = v.trim(); if (!v) return; x.l.name = v.slice(0, 80); x.l.updated = now(); touch(x.sp, \"reminders\"); render(); });\n  }\n\n  // -------------------------------------------------------------------------------------------\n  // Alerts: Chrome / WebKit notifications through Mailflare's service worker while the app is open.\n  // -------------------------------------------------------------------------------------------\n  var alertTimers = [];\n  function alerted(id, due) { try { return localStorage.getItem(\"tn-alert:\" + id) === String(due); } catch (e) { return false; } }\n  function markAlerted(id, due) { try { localStorage.setItem(\"tn-alert:\" + id, String(due)); } catch (e) {} }\n  function scheduleAlerts() {\n    alertTimers.forEach(clearTimeout); alertTimers = [];\n    var t = now();\n    allItems().forEach(function (x) {\n      var i = x.i;\n      if (i.done || !i.due || alerted(i.id, i.due)) return;\n      var wait = i.due - t;\n      if (wait < -3600e3 || wait > 864e5) return;\n      alertTimers.push(setTimeout(function () { fireAlert(x); }, Math.max(0, wait)));\n    });\n  }\n  function fireAlert(x) {\n    var cur = findItem(x.i.id);\n    if (!cur || cur.i.done || !cur.i.due || alerted(cur.i.id, cur.i.due)) return;\n    markAlerted(cur.i.id, cur.i.due);\n    var L = findList(cur.i.listId);\n    var body = (L ? L.l.name + \" · \" : \"\") + dueStr(cur.i.due);\n    var shown = false;\n    if (\"Notification\" in window && Notification.permission === \"granted\" && navigator.serviceWorker) {\n      shown = true;\n      navigator.serviceWorker.getRegistration().then(function (reg) {\n        var opts = { body: body, tag: \"tn-\" + cur.i.id, icon: \"/icon-192.png\", badge: \"/icon-96.png\", data: { url: \"/tasks-notes#reminder=\" + cur.i.id } };\n        if (reg) return reg.showNotification(cur.i.title || \"Reminder\", opts);\n        new Notification(cur.i.title || \"Reminder\", opts);\n      }).catch(function () { toast((cur.i.title || \"Reminder\") + \" — \" + body); });\n    }\n    if (!shown || !document.hidden) toast((cur.i.title || \"Reminder\") + \" — \" + body);\n  }\n  function askForAlerts() {\n    if (\"Notification\" in window && Notification.permission === \"default\") Notification.requestPermission().catch(function () {});\n  }\n\n  // -------------------------------------------------------------------------------------------\n  // Dialogs and status\n  // -------------------------------------------------------------------------------------------\n  function setStatus(text, err) {\n    S.status = text; S.statusErr = !!err;\n    var el = $(\"#status\"); if (el) { el.textContent = text; el.className = \"status\" + (err ? \" err\" : \"\"); }\n  }\n  var toastTimer;\n  function toast(text) {\n    var old = $(\".toast\"); if (old) old.remove();\n    var el = h(\"div\", { class: \"toast\", role: \"status\", text: text });\n    document.body.appendChild(el);\n    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.remove(); }, 4000);\n  }\n  function closeOverlay() { var o = $(\".overlay\"); if (o) o.remove(); }\n  function confirmBox(title, text, okLabel, onOk) {\n    closeOverlay();\n    var ov = h(\"div\", { class: \"overlay\", onclick: function (e) { if (e.target === ov) closeOverlay(); } },\n      h(\"div\", { class: \"dialog\", role: \"dialog\", \"aria-modal\": \"true\" },\n        h(\"h2\", { text: title }), h(\"p\", { text: text }),\n        h(\"div\", { class: \"acts\" },\n          h(\"button\", { class: \"btn plain\", text: \"Cancel\", onclick: closeOverlay }),\n          h(\"button\", { class: \"btn red\", text: okLabel, onclick: function () { closeOverlay(); onOk(); } }))));\n    document.body.appendChild(ov);\n    $(\".btn.red\", ov).focus();\n  }\n  function promptBox(title, value, onOk) {\n    closeOverlay();\n    var input = h(\"input\", { type: \"text\", value: value, maxlength: \"80\" });\n    var ok = function () { var v = input.value; closeOverlay(); onOk(v); };\n    input.addEventListener(\"keydown\", function (e) { if (e.key === \"Enter\") ok(); if (e.key === \"Escape\") closeOverlay(); });\n    var ov = h(\"div\", { class: \"overlay\", onclick: function (e) { if (e.target === ov) closeOverlay(); } },\n      h(\"div\", { class: \"dialog\", role: \"dialog\", \"aria-modal\": \"true\" },\n        h(\"h2\", { text: title }), h(\"div\", { class: \"field\" }, input), h(\"div\", { style: \"height:16px\" }),\n        h(\"div\", { class: \"acts\" }, h(\"button\", { class: \"btn plain\", text: \"Cancel\", onclick: closeOverlay }), h(\"button\", { class: \"btn plain\", text: \"Save\", onclick: ok }))));\n    document.body.appendChild(ov);\n    input.focus(); input.select();\n  }\n  function signedOut() {\n    S.ready = false;\n    var app = $(\"#app\"); app.innerHTML = \"\";\n    app.appendChild(h(\"div\", { class: \"signin\" }, h(\"p\", { text: \"Sign in to Mailflare to use Tasks & Notes.\" }), h(\"a\", { href: \"/login\", text: \"Sign in\" })));\n  }\n\n  // -------------------------------------------------------------------------------------------\n  // Rendering\n  // -------------------------------------------------------------------------------------------\n  var appsOpen = false, shareOpen = false;\n  function render() {\n    if (!S.ready) return;\n    var app = $(\"#app\");\n    var focusSel = null, caret = null;\n    var ae = document.activeElement;\n    if (ae && ae.dataset && ae.dataset.focus) { focusSel = ae.dataset.focus; try { caret = [ae.selectionStart, ae.selectionEnd]; } catch (e) {} }\n    var scrollList = $(\".pane.list .scroll\"), keepScroll = scrollList ? scrollList.scrollTop : 0;\n    app.innerHTML = \"\";\n    app.appendChild(renderTop());\n    var main = h(\"div\", { class: \"main v-\" + S.view });\n    main.appendChild(renderSide());\n    main.appendChild(renderList());\n    main.appendChild(renderDetail());\n    app.appendChild(main);\n    var sl = $(\".pane.list .scroll\"); if (sl) sl.scrollTop = keepScroll;\n    if (focusSel) {\n      var el = document.querySelector('[data-focus=\"' + focusSel + '\"]');\n      if (el) { el.focus(); if (caret && el.setSelectionRange) try { el.setSelectionRange(caret[0], caret[1]); } catch (e) {} }\n    }\n    try { history.replaceState(null, \"\", \"/tasks-notes\" + (S.noteId ? \"#note=\" + S.noteId : S.remId ? \"#reminder=\" + S.remId : \"\")); } catch (e) {}\n  }\n  // Re-render after a sync without disturbing the field being typed in.\n  function renderLight() {\n    var ae = document.activeElement;\n    if (ae && (ae.tagName === \"TEXTAREA\" || ae.tagName === \"INPUT\") && ae.closest(\".pane.detail\")) {\n      var side = $(\"aside.side\"), list = $(\".pane.list\");\n      if (side) side.replaceWith(renderSide());\n      if (list) { var st = $(\".scroll\", list) ? $(\".scroll\", list).scrollTop : 0; var nl = renderList(); list.replaceWith(nl); if ($(\".scroll\", nl)) $(\".scroll\", nl).scrollTop = st; }\n      return;\n    }\n    render();\n  }\n\n  function renderTop() {\n    var input = h(\"input\", { type: \"search\", placeholder: S.section === \"notes\" ? \"Search notes\" : \"Search reminders\", value: S.q, \"data-focus\": \"search\", \"aria-label\": \"Search\" });\n    input.addEventListener(\"input\", function () { S.q = input.value; render(); });\n    var apps = h(\"div\", { class: \"apps\" },\n      h(\"button\", { class: \"icon-btn\", \"aria-label\": \"Apps\", \"aria-expanded\": appsOpen ? \"true\" : \"false\", onclick: function (e) { e.stopPropagation(); appsOpen = !appsOpen; render(); } }, icon(\"grid\")),\n      appsOpen ? h(\"div\", { class: \"menu\", role: \"menu\" },\n        h(\"a\", { href: \"/inbox\" }, icon(\"inbox\", 18), \"Inbox\"),\n        h(\"a\", { href: \"/calendar\" }, icon(\"calendar\", 18), \"Calendar\"),\n        h(\"a\", { href: \"/drive\" }, icon(\"drive\", 18), \"Drive\"),\n        h(\"a\", { href: \"/contacts\" }, icon(\"contacts\", 18), \"Contacts\"),\n        h(\"a\", { href: \"/tasks-notes\", class: \"on\" }, icon(\"tasks\", 18), \"Tasks & Notes\")) : null);\n    return h(\"header\", { class: \"top\" },\n      h(\"button\", { class: \"icon-btn only-mobile\", \"aria-label\": \"Lists\", onclick: function () { S.view = \"side\"; render(); } }, icon(\"menu\")),\n      h(\"a\", { class: \"brand\", href: \"/inbox\" }, icon(\"logo\", 30), h(\"span\", { text: \"Mailflare\" })),\n      h(\"label\", { class: \"search\" }, icon(\"search\"), input),\n      h(\"div\", { class: \"spacer\" }),\n      apps);\n  }\n\n  function nav(opts) {\n    return h(\"button\", { class: \"nav\" + (opts.on ? \" on\" : \"\"), onclick: opts.onclick, \"aria-current\": opts.on ? \"page\" : null },\n      icon(opts.icon, 18), h(\"span\", { class: \"label\", text: opts.label }), opts.extra || null,\n      opts.count != null ? h(\"span\", { class: \"count\", text: String(opts.count) }) : null);\n  }\n\n  function renderSide() {\n    var isNotes = S.section === \"notes\";\n    var side = h(\"aside\", { class: \"side\" + (S.editLists ? \" editing\" : \"\") });\n    side.appendChild(h(\"button\", { class: \"compose\", onclick: function () { if (isNotes) newNote(); else newReminderHere(); } }, icon(\"pencil\", 18), isNotes ? \"New Note\" : \"New Reminder\"));\n\n    side.appendChild(h(\"div\", { class: \"nav-h\" }, h(\"span\", { text: \"Notes\" })));\n    var notes = allNotes();\n    var scopes = [[\"all\", \"All Notes\", \"notes\"], [\"my\", \"My Notes\", \"note\"]];\n    if (S.spaces.fam) scopes.push([\"fam\", \"Family Notes\", \"family\"]);\n    if (!S.spaces.fam) scopes = [[\"my\", \"Notes\", \"note\"]];\n    scopes.forEach(function (s) {\n      var count = notes.filter(function (x) { return s[0] === \"all\" || x.sp === s[0]; }).length;\n      side.appendChild(nav({ icon: s[2], label: s[1], count: count, on: isNotes && (S.scope === s[0] || (!S.spaces.fam && s[0] === \"my\")),\n        onclick: function () { leaveNote(); S.section = \"notes\"; S.scope = s[0]; S.noteId = null; S.view = \"list\"; render(); } }));\n    });\n\n    side.appendChild(h(\"div\", { class: \"nav-h\" }, h(\"span\", { text: \"Reminders\" }),\n      h(\"button\", { class: \"icon-btn\", \"aria-label\": S.editLists ? \"Done editing lists\" : \"Edit lists\", title: S.editLists ? \"Done\" : \"Edit lists\", onclick: function () { S.editLists = !S.editLists; render(); } }, icon(S.editLists ? \"check\" : \"pencil\", 16))));\n    side.appendChild(nav({ icon: \"sched\", label: \"Scheduled\", on: S.section === \"reminders\" && S.listId === \"@sched\",\n      onclick: function () { leaveNote(); S.section = \"reminders\"; S.listId = \"@sched\"; S.remId = null; S.view = \"list\"; if (!S.day) S.day = dayStart(now()); render(); } }));\n    allLists().forEach(function (x) {\n      var extra = S.editLists ? h(\"span\", { style: \"display:inline-flex\" },\n        h(\"span\", { class: \"mini\", role: \"button\", title: \"Move up\", onclick: function (e) { e.stopPropagation(); moveList(x, -1); } }, icon(\"up\", 16)),\n        h(\"span\", { class: \"mini\", role: \"button\", title: \"Move down\", onclick: function (e) { e.stopPropagation(); moveList(x, 1); } }, icon(\"down\", 16)),\n        h(\"span\", { class: \"mini\", role: \"button\", title: \"Rename\", onclick: function (e) { e.stopPropagation(); renameList(x); } }, icon(\"pencil\", 16)),\n        h(\"span\", { class: \"mini\", role: \"button\", title: \"Delete list\", onclick: function (e) { e.stopPropagation(); deleteList(x); } }, icon(\"trash\", 16))) : null;\n      side.appendChild(nav({ icon: x.sp === \"fam\" ? \"family\" : \"list\", label: x.l.name, count: S.editLists ? null : openCount(x.l.id), extra: extra,\n        on: S.section === \"reminders\" && S.listId === x.l.id,\n        onclick: function () { leaveNote(); S.section = \"reminders\"; S.listId = x.l.id; S.remId = null; S.sessionDone = {}; S.view = \"list\"; render(); } }));\n    });\n    side.appendChild(nav({ icon: \"done\", label: \"Completed\", count: allItems().filter(function (x) { return x.i.done; }).length, on: S.section === \"reminders\" && S.listId === \"@done\",\n      onclick: function () { leaveNote(); S.section = \"reminders\"; S.listId = \"@done\"; S.remId = null; S.view = \"list\"; render(); } }));\n\n    var nl = h(\"input\", { type: \"text\", placeholder: \"Create New List…\", maxlength: \"80\", \"data-focus\": \"newlist\", \"aria-label\": \"New list name\" });\n    nl.addEventListener(\"keydown\", function (e) { if (e.key === \"Enter\" && nl.value.trim()) createList(nl.value, S.newListSpace); });\n    var row = h(\"div\", { class: \"newlist\" }, nl);\n    if (S.spaces.fam) row.appendChild(h(\"div\", { class: \"seg\", role: \"group\", \"aria-label\": \"Who can see the new list\" },\n      h(\"button\", { class: S.newListSpace === \"my\" ? \"on\" : \"\", text: \"Me\", onclick: function () { S.newListSpace = \"my\"; render(); } }),\n      h(\"button\", { class: S.newListSpace === \"fam\" ? \"on\" : \"\", text: \"Family\", onclick: function () { S.newListSpace = \"fam\"; render(); } })));\n    side.appendChild(row);\n    side.appendChild(h(\"div\", { id: \"status\", class: \"status\" + (S.statusErr ? \" err\" : \"\"), text: S.status || \"\" }));\n    return side;\n  }\n\n  function paneHead(title, sub, right) {\n    return h(\"div\", { class: \"pane-h\" },\n      h(\"button\", { class: \"icon-btn back\", \"aria-label\": \"Back\", onclick: function () { S.view = \"side\"; render(); } }, icon(\"left\")),\n      h(\"h1\", { text: title }), sub ? h(\"span\", { class: \"sub\", text: sub }) : null, right || null);\n  }\n\n  function renderList() {\n    var pane = h(\"section\", { class: \"pane list\" });\n    if (S.section === \"notes\") {\n      var notes = visibleNotes();\n      var title = S.scope === \"fam\" ? \"Family Notes\" : S.scope === \"my\" && S.spaces.fam ? \"My Notes\" : S.spaces.fam ? \"All Notes\" : \"Notes\";\n      pane.appendChild(paneHead(title + \" (\" + notes.length + \")\", null, h(\"button\", { class: \"icon-btn\", \"aria-label\": \"New note\", title: \"New note\", onclick: newNote }, icon(\"plus\"))));\n      var sc = h(\"div\", { class: \"scroll\" });\n      if (!notes.length) sc.appendChild(h(\"div\", { class: \"empty\", text: S.q ? \"No notes match.\" : \"No Notes\" }));\n      notes.forEach(function (x) { sc.appendChild(noteRow(x)); });\n      pane.appendChild(sc);\n      return pane;\n    }\n    if (S.listId === \"@sched\") return renderScheduled(pane);\n    if (S.listId === \"@done\") return renderCompleted(pane);\n    var L = S.listId ? findList(S.listId) : null;\n    if (!L) { var first = allLists()[0]; if (first) { S.listId = first.l.id; L = first; } }\n    if (!L) { pane.appendChild(paneHead(\"Reminders\")); pane.appendChild(h(\"div\", { class: \"empty\", text: \"Create a list to get started.\" })); return pane; }\n    pane.appendChild(paneHead(L.l.name, L.sp === \"fam\" ? \"Shared with family\" : null));\n    var sc2 = h(\"div\", { class: \"scroll\" });\n    listItems(L.l.id).forEach(function (x) { sc2.appendChild(remRow(x)); });\n    if (!S.q) sc2.appendChild(newRemRow(L.l.id));\n    pane.appendChild(sc2);\n    return pane;\n  }\n\n  function noteRow(x) {\n    var n = x.n;\n    var row = h(\"div\", { class: \"row\" + (S.noteId === n.id ? \" on\" : \"\"), role: \"button\", tabindex: \"0\", onclick: function () { if (row.classList.contains(\"swiped\")) { row.classList.remove(\"swiped\"); return; } openNote(n.id); },\n      onkeydown: function (e) { if (e.key === \"Enter\") openNote(n.id); } },\n      h(\"div\", { class: \"line1\" }, h(\"span\", { class: \"t\", text: noteTitle(n) }), x.sp === \"fam\" && S.scope === \"all\" ? h(\"span\", { class: \"tag\", text: \"Family\" }) : null, h(\"span\", { class: \"d\", text: listDate(n.updated || n.created) })),\n      h(\"div\", { class: \"p\", text: notePreview(n) || \" \" }),\n      h(\"button\", { class: \"icon-btn hdel\", \"aria-label\": \"Delete note\", title: \"Delete\", onclick: function (e) { e.stopPropagation(); deleteNote(n.id, true); } }, icon(\"trash\", 18)),\n      h(\"button\", { class: \"del\", text: \"Delete\", onclick: function (e) { e.stopPropagation(); deleteNote(n.id, false); } }));\n    swipeToDelete(row);\n    return row;\n  }\n  function swipeToDelete(row) {\n    var x0 = null, y0 = null;\n    row.addEventListener(\"touchstart\", function (e) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });\n    row.addEventListener(\"touchend\", function (e) {\n      if (x0 == null) return;\n      var dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;\n      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {\n        document.querySelectorAll(\".row.swiped\").forEach(function (r) { if (r !== row) r.classList.remove(\"swiped\"); });\n        row.classList.toggle(\"swiped\", dx < 0);\n      }\n      x0 = null;\n    });\n  }\n\n  function remMeta(i) {\n    var parts = [];\n    if (i.due) parts.push(dueStr(i.due) + (i.repeat && i.repeat !== \"never\" ? \" · \" + REPEATS.filter(function (r) { return r[0] === i.repeat; })[0][1] : \"\"));\n    if (i.notes) parts.push(i.notes.split(\"\\n\")[0].slice(0, 60));\n    return parts.join(\" — \");\n  }\n  function remRow(x, showList) {\n    var i = x.i;\n    var title = h(\"input\", { class: \"title\", type: \"text\", value: i.title || \"\", maxlength: \"200\", \"data-focus\": \"rem-\" + i.id, \"aria-label\": \"Reminder\" });\n    title.addEventListener(\"input\", function () { i.title = title.value; i.updated = now(); touch(x.sp, \"reminders\"); });\n    title.addEventListener(\"keydown\", function (e) { if (e.key === \"Enter\") { title.blur(); } });\n    title.addEventListener(\"blur\", function () { if (!title.value.trim()) deleteItem(x); });\n    var late = i.due && !i.done && i.due < now();\n    var L = showList ? findList(i.listId) : null;\n    var meta = remMeta(i);\n    return h(\"div\", { class: \"rem\" + (i.done ? \" done\" : \"\") + (S.remId === i.id ? \" on\" : \"\") },\n      h(\"button\", { class: \"chk\" + (i.done ? \" done\" : \"\"), role: \"checkbox\", \"aria-checked\": i.done ? \"true\" : \"false\", \"aria-label\": i.done ? \"Mark as not done\" : \"Mark as done\",\n        onclick: function () { setDone(x, !i.done); render(); } }, i.done ? icon(\"check\", 14) : null),\n      h(\"div\", { class: \"body\" },\n        h(\"div\", { style: \"display:flex;align-items:center\" }, i.priority ? h(\"span\", { class: \"prio\", text: \"!!!\".slice(0, i.priority) }) : null, title),\n        meta || L ? h(\"div\", { class: \"meta\" + (late ? \" late\" : \"\"), text: (L ? L.l.name + (meta ? \" · \" : \"\") : \"\") + meta }) : null),\n      h(\"button\", { class: \"icon-btn info\", \"aria-label\": \"Details\", title: \"Details\", onclick: function () { S.remId = i.id; S.noteId = null; S.view = \"detail\"; render(); } }, icon(\"info\", 18)));\n  }\n  function newRemRow(listId) {\n    var input = h(\"input\", { class: \"title\", type: \"text\", placeholder: \"New reminder\", maxlength: \"200\", \"data-focus\": \"newrem\", \"aria-label\": \"New reminder\" });\n    var commit = function () {\n      var v = input.value.trim(); if (!v) return;\n      addItem(listId, v); input.value = \"\"; render();\n      var again = document.querySelector('[data-focus=\"newrem\"]'); if (again) again.focus();\n    };\n    input.addEventListener(\"keydown\", function (e) { if (e.key === \"Enter\") commit(); });\n    input.addEventListener(\"blur\", commit);\n    return h(\"div\", { class: \"rem new\" }, h(\"span\", { class: \"chk\" }), h(\"div\", { class: \"body\" }, input));\n  }\n  function newReminderHere() {\n    S.section = \"reminders\";\n    if (!S.listId || S.listId.charAt(0) === \"@\") { var f = allLists()[0]; S.listId = f ? f.l.id : null; }\n    S.view = \"list\"; render();\n    var el = document.querySelector('[data-focus=\"newrem\"]'); if (el) el.focus();\n  }\n\n  function dayStart(ts) { var d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }\n  function renderScheduled(pane) {\n    pane.appendChild(paneHead(\"Scheduled\"));\n    var base = new Date(S.month || S.day || now()); base.setDate(1); base.setHours(0, 0, 0, 0);\n    var items = allItems().filter(function (x) { return x.i.due && !x.i.done; });\n    var days = {}; items.forEach(function (x) { days[dayStart(x.i.due)] = true; });\n    var grid = h(\"div\", { class: \"cal-g\" });\n    [\"S\", \"M\", \"T\", \"W\", \"T\", \"F\", \"S\"].forEach(function (d) { grid.appendChild(h(\"div\", { class: \"wd\", text: d })); });\n    var start = new Date(base); start.setDate(1 - base.getDay());\n    var today = dayStart(now());\n    for (var k = 0; k < 42; k++) {\n      var d = new Date(start); d.setDate(start.getDate() + k);\n      var ts = d.getTime();\n      (function (ts, d) {\n        grid.appendChild(h(\"button\", { class: (d.getMonth() !== base.getMonth() ? \"other \" : \"\") + (ts === today ? \"today \" : \"\") + (ts === S.day ? \"sel \" : \"\") + (days[ts] ? \"dot\" : \"\"),\n          text: String(d.getDate()), \"aria-label\": d.toDateString(), onclick: function () { S.day = ts; render(); } }));\n      })(ts, d);\n    }\n    var cal = h(\"div\", { class: \"cal\" },\n      h(\"div\", { class: \"cal-h\" },\n        h(\"button\", { class: \"icon-btn\", \"aria-label\": \"Previous month\", onclick: function () { var m = new Date(base); m.setMonth(m.getMonth() - 1); S.month = m.getTime(); render(); } }, icon(\"left\", 18)),\n        h(\"span\", { text: base.toLocaleDateString([], { month: \"long\", year: \"numeric\" }) }),\n        h(\"span\", null,\n          h(\"button\", { class: \"btn plain\", text: \"Today\", onclick: function () { S.day = today; S.month = today; render(); } }),\n          h(\"button\", { class: \"icon-btn\", \"aria-label\": \"Next month\", onclick: function () { var m = new Date(base); m.setMonth(m.getMonth() + 1); S.month = m.getTime(); render(); } }, icon(\"right\", 18)))),\n      grid);\n    var sc = h(\"div\", { class: \"scroll\" }, cal);\n    var day = S.day || today;\n    sc.appendChild(h(\"div\", { class: \"group-h\", text: new Date(day).toLocaleDateString([], { weekday: \"long\", month: \"long\", day: \"numeric\" }) }));\n    var list = items.filter(function (x) { return dayStart(x.i.due) === day; }).sort(function (a, b) { return a.i.due - b.i.due; });\n    if (!list.length) sc.appendChild(h(\"div\", { class: \"empty\", text: \"No Reminders\" }));\n    list.forEach(function (x) { sc.appendChild(remRow(x, true)); });\n    pane.appendChild(sc);\n    return pane;\n  }\n  function renderCompleted(pane) {\n    pane.appendChild(paneHead(\"Completed\"));\n    var sc = h(\"div\", { class: \"scroll\" });\n    var q = S.q.trim().toLowerCase();\n    var any = false;\n    allLists().forEach(function (L) {\n      var done = allItems().filter(function (x) { return x.i.listId === L.l.id && x.i.done && (!q || (x.i.title || \"\").toLowerCase().indexOf(q) >= 0); })\n        .sort(function (a, b) { return (b.i.doneAt || 0) - (a.i.doneAt || 0); });\n      if (!done.length) return;\n      any = true;\n      sc.appendChild(h(\"div\", { class: \"group-h\", text: L.l.name }));\n      done.forEach(function (x) { sc.appendChild(remRow(x)); });\n    });\n    if (!any) sc.appendChild(h(\"div\", { class: \"empty\", text: \"No Completed Reminders\" }));\n    pane.appendChild(sc);\n    return pane;\n  }\n\n  function renderDetail() {\n    var pane = h(\"section\", { class: \"pane detail\" });\n    if (S.section === \"notes\" && S.noteId) { var x = findNote(S.noteId); if (x) return renderNote(pane, x); }\n    if (S.remId) { var r = findItem(S.remId); if (r) return renderReminder(pane, r); }\n    pane.appendChild(h(\"div\", { class: \"empty\", text: S.section === \"notes\" ? \"No note selected\" : \"No reminder selected\" }));\n    return pane;\n  }\n\n  function renderNote(pane, x) {\n    var n = x.n;\n    var list = visibleNotes().map(function (y) { return y.n.id; });\n    var idx = list.indexOf(n.id);\n    var ta = h(\"textarea\", { class: \"note-text\", \"data-focus\": \"note-\" + n.id, \"aria-label\": \"Note\", spellcheck: \"true\" });\n    ta.value = n.text || \"\";\n    ta.addEventListener(\"input\", function () {\n      n.text = ta.value; n.updated = now();\n      touch(x.sp, \"notes\");\n      var meta = $(\".note-meta\"); if (meta) meta.textContent = longDate(n.updated);\n      var row = document.querySelector(\".pane.list .row.on .t\"); if (row) row.textContent = noteTitle(n);\n      var h1 = $(\".pane.detail h1\"); if (h1) h1.textContent = noteTitle(n);\n    });\n    ta.addEventListener(\"blur\", function () { flushAll(); });\n    pane.appendChild(h(\"div\", { class: \"pane-h\" },\n      h(\"button\", { class: \"icon-btn back\", \"aria-label\": \"Back to notes\", onclick: function () { leaveNote(); S.noteId = null; S.view = \"list\"; render(); } }, icon(\"left\")),\n      h(\"h1\", { text: noteTitle(n) }),\n      x.sp === \"fam\" ? h(\"span\", { class: \"sub\", text: \"Family\" }) : null,\n      h(\"button\", { class: \"btn plain only-mobile\", text: \"Done\", onmousedown: function (e) { e.preventDefault(); }, onclick: function () { ta.blur(); } }),\n      h(\"button\", { class: \"icon-btn\", \"aria-label\": \"New note\", title: \"New note\", onclick: newNote }, icon(\"plus\"))));\n    pane.appendChild(h(\"div\", { class: \"note-meta\", text: longDate(n.updated || n.created) }));\n    pane.appendChild(ta);\n    var shareBtn = h(\"div\", { class: \"apps\" },\n      h(\"button\", { class: \"icon-btn\", \"aria-label\": \"Share\", title: \"Share\", onclick: function (e) { e.stopPropagation(); shareOpen = !shareOpen; render(); } }, icon(\"share\")),\n      shareOpen ? h(\"div\", { class: \"menu\", style: \"top:auto;bottom:48px;left:50%;right:auto;transform:translateX(-50%)\" },\n        h(\"button\", { onclick: function () { shareOpen = false; emailNote(n); } }, icon(\"mail\", 18), \"Email\"),\n        h(\"button\", { onclick: function () { shareOpen = false; render(); printNote(n); } }, icon(\"print\", 18), \"Print\"),\n        h(\"button\", { onclick: function () { shareOpen = false; render(); copyNote(n); } }, icon(\"copy\", 18), \"Copy\")) : null);\n    pane.appendChild(h(\"div\", { class: \"toolbar\" },\n      h(\"button\", { class: \"icon-btn\", \"aria-label\": \"Previous note\", title: \"Previous\", disabled: idx <= 0 ? true : null, onclick: function () { if (idx > 0) openNote(list[idx - 1]); } }, icon(\"left\")),\n      shareBtn,\n      h(\"button\", { class: \"icon-btn\", \"aria-label\": \"Delete note\", title: \"Delete\", onclick: function () { deleteNote(n.id, true); } }, icon(\"trash\")),\n      h(\"button\", { class: \"icon-btn\", \"aria-label\": \"Next note\", title: \"Next\", disabled: idx < 0 || idx >= list.length - 1 ? true : null, onclick: function () { if (idx < list.length - 1) openNote(list[idx + 1]); } }, icon(\"right\"))));\n    return pane;\n  }\n  function emailNote(n) {\n    flushAll();\n    api(\"/api/drafts\", { method: \"POST\", json: { subject: noteTitle(n), text: n.text || \"\" } })\n      .then(function (r) { location.href = \"/drafts/\" + encodeURIComponent(r.draft.id); })\n      .catch(function () { toast(\"Couldn't create the email draft\"); render(); });\n  }\n  function printNote(n) { $(\"#print\").textContent = n.text || \"\"; window.print(); }\n  function copyNote(n) { (navigator.clipboard ? navigator.clipboard.writeText(n.text || \"\") : Promise.reject()).then(function () { toast(\"Copied\"); }).catch(function () { toast(\"Couldn't copy\"); }); }\n\n  function renderReminder(pane, x) {\n    var i = x.i;\n    var changed = function () { i.updated = now(); touch(x.sp, \"reminders\"); };\n    pane.appendChild(h(\"div\", { class: \"pane-h\" },\n      h(\"button\", { class: \"icon-btn back\", \"aria-label\": \"Back\", onclick: function () { S.remId = null; S.view = \"list\"; render(); } }, icon(\"left\")),\n      h(\"h1\", { text: \"Details\" }),\n      h(\"button\", { class: \"icon-btn\", \"aria-label\": \"Close\", onclick: function () { S.remId = null; S.view = \"list\"; render(); } }, icon(\"x\"))));\n    var title = h(\"input\", { type: \"text\", value: i.title || \"\", maxlength: \"200\", \"data-focus\": \"d-title\" });\n    title.addEventListener(\"input\", function () { i.title = title.value; changed(); var row = document.querySelector('[data-focus=\"rem-' + i.id + '\"]'); if (row) row.value = title.value; });\n    var onDay = !!i.due;\n    var when = h(\"input\", { type: \"datetime-local\", value: i.due ? toLocalInput(i.due) : \"\", \"data-focus\": \"d-when\" });\n    when.addEventListener(\"change\", function () { var t = new Date(when.value).getTime(); if (!isNaN(t)) { i.due = t; changed(); render(); } });\n    var rep = h(\"select\", { \"data-focus\": \"d-rep\", \"aria-label\": \"Repeat\" });\n    REPEATS.forEach(function (r) { rep.appendChild(h(\"option\", { value: r[0], text: r[1] })); });\n    rep.value = i.repeat || \"never\";\n    rep.addEventListener(\"change\", function () { i.repeat = rep.value; changed(); render(); });\n    var listSel = h(\"select\", { \"aria-label\": \"List\" });\n    allLists().forEach(function (L) { listSel.appendChild(h(\"option\", { value: L.l.id, text: L.l.name + (L.sp === \"fam\" ? \" (Family)\" : \"\") })); });\n    listSel.value = i.listId;\n    listSel.addEventListener(\"change\", function () { moveItem(x, listSel.value); S.listId = listSel.value; render(); });\n    var notes = h(\"textarea\", { \"data-focus\": \"d-notes\", \"aria-label\": \"Notes\" }); notes.value = i.notes || \"\";\n    notes.addEventListener(\"input\", function () { i.notes = notes.value; changed(); });\n    var prio = h(\"div\", { class: \"seg\", role: \"group\", \"aria-label\": \"Priority\" });\n    [[\"None\", 0], [\"!\", 1], [\"!!\", 2], [\"!!!\", 3]].forEach(function (p) {\n      prio.appendChild(h(\"button\", { class: (i.priority || 0) === p[1] ? \"on\" : \"\", text: p[0], onclick: function () { i.priority = p[1]; changed(); render(); } }));\n    });\n    var form = h(\"div\", { class: \"form\" },\n      h(\"div\", { class: \"field\" }, h(\"label\", { text: \"Title\" }), title),\n      h(\"div\", { class: \"field switch\" }, h(\"span\", { class: \"lbl\", style: \"margin:0\", text: \"Remind me on a day\" }),\n        h(\"button\", { class: \"toggle\" + (onDay ? \" on\" : \"\"), role: \"switch\", \"aria-checked\": onDay ? \"true\" : \"false\", \"aria-label\": \"Remind me on a day\",\n          onclick: function () {\n            if (i.due) { i.due = null; i.repeat = \"never\"; }\n            else { var d = new Date(now() + 3600e3); d.setMinutes(0, 0, 0); i.due = d.getTime(); askForAlerts(); }\n            changed(); render();\n          } })),\n      onDay ? h(\"div\", { class: \"field\" }, h(\"label\", { text: \"Alarm\" }), when) : null,\n      onDay ? h(\"div\", { class: \"field\" }, h(\"label\", { text: \"Repeat\" }), rep) : null,\n      h(\"div\", { class: \"field\" }, h(\"span\", { class: \"lbl\", text: \"Priority\" }), prio),\n      h(\"div\", { class: \"field\" }, h(\"label\", { text: \"List\" }), listSel),\n      h(\"div\", { class: \"field\" }, h(\"label\", { text: \"Notes\" }), notes),\n      h(\"div\", { class: \"field\" }, h(\"span\", { class: \"lbl\", text: \"Created \" + longDate(i.created) + (i.done && i.doneAt ? \" · Completed \" + longDate(i.doneAt) : \"\") })),\n      h(\"button\", { class: \"danger-btn\", text: \"Delete\", onclick: function () { confirmBox(\"Delete Reminder\", \"“\" + (i.title || \"Reminder\") + \"” will be deleted.\", \"Delete\", function () { deleteItem(x); }); } }));\n    pane.appendChild(form);\n    return pane;\n  }\n\n  // -------------------------------------------------------------------------------------------\n  // Start\n  // -------------------------------------------------------------------------------------------\n  document.addEventListener(\"click\", function () { if (appsOpen || shareOpen) { appsOpen = false; shareOpen = false; render(); } });\n  document.addEventListener(\"keydown\", function (e) { if (e.key === \"Escape\") { closeOverlay(); if (appsOpen || shareOpen) { appsOpen = shareOpen = false; render(); } } });\n  document.addEventListener(\"visibilitychange\", function () { if (document.hidden) flushAll(); else refresh(); });\n  window.addEventListener(\"pagehide\", flushAll);\n  window.addEventListener(\"beforeunload\", function (e) { if (anyDirty()) { flushAll(); e.preventDefault(); e.returnValue = \"\"; } });\n  setInterval(refresh, POLL_MS);\n\n  function openFromHash() {\n    var m = /^#(note|reminder)=([a-f0-9]{24})$/.exec(location.hash || \"\");\n    if (!m) return;\n    if (m[1] === \"note\" && findNote(m[2])) { S.section = \"notes\"; S.noteId = m[2]; S.view = \"detail\"; }\n    if (m[1] === \"reminder\") { var x = findItem(m[2]); if (x) { S.section = \"reminders\"; S.listId = x.i.listId; S.remId = m[2]; S.view = \"detail\"; } }\n  }\n  window.addEventListener(\"hashchange\", function () { openFromHash(); render(); });\n\n  var app = $(\"#app\");\n  app.appendChild(h(\"div\", { class: \"empty\", style: \"height:100%\", text: \"Loading Tasks & Notes…\" }));\n  setupSpaces().then(function () {\n    var jobs = [];\n    Object.keys(S.spaces).forEach(function (space) {\n      [\"notes\", \"reminders\"].forEach(function (kind) {\n        jobs.push(readRemote(space, kind).then(function (r) { S.docs[key(space, kind)] = r.doc; S.fileIds[key(space, kind)] = r.ids; }));\n      });\n    });\n    return Promise.all(jobs);\n  }).then(function () {\n    S.ready = true;\n    if (!S.spaces.fam) S.scope = \"my\";\n    ensureDefaults();\n    openFromHash();\n    setStatus(S.status || \"Saved to Mailflare Drive\");\n    render();\n    scheduleAlerts();\n  }).catch(function (err) {\n    if (err && err.status === 401) return signedOut();\n    app.innerHTML = \"\";\n    app.appendChild(h(\"div\", { class: \"signin\" }, h(\"p\", { text: err && err.status === 403 ? \"Drive is turned off for your Mailflare account, and Tasks & Notes saves there. Ask your Mailflare admin to turn Drive on.\" : \"Couldn't open Tasks & Notes. Check your connection and try again.\" }), h(\"a\", { href: \"/tasks-notes\", text: \"Try again\" })));\n  });\n\n  // Exposed for automated checks only.\n  window.__tn = { S: S, save: save, refresh: refresh, mergeInto: mergeInto, edits: edits };\n})();\n</script>\n</body>\n</html>\n";
// </tasks-notes-html>
