// Messages: Google Messages (SMS, RCS, group chats, reactions, pictures) inside Mailflare, at
// mail.williamsfyi.com/messages, and in Post for Windows and Mac. The texts themselves live on the VPS: mautrix-gmessages
// keeps Google Messages for Web's connection to your phone, and messages-api (messages/ in this repo) turns its Matrix
// rooms into chats. This module serves the app and passes its API through to messages-api, after checking the
// Mailflare sign-in exactly like every other app route. messages-api only answers the Worker (MESSAGES_SECRET) and
// only ever acts for the address the Worker vouches for.
//
//   GET  /messages                    the app (messages.html)
//   GET  /messages/icon.svg, /messages/icon-192.png, /messages/icon-512.png, /messages/manifest.webmanifest
//   ANY  /messages/api/<path>         -> MESSAGES_URL/<path>  (see messages/api/src/server.js)
//
// Settings: MESSAGES_URL (plain variable, e.g. https://messages.example.com: Caddy on the VPS) and MESSAGES_SECRET
// (secret, the same as in messages/.env on the VPS).

import PAGE_SOURCE from "./messages.html";
// The shared header (search, apps menu, account menu): see mf-chrome.js.
import { MF_CHROME_SCRIPT } from "./mf-chrome.js";
const PAGE = PAGE_SOURCE.replace("<!--MF_CHROME-->", () => MF_CHROME_SCRIPT);
import ICON_SVG from "./messages-icons/icon.svg";
import ICON_192 from "./messages-icons/icon-192.png";
import ICON_512 from "./messages-icons/icon-512.png";
import ICON_MASKABLE from "./messages-icons/icon-maskable-512.png";
import APPLE_ICON from "./messages-icons/apple-touch-icon.png";
import BADGE from "./messages-icons/badge-96.png";
import SW from "./messages-sw.txt";

const MAX_UPLOAD = 100 * 1024 * 1024;
// Media that a browser may show in the page. Anything else (HTML, SVG, PDFs, …) from a stranger's MMS is downloaded,
// never rendered on mail.williamsfyi.com.
const INLINE_MEDIA = /^(image\/(jpeg|png|gif|webp|heic|heif|avif|bmp)|video\/(mp4|webm|quicktime|3gpp)|audio\/(mpeg|mp4|aac|ogg|amr|wav|webm|x-m4a|3gpp))$/i;

const MANIFEST = {
  id: "/messages",
  name: "Messages",
  short_name: "Messages",
  description: "Your Google Messages texts (SMS and RCS) in Mailflare.",
  start_url: "/messages?source=app",
  scope: "/messages",
  display: "standalone",
  background_color: "#f6f8fc",
  theme_color: "#1a73e8",
  icons: [
    { src: "/messages/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/messages/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/messages/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    { src: "/messages/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
  ],
};

/** The Messages app and its API on mail.williamsfyi.com. `deps` are the Worker's own helpers. */
export async function handleMessages(request, env, url, deps) {
  const { json, deny, notFound, methodNotAllowed, SECURITY_HEADERS } = deps;
  const path = url.pathname.replace(/\/+$/, "") || "/messages";
  const asset = (body, type) => new Response(body, { headers: { ...SECURITY_HEADERS, "Content-Type": type, "Cache-Control": "public, max-age=86400", "Cross-Origin-Resource-Policy": "same-origin" } });
  if (path === "/messages/icon.svg") return asset(ICON_SVG, "image/svg+xml");
  if (path === "/messages/icon-192.png") return asset(ICON_192, "image/png");
  if (path === "/messages/icon-512.png") return asset(ICON_512, "image/png");
  if (path === "/messages/icon-maskable-512.png") return asset(ICON_MASKABLE, "image/png");
  if (path === "/messages/apple-touch-icon.png") return asset(APPLE_ICON, "image/png");
  if (path === "/messages/badge-96.png") return asset(BADGE, "image/png");
  // The service worker for push notifications; allowed to control /messages itself (the page has no trailing slash).
  if (path === "/messages/sw.js") return new Response(SW, { headers: { ...SECURITY_HEADERS, "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "Service-Worker-Allowed": "/messages" } });
  if (path === "/messages/manifest.webmanifest") return asset(JSON.stringify(MANIFEST), "application/manifest+json");

  if (path === "/messages") {
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET");
    const user = await deps.verifyAppUser(request, deps.env);
    if (!user) return new Response(null, { status: 302, headers: { ...SECURITY_HEADERS, Location: "/login" } });
    return new Response(request.method === "HEAD" ? null : PAGE, {
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        "X-Frame-Options": "DENY",
      },
    });
  }
  if (!path.startsWith("/messages/api/")) return notFound();

  const who = await signedIn(request, deps);
  if (!who) return deny();
  if (!["GET", "POST"].includes(request.method)) return methodNotAllowed("GET, POST");
  // A web page elsewhere must not be able to send texts with someone's cookie.
  if (request.method === "POST" && !request.headers.get("Authorization")) {
    if (request.headers.get("Origin") !== deps.APP_ORIGIN) return json({ error: "Forbidden" }, 403);
  }
  const base = String(env.MESSAGES_URL || "").replace(/\/+$/, "");
  if (!/^https:\/\//.test(base) || !env.MESSAGES_SECRET) return json({ error: "Messages isn't set up yet: MESSAGES_URL and MESSAGES_SECRET are missing on the Worker", setup: true }, 503);
  const sub = path.slice("/messages/api".length);
  if (!/^\/[A-Za-z0-9!:._%\/-]{1,600}$/.test(sub) || sub.includes("..")) return notFound();
  const length = Number(request.headers.get("Content-Length") || "0");
  if (length > MAX_UPLOAD) return json({ error: "That file is too big (100 MB at most)" }, 413);

  const headers = { "X-Messages-Secret": env.MESSAGES_SECRET, "X-Messages-User": who.address, Accept: request.headers.get("Accept") || "*/*" };
  const type = request.headers.get("Content-Type");
  if (type) headers["Content-Type"] = type;
  let upstream;
  try {
    upstream = await fetch(base + sub + url.search, {
      method: request.method,
      headers,
      body: request.method === "POST" ? request.body : undefined,
      redirect: "manual",
    });
  } catch (err) {
    console.error("Messages: the VPS isn't answering:", err && err.message);
    return json({ error: "Messages on the VPS isn't answering" }, 502);
  }

  const out = new Headers({ ...SECURITY_HEADERS, "Cache-Control": upstream.headers.get("Cache-Control") || "no-store" });
  const ct = upstream.headers.get("Content-Type") || "application/octet-stream";
  if (sub.startsWith("/media/")) {
    const mime = ct.split(";")[0].trim();
    out.set("Content-Type", INLINE_MEDIA.test(mime) ? mime : "application/octet-stream");
    out.set("Content-Disposition", INLINE_MEDIA.test(mime) ? "inline" : "attachment");
    out.set("Content-Security-Policy", "default-src 'none'; sandbox");
    out.set("X-Content-Type-Options", "nosniff");
    out.set("Cross-Origin-Resource-Policy", "same-origin");
    if (upstream.headers.get("Content-Length")) out.set("Content-Length", upstream.headers.get("Content-Length"));
  } else {
    out.set("Content-Type", ct);
  }
  if (sub === "/events") out.set("X-Accel-Buffering", "no");
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

/** Mailflare's own sign-in: the web app's cookie, or `Authorization: Bearer <session>` (Post for Windows and Mac). */
async function signedIn(request, deps) {
  const auth = request.headers.get("Authorization") || "";
  if (/^Bearer [A-Za-z0-9._~+\/=-]{16,512}$/.test(auth)) {
    try {
      const res = await fetch(deps.APP_ORIGIN + "/api/auth/me", { headers: { Authorization: auth, Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(10000) });
      if (res.status !== 200) return null;
      const me = await res.json();
      const route = deps.getFamilyRoute({}, me && me.user && me.user.email);
      return route ? { address: route.address } : null;
    } catch { return null; }
  }
  const user = await deps.verifyAppUser(request, deps.env);
  return user ? { address: user } : null;
}
