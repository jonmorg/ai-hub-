// Runs the real app (public/ + functions/) with fake providers behind it.
// Usage: node tests/e2e/server.js [port]

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { onRequest } from "../../functions/api/[[path]].js";
import { fakeAI, requests, siteHeaders, startFakeProviders } from "./fake-providers.js";

const port = Number(process.argv[2] || 8799);
const fake = `http://127.0.0.1:${port + 1}`;
const root = fileURLToPath(new URL("../../public/", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const env = {
  ACCESS_CODE: "test-access-code", OPENROUTER_API_KEY: "test-key", AI: fakeAI, WORKERS_AI: "on",
  OPENROUTER_BASE_URL: `${fake}/or`, WIKIPEDIA_BASE_URL: `${fake}/wiki`,
};
const headers = siteHeaders(join(root, "_headers"));

startFakeProviders(port + 1);
createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/__requests") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(requests)); }
  if (url.pathname.startsWith("/api/")) {
    const hasBody = !["GET", "HEAD"].includes(req.method);
    const request = new Request(url, { method: req.method, headers: req.headers, body: hasBody ? Readable.toWeb(req) : undefined, duplex: "half" });
    const response = await onRequest({ request, env });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (!response.body) return res.end();
    const body = Readable.fromWeb(response.body);
    res.on("close", () => body.destroy());
    return body.on("error", () => res.end()).pipe(res);
  }
  const file = normalize(join(root, url.pathname === "/" ? "index.html" : url.pathname));
  try {
    if (!file.startsWith(normalize(root))) throw new Error("outside");
    const content = await readFile(file);
    res.writeHead(200, { ...headers, "content-type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(content);
  } catch { res.writeHead(404); res.end("Not found"); }
}).listen(port, "127.0.0.1", () => console.log(`Test server on http://127.0.0.1:${port}`));
