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
    console.error("Mailflare session check failed:", err && err.message);
    return null; // do not cache failures
  }

  if (sessionCache.size > 500) sessionCache.clear();
  sessionCache.set(key, { user, expires: Date.now() + SESSION_CACHE_MS });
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
  "  new MutationObserver(tagToasts).observe(document.body, { childList: true, subtree: true, characterData: true });",
  "  tagToasts();",
  "})();",
  "</script>"
].join("\n");

