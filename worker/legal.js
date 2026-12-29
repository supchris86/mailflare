// Post's Privacy Policy and Terms of Service at mail.williamsfyi.com/privacy and /terms (linked from Google's
// consent screen for Sign in with Google, the app stores and the apps themselves). Plain static pages: no scripts,
// no cookies, nothing about the visitor is read.
import PRIVACY_SOURCE from "./legal/privacy.html";
import TERMS_SOURCE from "./legal/terms.html";
import STYLE from "./legal/style.txt";
import ICON from "./legal/icon.png";
import FONT from "./legal/geist.woff2";   // Geist (SIL Open Font License), the same file Mailflare serves

const PAGES = {
  "/privacy": PRIVACY_SOURCE.replace("/*STYLE*/", () => STYLE),
  "/terms": TERMS_SOURCE.replace("/*STYLE*/", () => STYLE),
};

const HEADERS = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Cache-Control": "public, max-age=3600",
};

/** The page for a request to mail.williamsfyi.com/privacy, /terms or the icon they use, or null for anything else. */
export function handleLegal(request, url) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const path = url.pathname.replace(/\/+$/, "").replace(/\.html$/, "") || "/";
  const body = request.method === "HEAD" ? null : undefined;
  if (PAGES[path]) return new Response(body === null ? null : PAGES[path], { headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" } });
  if (path === "/legal/icon.png") return new Response(body === null ? null : ICON, { headers: { ...HEADERS, "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" } });
  if (path === "/legal/geist.woff2") return new Response(body === null ? null : FONT, { headers: { ...HEADERS, "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable" } });
  return null;
}
