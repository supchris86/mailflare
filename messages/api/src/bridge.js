// mautrix-gmessages' provisioning API: pairing with Google Messages, the login's state, new chats, contacts.
import { config } from "./config.js";
import { enc } from "./matrix.js";
import qrcode from "qrcode-generator";

/** The QR code as an <img> data URL (SVG), so the app needs no QR code library. */
export function qrImage(data) {
  const q = qrcode(0, "L");
  q.addData(String(data));
  q.make();
  const svg = q.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  return "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
}

export class BridgeError extends Error {
  constructor(status, body) {
    super((body && (body.error || body.errcode)) || "Bridge error " + status);
    this.status = status;
    this.errcode = body && body.errcode;
  }
}

async function prov(user, method, path, { body, query, timeoutMs = 30000 } = {}) {
  const url = new URL(config.bridgeUrl + "/_matrix/provision" + path);
  url.searchParams.set("user_id", user);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    method,
    headers: { Authorization: "Bearer " + config.provisionSecret, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) throw new BridgeError(res.status, json);
  return json;
}

/** What the phone pairing looks like now: { paired, state, phone, loginId, message }. */
export async function status(user) {
  const who = await prov(user, "GET", "/v3/whoami");
  const login = (who.logins || [])[0];
  if (!login) return { paired: false };
  const st = login.state || {};
  return {
    paired: true,
    loginId: login.id,
    remoteId: login.id,
    state: st.state_event || login.state_event || "UNKNOWN",
    message: st.message || st.error || login.state_reason || "",
    phone: (login.profile && (login.profile.phone || login.profile.name)) || login.name || "",
  };
}

/** A login step as the Messages app wants it. */
export function step(resp) {
  const text = (m) => (typeof m === "string" ? m : (m && (m.text || m.message || m.en)) || "");
  const out = { loginId: resp.login_id, stepId: resp.step_id, type: resp.type, instructions: text(resp.instructions) };
  if (resp.type === "display_and_wait" && resp.display_and_wait) {
    out.display = resp.display_and_wait.type;  // "qr", "emoji" or "code"
    out.data = resp.display_and_wait.data || "";
    out.image = resp.display_and_wait.image_url || "";
    if (out.display === "qr" && out.data) out.qr = qrImage(out.data);
  }
  if (resp.type === "cookies" && resp.cookies) {
    // Google account sign-in: the bridge wants the cookies of a signed-in messages.google.com session. A hidden step
    // that has to run script in Google's own page (Google's BotGuard check) can only be done by an app with a browser.
    const c = resp.cookies;
    out.cookies = {
      url: c.url || "",
      fields: (c.fields || []).map((f) => ({ id: f.id, required: !!f.required })),
      browserOnly: !!(c.hidden || c.js_required || c.extract_js),
      extractJs: c.extract_js || "",
      initialCookies: c.initial_cookies || [],
    };
  }
  if (resp.type === "complete") out.done = true;
  return out;
}

/**
 * Starts pairing. "google" (the default): sign in with the Google account Google Messages uses, then tap the matching
 * emoji on the phone. "qr": scan a code in Google Messages (Google has removed this in the US).
 */
export async function pairStart(user, flow = "google", repairLoginId = "") {
  const id = flow === "qr" ? "qr" : "google";
  // With login_id the bridge repairs that login in place (new Google cookies for the same pairing): no emoji on the
  // phone, and the chats and their history stay as they are. It may even finish at once with the cookies it has.
  const query = repairLoginId ? { login_id: repairLoginId } : undefined;
  return step(await prov(user, "POST", `/v3/login/start/${id}`, { body: {}, query, timeoutMs: 60000 }));
}

/** Hands the bridge the Google cookies (or another cookies step's values); answers with the next step (the emoji). */
export async function pairCookies(user, loginId, stepId, values) {
  return step(await prov(user, "POST", `/v3/login/step/${enc(loginId)}/${enc(stepId)}/cookies`, { body: values, timeoutMs: 60000 }));
}

const GOOGLE_COOKIES = ["SID", "HSID", "SSID", "OSID", "APISID", "SAPISID", "__Secure-1PSIDTS"];

/**
 * The Google cookies out of whatever was pasted: a cURL command copied from the browser's developer tools ("Copy as
 * cURL", bash or cmd), a Cookie header, "name=value; name=value", a JSON object, or a cookie-editor JSON list.
 */
export function parseCookies(input, wanted = GOOGLE_COOKIES) {
  const raw = String(input || "").trim();
  const found = {};
  const add = (name, value) => { name = String(name || "").trim(); if (name && value != null && !(name in found)) found[name] = String(value).trim(); };
  let parsed = null;
  if (/^[[{]/.test(raw)) { try { parsed = JSON.parse(raw); } catch {} }
  if (Array.isArray(parsed)) parsed.forEach((c) => c && add(c.name, c.value));
  else if (parsed && typeof parsed === "object") Object.entries(parsed).forEach(([k, v]) => add(k, typeof v === "object" && v ? v.value : v));
  else {
    // cmd's "Copy as cURL" escapes with ^; bash's quotes with ' or ".
    const text = raw.replace(/\^(.)/g, "$1");
    const headers = [];
    for (const m of text.matchAll(/(?:-b|--cookie)\s+(['"])([\s\S]*?)\1/g)) headers.push(m[2]);
    for (const m of text.matchAll(/(?:-H|--header)\s+(['"])cookie:\s*([\s\S]*?)\1/gi)) headers.push(m[2]);
    if (!headers.length) headers.push(text.replace(/^cookie:\s*/i, ""));
    for (const h of headers) for (const part of h.split(/;\s*/)) { const i = part.indexOf("="); if (i > 0) add(part.slice(0, i), part.slice(i + 1)); }
  }
  const out = {};
  for (const name of wanted) if (found[name]) out[name] = found[name];
  return out;
}

/** Waits for the phone: answers when the code is scanned (done), or with a fresh code when the old one expires. */
export async function pairWait(user, loginId, stepId) {
  return step(await prov(user, "POST", `/v3/login/step/${enc(loginId)}/${enc(stepId)}/display_and_wait`, { body: {}, timeoutMs: 95000 }));
}

export async function pairCancel(user, loginId) {
  try { await prov(user, "POST", `/v3/login/cancel/${enc(loginId)}`, { body: {} }); } catch {}
}

export async function logout(user, loginId) {
  return prov(user, "POST", `/v3/logout/${enc(loginId)}`, { body: {} });
}

/** A chat with one number: its Matrix room (made if needed). */
export async function openDm(user, number) {
  const r = await prov(user, "POST", `/v3/create_dm/${enc(number)}`, { body: {} });
  return { roomId: r.dm_room_mxid, name: r.name || number };
}

/** A new group (MMS or RCS) with these numbers. */
export async function openGroup(user, numbers, name) {
  const body = { participants: numbers };
  if (name) body.name = { name };
  const r = await prov(user, "POST", "/v3/create_group/group", { body });
  return { roomId: r.mxid };
}

/** The phone's contacts, for starting a chat: [{ name, numbers: [...] }]. */
export async function contacts(user) {
  const r = await prov(user, "GET", "/v3/contacts", { timeoutMs: 60000 });
  return (r.contacts || []).map((c) => ({
    name: c.name || "",
    numbers: (c.identifiers || []).map((i) => String(i).replace(/^tel:/, "")).filter(Boolean),
    roomId: c.dm_room_mxid || null,
  })).filter((c) => c.numbers.length);
}
