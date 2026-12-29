// Push notifications for new texts, to every browser (the Messages PWA) where someone turned them on: Web Push with
// VAPID, which Chrome delivers through Firebase Cloud Messaging (and Safari/Firefox through their own push services),
// so texts show up even when Messages isn't open. The keys and subscriptions live in DATA_DIR/push.json.
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import webpush from "web-push";
import { config } from "./config.js";

const FILE = () => join(config.dataDir, "push.json");
let state = null;
let saving = Promise.resolve();

async function load() {
  if (state) return state;
  try { state = JSON.parse(await readFile(FILE(), "utf8")); } catch { state = {}; }
  if (!state.vapid || !state.vapid.publicKey) {
    state.vapid = webpush.generateVAPIDKeys();
    await save();
  }
  state.subs ||= {};
  return state;
}
function save() {
  const text = JSON.stringify(state);
  saving = saving.then(async () => { const tmp = FILE() + ".tmp"; await writeFile(tmp, text, { mode: 0o600 }); await rename(tmp, FILE()); }).catch(() => {});
  return saving;
}

export async function publicKey() { return (await load()).vapid.publicKey; }

const validSub = (s) => s && typeof s.endpoint === "string" && /^https:\/\//.test(s.endpoint) && s.endpoint.length < 1000
  && s.keys && typeof s.keys.p256dh === "string" && typeof s.keys.auth === "string";

export async function subscribe(address, sub) {
  if (!validSub(sub)) throw Object.assign(new Error("That isn't a push subscription"), { status: 400 });
  const st = await load();
  const list = (st.subs[address] ||= []).filter((s) => s.endpoint !== sub.endpoint);
  list.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, at: Date.now() });
  st.subs[address] = list.slice(-20);
  await save();
  return st.subs[address].length;
}

export async function unsubscribe(address, endpoint) {
  const st = await load();
  st.subs[address] = (st.subs[address] || []).filter((s) => s.endpoint !== endpoint);
  await save();
}

export async function count(address) { return ((await load()).subs[address] || []).length; }

/** Sends one notification to all of someone's browsers; drops subscriptions the push service says are gone. */
export async function notify(address, payload, log = () => {}) {
  const st = await load();
  const list = st.subs[address] || [];
  if (!list.length) return 0;
  const body = JSON.stringify(payload);
  let sent = 0, dropped = false;
  await Promise.all(list.map(async (sub) => {
    try {
      await webpush.sendNotification(sub, body, {
        TTL: 60 * 60 * 24,
        urgency: "high",
        topic: payload.tag ? String(payload.tag).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || undefined : undefined,
        vapidDetails: { subject: "mailto:" + address, publicKey: st.vapid.publicKey, privateKey: st.vapid.privateKey },
      });
      sent++;
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) { sub.gone = true; dropped = true; }
      else log("Push to " + address + " failed: " + ((e && (e.statusCode || e.message)) || e));
    }
  }));
  if (dropped) { st.subs[address] = list.filter((s) => !s.gone); await save(); }
  return sent;
}
