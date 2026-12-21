// Checks citations against the pages that were really retrieved.

// Models write citations as [2], [1, 3], [1–4] and, for gpt-oss, 【2】 or 【2†L1-L5】.
const LIST = String.raw`\d{1,2}(?:\s*[,–-]\s*\d{1,2})*`;
const CITATION = new RegExp(`\\[(${LIST})\\](?!\\()|【(${LIST})(?:†[^】\\n]*)?】`, "g");

// Calls replace(numbers) for each citation. Without sources, [1-10] is more
// likely a range of numbers than a citation, so it is left alone.
export function replaceCitations(text, sources, replace) {
  return text.replace(CITATION, (whole, square, wide) => {
    const list = square || wide;
    if (square && /[–-]/.test(list) && !sources.length) return whole;
    const numbers = list.split(",").flatMap((part) => {
      const [from, to = from] = part.split(/[–-]/).map(Number);
      return to > from && to - from < 10 ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [...new Set([from, to])];
    });
    return replace([...new Set(numbers)]);
  });
}

const withoutCode = (text) => text.replace(/```[\s\S]*?(```|$)/g, "").replace(/`[^`\n]*`/g, "");
const bareUrl = (url) => url.replace(/[).,;:!?'"*_\]]+$/, "").replace(/^https?:\/\/(www\.)?/, "").replace(/[/#?]+$/, "").toLowerCase();

export function checkCitations(text, sources = []) {
  const clean = withoutCode(text);
  const known = new Set(sources.map((s) => s.n));
  const numbers = new Set();
  replaceCitations(clean, sources, (found) => { found.forEach((n) => numbers.add(n)); return ""; });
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
    const one = invalid.length === 1;
    parts.push(researched
      ? `Cites ${list}, which ${one ? "is" : "are"} not among the sources found.`
      : `Uses ${one ? "citation" : "citations"} ${list}, but no search was run.`);
  }
  if (unverifiedLinks.length) parts.push("Contains links this app did not retrieve. Check them before trusting them.");
  if (researched && sources.length && !cited.length) parts.push("Cites none of the sources found.");
  return parts.join(" ") || null;
}
