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
    state: st.state_event || login.state_event || "UNKNOWN",
    message: st.message || st.error || login.state_reason || "",
    phone: (login.profile && (login.profile.phone || login.profile.name)) || login.name || "",
  };
}

/** A login step as the Messages app wants it. */
export function step(resp) {
  const out = { loginId: resp.login_id, stepId: resp.step_id, type: resp.type, instructions: resp.instructions || "" };
  if (resp.type === "display_and_wait" && resp.display_and_wait) {
    out.display = resp.display_and_wait.type;  // "qr", "emoji" or "code"
    out.data = resp.display_and_wait.data || "";
    out.image = resp.display_and_wait.image_url || "";
    if (out.display === "qr" && out.data) out.qr = qrImage(out.data);
  }
  if (resp.type === "complete") out.done = true;
  return out;
}

/** Starts pairing by QR code (scan it in Google Messages: Device pairing, QR code scanner). */
export async function pairStart(user) {
  return step(await prov(user, "POST", "/v3/login/start/qr", { body: {} }));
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
