// A small, safe Markdown renderer. Model output is untrusted, so all text is
// escaped first and only a fixed set of tags is ever produced.

import { replaceCitations } from "./citations.js";

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (url) => (/^https?:\/\/[^\s"'<>]+$/i.test(url) ? url : null);

function inline(raw, sources) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  const link = (url, label) => `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;

  let text = raw.replace(/\u0000/g, "").replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, code) => keep(`<code>${escapeHtml(code.trim())}</code>`));
  text = escapeHtml(text).replace(/&lt;br\s*\/?&gt;/gi, "<br>"); // models use <br> inside tables
  text = text.replace(/!?\[([^\]\n]+)\]\((\S+?)(?:\s+&quot;.*?&quot;)?\)/g, (whole, label, url) => (safeUrl(url) ? keep(link(url, label)) : label));
  text = replaceCitations(text, sources, (numbers) => keep(numbers.map((n) => {
    const source = sources.find((s) => s.n === n);
    return source && safeUrl(source.url)
      ? `<a class="cite" href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer" aria-label="Source ${n}: ${escapeHtml(source.title)}">${n}</a>`
      : `<span class="cite cite-bad" title="No such source">${n}?</span>`;
  }).join("")));
  text = text.replace(/https?:\/\/(?:(?!&quot;|&lt;|&gt;|&#39;)[^\s\u0000])+/g, (url) => {
    const end = url.match(/[.,;:!?)\]*_]+$/)?.[0] || "";
    const address = url.slice(0, url.length - end.length);
    return safeUrl(address) ? keep(link(address, address)) + end : url;
  });
  text = text
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "<strong>$2</strong>")
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  // Kept pieces can contain other kept pieces (code inside a link label).
  for (let i = 0; i < 3 && text.includes("\u0000"); i++) text = text.replace(/\u0000(\d+)\u0000/g, (_, n) => kept[n] ?? "");
  return text;
}

const MAX_DEPTH = 6;
const ITEM = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/;
const TABLE_LINE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

function list(lines, sources, depth) {
  const items = [];
  const indent = lines[0].match(ITEM)[1].length;
  const ordered = /\d/.test(lines[0].match(ITEM)[2]);
  for (const line of lines) {
    const match = line.match(ITEM);
    if (match && match[1].length <= indent + 1) items.push({ text: match[3], rest: [] });
    else items.at(-1).rest.push(line);
  }
  const start = ordered ? Number.parseInt(lines[0].match(ITEM)[2], 10) : 1;
  const body = items.map(({ text, rest }) => {
    const nested = rest.findIndex((l) => ITEM.test(l));
    const more = (nested === -1 ? rest : rest.slice(0, nested)).map((l) => l.trim()).filter(Boolean);
    const sub = nested === -1 ? "" : depth >= MAX_DEPTH ? ` ${inline(rest.slice(nested).join(" "), sources)}` : list(rest.slice(nested), sources, depth + 1);
    return `<li>${inline([text, ...more].join(" "), sources)}${sub}</li>`;
  }).join("");
  return ordered ? `<ol${start > 1 ? ` start="${start}"` : ""}>${body}</ol>` : `<ul>${body}</ul>`;
}

export function renderMarkdown(source, sources = [], depth = 0) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
      i++;
      out.push(`<pre tabindex="0"><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const heading = line.match(HEADING);
    if (heading) {
      // One level for all: answers sit under an "Answers" heading, whatever level the model picked.
      out.push(`<h4>${inline(heading[2], sources)}</h4>`);
      i++;
      continue;
    }
    if (RULE.test(line)) { out.push("<hr>"); i++; continue; }
    if (/^\s*>/.test(line) && depth < MAX_DEPTH) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${renderMarkdown(quote.join("\n"), sources, depth + 1)}</blockquote>`);
      continue;
    }
    if (line.includes("|") && TABLE_LINE.test(lines[i + 1] || "") && lines[i + 1].includes("-") && cells(line).length === cells(lines[i + 1]).length) {
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(`<div class="table-scroll" tabindex="0"><table><thead><tr>${head.map((c) => `<th>${inline(c, sources)}</th>`).join("")}</tr></thead><tbody>${
        rows.map((r) => `<tr>${head.map((_, n) => `<td>${inline(r[n] || "", sources)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (ITEM.test(line)) {
      const block = [];
      const firstOrdered = /\d/.test(line.match(ITEM)[2]);
      const firstIndent = line.match(ITEM)[1].length;
      while (i < lines.length) {
        const current = lines[i];
        const match = current.match(ITEM);
        if (match) {
          if (block.length && match[1].length <= firstIndent + 1 && /\d/.test(match[2]) !== firstOrdered) break;
          block.push(current);
        } else if (!current.trim()) {
          const next = lines[i + 1] || "";
          if (!ITEM.test(next) && !/^\s{2,}\S/.test(next)) break;
        } else if (/^\s{2,}\S/.test(current) || (lines[i - 1]?.trim() && !HEADING.test(current) && !/^\s*(```|~~~|>)/.test(current))) block.push(current);
        else break;
        i++;
      }
      out.push(list(block, sources, depth));
      continue;
    }
    const paragraph = [];
    do paragraph.push(lines[i++].trim());
    while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|>)/.test(lines[i]) && !HEADING.test(lines[i]) && !RULE.test(lines[i]) && !ITEM.test(lines[i]));
    out.push(`<p>${paragraph.map((l) => inline(l, sources)).join("<br>")}</p>`);
  }
  return out.join("");
}
