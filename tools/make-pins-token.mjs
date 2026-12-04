// Makes the Pebble timeline-pins token for one mailbox.
// Run: PINS_SECRET=... node tools/make-pins-token.mjs sarah@williamsfyi.com
// Each mailbox gets its own token, so a leaked token exposes only that mailbox's pins.
// Rotating PINS_SECRET invalidates every pins token at once.
import { createHmac } from "node:crypto";

const secret = process.env.PINS_SECRET;
const user = String(process.argv[2] || "").toLowerCase().trim();
if (!secret || !user) {
  console.error("Usage: PINS_SECRET=... node tools/make-pins-token.mjs <address>");
  process.exit(1);
}
const token = createHmac("sha256", secret).update("pins\n" + user).digest("hex");
console.log("Pins URL for " + user + ":");
console.log("  https://actions.williamsfyi.com/timeline-pins?user=" + encodeURIComponent(user));
console.log("  Header: Authorization: Bearer " + token);
