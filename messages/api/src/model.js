// Turning Matrix rooms and events into the Messages app's chats and messages. Pure functions, unit-tested.
import { parseMxc } from "./matrix.js";

/** "mxc://server/id" -> "media/server/id" (the app asks the API for it), or null. */
export function mediaPath(mxc) {
  const p = parseMxc(mxc);
  return p ? "media/" + encodeURIComponent(p[0]) + "/" + encodeURIComponent(p[1]) : null;
}

const MEDIA = { "m.image": "image", "m.video": "video", "m.audio": "audio", "m.file": "file", "m.sticker": "image" };

/** One timeline event as a message, or null if it isn't one (reactions, edits and state are handled elsewhere). */
export function toMessage(ev, me, room) {
  if (!ev || !ev.event_id) return null;
  const isSticker = ev.type === "m.sticker";
  if (ev.type !== "m.room.message" && !isSticker) return null;
  const c = ev.content || {};
  const rel = c["m.relates_to"] || {};
  if (rel.rel_type === "m.replace") return null; // an edit: applied to its message
  const deleted = !c.msgtype && !isSticker; // redacted: content stripped
  const sender = ev.sender;
  const member = room && room.members && room.members.get(sender);
  const msg = {
    id: ev.event_id,
    ts: ev.origin_server_ts || 0,
    fromMe: sender === me,
    sender,
    senderName: (member && member.name) || "",
    kind: deleted ? "deleted" : isSticker ? "image" : MEDIA[c.msgtype] || (c.msgtype === "m.notice" ? "notice" : "text"),
    text: "",
  };
  if (deleted) return msg;
  const info = c.info || {};
  if (MEDIA[c.msgtype] || isSticker) {
    const name = c.filename || c.body || "";
    msg.media = {
      url: mediaPath(c.url),
      thumb: mediaPath(info.thumbnail_url) || ((MEDIA[c.msgtype] === "image" || isSticker) ? mediaPath(c.url) : null),
      mime: info.mimetype || "",
      size: info.size || 0,
      w: info.w || 0,
      h: info.h || 0,
      name,
      duration: info.duration || 0,
    };
    // A caption is the body when a separate file name is given.
    if (c.filename && c.body && c.body !== c.filename) msg.text = String(c.body);
  } else {
    msg.text = String(c.body || "");
    if (c.msgtype === "m.emote") msg.text = "* " + (msg.senderName || "") + " " + msg.text;
  }
  const reply = rel["m.in_reply_to"] && rel["m.in_reply_to"].event_id;
  if (reply) {
    msg.replyTo = reply;
    msg.text = stripReplyFallback(msg.text);
  }
  return msg;
}

/** Older clients quote the replied-to message at the top ("> <@x> text" lines, then a blank line): drop it. */
export function stripReplyFallback(text) {
  const lines = String(text || "").split("\n");
  if (!lines.length || !lines[0].startsWith("> ")) return text;
  let i = 0;
  while (i < lines.length && lines[i].startsWith(">")) i++;
  if (i < lines.length && lines[i] === "") i++;
  return lines.slice(i).join("\n");
}

/**
 * Events in time order -> messages, with edits, reactions and deletions applied. Reactions come out as
 * [{ key, count, mine, myId }].
 */
export function buildMessages(events, me, room) {
  const out = [];
  const byId = new Map();
  for (const ev of events) {
    const m = toMessage(ev, me, room);
    if (m) { out.push(m); byId.set(m.id, m); }
  }
  for (const ev of events) {
    const c = ev.content || {};
    const rel = c["m.relates_to"] || {};
    if (ev.type === "m.room.message" && rel.rel_type === "m.replace" && byId.has(rel.event_id)) {
      const target = byId.get(rel.event_id);
      const nc = c["m.new_content"] || {};
      if (target.kind === "text" || target.kind === "notice") target.text = String(nc.body ?? target.text);
      target.edited = true;
    } else if (ev.type === "m.reaction" && rel.rel_type === "m.annotation" && byId.has(rel.event_id) && !ev.unsigned?.redacted_because && rel.key) {
      const target = byId.get(rel.event_id);
      target.reactions = target.reactions || [];
      let r = target.reactions.find((x) => x.key === rel.key);
      if (!r) { r = { key: rel.key, count: 0, mine: false }; target.reactions.push(r); }
      r.count++;
      if (ev.sender === me) { r.mine = true; r.myId = ev.event_id; }
    } else if (ev.type === "m.room.redaction") {
      const id = ev.redacts || c.redacts;
      const target = id && byId.get(id);
      if (target) { target.kind = "deleted"; target.text = ""; delete target.media; }
      for (const m of out) {
        if (!m.reactions) continue;
        for (const r of m.reactions) {
          if (r.myId === id) { r.count--; r.mine = false; delete r.myId; }
        }
        m.reactions = m.reactions.filter((r) => r.count > 0);
      }
    }
  }
  return out;
}

/** Short text for a chat's last message: "Photo", "Video", the text itself. */
export function preview(msg) {
  if (!msg) return "";
  switch (msg.kind) {
    case "image": return msg.text || "Photo";
    case "video": return msg.text || "Video";
    case "audio": return "Voice message";
    case "file": return msg.media && msg.media.name ? msg.media.name : "File";
    case "deleted": return "Message deleted";
    default: return msg.text.replace(/\s+/g, " ").slice(0, 160);
  }
}

/** The people in a chat other than you and the bridge bot. */
export function others(room, me, bot) {
  const list = [];
  for (const [id, m] of room.members) {
    if (id === me || id === bot || m.membership !== "join" && m.membership !== "invite") continue;
    // The bridge's own bot (its ID isn't always the registration's sender_localpart): "Google Messages bridge bot".
    if (/bridge bot$/i.test(m.name || "") || /^@gmessagesbot:/.test(id)) continue;
    list.push({ id, name: m.name || id.replace(/^@|:.*$/g, ""), avatar: mediaPath(m.avatar) });
  }
  return list;
}

/** The chat list entry for a room. */
export function chatSummary(room, me, bot) {
  const people = others(room, me, bot);
  const group = people.length > 1;
  const name = room.name || people.map((p) => p.name).join(", ") || "Chat";
  const avatar = mediaPath(room.avatar) || (!group && people[0] ? people[0].avatar : null);
  const last = room.last;
  return {
    id: room.id,
    name,
    avatar,
    group,
    people: people.map((p) => p.name),
    last: last ? { text: preview(last), ts: last.ts, fromMe: last.fromMe, kind: last.kind, sender: group && !last.fromMe ? (last.senderName || "") : "" } : null,
    ts: (last && last.ts) || room.ts || 0,
    unread: room.unread || 0,
    read: readUpTo(room, me),
  };
}

/** The newest of your messages someone else has read (for "Read" under it), or null. */
export function readUpTo(room, me) {
  let best = null;
  for (const [user, r] of Object.entries(room.receipts || {})) {
    if (user === me) continue;
    if (!best || r.ts > best.ts) best = r;
  }
  return best ? best.eventId : null;
}

/** Applies one room's sync data (state and timeline) to our copy of it. Returns the new events, in order. */
export function applySync(room, data, me) {
  const isBridgeState = (t) => t === "m.bridge" || t === "uk.half-shot.bridge";
  const state = [...(data.state?.events || []), ...(data.timeline?.events || []).filter((e) => e.state_key !== undefined)];
  for (const ev of state) {
    const c = ev.content || {};
    if (ev.type === "m.room.name") room.name = c.name || "";
    else if (ev.type === "m.room.avatar") room.avatar = c.url || "";
    else if (isBridgeState(ev.type)) room.bridged = true;
    else if (ev.type === "m.room.member") {
      room.members.set(ev.state_key, { name: c.displayname || "", avatar: c.avatar_url || "", membership: c.membership });
    }
  }
  const fresh = (data.timeline?.events || []).filter((e) => e.state_key === undefined);
  if (fresh.length) {
    room.recent = [...(room.recent || []), ...fresh].slice(-60);
    const msgs = buildMessages(room.recent, me, room);
    const last = msgs[msgs.length - 1];
    if (last) room.last = last;
    room.ts = Math.max(room.ts || 0, ...fresh.map((e) => e.origin_server_ts || 0));
  }
  if (data.unread_notifications) room.unread = data.unread_notifications.notification_count || 0;
  for (const ev of data.ephemeral?.events || []) {
    if (ev.type !== "m.receipt") continue;
    room.receipts = room.receipts || {};
    for (const [eventId, types] of Object.entries(ev.content || {})) {
      for (const [user, info] of Object.entries((types && types["m.read"]) || {})) {
        const ts = (info && info.ts) || 0;
        if (!room.receipts[user] || room.receipts[user].ts <= ts) room.receipts[user] = { eventId, ts };
      }
    }
  }
  return fresh;
}

export function newRoom(id) {
  return { id, name: "", avatar: "", members: new Map(), bridged: false, recent: [], last: null, ts: 0, unread: 0, receipts: {} };
}
