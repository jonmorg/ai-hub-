import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeUsage, utcDay } from "../../public/js/usage.js";
import { checkBackup } from "../../public/js/store.js";
import { createTurn, Orchestrator } from "../../public/js/orchestrator.js";

const seat = (ref) => ({ dept: "gpt", short: "Strategy", lens: "Focus.", ref, modelName: ref, maker: "M", provider: "p" });

test("usage adds up per model, per day and per provider", () => {
  const models = [{ ref: "workers-ai/a", neurons: [10_000, 20_000] }];
  const entry = (over) => ({ ref: "workers-ai/a", modelName: "A", provider: "workers-ai", day: "2026-12-20", ok: true, input: 1000, output: 500, cost: 0, ...over });
  const { rows, today, neurons, cost } = summarizeUsage([
    entry(), entry({ neurons: 7.5, input: 0, output: 0 }), entry({ ok: false, input: null, output: null }), entry({ day: "2026-12-19" }),
    entry({ ref: "openrouter/b", modelName: "B", provider: "openrouter", cost: 0.02 }),
  ], models, "2026-12-20");
  assert.deepEqual(rows, [{ name: "A", requests: 4, failed: 1, tokens: 3000 }, { name: "B", requests: 1, failed: 0, tokens: 1500 }]);
  assert.deepEqual(today, { "workers-ai": 3, openrouter: 1 });
  assert.equal(neurons, 27.5); // 7.5 as reported, plus 1000 in at 10,000 and 500 out at 20,000 per million
  assert.equal(cost, 0.02);
});

test("the usage day changes at midnight UTC, when free allowances reset", () => {
  assert.equal(utcDay(Date.parse("2026-12-20T23:59:59Z")), "2026-12-20");
  assert.equal(utcDay(Date.parse("2026-12-21T00:00:00Z")), "2026-12-21");
});

test("a backup keeps good items and drops damaged ones", () => {
  const turn = createTurn({ id: "t", question: "Q", mode: "debate", research: true, seats: [seat("p/a"), seat("p/b")] });
  const good = { id: "c", title: "T", updatedAt: 1, turns: [turn] };
  const result = checkBackup({ app: "super-ai-hq", data: {
    conversations: [good, null, { id: "x" }, { ...good, id: "y", turns: [{ ...turn, answers: [{ seat: 9, status: "done", text: "" }] }] },
      { ...good, id: "z", turns: [{ ...turn, research: { ...turn.research, plan: { topics: "x" } } }] }],
    saved: [{ id: "s", question: "Q", text: "A", by: "M", createdAt: 1, sources: [] }, { id: "s2", question: 5 },
      { id: "s3", question: "Q", text: "[1]", by: "M", createdAt: 1, sources: [{ n: 1, title: "T", url: "javascript:alert(1)" }] }],
    usage: "not a list",
  } });
  assert.deepEqual(result.conversations.map((c) => c.id), ["c"]);
  assert.deepEqual(result.saved.map((s) => s.id), ["s"]);
  assert.deepEqual(result.usage, []);
  assert.throws(() => checkBackup({ app: "other" }), /not a Super AI HQ backup/);
  assert.throws(() => checkBackup(null), /not a Super AI HQ backup/);
});

test("the 'only one model answered' notice goes away once a retry succeeds", async () => {
  let broken = true;
  const ask = async ({ model }) => { if (broken && model === "p/b") throw Object.assign(new Error("busy"), { code: "rate_limited" }); return { text: "ok" }; };
  const orchestrator = new Orchestrator({ ask });
  const turn = createTurn({ id: "t", question: "Q", mode: "combine", seats: [seat("p/a"), seat("p/b")] });
  await orchestrator.runTurn(turn, []);
  assert.match(turn.notice, /Only one model answered/);
  assert.equal(turn.final, null);
  broken = false;
  await orchestrator.retry(turn, "answer", turn.answers[1], []);
  assert.equal(turn.notice, null);
});
