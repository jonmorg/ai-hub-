// Cloudflare Pages entry point for everything under /api/.
import { handle } from "../../server/app.js";

export const onRequest = ({ request, env }) => handle(request, env);
