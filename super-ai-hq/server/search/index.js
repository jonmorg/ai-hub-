// Research sources. Results are numbered here, once, so a citation like [2]
// always points at a page that was really retrieved.

import tavily from "./tavily.js";
import wikipedia from "./wikipedia.js";
import { AppError } from "../http.js";

const engines = [tavily, wikipedia];
const MAX_SOURCES = 6;

export const searchStatus = (env) => engines.map((e) => ({ id: e.id, label: e.label, configured: e.isConfigured(env) }));

// The plan comes from a model, so treat it as untrusted text. "|" separates
// titles in Wikipedia's API, so it can't be part of one.
export function cleanPlan({ query, topics } = {}) {
  const tidy = (text, max) => (typeof text === "string" ? text.replace(/[\s|]+/g, " ").trim().slice(0, max) : "");
  return {
    query: tidy(query, 200),
    topics: [...new Set((Array.isArray(topics) ? topics : []).map((t) => tidy(t, 80)).filter(Boolean))].slice(0, 4),
  };
}

export async function research(env, question, plan) {
  const request = { question, ...cleanPlan(plan) };
  const active = engines.filter((e) => e.isConfigured(env));
  // With web search on, Wikipedia only tops it up.
  const limits = active.length > 1 ? [4, 2] : [5];
  const settled = await Promise.allSettled(active.map((e, i) => e.search(env, request, limits[i])));

  const warnings = [];
  const seen = new Set();
  const sources = [];
  settled.forEach((result, i) => {
    if (result.status === "rejected") {
      console.error(`Search failed (${active[i].id}):`, result.reason?.message);
      warnings.push(`${active[i].label} was unavailable.`);
      return;
    }
    for (const source of result.value) {
      if (seen.has(source.url) || sources.length >= MAX_SOURCES) continue;
      seen.add(source.url);
      sources.push({ n: sources.length + 1, ...source });
    }
  });
  if (settled.every((r) => r.status === "rejected")) {
    throw new AppError("search_down", "Search is unavailable right now, so there are no sources to cite.", { status: 502 });
  }
  return { sources, warnings, retrievedAt: new Date().toISOString() };
}
