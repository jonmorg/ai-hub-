// Checks citations against the pages that were really retrieved.

const CITATION = /\[(\d{1,2}(?:\s*,\s*\d{1,2})*)\](?!\()/g;
const withoutCode = (text) => text.replace(/```[\s\S]*?(```|$)/g, "").replace(/`[^`\n]*`/g, "");
const bareUrl = (url) => url.replace(/[).,;:!?'"*_\]]+$/, "").replace(/^https?:\/\/(www\.)?/, "").replace(/[/#?]+$/, "").toLowerCase();

export function checkCitations(text, sources = []) {
  const clean = withoutCode(text);
  const known = new Set(sources.map((s) => s.n));
  const numbers = new Set([...clean.matchAll(CITATION)].flatMap((m) => m[1].split(",").map(Number)));
  const listed = new Set(sources.map((s) => bareUrl(s.url)));
  const links = new Set((clean.match(/https?:\/\/[^\s<>"]+/g) || []).map(bareUrl));
  return {
    cited: [...numbers].filter((n) => known.has(n)).sort((a, b) => a - b),
    invalid: [...numbers].filter((n) => !known.has(n)).sort((a, b) => a - b),
    unverifiedLinks: [...links].filter((url) => !listed.has(url)),
  };
}

export function citationWarning(text, sources, researched) {
  const { cited, invalid, unverifiedLinks } = checkCitations(text, sources);
  const parts = [];
  if (invalid.length) {
    const list = invalid.map((n) => `[${n}]`).join(", ");
    parts.push(researched ? `Cites ${list}, which is not one of the sources found.` : `Uses citation ${list}, but no search was run.`);
  }
  if (unverifiedLinks.length) parts.push("Contains links this app did not retrieve. Check them before trusting them.");
  if (researched && sources.length && !cited.length) parts.push("Cites none of the sources found.");
  return parts.join(" ") || null;
}
