// First start: become the Matrix server's admin (the first account registered is the admin) and register the two
// appservices through its admin room: the bridge (from its registration.yaml) and the double-puppet appservice
// messages-api uses to act as each family member. Continuwuity takes appservice registrations as admin commands.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "./config.js";
import { mx, enc, txnId } from "./matrix.js";
import { randomId, sleep } from "./util.js";

const STATE = () => join(config.dataDir, "bootstrap.json");

async function loadState() {
  try { return JSON.parse(await readFile(STATE(), "utf8")); } catch { return {}; }
}
async function saveState(s) { await writeFile(STATE(), JSON.stringify(s, null, 2), { mode: 0o600 }); }

export async function waitForServer(log) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(config.hsUrl + "/_matrix/client/versions");
      if (r.ok) return;
    } catch {}
    if (i % 10 === 0) log("Waiting for the Matrix server…");
    await sleep(3000);
  }
}

export function doublePuppetRegistration() {
  const domain = config.serverName.replace(/\./g, "\\.");
  return [
    "id: mailflare-doublepuppet",
    "url:",
    "as_token: " + config.asToken,
    "hs_token: " + config.dpHsToken,
    "sender_localpart: mailflare-messages",
    "rate_limited: false",
    "namespaces:",
    "  users:",
    "  - regex: '@.*:" + domain + "'",
    "    exclusive: false",
  ].join("\n");
}

/**
 * Registers the admin with a registration token (user-interactive auth: ask, then answer with the token). On a new
 * Continuwuity (0.5.5+) only the one-time first-run token from its log works until the first account exists, so that
 * one (FIRST_RUN_TOKEN, written by ./first-run.sh) is tried first, then the configured REGISTRATION_TOKEN.
 */
async function registerAdmin() {
  const username = "mailflare-admin";
  const password = randomId(24);
  const url = config.hsUrl + "/_matrix/client/v3/register";
  const tokens = [config.firstRunToken, config.registrationToken].filter(Boolean);
  let error = "";
  for (const token of tokens) {
    let r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
    let body = await r.json().catch(() => ({}));
    if (r.status === 401 && body.session) {
      r = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, auth: { type: "m.login.registration_token", token, session: body.session } }),
      });
      body = await r.json().catch(() => ({}));
    }
    if (r.ok && body.access_token) return { userId: body.user_id, token: body.access_token };
    error = body.error || String(r.status);
  }
  const hint = /registration token/i.test(error) && !config.firstRunToken ? " (new Matrix server: run ./first-run.sh once)" : "";
  throw new Error("Couldn't register the Matrix admin: " + error + hint);
}

async function adminCommand(admin, roomId, command, log) {
  const since = Date.now();
  await mx(null, "PUT", `/_matrix/client/v3/rooms/${enc(roomId)}/send/m.room.message/${txnId()}`, { token: admin.token, body: { msgtype: "m.text", body: command } });
  // The server bot answers in the room: wait for it, so a failure shows in the log.
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const page = await mx(null, "GET", `/_matrix/client/v3/rooms/${enc(roomId)}/messages`, { token: admin.token, query: { dir: "b", limit: 5 } });
    const reply = (page.chunk || []).find((e) => e.type === "m.room.message" && e.sender !== admin.userId && e.origin_server_ts >= since - 2000);
    if (reply) { log("Matrix server: " + String(reply.content && reply.content.body || "").split("\n")[0]); return reply.content.body || ""; }
  }
  log("No answer from the Matrix server's admin bot");
  return "";
}

export async function bootstrap(log) {
  await waitForServer(log);
  const state = await loadState();
  if (state.done) return;
  const registration = await readFile(join(config.bridgeDir, "registration.yaml"), "utf8").catch(() => null);
  if (!registration) throw new Error("The bridge's registration.yaml is missing: run ./setup.sh first");

  if (!state.admin) {
    state.admin = await registerAdmin();
    await saveState(state);
    log("Registered the Matrix admin account");
  }
  const admin = state.admin;
  // The admin room is #admins:<server>; the first user joins it automatically.
  let roomId;
  for (let i = 0; i < 10 && !roomId; i++) {
    try {
      roomId = (await mx(null, "GET", "/_matrix/client/v3/directory/room/" + enc("#admins:" + config.serverName), { token: admin.token })).room_id;
    } catch { await sleep(2000); }
  }
  if (!roomId) throw new Error("Couldn't find the Matrix admin room");
  try { await mx(null, "POST", "/_matrix/client/v3/join/" + enc(roomId), { token: admin.token, body: {} }); } catch {}

  const fence = (yaml) => "```\n" + yaml.trim() + "\n```";
  await adminCommand(admin, roomId, "!admin appservices register\n" + fence(registration), log);
  await adminCommand(admin, roomId, "!admin appservices register\n" + fence(doublePuppetRegistration()), log);
  const list = await adminCommand(admin, roomId, "!admin appservices list-registered", log);
  if (!/mailflare-doublepuppet/.test(list)) log("Check the admin room: the double-puppet appservice may not be registered");
  state.done = true;
  await saveState(state);
  log("Bridge and double puppeting registered with the Matrix server");
}
