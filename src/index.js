import { handleApi } from "./admin.js";

// Pages come straight from public/. /api/* is the board admin (src/admin.js). The mail side:
// every message to an @cruisingforchange.org address that Email Routing
// sends here is forwarded to each inbox in the FORWARD_TO secret
// (comma separated, each one verified under Email Routing > Destination addresses).
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        console.log(`api error ${url.pathname}: ${err && err.stack}`);
        return new Response(JSON.stringify({ error: "server_error" }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
    }
    return env.ASSETS.fetch(request);
  },

  async email(message, env) {
    const inboxes = (env.FORWARD_TO || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!inboxes.length) {
      message.setReject("No inbox is set up for this address yet.");
      return;
    }
    // One inbox failing (say, not verified yet) must not stop the others.
    const results = await Promise.allSettled(inboxes.map((to) => message.forward(to)));
    results.forEach((r, i) => {
      if (r.status === "rejected") console.log(`forward to inbox ${i + 1} failed: ${r.reason}`);
    });
    if (results.every((r) => r.status === "rejected")) {
      message.setReject("Could not deliver to any inbox.");
    }
  },
};
