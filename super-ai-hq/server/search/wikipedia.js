// Wikipedia: free, no key. Good for background facts, not for news.

import { fetchWithTimeout } from "../http.js";

const STOP_WORDS = new Set(("a an and are as at be been but by can could did do does for from get had has have how i if in into is it its " +
  "just me my of on or our should so than that the their them then there these they this to us was we were what when where which who why " +
  "will with would you your about best explain tell compare versus vs give please between better good make need want pros cons").split(" "));

// Only used when no model planned the search: the meaningful words of the question.
export function keywords(question, max = 6) {
  const words = question.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];
  return [...new Set(words.filter((w) => w.length > 1 && !STOP_WORDS.has(w)))].slice(0, max);
}

async function pages(env, params) {
  const url = `${env.WIKIPEDIA_BASE_URL || "https://en.wikipedia.org/w/api.php"}?${new URLSearchParams({
    action: "query", format: "json", formatversion: "2", prop: "extracts|info|pageprops", ppprop: "disambiguation",
    exintro: "1", explaintext: "1", exlimit: "max", exchars: "1100", inprop: "url", ...params,
  })}`;
  const ask = () => fetchWithTimeout(url, { headers: { "user-agent": "SuperAIHQ/1.0 (personal research assistant)" } }, 12_000);
  let response = await ask();
  if (response.status === 429) { // asked too fast: wait a moment, once
    await new Promise((resolve) => setTimeout(resolve, 1500));
    response = await ask();
  }
  if (!response.ok) throw new Error(`Wikipedia returned ${response.status}`);
  return (await response.json()).query || {};
}

const usable = (page) => !page.missing && page.extract?.trim() && !page.pageprops; // pageprops marks "may refer to" pages
const toSource = (p) => ({ title: p.title, url: p.canonicalurl || p.fullurl, excerpt: p.extract.trim(), date: null, engine: "Wikipedia" });
const search = async (env, text, limit) => ((await pages(env, { generator: "search", gsrsearch: text, gsrlimit: String(limit) })).pages || [])
  .filter(usable).sort((a, b) => a.index - b.index);

// Looks up article titles suggested by a model, all in one request. Titles that
// don't exist are searched for once, since the model may have the name slightly wrong.
async function lookUp(env, topics, limit) {
  const { pages: found = [], normalized = [], redirects = [] } = await pages(env, { titles: topics.join("|"), redirects: "1" });
  const renamed = new Map([...normalized, ...redirects].map(({ from, to }) => [from, to]));
  const finalTitle = (title) => { let t = title; for (let i = 0; i < 3 && renamed.has(t); i++) t = renamed.get(t); return t; };
  const byTitle = new Map(found.filter(usable).map((p) => [p.title, p]));
  const missed = topics.filter((t) => !byTitle.has(finalTitle(t)));
  const ordered = topics.map((t) => byTitle.get(finalTitle(t))).filter(Boolean);
  if (missed.length && ordered.length < 2) ordered.push(...await search(env, missed[0], 2));
  return [...new Map(ordered.map((p) => [p.title, p])).values()].slice(0, limit);
}

// Pages that only mention the words in passing are worse than no pages.
async function byKeywords(env, question, limit) {
  const terms = keywords(question);
  if (!terms.length) return [];
  const about = (page) => {
    const title = page.title.toLowerCase();
    const text = `${title} ${page.extract.toLowerCase()}`;
    return terms.some((t) => title.includes(t)) && terms.filter((t) => text.includes(t)).length * 2 >= terms.length;
  };
  return (await search(env, terms.join(" "), limit)).filter(about);
}

export default {
  id: "wikipedia",
  label: "Wikipedia",
  isConfigured: () => true,
  async search(env, { question, topics }, limit) {
    return (topics.length ? await lookUp(env, topics, limit) : await byKeywords(env, question, limit)).map(toSource);
  },
};
