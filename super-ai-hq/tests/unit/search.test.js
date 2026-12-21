import test from "node:test";
import assert from "node:assert/strict";
import { cleanPlan, research } from "../../server/search/index.js";
import { keywords } from "../../server/search/wikipedia.js";
import { mockFetch, reply } from "./helpers.js";

const page = (index, title) => ({ index, title, canonicalurl: `https://en.wikipedia.org/wiki/${title}`, extract: `About ${title}.` });

test("questions are reduced to useful search words", () => {
  assert.deepEqual(keywords("What is the best way to store solar energy at home?"), ["way", "store", "solar", "energy", "home"]);
  assert.deepEqual(keywords("the of and"), []);
});

test("sources are numbered once and duplicates dropped", async (t) => {
  mockFetch(t, [
    [/tavily/, () => reply({ results: [{ title: "T", url: "https://en.wikipedia.org/wiki/A", content: "x", published_date: "2026-12-01" }, { title: "Bad", url: "javascript:alert(1)", content: "x" }] })],
    [/wikipedia/, () => reply({ query: { pages: [page(2, "Solar_energy"), page(1, "A")] } })],
  ]);
  const { sources, warnings } = await research({ TAVILY_API_KEY: "k" }, "solar energy storage", { topics: ["Solar_energy", "A"] });
  assert.deepEqual(sources.map((s) => [s.n, s.title]), [[1, "T"], [2, "Solar_energy"]]);
  assert.deepEqual(warnings, []);
});

test("a failed engine is reported, not hidden", async (t) => {
  mockFetch(t, [[/tavily/, () => reply({}, 500)], [/wikipedia/, () => reply({ query: { pages: [page(1, "A"), page(2, "B")] } })]]);
  const { sources, warnings } = await research({ TAVILY_API_KEY: "k" }, "solar energy", { topics: ["A", "B"] });
  assert.equal(sources.length, 2);
  assert.match(warnings[0], /Tavily/);
});

test("planned topics are looked up in one request, in order, following renames", async (t) => {
  const calls = mockFetch(t, [[/titles=/, () => reply({ query: {
    redirects: [{ from: "Automobile", to: "Car" }],
    pages: [page(0, "Depreciation"), page(0, "Car"), { title: "Nonsense page", missing: true }, { ...page(0, "Mercury"), pageprops: { disambiguation: "" } }],
  } })]]);
  const { sources } = await research({}, "Should I replace it?", { topics: ["Automobile", "Nonsense page", "Depreciation", "Mercury"] });
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).searchParams.get("titles"), "Automobile|Nonsense page|Depreciation|Mercury");
  assert.deepEqual(sources.map((s) => s.title), ["Car", "Depreciation"]);
});

test("a title that doesn't exist is searched for instead", async (t) => {
  mockFetch(t, [
    [/titles=/, () => reply({ query: { pages: [{ title: "4-day week", missing: true }] } })],
    [/gsrsearch=4-day/, () => reply({ query: { pages: [page(1, "Four-day_workweek")] } })],
  ]);
  const { sources } = await research({}, "Is a 4-day week good?", { topics: ["4-day week"] });
  assert.deepEqual(sources.map((s) => s.title), ["Four-day_workweek"]);
});

test("without a plan, pages that are not about the question are left out", async (t) => {
  mockFetch(t, [[/wikipedia/, () => reply({ query: { pages: [page(1, "Jessi_Combs"), { ...page(2, "Car_repair"), extract: "Repairing an old car." }] } })]]);
  const { sources } = await research({}, "repairing an old car");
  assert.deepEqual(sources.map((s) => s.title), ["Car_repair"]);
});

test("a plan from a model is limited and cleaned", () => {
  assert.deepEqual(cleanPlan({ query: "  a \n b ", topics: ["A|B", "", 5, "x".repeat(500), "A B", "c", "d", "e"] }), { query: "a b", topics: ["A B", "x".repeat(80), "c", "d"] });
  assert.deepEqual(cleanPlan({ topics: "not a list" }), { query: "", topics: [] });
  assert.deepEqual(cleanPlan(), { query: "", topics: [] });
});

test("if every search fails there is an error, never made-up sources", async (t) => {
  mockFetch(t, [[/./, () => reply({}, 503)]]);
  await assert.rejects(research({}, "solar energy"), { code: "search_down" });
});
