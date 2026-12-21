import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../../server/app.js";
import * as openrouter from "../../server/providers/openrouter.js";
import * as workersAi from "../../server/providers/workers-ai.js";
import * as gemini from "../../server/providers/gemini.js";
import { apiRequest, CODE, mockFetch, orModel, reply, signedInCookie, sse } from "./helpers.js";

const KEY = "or-test-key";
const env = { ACCESS_CODE: CODE, OPENROUTER_API_KEY: KEY };
const messages = [{ role: "user", content: "hi" }];

async function post(path, body, e = env) {
  return handle(apiRequest(path, { method: "POST", body, cookie: await signedInCookie(handle, e) }), e);
}
async function getCatalog(e) {
  openrouter.resetCacheForTests();
  return (await handle(apiRequest("/api/catalog", { cookie: await signedInCookie(handle, e) }), e)).json();
}

test("only models that are free in every way are listed", () => {
  const ok = orModel("a/b:free");
  assert.equal(openrouter.isUsable(ok), true);
  assert.equal(openrouter.isUsable({ ...ok, pricing: { prompt: "0", completion: "0", request: "0.1" } }), false, "per-request fee");
  assert.equal(openrouter.isUsable({ ...ok, pricing: { prompt: "0", completion: "0.0001" } }), false, "paid output");
  assert.equal(openrouter.isUsable({ ...ok, pricing: {} }), false, "unknown price");
  assert.equal(openrouter.isUsable(orModel("a/b")), false, "no :free marker");
  assert.equal(openrouter.isUsable(orModel("~a/b-latest:free")), false, "moving alias");
  assert.equal(openrouter.isUsable(orModel("a/b:free", { expiration_date: "2020-01-01" })), false, "expired");
  assert.equal(openrouter.isUsable(orModel("a/b:free", { architecture: { input_modalities: ["text"], output_modalities: ["text", "audio"] } })), false, "audio");
});

test("paid models are refused before anything is sent", async (t) => {
  const calls = mockFetch(t, []);
  for (const [model, e] of [
    ["openrouter/openai/gpt-5", env],
    ["gemini/gemini-4-carbon", { ...env, GEMINI_API_KEY: "g" }],
    ["workers-ai/@cf/zai-org/glm-5.3", { ...env, AI: { run: () => assert.fail("must not run") } }],
  ]) {
    const response = await post("/api/chat", { model, messages }, e);
    assert.ok([403, 404].includes(response.status), model);
  }
  assert.equal(calls.length, 0);
});

test("OpenRouter requests carry a $0 price ceiling and stream straight through", async (t) => {
  const calls = mockFetch(t, [[/chat\/completions/, () => sse({ choices: [{ delta: { content: "Hello" } }] }, "[DONE]")]]);
  const response = await post("/api/chat", { model: "openrouter/a/b:free", messages });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /event-stream/);
  assert.match(await response.text(), /Hello/);
  assert.deepEqual(calls[0].body.provider.max_price, { prompt: 0, completion: 0, request: 0 });
  assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
});

test("keys never reach the browser", async (t) => {
  mockFetch(t, [
    [/\/models/, () => reply({ data: [orModel("a/b:free")] })],
    [/\/key$/, () => reply({ data: { label: "sk-or-...abc", free_model_daily_requests: { used: 3, limit: 50, remaining: 47 } } })],
    [/chat/, () => reply({ error: { code: 500, message: `boom ${KEY}` } }, 500)],
  ]);
  const catalog = JSON.stringify(await getCatalog(env));
  const failure = await (await post("/api/chat", { model: "openrouter/a/b:free", messages })).text();
  for (const text of [catalog, failure]) {
    assert.ok(!text.includes(KEY));
    assert.ok(!text.includes("sk-or-"));
    assert.ok(!text.includes(CODE));
  }
});

test("a provider is only connected when its key really works", async (t) => {
  let keyStatus = 200;
  mockFetch(t, [
    [/\/models/, () => reply({ data: [orModel("z-ai/glm-5.3:free")] })],
    [/\/key$/, () => reply({ data: {} }, keyStatus)],
  ]);
  const state = (c) => c.providers.find((p) => p.id === "openrouter").state;
  assert.equal(state(await getCatalog({ ACCESS_CODE: CODE })), "not_configured");
  assert.equal(state(await getCatalog(env)), "connected");
  keyStatus = 401;
  const rejected = await getCatalog(env);
  assert.equal(state(rejected), "error");
  assert.equal(rejected.models.length, 0, "no models offered with a bad key");
});

test("one broken provider does not hide the others", async (t) => {
  mockFetch(t, [[/./, () => { throw new TypeError("network down"); }]]);
  const catalog = await getCatalog({ ...env, AI: { run() {} } });
  assert.equal(catalog.providers.find((p) => p.id === "openrouter").state, "error");
  assert.ok(catalog.models.length > 0);
  assert.ok(catalog.models.every((m) => m.provider === "workers-ai"));
});

test("OpenRouter failures become clear, specific errors", () => {
  const code = (status, message, headers) => openrouter.mapError(status, { error: { message } }, new Headers(headers)).code;
  assert.equal(code(429, "Rate limit exceeded: free-models-per-day"), "daily_limit");
  assert.equal(code(429, "Provider returned error"), "rate_limited");
  assert.equal(code(404, "No endpoints found matching your data policy"), "privacy_setting");
  assert.equal(code(404, "No endpoints found"), "model_gone");
  assert.equal(code(401, "User not found"), "bad_key");
  assert.equal(code(402, "Insufficient credits"), "payment_required");
  assert.equal(code(503, "down"), "provider_down");
  assert.equal(openrouter.mapError(429, {}, new Headers({ "retry-after": "30" })).retryAfter, 30);
});

test("Cloudflare AI failures become clear, specific errors", () => {
  const code = (message) => workersAi.mapError(new Error(message)).code;
  assert.equal(code("3036: You have used up your daily free allocation of 10,000 neurons"), "daily_limit");
  assert.equal(code("3040: Capacity temporarily exceeded, please try again."), "rate_limited");
  assert.equal(code("5035: This model requires a Workers Paid plan"), "not_free");
  assert.equal(code("5028: model was deprecated on 2026-11-20"), "model_gone");
  assert.equal(code("something odd"), "provider_down");
});

test("Gemini lists only free models this key can use", async (t) => {
  mockFetch(t, [[/\/models$/, () => reply({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-4-carbon" }] })]]);
  const { models } = await gemini.default.connect({ GEMINI_API_KEY: "g" });
  assert.deepEqual(models.map((m) => m.id), ["gemini-3.8-flash"]);
  assert.equal(gemini.mapError(400, [{ error: { message: "API key not valid" } }]).code, "bad_key");
  assert.equal(gemini.mapError(429, { error: { details: [{ quotaId: "GenerateRequestsPerDayPerProject" }] } }).code, "daily_limit");
});

test("Cloudflare AI can be switched off and runs with a token limit", async () => {
  assert.equal(workersAi.default.isConfigured({ AI: {}, WORKERS_AI: "off" }), false);
  let sent;
  const e = { ...env, AI: { run: async (model, input) => { sent = { model, input }; return new Response("data: {}\n\n").body; } } };
  const response = await post("/api/chat", { model: "workers-ai/@cf/openai/gpt-oss-120b", messages, maxTokens: 999_999 }, e);
  assert.equal(response.status, 200);
  assert.equal(sent.model, "@cf/openai/gpt-oss-120b");
  assert.equal(sent.input.max_tokens, 4096);
});

test("malformed chat requests are rejected", async (t) => {
  const calls = mockFetch(t, []);
  const model = "openrouter/a/b:free";
  for (const body of [{}, { model }, { model, messages: [] }, { model, messages: [{ role: "tool", content: "x" }] }, { model: "nope/x", messages }, { model, messages: [{ role: "user", content: "x".repeat(170_000) }] }]) {
    assert.ok((await post("/api/chat", body)).status >= 400);
  }
  assert.equal(calls.length, 0);
});
