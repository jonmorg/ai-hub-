import test from "node:test";
import assert from "node:assert/strict";
import { SseParser, stripThinking } from "../../public/js/sse.js";
import { streamChat } from "../../public/js/api.js";
import { mockFetch, reply, sse } from "./helpers.js";

const ask = (over = {}) => streamChat({ model: "m", messages: [], ...over });

test("events survive being split at any byte, including inside emoji", async (t) => {
  const bytes = new TextEncoder().encode(': keep-alive\r\n\r\ndata: {"choices":[{"delta":{"content":"Hé 🚀"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"!"}}]}\n\ndata: [DONE]\n\n');
  for (let size = 1; size < 12; size++) {
    mockFetch(t, [[/chat/, () => new Response(new ReadableStream({
      start(c) { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size)); c.close(); },
    }))]]);
    assert.equal((await ask()).text, "Hé 🚀!");
  }
});

test("a missing final blank line does not lose the last words", () => {
  const parser = new SseParser();
  assert.deepEqual([...parser.feed("data: a"), ...parser.flush()], ["a"]);
});

test("reads OpenAI-style and older Cloudflare streams, with usage", async (t) => {
  mockFetch(t, [[/chat/, () => sse({ response: "Hi " }, { response: "there" }, { response: "", usage: { prompt_tokens: 5, completion_tokens: 2 } }, "[DONE]")]]);
  const result = await ask();
  assert.equal(result.text, "Hi there");
  assert.deepEqual(result.usage, { input: 5, output: 2, cost: 0 });
});

test("private reasoning is removed", () => {
  assert.equal(stripThinking("<think>hmm</think>\n\nAnswer"), "Answer");
  assert.equal(stripThinking("hmm, no opening tag</think>Answer"), "Answer");
  assert.equal(stripThinking("<think>still going"), "");
  assert.equal(stripThinking("Plain"), "Plain");
});

test("an empty reply is an error, not a blank answer", async (t) => {
  mockFetch(t, [[/chat/, () => sse({ choices: [{ delta: { reasoning: "thinking" }, finish_reason: "length" }] }, "[DONE]")]]);
  await assert.rejects(ask(), { code: "empty" });
});

test("an error in the middle of an answer keeps the part already written", async (t) => {
  mockFetch(t, [[/chat/, () => sse({ choices: [{ delta: { content: "Part" } }] }, { error: { code: 429, message: "busy" } })]]);
  await assert.rejects(ask(), (e) => e.code === "rate_limited" && e.partialText === "Part");
});

test("server errors keep their code and wait time; network loss is explained", async (t) => {
  mockFetch(t, [[/chat/, () => reply({ error: { code: "daily_limit", message: "used up", retryAfter: 60 } }, 429)]]);
  await assert.rejects(ask(), { code: "daily_limit", retryAfter: 60 });
  mockFetch(t, [[/chat/, () => { throw new TypeError("Load failed"); }]]);
  await assert.rejects(ask(), { code: "connection" });
});

test("stop is reported as stopped", async (t) => {
  const controller = new AbortController();
  mockFetch(t, [[/chat/, (_, init) => new Promise((_, no) => init.signal.addEventListener("abort", () => no(new DOMException("x", "AbortError"))))]]);
  const pending = ask({ signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: "stopped" });
});
