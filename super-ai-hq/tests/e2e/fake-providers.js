// Stand-ins for OpenRouter, Cloudflare AI and Wikipedia, used ONLY by the tests.
// Nothing in public/ or server/ imports this file, so the real app can never
// show these made-up answers.
//
// A question can contain commands that make a model misbehave:
//   {glm:busy} {glm:busy-once} {glm:cut} {glm:daily} {gpt:slow} {qwen:evil}

import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const FREE = { prompt: "0", completion: "0" };
const model = (id, name, pricing = FREE) => ({
  id, name, pricing, context_length: 131072,
  architecture: { input_modalities: ["text"], output_modalities: ["text"] },
});
const MODELS = [
  model("z-ai/glm-5.3:free", "Z.ai: GLM 5.3 (free)"),
  model("nvidia/nemotron-3-ultra-550b:free", "NVIDIA: Nemotron 3 Ultra (free)"),
  model("google/gemma-4-31b-it:free", "Google: Gemma 4 31B (free)"),
  model("prime/intellect-4:free", "Prime Intellect: INTELLECT-4 (free)"),
  model("openai/gpt-6", "OpenAI: GPT-6", { prompt: "0.00001", completion: "0.00003" }),
];

const BODY = {
  search: () => "WEB: pilot experiment basics\nTOPIC: Pilot experiment\nTOPIC: Planning",
  answer: (name) => `**Test answer from ${name}.** Start with the goal, then work back to the first step.\n\n- It costs less to try than to plan for months.\n- The main risk is stopping after the first setback.\n\n| Option | Cost |\n| --- | --- |\n| Small trial | Low |\n| Full launch | High |\n\nThis holds in most cases [1], though not all [9].\n\n${"A longer passage so the card has to be shortened on a phone screen. ".repeat(14)}`,
  critique: (name) => `### Errors and weak reasoning\n- Test critique from ${name}: answer A treats a guess as a fact.\n\n### Strongest point\n- Answer B names the real risk.`,
  final: (name) => `## Answer\nTest final answer from ${name}. Run a small trial first [1].\n\n## Where the models disagreed\n- A wanted speed; B wanted proof.\n\n## Unsupported claims\n- "Costs less to try" had no source.\n\n## Still uncertain or missing\n- Your budget.`,
};
const EVIL = `<img src=x onerror="window.hacked=1"><script>window.hacked=1</script> [click](javascript:window.hacked=1) <b>bold</b> ![x](https://evil.example/leak.png)`;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const busyOnce = new Set();
export const requests = []; // every model request the server really sent

function plan(id, messages) {
  const system = messages[0].content;
  const stage = /^You plan searches/.test(system) ? "search" : /^You write the final/.test(system) ? "final" : /^You are reviewing/.test(system) ? "critique" : "answer";
  const question = messages.at(-1).content;
  const command = [...question.matchAll(/\{([\w-]+):([\w-]+)\}/g)].find(([, who]) => id.includes(who))?.[2];
  requests.push({ id, stage, messages });
  return { stage, question, command };
}

function* pieces(text) { for (let i = 0; i < text.length; i += 40) yield text.slice(i, i + 40); }

async function* stream(id, name, { stage, command }, signal) {
  const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
  const text = command === "evil" ? EVIL : BODY[stage](name);
  if (command === "slow") await pause(1500);
  let sent = 0;
  for (const content of pieces(text)) {
    if (signal.aborted) return;
    yield event({ model: id, choices: [{ delta: { content } }] });
    sent += content.length;
    if (command === "cut" && sent > 120) { yield event({ error: { code: 502, message: "provider died" } }); return; }
    await pause(command === "slow" ? 60 : 4);
  }
  yield event({ model: id, choices: [{ delta: {}, finish_reason: "stop" }] });
  yield event({ choices: [], usage: { prompt_tokens: 300, completion_tokens: 200, cost: 0 } });
  yield "data: [DONE]\n\n";
}

// Cloudflare's env.AI binding.
export const fakeAI = {
  async run(id, { messages }) {
    const todo = plan(id, messages);
    if (todo.command === "daily") throw new Error("3036: you have used up your daily free allocation of 10,000 neurons");
    const control = new AbortController();
    const source = stream(id, id.split("/").at(-1), todo, control.signal);
    const encoder = new TextEncoder();
    return new ReadableStream({
      async pull(c) { const { done, value } = await source.next(); if (done) c.close(); else c.enqueue(encoder.encode(value)); },
      cancel() { control.abort(); },
    });
  },
};

export function startFakeProviders(port) {
  const used = () => requests.filter((r) => r.id.endsWith(":free")).length;
  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://fake");
    const json = (data, status = 200, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(data)); };
    if (url.pathname === "/or/models") return json({ data: MODELS });
    if (url.pathname === "/or/key") return json({ data: { free_model_daily_requests: { used: used(), limit: 1000, remaining: 1000 - used() }, usage: 0 } });
    if (url.pathname === "/wiki") {
      return json({ query: { pages: [
        { index: 1, title: "Pilot experiment", fullurl: "https://en.wikipedia.org/wiki/Pilot_experiment", extract: "A pilot experiment is a small-scale preliminary study.", touched: "2026-11-02T00:00:00Z" },
        { index: 2, title: "Planning", fullurl: "https://en.wikipedia.org/wiki/Planning", extract: "Planning is the process of thinking about required activities.", touched: "2026-10-12T00:00:00Z" },
      ] } });
    }
    if (url.pathname === "/or/chat/completions") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { model: id, messages } = JSON.parse(raw);
      const todo = plan(id, messages);
      const first = todo.command === "busy-once" && !busyOnce.has(todo.question);
      if (first) busyOnce.add(todo.question);
      if (todo.command === "busy" || first) return json({ error: { code: 429, message: "Rate limit exceeded: free-models-per-min" } }, 429, { "retry-after": "60" });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const control = new AbortController();
      res.on("close", () => control.abort());
      res.write(": OPENROUTER PROCESSING\n\n");
      for await (const part of stream(id, MODELS.find((m) => m.id === id).name.replace(/^.*: | \(free\)$/g, ""), todo, control.signal)) res.write(part);
      return res.end();
    }
    json({ error: { code: 404, message: "no such fake" } }, 404);
  }).listen(port, "127.0.0.1");
}

// Applies public/_headers the way Cloudflare Pages does, so tests run under the real security policy.
export function siteHeaders(path) {
  const [, ...lines] = readFileSync(path, "utf8").split("\n");
  return Object.fromEntries(lines.filter((l) => l.includes(":")).map((l) => { const i = l.indexOf(":"); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
}
