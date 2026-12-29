// messages-api end to end against a fake Matrix server and a fake bridge: bootstrap, pairing, chats, sending.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SERVER = "messages.internal";
const ME = "@mf.chris_example.com:" + SERVER;
const calls = [];
const sent = [];
let syncCount = 0;

function listen(handler) {
  return new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => resolve(s)); });
}
const body = (req) => new Promise((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d ? JSON.parse(d) : {})); });
const json = (res, status, b) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(b)); };

const hs = await listen(async (req, res) => {
  const u = new URL(req.url, "http://x");
  const p = u.pathname;
  calls.push(req.method + " " + p + (u.searchParams.get("user_id") ? " as " + u.searchParams.get("user_id") : ""));
  if (p === "/_matrix/client/versions") return json(res, 200, { versions: ["v1.11"] });
  if (p === "/_matrix/client/v3/register") {
    const b = await body(req);
    if (b.type === "m.login.application_service") return json(res, 200, { user_id: "@" + b.username + ":" + SERVER });
    if (!b.auth) return json(res, 401, { session: "s1", flows: [{ stages: ["m.login.registration_token"] }] });
    assert.equal(b.auth.token, "regtoken");
    return json(res, 200, { user_id: "@mailflare-admin:" + SERVER, access_token: "admintoken" });
  }
  if (p.startsWith("/_matrix/client/v3/directory/room/")) return json(res, 200, { room_id: "!admins:" + SERVER });
  if (p.startsWith("/_matrix/client/v3/join/")) return json(res, 200, {});
  if (/\/rooms\/!admins[^/]*\/send\//.test(decodeURIComponent(p))) { const b = await body(req); sent.push(b.body); return json(res, 200, { event_id: "$a" + sent.length }); }
  if (/\/rooms\/!admins[^/]*\/messages/.test(decodeURIComponent(p))) return json(res, 200, { chunk: [{ type: "m.room.message", sender: "@conduit:" + SERVER, origin_server_ts: Date.now(), content: { body: "Appservices (2): mailflare-doublepuppet, gmessages" } }] });
  if (p === "/_matrix/client/v3/account/whoami") return json(res, 200, { user_id: "@mailflare-messages:" + SERVER });
  if (p === "/_matrix/client/v3/login") return json(res, 200, { user_id: "@x:messages.internal", device_id: "MAILFLARE_MESSAGES", access_token: "t" });
  if (p === "/_matrix/client/v3/sync") {
    // Continuwuity: an appservice may /sync only through one of the user's devices.
    if (u.searchParams.get("device_id") !== "MAILFLARE_MESSAGES") return json(res, 403, { errcode: "M_FORBIDDEN", error: "Appservices must masquerade to use this endpoint." });
    syncCount++;
    const since = u.searchParams.get("since");
    if (!since) {
      return json(res, 200, { next_batch: "b1", rooms: { join: { ["!sarah:" + SERVER]: {
        state: { events: [
          { type: "m.bridge", state_key: "gm", content: {} },
          { type: "m.room.member", state_key: ME, content: { membership: "join", displayname: "Chris" } },
          { type: "m.room.member", state_key: "@gmessages_1.5:" + SERVER, content: { membership: "join", displayname: "Sarah" } },
        ] },
        timeline: { events: [{ type: "m.room.message", event_id: "$s1", sender: "@gmessages_1.5:" + SERVER, origin_server_ts: 1000, content: { msgtype: "m.text", body: "Milk please" } }] },
        unread_notifications: { notification_count: 1 },
      } } } });
    }
    // Later syncs: wait, then nothing new.
    await new Promise((r) => setTimeout(r, 300));
    return json(res, 200, { next_batch: "b" + syncCount, rooms: {} });
  }
  const send = /\/_matrix\/client\/v3\/rooms\/([^/]+)\/send\/m\.room\.message\//.exec(p);
  if (send && req.method === "PUT") { const b = await body(req); sent.push(b); return json(res, 200, { event_id: "$new" }); }
  if (/\/rooms\/[^/]+\/messages$/.test(p)) return json(res, 200, { chunk: [{ type: "m.room.message", event_id: "$s1", sender: "@gmessages_1.5:" + SERVER, origin_server_ts: 1000, content: { msgtype: "m.text", body: "Milk please" } }], end: "t2" });
  json(res, 404, { errcode: "M_NOT_FOUND" });
});

const bridge = await listen(async (req, res) => {
  const u = new URL(req.url, "http://x");
  assert.equal(req.headers.authorization, "Bearer provsecret");
  if (u.pathname === "/_matrix/provision/v3/whoami") return json(res, 200, { logins: [{ id: "login1", state: { state_event: "CONNECTED" }, profile: { phone: "+15550100" } }] });
  if (u.pathname === "/_matrix/provision/v3/login/start/qr") return json(res, 200, { login_id: "L1", type: "display_and_wait", step_id: "fi.mau.gmessages.qr", display_and_wait: { type: "qr", data: "https://support.google.com/messages/?p=web_computer#?c=xyz" } });
  if (u.pathname === "/_matrix/provision/v3/login/start/google") return json(res, 200, { login_id: u.searchParams.get("login_id") ? "R:" + u.searchParams.get("login_id") : "G1", type: "cookies", step_id: "fi.mau.gmessages.google_account", instructions: "Enter a JSON object with your cookies", cookies: { url: "https://accounts.google.com/AccountChooser", fields: [{ id: "SID", required: true }, { id: "OSID", required: true }] } });
  if (u.pathname === "/_matrix/provision/v3/login/step/G1/fi.mau.gmessages.google_account/cookies") {
    let raw = ""; for await (const c of req) raw += c;
    assert.deepEqual(JSON.parse(raw), { SID: "s1", OSID: "o1" });
    return json(res, 200, { login_id: "G1", type: "display_and_wait", step_id: "fi.mau.gmessages.emoji", display_and_wait: { type: "emoji", data: "🦊", image_url: "https://example.com/fox.svg" } });
  }
  if (u.pathname === "/_matrix/provision/v3/login/step/L1/fi.mau.gmessages.qr/display_and_wait") return json(res, 200, { login_id: "L1", type: "complete", step_id: "done", complete: { user_login_id: "login1" } });
  json(res, 404, {});
});

const dir = mkdtempSync(join(tmpdir(), "msgapi-"));
mkdirSync(join(dir, "data")); mkdirSync(join(dir, "bridge"));
writeFileSync(join(dir, "bridge", "registration.yaml"), "id: gmessages\nas_token: bridgeas\nhs_token: x\nsender_localpart: gmessagesbot\n");
const PORT = 18000 + Math.floor(Math.random() * 1000);
const child = spawn(process.execPath, ["src/server.js"], {
  env: {
    ...process.env, PORT: String(PORT), SERVER_NAME: SERVER, HS_URL: "http://127.0.0.1:" + hs.address().port, BRIDGE_URL: "http://127.0.0.1:" + bridge.address().port,
    DATA_DIR: join(dir, "data"), BRIDGE_DIR: join(dir, "bridge"), AS_TOKEN: "astoken", DP_HS_TOKEN: "dphs", PROVISION_SECRET: "provsecret",
    MESSAGES_SECRET: "msgsecret", REGISTRATION_TOKEN: "regtoken",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
after(() => { child.kill(); hs.close(); bridge.close(); });

const api = async (path, opts = {}) => {
  const r = await fetch("http://127.0.0.1:" + PORT + path, { ...opts, headers: { "X-Messages-Secret": "msgsecret", "X-Messages-User": "Chris@Example.com", "Content-Type": "application/json", ...(opts.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => null) };
};

async function waitReady() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch("http://127.0.0.1:" + PORT + "/health"); if (r.status === 200) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("never ready:\n" + out);
}

test("end to end", async () => {
  await waitReady();
  // Bootstrap registered both appservices through the admin room.
  assert.equal(sent.filter((s) => typeof s === "string" && s.startsWith("!admin appservices register")).length, 2);
  assert.ok(sent.some((s) => typeof s === "string" && s.includes("id: mailflare-doublepuppet") && s.includes("as_token: astoken")));

  assert.equal((await fetch("http://127.0.0.1:" + PORT + "/chats")).status, 401);
  assert.equal((await api("/chats", { headers: { "X-Messages-Secret": "wrong" } })).status, 401);

  const st = await api("/status");
  assert.equal(st.body.paired, true);
  assert.equal(st.body.state, "CONNECTED");
  assert.equal(st.body.phone, "+15550100");

  const g = await api("/pair/start", { method: "POST", body: JSON.stringify({ flow: "google" }) });
  assert.equal(g.body.type, "cookies");
  assert.deepEqual(g.body.cookies.fields.map((f) => f.id), ["SID", "OSID"]);
  const emoji = await api("/pair/cookies", { method: "POST", body: JSON.stringify({ loginId: g.body.loginId, stepId: g.body.stepId, fields: ["SID", "OSID"], pasted: "curl 'https://messages.google.com/' -b 'SID=s1; OSID=o1; NID=n'" }) });
  assert.equal(emoji.body.display, "emoji");
  assert.equal(emoji.body.data, "🦊");
  const none = await api("/pair/cookies", { method: "POST", body: JSON.stringify({ loginId: "G1", stepId: "x", pasted: "nothing here" }) });
  assert.equal(none.status, 400);

  // Signing in again repairs the login that's there (the bridge gets its id), instead of making a new pairing.
  const again = await api("/pair/start", { method: "POST", body: JSON.stringify({ flow: "google", repair: true }) });
  assert.equal(again.body.loginId, "R:login1");
  assert.equal(again.body.repair, true);

  const start = await api("/pair/start", { method: "POST", body: "{}" });
  assert.equal(start.body.display, "qr");
  assert.match(start.body.qr, /^data:image\/svg\+xml;base64,/);
  const done = await api("/pair/wait", { method: "POST", body: JSON.stringify({ loginId: start.body.loginId, stepId: start.body.stepId }) });
  assert.equal(done.body.done, true);

  // The first sync fills the chat list.
  let chats = [];
  for (let i = 0; i < 30 && !chats.length; i++) { chats = (await api("/chats")).body.chats; if (!chats.length) await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(chats.length, 1);
  assert.equal(chats[0].name, "Sarah");
  assert.equal(chats[0].unread, 1);
  assert.equal(chats[0].last.text, "Milk please");
  assert.ok(calls.some((c) => c.startsWith("POST /_matrix/client/v3/register") ));
  assert.ok(calls.some((c) => c.includes("/sync as " + ME)), "syncs as the user (double puppet)");

  const page = await api("/chats/" + encodeURIComponent(chats[0].id) + "/messages");
  assert.equal(page.body.messages[0].text, "Milk please");
  assert.equal(page.body.next, "t2");

  const s = await api("/chats/" + encodeURIComponent(chats[0].id) + "/send", { method: "POST", body: JSON.stringify({ text: "On it", replyTo: "$s1" }) });
  assert.equal(s.body.id, "$new");
  const last = sent[sent.length - 1];
  assert.equal(last.body, "On it");
  assert.equal(last["m.relates_to"]["m.in_reply_to"].event_id, "$s1");

  assert.equal((await api("/chats/" + encodeURIComponent("!nope:x") + "/send", { method: "POST", body: JSON.stringify({ text: "x" }) })).status, 404);
  assert.equal((await api("/new", { method: "POST", body: JSON.stringify({ numbers: ["12"] }) })).status, 400);
});
