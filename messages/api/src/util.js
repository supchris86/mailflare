import { timingSafeEqual, randomBytes, createHash } from "node:crypto";

export function safeEqual(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && timingSafeEqual(x, y);
}

export const randomId = (n = 12) => randomBytes(n).toString("base64url");

/** A Mailflare address as a Matrix localpart: "Chris@Example.com" -> "mf.chris_example.com" (lowercase, safe characters). */
export function localpartFor(address) {
  const a = String(address || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) throw new Error("not an email address");
  const safe = a.replace("@", "_").replace(/[^a-z0-9._=-]/g, "-");
  // Long addresses keep a short hash so two can't collide after trimming.
  return safe.length <= 120 ? "mf." + safe : "mf." + safe.slice(0, 100) + "." + createHash("sha256").update(a).digest("hex").slice(0, 12);
}

export async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("Too large"), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 64 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString("utf8")); } catch { throw Object.assign(new Error("Not JSON"), { status: 400 }); }
}

export function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": data.length, "Cache-Control": "no-store" });
  res.end(data);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Digits and a leading + only: "(555) 123-4567" -> "5551234567". */
export function cleanNumber(s) {
  const t = String(s || "").trim();
  const plus = t.startsWith("+");
  const digits = t.replace(/\D/g, "");
  if (digits.length < 3 || digits.length > 16) return null;
  return (plus ? "+" : "") + digits;
}
