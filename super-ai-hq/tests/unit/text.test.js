import test from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown as md } from "../../public/js/markdown.js";
import { checkCitations, citationWarning } from "../../public/js/citations.js";

const sources = [{ n: 1, title: 'A "quoted" <title>', url: "https://e.org/a?x=1&y=2" }, { n: 2, title: "Bad", url: "javascript:alert(1)" }];

test("model output cannot inject HTML or scripts", () => {
  const attacks = [
    "<script>alert(1)</script>", '<img src=x onerror="alert(1)">', "[x](javascript:alert(1))", "[x](data:text/html,hi)",
    '[x](https://a.b/"onmouseover="alert(1))', "```\n</code><script>1</script>\n```", "`<b onclick=1>`", "# <svg/onload=alert(1)>",
    "| <i>a</i> | b |\n|---|---|\n| <script>1</script> | x |", "> <iframe src=x>", 'https://a.b/"><script>1</script>', "**<u>x</u>**", "\u00000\u0000<script>",
    "[<img src=x onerror=1>](https://a.b)", "- <style>*{}</style>",
  ];
  const allowed = /^<\/?(p|br|strong|em|del|code|pre|h[3-6]|ul|ol|li|hr|blockquote|div|table|thead|tbody|tr|th|td|a|span)(\s(class|href|target|rel|tabindex|start|title|aria-label)="[^"<>]*")*>$/;
  for (const attack of attacks) {
    const html = md(attack, sources);
    for (const tag of html.match(/<[^>]*>?/g) || []) assert.match(tag, allowed, `${attack} → ${html}`);
    for (const [, href] of html.matchAll(/href="([^"]*)"/g)) assert.match(href, /^https?:/, attack);
  }
});

test("common formatting renders", () => {
  assert.equal(md("## Hi **there**"), "<h4>Hi <strong>there</strong></h4>");
  assert.equal(md("a *b* `c*d*` 2 * 3 * 4 snake_case_name"), "<p>a <em>b</em> <code>c*d*</code> 2 * 3 * 4 snake_case_name</p>");
  assert.equal(md("1. one\n2. two\n   - sub\n3. three"), "<ol><li>one</li><li>two<ul><li>sub</li></ul></li><li>three</li></ol>");
  assert.equal(md("- a\n\n- b\n\nafter"), "<ul><li>a</li><li>b</li></ul><p>after</p>");
  assert.match(md("|a|b|\n|-|-|\n|1|2|"), /<th>a<\/th>.*<td>2<\/td>/);
  assert.match(md("```js\nif (a < b) {}\n```"), /<pre tabindex="0"><code>if \(a &lt; b\) \{\}<\/code><\/pre>/);
  assert.match(md("see https://e.org/x_(y)."), /href="https:\/\/e\.org\/x_\(y"|href="https:\/\/e\.org\/x_\(y\)"/);
});

test("unfinished formatting while streaming never breaks", () => {
  const full = "# T\n\n**bold** and `code`\n\n```js\nx\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [l](https://a.b) [1]\n  1. n\n> q";
  for (let i = 0; i <= full.length; i++) assert.equal(typeof md(full.slice(0, i), sources), "string");
});

test("very long awkward input renders quickly", () => {
  const started = performance.now();
  for (const piece of ["*", "`", "[", "_a", "**a", "|", "- ", "> ", "~~", "[1"]) md(piece.repeat(4000));
  assert.ok(performance.now() - started < 4000, `${performance.now() - started} ms`);
});

test("real citations link to the source and fake ones are flagged", () => {
  const html = md("Yes [1]. No [7]. Odd [2].", sources);
  assert.match(html, /<a class="cite" href="https:\/\/e\.org\/a\?x=1&amp;y=2"[^>]*>1<\/a>/);
  assert.match(html, /<span class="cite cite-bad"[^>]*>7\?<\/span>/);
  assert.match(html, /<span class="cite cite-bad"[^>]*>2\?<\/span>/, "unsafe address");
});

test("every citation style models use is recognized", () => {
  const sources = [1, 2, 3].map((n) => ({ n, title: `S${n}`, url: `https://e.org/${n}` }));
  for (const [text, cited, invalid] of [
    ["TCO includes fuel【2】.", [2], []], ["Loss【1†L3-L9】 and【9】", [1], [9]], ["Irrelevant [1–3].", [1, 2, 3], []],
    ["Both [1, 3]", [1, 3], []], ["Invented [2-4]", [2, 3], [4]], ["Code `a[1]` only", [], []],
  ]) {
    const result = checkCitations(text, sources);
    assert.deepEqual([result.cited, result.invalid], [cited, invalid], text);
    const html = md(text, sources);
    assert.equal((html.match(/class="cite"/g) || []).length, cited.length, html);
    assert.equal((html.match(/cite-bad/g) || []).length, invalid.length, html);
  }
  assert.equal(citationWarning("Rate it on a scale [1-10].", [], false), null);
  assert.match(citationWarning("As shown【2】.", [], false), /no search was run/);
});

test("line breaks in tables render, but stay literal in code", () => {
  assert.match(md("| A | B |\n|---|---|\n| one<br>two | x<BR/>y |"), /<td>one<br>two<\/td><td>x<br>y<\/td>/);
  assert.match(md("Use `<br>`"), /&lt;br&gt;/);
  assert.doesNotMatch(md("<br onclick=alert(1)>"), /<br/);
});

test("citation checks catch invented numbers and links", () => {
  assert.deepEqual(checkCitations("A [1, 9] `arr[3]` https://www.e.org/a?x=1&y=2 https://made.up/page.", sources), { cited: [1], invalid: [9], unverifiedLinks: ["made.up/page"] });
  assert.equal(citationWarning("All good [1].", sources, true), null);
  assert.match(citationWarning("Says [4].", sources, true), /not among the sources/);
  assert.match(citationWarning("Says [1].", [], false), /no search was run/);
  assert.match(citationWarning("No citations.", sources, true), /Cites none/);
  assert.equal(citationWarning("Plain.", [], false), null);
});
