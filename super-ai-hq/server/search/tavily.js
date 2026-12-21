// Tavily: whole-web search with dates (optional). Free plan: 1,000 searches a month, no card.

import { fetchWithTimeout } from "../http.js";

export default {
  id: "tavily",
  label: "Web search (Tavily)",
  isConfigured: (env) => Boolean(env.TAVILY_API_KEY),
  async search(env, { question, query }, limit) {
    const response = await fetchWithTimeout(`${env.TAVILY_BASE_URL || "https://api.tavily.com"}/search`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.TAVILY_API_KEY}`, "content-type": "application/json" },
      // One search per question: "basic" costs one credit, deeper searches cost more.
      body: JSON.stringify({ query: (query || question).slice(0, 380), search_depth: "basic", max_results: limit, include_published_date: true }),
    }, 20_000);
    if (!response.ok) throw new Error(`Tavily returned ${response.status}`);
    const { results = [] } = await response.json();
    return results
      .filter((r) => /^https?:\/\//.test(r.url) && r.content)
      .map((r) => ({ title: r.title || r.url, url: r.url, excerpt: String(r.content).slice(0, 1100), date: r.published_date || null, engine: "Tavily" }));
  },
};
