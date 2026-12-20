import test from "node:test";
import assert from "node:assert/strict";
import { research } from "../../server/search/index.js";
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
    [/wikipedia/, () => reply({ query: { pages: [page(2, "B"), page(1, "A")] } })],
  ]);
  const { sources, warnings } = await research({ TAVILY_API_KEY: "k" }, "solar energy storage");
  assert.deepEqual(sources.map((s) => [s.n, s.title]), [[1, "T"], [2, "B"]]);
  assert.deepEqual(warnings, []);
});

test("a failed engine is reported, not hidden", async (t) => {
  mockFetch(t, [[/tavily/, () => reply({}, 500)], [/wikipedia/, () => reply({ query: { pages: [page(1, "A"), page(2, "B")] } })]]);
  const { sources, warnings } = await research({ TAVILY_API_KEY: "k" }, "solar energy");
  assert.equal(sources.length, 2);
  assert.match(warnings[0], /Tavily/);
});

test("if every search fails there is an error, never made-up sources", async (t) => {
  mockFetch(t, [[/./, () => reply({}, 503)]]);
  await assert.rejects(research({}, "solar energy"), { code: "search_down" });
});
