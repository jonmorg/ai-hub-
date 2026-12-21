// Cloudflare Worker entry point. The app's files in public/ are served by
// Cloudflare directly; only /api requests run this code (see wrangler.toml).
import { handle } from "./app.js";

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) return handle(request, env);
    return env.ASSETS.fetch(request);
  },
};
