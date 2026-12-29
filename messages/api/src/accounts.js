// One Account per family member: their Matrix user, a /sync loop that keeps their chats up to date, and the open
// Messages apps (Server-Sent Events) to tell about changes.
import { notify } from "./push.js";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "./config.js";
import { mx, enc, ensureUser, txnId } from "./matrix.js";
import { localpartFor, sleep } from "./util.js";
import { applySync, chatSummary, newRoom, buildMessages } from "./model.js";

const FILTER = JSON.stringify({
  presence: { types: [] },
  account_data: { types: [] },
  room: {
    timeline: { limit: 30 },
    state: { lazy_load_members: false },
    ephemeral: { types: ["m.receipt", "m.typing"] },
    account_data: { types: [] },
  },
});

const accounts = new Map();
const USERS_FILE = () => join(config.dataDir, "users.json");

async function knownUsers() {
  try { return JSON.parse(await readFile(USERS_FILE(), "utf8")); } catch { return []; }
}

async function remember(address) {
  const list = await knownUsers();
  if (!list.includes(address)) { list.push(address); await writeFile(USERS_FILE(), JSON.stringify(list), { mode: 0o600 }); }
}

export class Account {
  constructor(address) {
    this.address = address;
    this.localpart = localpartFor(address);
    this.me = null;
    this.rooms = new Map();
    this.since = null;
    this.ready = null;
    this.subscribers = new Set();
    this.bot = null;
    this.bridgeState = null;
    this.typing = new Map();
    this.stopped = false;
  }

  start(log) {
    if (!this.ready) {
      this.ready = (async () => {
        this.me = await ensureUser(this.localpart);
        await remember(this.address);
        this.loop(log);
      })();
      this.ready.catch(() => { this.ready = null; });
    }
    return this.ready;
  }

  async loop(log) {
    let delay = 1000;
    while (!this.stopped) {
      try {
        const r = await mx(this.me, "GET", "/_matrix/client/v3/sync", {
          query: { filter: FILTER, timeout: this.since ? 30000 : 0, since: this.since || undefined },
          signal: AbortSignal.timeout(60000),
        });
        await this.handleSync(r);
        this.since = r.next_batch;
        delay = 1000;
      } catch (e) {
        log("Sync for " + this.address + " failed: " + (e && e.message));
        await sleep(delay);
        delay = Math.min(delay * 2, 60000);
      }
    }
  }

  async handleSync(r) {
    const rooms = r.rooms || {};
    // The bridge invites you to each chat (double puppeting usually joins for you): join the rest.
    for (const roomId of Object.keys(rooms.invite || {})) {
      try { await mx(this.me, "POST", "/_matrix/client/v3/join/" + enc(roomId), { body: {} }); } catch {}
    }
    const changed = [];
    const newMessages = [];
    for (const [roomId, data] of Object.entries(rooms.join || {})) {
      let room = this.rooms.get(roomId);
      if (!room) { room = newRoom(roomId); this.rooms.set(roomId, room); }
      const fresh = applySync(room, data, this.me);
      for (const ev of data.ephemeral?.events || []) {
        if (ev.type === "m.typing") this.typing.set(roomId, (ev.content.user_ids || []).filter((u) => u !== this.me));
      }
      if (!room.bridged) continue;
      changed.push(roomId);
      if (fresh.length && this.since) {
        newMessages.push({ chat: roomId, messages: buildMessages(room.recent, this.me, room).filter((m) => fresh.some((e) => e.event_id === m.id)), events: fresh.length });
      }
    }
    for (const roomId of Object.keys(rooms.leave || {})) {
      if (this.rooms.delete(roomId)) changed.push(roomId);
    }
    if (!this.since) return; // first sync: nothing to tell yet
    if (changed.length) this.emit({ type: "chats", chats: changed.map((id) => this.rooms.get(id)).filter(Boolean).filter((r) => r.bridged).map((r) => this.summary(r)), removed: changed.filter((id) => !this.rooms.has(id)) });
    for (const n of newMessages) this.emit({ type: "messages", chat: n.chat, messages: n.messages });
    // Push notifications (the PWA, even closed) for new texts from other people.
    for (const n of newMessages) {
      const incoming = n.messages.filter((m) => !m.fromMe && m.kind !== "notice" && m.kind !== "deleted" && !m.edited);
      if (!incoming.length) continue;
      const room = this.rooms.get(n.chat);
      const s = room ? this.summary(room) : null;
      const last = incoming[incoming.length - 1];
      const text = last.text || (last.kind === "image" ? "Photo" : last.kind === "video" ? "Video" : last.kind === "audio" ? "Voice message" : "Attachment");
      notify(this.address, {
        type: "message", chat: n.chat, tag: n.chat, id: last.id,
        title: s && s.group ? s.name : (last.senderName || (s && s.name) || "New text"),
        body: (s && s.group ? (last.senderName || "").split(" ")[0] + ": " : "") + text.slice(0, 240),
        count: incoming.length, ts: last.ts,
      }, () => {}).catch(() => {});
    }
  }

  summary(room) {
    const s = chatSummary(room, this.me, this.bot);
    const typing = this.typing.get(room.id) || [];
    if (typing.length) s.typing = typing.map((u) => (room.members.get(u) || {}).name || "").filter(Boolean);
    return s;
  }

  chats() {
    return [...this.rooms.values()].filter((r) => r.bridged && r.members.get(this.me)?.membership !== "leave")
      .map((r) => this.summary(r)).sort((a, b) => b.ts - a.ts);
  }

  room(id) {
    const r = this.rooms.get(id);
    if (!r || !r.bridged) throw Object.assign(new Error("No such chat"), { status: 404 });
    return r;
  }

  /** A page of older messages: the newest first page when `from` is empty. */
  async messages(id, from) {
    const room = this.room(id);
    const page = await mx(this.me, "GET", `/_matrix/client/v3/rooms/${enc(id)}/messages`, {
      query: { dir: "b", limit: 50, from: from || undefined, filter: JSON.stringify({ lazy_load_members: true }) },
    });
    for (const ev of page.state || []) {
      if (ev.type === "m.room.member" && !room.members.has(ev.state_key)) {
        room.members.set(ev.state_key, { name: ev.content?.displayname || "", avatar: ev.content?.avatar_url || "", membership: ev.content?.membership });
      }
    }
    const events = [...(page.chunk || [])].reverse();
    return { messages: buildMessages(events, this.me, room), next: page.end && page.chunk && page.chunk.length ? page.end : null, read: this.summary(room).read };
  }

  async sendText(id, text, replyTo) {
    this.room(id);
    const content = { msgtype: "m.text", body: text };
    if (replyTo) content["m.relates_to"] = { "m.in_reply_to": { event_id: replyTo } };
    const r = await mx(this.me, "PUT", `/_matrix/client/v3/rooms/${enc(id)}/send/m.room.message/${txnId()}`, { body: content });
    return { id: r.event_id };
  }

  async sendFile(id, buf, mime, name, caption) {
    this.room(id);
    const up = await mx(this.me, "POST", "/_matrix/media/v3/upload", { raw: buf, query: { filename: name }, headers: { "Content-Type": mime || "application/octet-stream" } });
    const msgtype = /^image\//.test(mime) ? "m.image" : /^video\//.test(mime) ? "m.video" : /^audio\//.test(mime) ? "m.audio" : "m.file";
    const content = { msgtype, body: caption || name, filename: name, url: up.content_uri, info: { mimetype: mime, size: buf.length } };
    const r = await mx(this.me, "PUT", `/_matrix/client/v3/rooms/${enc(id)}/send/m.room.message/${txnId()}`, { body: content });
    return { id: r.event_id };
  }

  async react(id, eventId, key) {
    this.room(id);
    const r = await mx(this.me, "PUT", `/_matrix/client/v3/rooms/${enc(id)}/send/m.reaction/${txnId()}`, {
      body: { "m.relates_to": { rel_type: "m.annotation", event_id: eventId, key } },
    });
    return { id: r.event_id };
  }

  async unreact(id, reactionId) {
    this.room(id);
    await mx(this.me, "PUT", `/_matrix/client/v3/rooms/${enc(id)}/redact/${enc(reactionId)}/${txnId()}`, { body: {} });
    return {};
  }

  /** Marks the chat read up to this message (the bridge marks it read on the phone too). */
  async markRead(id, eventId) {
    const room = this.room(id);
    await mx(this.me, "POST", `/_matrix/client/v3/rooms/${enc(id)}/read_markers`, { body: { "m.fully_read": eventId, "m.read": eventId } });
    room.unread = 0;
    this.emit({ type: "chats", chats: [this.summary(room)], removed: [] });
    return {};
  }

  async typingNow(id, on) {
    this.room(id);
    await mx(this.me, "PUT", `/_matrix/client/v3/rooms/${enc(id)}/typing/${enc(this.me)}`, { body: on ? { typing: true, timeout: 8000 } : { typing: false } });
    return {};
  }

  emit(event) {
    const line = "data: " + JSON.stringify(event) + "\n\n";
    for (const res of this.subscribers) {
      try { res.write(line); } catch {}
    }
  }
}

export function account(address, log) {
  const key = String(address).toLowerCase();
  let a = accounts.get(key);
  if (!a) { a = new Account(key); a.bot = globalBot; accounts.set(key, a); }
  return a.start(log).then(() => a);
}

/** Restarts the sync loops for everyone who used Messages before (so new texts are ready when they open it). */
export async function resumeAll(log) {
  for (const address of await knownUsers()) account(address, log).catch((e) => log("Couldn't start " + address + ": " + e.message));
}

/** The bridge reports a login's state (connected, phone offline, needs pairing again): pass it to that person's apps. */
export function bridgeState(userId, state) {
  for (const a of accounts.values()) {
    if (a.me === userId) { a.bridgeState = state; a.emit({ type: "status", state }); }
  }
}

let globalBot = null;
export function setBot(bot) { globalBot = bot; for (const a of accounts.values()) a.bot = bot; }
