// The Matrix client-server API, spoken as any family member's user through the double-puppet appservice token.
import { config } from "./config.js";

export class MatrixError extends Error {
  constructor(status, body) {
    super((body && (body.error || body.errcode)) || "Matrix error " + status);
    this.status = status;
    this.errcode = body && body.errcode;
  }
}

/** One call. `as` is the Matrix user ID to act as (appservice masquerading), or null for the appservice itself. */
export async function mx(as, method, path, { body, query, token, raw, headers, signal } = {}) {
  const url = new URL(config.hsUrl + path);
  if (as) url.searchParams.set("user_id", as);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const h = { Authorization: "Bearer " + (token || config.asToken), ...(headers || {}) };
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { payload = JSON.stringify(body); h["Content-Type"] = "application/json"; }
  const res = await fetch(url, { method, headers: h, body: payload, signal });
  if (raw === undefined && method !== "GET" && res.status === 204) return {};
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : {}; } catch { json = null; }
  if (!res.ok) throw new MatrixError(res.status, json);
  return json;
}

export const userId = (localpart) => "@" + localpart + ":" + config.serverName;
export const enc = encodeURIComponent;

let txn = 0;
export const txnId = () => "mf" + Date.now().toString(36) + "." + (txn++).toString(36);

/** Makes sure the user exists (appservice registration needs no password). */
export async function ensureUser(localpart) {
  try {
    await mx(null, "POST", "/_matrix/client/v3/register", { body: { type: "m.login.application_service", username: localpart, inhibit_login: true } });
  } catch (e) {
    if (e.errcode !== "M_USER_IN_USE") throw e;
  }
  return userId(localpart);
}

/** mxc://server/id -> [server, id], or null. */
export function parseMxc(mxc) {
  const m = /^mxc:\/\/([^/]+)\/([A-Za-z0-9_.=-]+)$/.exec(String(mxc || ""));
  return m ? [m[1], m[2]] : null;
}
