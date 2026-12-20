// Wikipedia search: free, no key. Good for background facts, not for news.

import { fetchWithTimeout } from "../http.js";

const STOP_WORDS = new Set(("a an and are as at be been but by can could did do does for from get had has have how i if in into is it its " +
  "just me my of on or our should so than that the their them then there these they this to us was we were what when where which who why " +
  "will with would you your about best explain tell compare versus vs give please between better good make need want pros cons").split(" "));

// Wikipedia requires every word to match, so a whole question finds nothing.
// Keep the meaningful words only.
export function keywords(question, max = 6) {
  const words = question.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];
  return [...new Set(words.filter((w) => w.length > 1 && !STOP_WORDS.has(w)))].slice(0, max);
}

async function search(env, query, limit) {
  const base = env.WIKIPEDIA_BASE_URL || "https://en.wikipedia.org/w/api.php";
  const params = new URLSearchParams({
    action: "query", format: "json", formatversion: "2", generator: "search", gsrsearch: query, gsrlimit: String(limit),
    prop: "extracts|info", exintro: "1", explaintext: "1", exlimit: String(limit), exchars: "1100", inprop: "url",
  });
  const response = await fetchWithTimeout(`${base}?${params}`, { headers: { "user-agent": "SuperAIHQ/1.0 (personal research assistant)" } }, 12_000);
  if (!response.ok) throw new Error(`Wikipedia returned ${response.status}`);
  const pages = (await response.json()).query?.pages || [];
  return pages
    .sort((a, b) => a.index - b.index)
    .filter((p) => p.extract?.trim())
    .map((p) => ({ title: p.title, url: p.canonicalurl || p.fullurl, excerpt: p.extract.trim(), date: null, engine: "Wikipedia" }));
}

export default {
  id: "wikipedia",
  label: "Wikipedia",
  isConfigured: () => true,
  async search(env, question, limit) {
    const terms = keywords(question);
    if (!terms.length) return [];
    const strict = await search(env, terms.join(" "), limit);
    if (strict.length >= 2 || terms.length < 2) return strict;
    const loose = await search(env, terms.join(" OR "), limit);
    const seen = new Set(strict.map((r) => r.url));
    return [...strict, ...loose.filter((r) => !seen.has(r.url))].slice(0, limit);
  },
};
