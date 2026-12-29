// The Worker's entry point (wrangler's `main`): everything is WORKER.js, with a few plain pages answered first.
//  - mail.williamsfyi.com/privacy and /terms: Post's Privacy Policy and Terms of Service (worker/legal.js).
// Every other request, the cron, inbound email and the Durable Objects are WORKER.js's, unchanged.
import worker from "./WORKER.js";
import { handleLegal } from "./legal.js";
export * from "./WORKER.js";

const LEGAL_HOST = "mail.williamsfyi.com";

// WORKER.js's handlers (scheduled, email, …) copied as they are; only fetch is wrapped.
export default {
  ...worker,
  fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname === LEGAL_HOST) {
      const page = handleLegal(request, url);
      if (page) return page;
    }
    return worker.fetch.call(worker, request, env, ctx);
  },
};
