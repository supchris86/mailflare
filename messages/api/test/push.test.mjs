import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "push-"));
const push = await import("../src/push.js");

test("keys are made once and subscriptions kept per person", async () => {
  const key = await push.publicKey();
  assert.match(key, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(await push.publicKey(), key);
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "x", auth: "y" } };
  assert.equal(await push.subscribe("a@example.com", sub), 1);
  assert.equal(await push.subscribe("a@example.com", sub), 1);
  assert.equal(await push.count("b@example.com"), 0);
  await push.unsubscribe("a@example.com", sub.endpoint);
  assert.equal(await push.count("a@example.com"), 0);
  await assert.rejects(push.subscribe("a@example.com", { endpoint: "http://insecure" }));
});
