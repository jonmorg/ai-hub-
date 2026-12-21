import test from "node:test";
import assert from "node:assert/strict";
import { createTurn, markInterrupted, Orchestrator, planRequests } from "../../public/js/orchestrator.js";

const seats = ["one", "two", "three"].map((name) => ({ ref: `p/${name}`, modelName: name, lens: "" }));
const fail = (code, partialText) => Object.assign(new Error(`failed: ${code}`), { code, partialText });

function setup(mode, { behave = () => "ok", research = false, search, writer = 0 } = {}) {
  const asked = [];
  const ledger = [];
  const orchestrator = new Orchestrator({
    ask: async ({ model, messages, signal, onText }) => {
      const stage = messages[0].content.startsWith("You plan searches") ? "search" : messages[0].content.startsWith("You are reviewing") ? "critique" : messages[0].content.startsWith("You write the final") ? "final" : "answer";
      asked.push({ model, stage, messages });
      await new Promise((r) => setTimeout(r, 2));
      if (signal?.aborted) throw fail("stopped");
      const result = behave(model, stage);
      if (result instanceof Error) throw result;
      onText(result);
      return { text: result, model, usage: { input: 1, output: 1, cost: 0 }, truncated: false };
    },
    search: search || (async () => ({ sources: [], warnings: [] })),
    onRequest: (entry) => ledger.push(entry),
  });
  const turn = createTurn({ id: "t", question: "Why?", mode, research, seats: mode === "ask" ? seats.slice(0, 1) : seats, writer });
  return { orchestrator, turn, asked, ledger };
}
const stages = (asked) => asked.reduce((n, a) => ({ ...n, [a.stage]: (n[a.stage] || 0) + 1 }), {});

test("each mode uses exactly the number of requests it promised", async () => {
  for (const [mode, expected] of [["ask", { answer: 1 }], ["compare", { answer: 3 }], ["combine", { answer: 3, final: 1 }], ["debate", { answer: 3, critique: 3, final: 1 }]]) {
    const { orchestrator, turn, asked, ledger } = setup(mode);
    await orchestrator.runTurn(turn, []);
    assert.deepEqual(stages(asked), expected, mode);
    assert.equal(asked.length, planRequests(mode, turn.seats.length), mode);
    assert.equal(ledger.length, asked.length, "every request is counted");

    const researched = setup(mode, { research: true });
    await researched.orchestrator.runTurn(researched.turn, []);
    assert.equal(researched.asked.length, planRequests(mode, researched.turn.seats.length, true), `${mode} with research`);
    assert.equal(researched.ledger.length, researched.asked.length);
  }
});

test("a model plans the search, using the earlier chat; anything off-format is never searched for", async () => {
  const run = async (reply, earlier = []) => {
    const searches = [];
    const search = async (request) => { searches.push(request); return { sources: [], warnings: [] }; };
    const it = setup("compare", { research: true, search, behave: (m, stage) => (stage === "search" ? reply : "ok") });
    await it.orchestrator.runTurn(it.turn, earlier);
    assert.ok(it.turn.answers.every((a) => a.status === "done"));
    return { searches, ...it };
  };
  const first = setup("ask", { behave: () => "Heat pumps work in winter." });
  await first.orchestrator.runTurn(first.turn, []);

  const good = await run('WEB: "heat pump" running costs\n- TOPIC: **Heat pump**\nTOPIC: 2022 energy crisis\nGood luck!', [first.turn]);
  assert.deepEqual(good.searches, [{ question: "Why?", plan: { query: "heat pump running costs", topics: ["Heat pump", "2022 energy crisis"] } }]);
  assert.match(good.asked[0].messages.at(-1).content, /Heat pumps work in winter\./);

  assert.deepEqual((await run("## Why the basics matter\n| Reason | Gain |")).searches, [{ question: "Why?", plan: null }]);
  assert.deepEqual((await run(fail("rate_limited"))).searches, [{ question: "Why?", plan: null }]);
  const none = await run("NONE");
  assert.deepEqual(none.searches, []);
  assert.equal(none.turn.research.status, "done");
});

test("models are asked at the same time", async () => {
  let active = 0, peak = 0;
  const orchestrator = new Orchestrator({
    ask: async () => { peak = Math.max(peak, ++active); await new Promise((r) => setTimeout(r, 5)); active--; return { text: "x" }; },
    search: async () => ({}),
  });
  await orchestrator.runTurn(createTurn({ id: "t", question: "q", mode: "compare", seats }), []);
  assert.equal(peak, 3);
});

test("a failed model is left out of the debate and named as missing", async () => {
  const { orchestrator, turn, asked } = setup("debate", { behave: (m) => (m === "p/two" ? fail("rate_limited") : `text from ${m}`) });
  await orchestrator.runTurn(turn, []);
  assert.equal(turn.answers[1].status, "error");
  assert.equal(turn.answers[1].text, "", "no invented text for a model that did not answer");
  assert.deepEqual(turn.critiques.map((c) => c.seat), [0, 2]);
  assert.deepEqual(turn.final.basedOn, [0, 2]);
  assert.deepEqual(turn.final.missing, [1]);
  assert.ok(!asked.some((a) => a.stage !== "answer" && a.model === "p/two"));
});

test("a half-finished answer is kept on screen but not used as evidence", async () => {
  const { orchestrator, turn, asked } = setup("combine", { behave: (m, s) => (m === "p/three" && s === "answer" ? fail("connection", "HALF") : "ok") });
  await orchestrator.runTurn(turn, []);
  assert.equal(turn.answers[2].status, "partial");
  assert.equal(turn.answers[2].text, "HALF");
  assert.ok(!asked.find((a) => a.stage === "final").messages[1].content.includes("HALF"));
});

test("with fewer than two answers there is no fake synthesis", async () => {
  for (const working of [["p/one"], []]) {
    const { orchestrator, turn, asked } = setup("debate", { behave: (m) => (working.includes(m) ? "ok" : fail("provider_down")) });
    await orchestrator.runTurn(turn, []);
    assert.equal(turn.final, null);
    assert.equal(asked.length, 3, "no quota wasted");
    assert.ok(turn.notice);
  }
});

test("if the writer is unavailable another model writes, and the switch is recorded", async () => {
  const { orchestrator, turn } = setup("combine", { behave: (m, s) => (m === "p/one" && s === "final" ? fail("rate_limited") : "ok") });
  await orchestrator.runTurn(turn, []);
  assert.equal(turn.final.status, "done");
  assert.equal(turn.final.seat, 1);
  assert.equal(turn.final.switchedFrom, 0);
});

test("stopping ends the run without starting later stages", async () => {
  const { orchestrator, turn, asked } = setup("debate");
  const controller = new AbortController();
  const run = orchestrator.runTurn(turn, [], controller.signal);
  controller.abort();
  await run;
  assert.equal(asked.length, 3);
  assert.ok(turn.answers.every((a) => a.status === "stopped"));
  assert.equal(turn.final, null);
});

test("sources reach every stage; a failed search is shown and models are told to cite nothing", async () => {
  const source = { n: 1, title: "Page", url: "https://e.org/p", excerpt: "Fact." };
  const good = setup("debate", { research: true, search: async () => ({ sources: [source], warnings: [] }) });
  await good.orchestrator.runTurn(good.turn, []);
  assert.ok(good.asked.filter((a) => a.stage !== "search").every((a) => a.messages.at(-1).content.includes("https://e.org/p")));

  const bad = setup("compare", { research: true, search: async () => { throw fail("search_down"); } });
  await bad.orchestrator.runTurn(bad.turn, []);
  assert.equal(bad.turn.research.status, "error");
  assert.ok(bad.asked.filter((a) => a.stage !== "search").every((a) => a.messages[0].content.includes("You were given no sources")));
  assert.ok(bad.turn.answers.every((a) => a.status === "done"));
});

test("a retry updates one answer and marks the final answer out of date", async () => {
  let broken = true;
  const { orchestrator, turn } = setup("combine", { behave: (m) => (m === "p/two" && broken ? fail("rate_limited") : "ok") });
  await orchestrator.runTurn(turn, []);
  broken = false;
  await orchestrator.retry(turn, "answer", turn.answers[1], []);
  assert.equal(turn.answers[1].status, "done");
  assert.equal(turn.final.stale, true);
  await orchestrator.retry(turn, "final", turn.final, []);
  assert.equal(turn.final.stale, false);
  assert.deepEqual(turn.final.basedOn, [0, 1, 2]);
});

test("follow-up questions carry the earlier final answer", async () => {
  const first = setup("combine", { behave: (m, s) => (s === "final" ? "AGREED" : "ok") });
  await first.orchestrator.runTurn(first.turn, []);
  const second = setup("ask");
  await second.orchestrator.runTurn(second.turn, [first.turn]);
  assert.deepEqual(second.asked[0].messages.slice(1).map((m) => m.content), ["Why?", "AGREED", "Why?"]);
});

test("runs cut off by closing the app are reported as interrupted", () => {
  const turn = createTurn({ id: "t", question: "q", mode: "debate", research: true, seats });
  turn.answers[0].status = "done";
  turn.answers[1] = { ...turn.answers[1], status: "running", text: "some" };
  markInterrupted(turn);
  assert.deepEqual(turn.answers.map((a) => a.status), ["done", "partial", "error"]);
  assert.equal(turn.research.status, "error");
});
