// messages-api: the Messages app's API, between the Worker (which checks the Mailflare sign-in) and the bridge.
//
// Every request but /health and /bridge-status carries X-Messages-Secret (shared with the Worker) and
// X-Messages-User (the signed-in family member's address, set by the Worker from Mailflare's own sign-in).
//
//   GET  /status                       pairing state with the phone
//   POST /pair/start  {flow}           flow "google": { cookies } step; "qr" (default, for older apps): { display: "qr", qr }
//   POST /pair/cookies {loginId,stepId,pasted|values}  Google sign-in cookies; answers with the emoji step
//   POST /pair/wait   {loginId,stepId} the next step: a fresh QR code, or { done: true } once paired
//   POST /pair/cancel {loginId}
//   POST /unpair
//   GET  /chats                        [{ id, name, avatar, group, people, last, ts, unread, read }]
//   GET  /chats/:id/messages?from=     { messages (oldest first), next, read }
//   POST /chats/:id/send   {text, replyTo?}
//   POST /chats/:id/upload?name=&type=&caption=   raw file body (up to 100 MB)
//   POST /chats/:id/react  {eventId, key}      POST /chats/:id/unreact {reactionId}
//   POST /chats/:id/read   {eventId}           POST /chats/:id/typing  {on}
//   POST /new         {numbers: [...], name?, text?}   a chat with one number, or a group
//   GET  /contacts                     the phone's contacts
//   GET  /media/:server/:id?thumb=320  a picture, video or file (thumbnail when asked)
//   GET  /events                       Server-Sent Events: chats, messages, status
import * as push from "./push.js";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "./config.js";
import { bootstrap } from "./bootstrap.js";
import { account, resumeAll, bridgeState, setBot } from "./accounts.js";
import * as bridge from "./bridge.js";
import { mx } from "./matrix.js";
import { safeEqual, readJson, readBody, sendJson, cleanNumber } from "./util.js";

const log = (msg) => console.log(new Date().toISOString() + " " + msg);
const MAX_UPLOAD = 100 * 1024 * 1024;
let bridgeAsToken = "";
let ready = false;

async function readRegistration() {
  const yaml = await readFile(join(config.bridgeDir, "registration.yaml"), "utf8");
  const pick = (k) => (new RegExp("^" + k + ":\\s*\"?([^\"\\n]+)\"?", "m").exec(yaml) || [])[1] || "";
  bridgeAsToken = pick("as_token").trim();
  const bot = pick("sender_localpart").trim();
  if (bot) setBot("@" + bot + ":" + config.serverName);
}

const ADDRESS_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

function fail(res, e) {
  const status = e && e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
  if (status >= 500) log("Error: " + (e && (e.stack || e.message)));
  sendJson(res, status, { error: status >= 500 && !(e && e.errcode) ? "Something went wrong" : (e && e.message) || "Error" });
}

async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/health") return sendJson(res, ready ? 200 : 503, { ok: ready });

  // The bridge pushes login states here (homeserver.status_endpoint), with its appservice token.
  if (path === "/bridge-status" && req.method === "POST") {
    const auth = (req.headers.authorization || "").replace(/^Bearer /, "");
    if (!bridgeAsToken || !safeEqual(auth, bridgeAsToken)) return sendJson(res, 401, { error: "Unauthorized" });
    const body = await readJson(req);
    if (body.user_id) bridgeState(body.user_id, { state: body.state_event, message: body.message || body.error || "", remoteId: body.remote_id || "", at: Date.now() });
    return sendJson(res, 200, {});
  }

  if (!safeEqual(req.headers["x-messages-secret"], config.messagesSecret)) return sendJson(res, 401, { error: "Unauthorized" });
  const address = String(req.headers["x-messages-user"] || "").toLowerCase();
  if (!ADDRESS_RE.test(address)) return sendJson(res, 400, { error: "No user" });
  if (!ready) return sendJson(res, 503, { error: "Messages is still starting" });
  const acct = await account(address, log);
  const me = acct.me;
  const post = req.method === "POST";

  if (path === "/events" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no", Connection: "keep-alive" });
    res.write("retry: 3000\n\n");
    acct.subscribers.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => { clearInterval(ping); acct.subscribers.delete(res); });
    return;
  }
  if (path === "/status" && req.method === "GET") {
    let st = { paired: false };
    try { st = await bridge.status(me); acct.lastPaired = st.paired; } catch (e) {
      // A bridge that's restarting or slow isn't an unpaired phone: keep showing the chats (with a banner) when this
      // account was paired a moment ago, instead of sending the person back to pairing.
      const was = acct.lastPaired !== undefined ? acct.lastPaired : (acct.chats().length > 0);
      st = was ? { paired: true, unreachable: true, live: { state: "BRIDGE_UNREACHABLE", message: e.message } }
        : { paired: false, error: "The bridge isn't answering (" + e.message + ")" };
      return sendJson(res, 200, st);
    }
    // The bridge's own answer about the current login is the truth; a pushed state can be stale (an earlier, failed
    // pairing attempt, or a disconnect that has since recovered), so it's only used when whoami has no state.
    if (st.paired) {
      const known = st.state && st.state !== "UNKNOWN";
      const pushed = acct.bridgeState;
      const pushedFresh = pushed && (!pushed.remoteId || !st.remoteId || pushed.remoteId === st.remoteId);
      if (known) st.live = { state: st.state, message: st.message || "" };
      else if (pushedFresh) st.live = pushed;
    }
    return sendJson(res, 200, st);
  }
  if (path === "/pair/start" && post) {
    const b = await readJson(req);
    // { repair: true }: sign in to Google again for the pairing that's there (after Google ended its session).
    let repair = "";
    if (b.repair) { try { const st = await bridge.status(me); if (st.paired) repair = st.loginId; } catch {} }
    return sendJson(res, 200, { ...(await bridge.pairStart(me, b.flow === "google" ? "google" : "qr", repair)), repair: !!repair });
  }
  if (path === "/pair/cookies" && post) {
    // { loginId, stepId, pasted } (what the person copied from their browser) or { values } (an app that read them itself).
    const b = await readJson(req);
    const fields = Array.isArray(b.fields) && b.fields.length ? b.fields.map(String) : undefined;
    const values = b.values && typeof b.values === "object" ? Object.fromEntries(Object.entries(b.values).map(([k, v]) => [String(k), String(v)])) : bridge.parseCookies(b.pasted, fields);
    if (!Object.keys(values).length) {
      const t = String(b.pasted || "").trim();
      const why = /^(\)\]\}'|\[)/.test(t) ? "That's Google's reply, not the request: right-click the config row and choose Copy, then Copy as cURL"
        : /^curl\s/i.test(t) ? "No Google sign-in cookies were found in what you pasted: in Chrome, turn on DevTools Settings, Preferences, Network, \"Allow to generate HAR with sensitive data\", then copy as cURL again"
        : "No Google sign-in cookies were found in what you pasted";
      return sendJson(res, 400, { error: why });
    }
    return sendJson(res, 200, await bridge.pairCookies(me, String(b.loginId || ""), String(b.stepId || ""), values));
  }
  if (path === "/pair/wait" && post) {
    const b = await readJson(req);
    return sendJson(res, 200, await bridge.pairWait(me, String(b.loginId || ""), String(b.stepId || "")));
  }
  if (path === "/pair/cancel" && post) { const b = await readJson(req); await bridge.pairCancel(me, String(b.loginId || "")); return sendJson(res, 200, {}); }
  if (path === "/unpair" && post) {
    const st = await bridge.status(me);
    if (st.loginId) await bridge.logout(me, st.loginId);
    return sendJson(res, 200, {});
  }
  // Push notifications (the Messages PWA): the VAPID key, then the browser's subscription.
  if (path === "/push/key" && req.method === "GET") return sendJson(res, 200, { key: await push.publicKey(), devices: await push.count(address) });
  if (path === "/push/subscribe" && post) { const b = await readJson(req, 8 * 1024); return sendJson(res, 200, { devices: await push.subscribe(address, b.subscription) }); }
  if (path === "/push/unsubscribe" && post) { const b = await readJson(req, 8 * 1024); await push.unsubscribe(address, String(b.endpoint || "")); return sendJson(res, 200, { ok: true }); }
  if (path === "/chats" && req.method === "GET") return sendJson(res, 200, { chats: acct.chats() });
  if (path === "/contacts" && req.method === "GET") return sendJson(res, 200, { contacts: await bridge.contacts(me) });
  if (path === "/new" && post) {
    const b = await readJson(req);
    const numbers = (Array.isArray(b.numbers) ? b.numbers : []).map(cleanNumber).filter(Boolean).slice(0, 50);
    if (!numbers.length) return sendJson(res, 400, { error: "Add a phone number" });
    const chat = numbers.length === 1 ? await bridge.openDm(me, numbers[0]) : await bridge.openGroup(me, numbers, String(b.name || "").slice(0, 80));
    if (!chat.roomId) return sendJson(res, 502, { error: "Google Messages didn't open that chat" });
    // The bridge has just made the room: wait for it to reach our copy before sending into it.
    for (let i = 0; i < 20 && !acct.rooms.get(chat.roomId)?.bridged; i++) await new Promise((r) => setTimeout(r, 500));
    if (b.text && acct.rooms.get(chat.roomId)?.bridged) await acct.sendText(chat.roomId, String(b.text).slice(0, 8000));
    return sendJson(res, 200, { id: chat.roomId });
  }

  let m;
  if ((m = /^\/media\/([^/]+)\/([^/]+)$/.exec(path)) && req.method === "GET") {
    const server = decodeURIComponent(m[1]), mediaId = decodeURIComponent(m[2]);
    if (!/^[A-Za-z0-9.:-]+$/.test(server) || !/^[A-Za-z0-9_.=-]+$/.test(mediaId)) return sendJson(res, 400, { error: "Bad media" });
    const thumb = Number(url.searchParams.get("thumb") || 0);
    const mpath = thumb
      ? `/_matrix/client/v1/media/thumbnail/${server}/${mediaId}?width=${Math.min(thumb, 1280)}&height=${Math.min(thumb, 1280)}&method=scale`
      : `/_matrix/client/v1/media/download/${server}/${mediaId}`;
    const sep = mpath.includes("?") ? "&" : "?";
    const r = await fetch(config.hsUrl + mpath + sep + "user_id=" + encodeURIComponent(me), { headers: { Authorization: "Bearer " + config.asToken } });
    if (!r.ok) return sendJson(res, r.status === 404 ? 404 : 502, { error: "Not found" });
    res.writeHead(200, {
      "Content-Type": r.headers.get("content-type") || "application/octet-stream",
      ...(r.headers.get("content-length") ? { "Content-Length": r.headers.get("content-length") } : {}),
      "Cache-Control": "private, max-age=86400",
      "Content-Disposition": "inline",
    });
    for await (const chunk of r.body) res.write(chunk);
    return res.end();
  }

  if ((m = /^\/chats\/(![^/]+)(\/[a-z]+)$/.exec(path))) {
    const id = decodeURIComponent(m[1]);
    const action = m[2];
    if (action === "/messages" && req.method === "GET") return sendJson(res, 200, await acct.messages(id, url.searchParams.get("from") || ""));
    if (!post) return sendJson(res, 405, { error: "Method not allowed" });
    if (action === "/upload") {
      const buf = await readBody(req, MAX_UPLOAD);
      if (!buf.length) return sendJson(res, 400, { error: "Empty file" });
      const name = String(url.searchParams.get("name") || "file").replace(/[\/\\\0]/g, "_").slice(0, 200);
      const type = String(url.searchParams.get("type") || req.headers["content-type"] || "application/octet-stream").slice(0, 100);
      return sendJson(res, 200, await acct.sendFile(id, buf, type, name, String(url.searchParams.get("caption") || "").slice(0, 2000)));
    }
    const b = await readJson(req);
    if (action === "/send") {
      const text = String(b.text || "").trim();
      if (!text) return sendJson(res, 400, { error: "Empty message" });
      return sendJson(res, 200, await acct.sendText(id, text.slice(0, 8000), b.replyTo ? String(b.replyTo) : null));
    }
    if (action === "/react") return sendJson(res, 200, await acct.react(id, String(b.eventId || ""), String(b.key || "").slice(0, 32)));
    if (action === "/unreact") return sendJson(res, 200, await acct.unreact(id, String(b.reactionId || "")));
    if (action === "/read") return sendJson(res, 200, await acct.markRead(id, String(b.eventId || "")));
    if (action === "/typing") return sendJson(res, 200, await acct.typingNow(id, !!b.on));
  }
  return sendJson(res, 404, { error: "Not found" });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => { if (!res.headersSent) fail(res, e); else res.end(); });
});
server.requestTimeout = 0; // long polls (pairing) and event streams
server.headersTimeout = 30000;
server.listen(config.port, () => log("messages-api listening on " + config.port));

(async () => {
  for (;;) {
    try {
      await bootstrap(log);
      await readRegistration();
      // A quick check that the double-puppet token works before anyone signs in.
      await mx(null, "GET", "/_matrix/client/v3/account/whoami");
      ready = true;
      log("Ready");
      await resumeAll(log);
      return;
    } catch (e) {
      log("Starting up: " + e.message + " (trying again in 15 s)");
      await new Promise((r) => setTimeout(r, 15000));
    }
  }
})();
