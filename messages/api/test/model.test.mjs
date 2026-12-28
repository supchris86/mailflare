import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMessages, chatSummary, applySync, newRoom, stripReplyFallback, mediaPath, preview } from "../src/model.js";
import { localpartFor, cleanNumber } from "../src/util.js";

const ME = "@mf.chris_example.com:messages.internal";
const BOT = "@gmessagesbot:messages.internal";
const ALICE = "@gmessages_1.5:messages.internal";
const BOB = "@gmessages_1.6:messages.internal";

const msg = (id, sender, body, ts, extra = {}) => ({ type: "m.room.message", event_id: id, sender, origin_server_ts: ts, content: { msgtype: "m.text", body, ...extra } });

test("texts, edits, reactions and deletions", () => {
  const events = [
    msg("$1", ALICE, "Dinner at 7?", 1),
    msg("$2", ME, "Yes!", 2),
    { type: "m.room.message", event_id: "$3", sender: ME, origin_server_ts: 3, content: { msgtype: "m.text", body: "* Yes, see you", "m.new_content": { msgtype: "m.text", body: "Yes, see you" }, "m.relates_to": { rel_type: "m.replace", event_id: "$2" } } },
    { type: "m.reaction", event_id: "$4", sender: ALICE, origin_server_ts: 4, content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$2", key: "❤️" } } },
    { type: "m.reaction", event_id: "$5", sender: ME, origin_server_ts: 5, content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$1", key: "👍" } } },
    msg("$6", ALICE, "oops", 6),
    { type: "m.room.redaction", event_id: "$7", sender: ALICE, origin_server_ts: 7, redacts: "$6", content: {} },
  ];
  const out = buildMessages(events, ME, null);
  assert.equal(out.length, 3);
  assert.equal(out[1].text, "Yes, see you");
  assert.equal(out[1].edited, true);
  assert.equal(out[1].fromMe, true);
  assert.deepEqual(out[1].reactions, [{ key: "❤️", count: 1, mine: false }]);
  assert.equal(out[0].reactions[0].mine, true);
  assert.equal(out[0].reactions[0].myId, "$5");
  assert.equal(out[2].kind, "deleted");
});

test("taking back a reaction", () => {
  const events = [
    msg("$1", ALICE, "Hi", 1),
    { type: "m.reaction", event_id: "$2", sender: ME, origin_server_ts: 2, content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$1", key: "😂" } } },
    { type: "m.room.redaction", event_id: "$3", sender: ME, origin_server_ts: 3, redacts: "$2", content: {} },
  ];
  const out = buildMessages(events, ME, null);
  assert.deepEqual(out[0].reactions, []);
});

test("pictures and replies", () => {
  const events = [
    { type: "m.room.message", event_id: "$1", sender: ALICE, origin_server_ts: 1, content: { msgtype: "m.image", body: "IMG_1.jpg", url: "mxc://messages.internal/abc", info: { mimetype: "image/jpeg", w: 400, h: 300, size: 1000 } } },
    msg("$2", ME, "> <@a> Photo\n\nLovely", 2, { "m.relates_to": { "m.in_reply_to": { event_id: "$1" } } }),
  ];
  const out = buildMessages(events, ME, null);
  assert.equal(out[0].kind, "image");
  assert.equal(out[0].media.url, "media/messages.internal/abc");
  assert.equal(out[0].media.w, 400);
  assert.equal(out[1].replyTo, "$1");
  assert.equal(out[1].text, "Lovely");
  assert.equal(preview(out[0]), "Photo");
});

test("a chat from sync: name, group, last message, unread and read receipts", () => {
  const room = newRoom("!r:messages.internal");
  applySync(room, {
    state: { events: [
      { type: "m.bridge", state_key: "x", content: {} },
      { type: "m.room.member", state_key: ME, content: { membership: "join", displayname: "Chris" } },
      { type: "m.room.member", state_key: BOT, content: { membership: "join", displayname: "Bridge" } },
      { type: "m.room.member", state_key: ALICE, content: { membership: "join", displayname: "Alice" } },
    ] },
    timeline: { events: [msg("$1", ME, "On my way", 100)] },
    unread_notifications: { notification_count: 0 },
    ephemeral: { events: [{ type: "m.receipt", content: { "$1": { "m.read": { [ALICE]: { ts: 200 } } } } }] },
  }, ME);
  const s = chatSummary(room, ME, BOT);
  assert.equal(s.name, "Alice");
  assert.equal(s.group, false);
  assert.equal(s.last.text, "On my way");
  assert.equal(s.last.fromMe, true);
  assert.equal(s.read, "$1");
  applySync(room, { state: { events: [{ type: "m.room.member", state_key: BOB, content: { membership: "join", displayname: "Bob" } }] }, timeline: { events: [msg("$2", BOB, "Hey all", 300)] }, unread_notifications: { notification_count: 1 } }, ME);
  const g = chatSummary(room, ME, BOT);
  assert.equal(g.group, true);
  assert.equal(g.name, "Alice, Bob");
  assert.equal(g.last.sender, "Bob");
  assert.equal(g.unread, 1);
});

test("helpers", () => {
  assert.equal(stripReplyFallback("> <@a> hi\n> there\n\nok"), "ok");
  assert.equal(mediaPath("https://x"), null);
  assert.equal(localpartFor("Chris@Example.com"), "mf.chris_example.com");
  assert.throws(() => localpartFor("nope"));
  assert.equal(cleanNumber("(555) 123-4567"), "5551234567");
  assert.equal(cleanNumber("+44 20 7946 0958"), "+442079460958");
  assert.equal(cleanNumber("12"), null);
});

test("QR codes come out as SVG data URLs", async () => {
  const { qrImage, step } = await import("../src/bridge.js");
  const img = qrImage("https://support.google.com/messages/?p=web_computer#?c=abc");
  assert.match(img, /^data:image\/svg\+xml;base64,/);
  const s = step({ login_id: "L", step_id: "S", type: "display_and_wait", display_and_wait: { type: "qr", data: "hello" } });
  assert.equal(s.display, "qr");
  assert.ok(s.qr);
  assert.equal(step({ login_id: "L", type: "complete" }).done, true);
});
