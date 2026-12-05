// Prints fresh random values for the Worker's secrets. Run: node tools/new-secrets.mjs
// Values are printed to your terminal only. Paste each into `npx wrangler secret put NAME`, then clear the terminal.
import { randomBytes } from "node:crypto";

for (const name of ["ACTION_SECRET", "SYNC_SECRET", "PINS_SECRET", "AI_PROXY_SECRET"]) {
  console.log(name + "=" + randomBytes(32).toString("hex"));
}
console.log("\nINBOUND_WEBHOOK_SECRET must match the value configured in Mailflare; rotate it there and here together.");
