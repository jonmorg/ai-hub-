// Replaces global fetch with a scripted fake and records what was sent.
export function mockFetch(t, routes) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    for (const [pattern, reply] of routes) {
      if (pattern.test(call.url)) return typeof reply === "function" ? reply(call, init) : reply.clone();
    }
    throw new Error(`Unexpected request to ${call.url}`);
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

export const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });

export const sse = (...events) => new Response(events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

export const ORIGIN = "https://hq.example";
export const CODE = "correct-horse-battery";

export function apiRequest(path, { method = "GET", body, cookie, origin = ORIGIN, ip } = {}) {
  const headers = { origin };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  if (ip) headers["cf-connecting-ip"] = ip;
  return new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

export async function signedInCookie(handle, env) {
  const response = await handle(apiRequest("/api/session", { method: "POST", body: { code: env.ACCESS_CODE } }), env);
  return response.headers.get("set-cookie").split(";")[0];
}

export const orModel = (id, over = {}) => ({
  id, name: `Maker: ${id} (free)`, context_length: 1000, pricing: { prompt: "0", completion: "0" },
  architecture: { input_modalities: ["text"], output_modalities: ["text"] }, ...over,
});
