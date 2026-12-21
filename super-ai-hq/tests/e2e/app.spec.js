import { readFile } from "node:fs/promises";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const CODE = "test-access-code";
let counter = 0;
const ask = (text) => `${text} #${process.pid}-${++counter}`; // unique, so each test can find its own requests

async function signIn(page) {
  await page.goto("/");
  await page.getByLabel("Access code").fill(CODE);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("Your question")).toBeVisible();
}
async function pick(page, mode) {
  const change = page.locator("#options");
  if (await change.isVisible() && (await change.textContent()) === "Change") await change.click();
  await page.getByRole("button", { name: mode, exact: true }).click();
}
async function send(page, question) {
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("heading", { name: question })).toBeVisible();
}
const open = (page, name) => page.getByRole("navigation").getByRole("button", { name }).click();
const final = (page) => page.getByRole("article", { name: "Final answer" });
const card = (page, model, kind = "answer") => page.getByRole("article", { name: `${model}, ${kind}` });
const finished = (page) => expect(page.getByRole("button", { name: "Send" })).toBeVisible({ timeout: 20_000 });
const requestsFor = async (page, question) => (await (await page.request.get("/__requests")).json()).filter((r) => r.messages.at(-1).content.includes(question));

test.beforeEach(async ({ page }) => {
  page.problems = [];
  page.on("pageerror", (e) => page.problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.problems.push(m.text()); });
});
test.afterEach(async ({ page }) => { expect(page.problems, "errors in the browser console").toEqual([]); });

test("signing in: wrong code refused, right code remembered, sign out works", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Access code").fill("not-the-right-code");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).not.toBeEmpty();
  expect((await page.request.get("/api/catalog")).status()).toBe(401);
  await signIn(page);
  await page.reload();
  await expect(page.getByLabel("Your question")).toBeVisible();
  await open(page, "Usage");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel("Access code")).toBeVisible();
  expect((await page.request.get("/api/catalog")).status()).toBe(401);
});

test("debate: models answer, then criticize, then one final answer", async ({ page }) => {
  await signIn(page);
  const question = ask("Should I start small?");
  await expect(page.locator("#plan")).toContainText("Uses 7 free requests");
  await send(page, question);
  await expect(final(page)).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  await expect(final(page)).toContainText("Written by gpt-oss-120b from 3 answers and their critiques.");
  for (const heading of ["Answer", "Where the models disagreed", "Unsupported claims", "Still uncertain or missing"]) {
    await expect(final(page).getByRole("heading", { name: heading, exact: true })).toBeVisible();
  }
  for (const model of ["gpt-oss-120b", "GLM 5.3", "Qwen 3.8 27B"]) {
    await expect(card(page, model)).toContainText("Test answer from");
    await expect(card(page, model, "critique")).toContainText("Test critique from");
  }
  const sent = (await requestsFor(page, question)).map((r) => r.stage);
  expect(sent).toEqual(["answer", "answer", "answer", "critique", "critique", "critique", "final"]);
});

test("ask, compare and combine send only the requests they promise", async ({ page }) => {
  await signIn(page);
  await pick(page, "Ask");
  await expect(page.locator("#plan")).toContainText("Uses 1 free request.");
  const one = ask("Ask one");
  await send(page, one);
  await finished(page);
  expect(await requestsFor(page, one)).toHaveLength(1);

  await pick(page, "Compare");
  const two = ask("Compare these");
  await send(page, two);
  await finished(page);
  expect(await requestsFor(page, two)).toHaveLength(3);
  await expect(final(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Write one final answer from these" }).click();
  await expect(final(page)).toHaveAttribute("data-status", "done", { timeout: 20_000 });

  await pick(page, "Combine");
  const three = ask("Combine these");
  await send(page, three);
  await finished(page);
  expect((await requestsFor(page, three)).map((r) => r.stage)).toEqual(["answer", "answer", "answer", "final"]);
  // Follow-ups carry the earlier conversation.
  const [{ messages }] = await requestsFor(page, three);
  expect(messages.some((m) => m.content.includes(one))).toBe(true);
});

test("at least two models are needed for a debate", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: /^Coding/ }).click();
  await page.getByRole("button", { name: /^Specialist/ }).click();
  await page.getByLabel("Your question").fill("Hello");
  await expect(page.locator("#plan")).toHaveText("Pick at least two models.");
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
});

test("research shows real sources, links good citations and flags made-up ones", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: /^Research: find/ }).click();
  await expect(page.locator("#plan")).toContainText("Uses 8 free requests");
  await send(page, ask("What is a pilot experiment?"));
  await expect(final(page)).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  await page.getByText("2 sources found").click();
  await expect(page.getByText("Looked up: pilot experiment basics, Pilot experiment, Planning")).toBeVisible();
  await expect(page.getByRole("link", { name: "Pilot experiment", exact: true })).toHaveAttribute("href", "https://en.wikipedia.org/wiki/Pilot_experiment");
  await expect(final(page).locator("a.cite")).toHaveAttribute("href", "https://en.wikipedia.org/wiki/Pilot_experiment");
  await card(page, "GLM 5.3").getByRole("button", { name: "Show all" }).click();
  await expect(card(page, "GLM 5.3").locator(".cite-bad")).toContainText("9");
  await expect(card(page, "GLM 5.3").locator(".caution")).toContainText("[9]");
});

test("a busy model is reported, left out of the final answer, and can be retried", async ({ page }) => {
  await signIn(page);
  await send(page, ask("Is it ready? {glm:busy-once}"));
  await expect(final(page)).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  await expect(card(page, "GLM 5.3")).toContainText("This free model is busy right now");
  await expect(card(page, "GLM 5.3")).not.toContainText("Test answer");
  await expect(final(page)).toContainText("Not included: GLM 5.3.");
  await finished(page);
  await card(page, "GLM 5.3").getByRole("button", { name: "Retry" }).click();
  await expect(card(page, "GLM 5.3")).toContainText("Test answer from GLM 5.3");
  await expect(final(page)).toContainText("An answer changed after this was written.");
  await finished(page);
  await final(page).getByRole("button", { name: "Write it again" }).click();
  await expect(final(page)).toContainText("from 3 answers", { timeout: 20_000 });
});

test("cut-off answers and used-up allowances are never shown as complete", async ({ page }) => {
  await signIn(page);
  await pick(page, "Compare");
  await send(page, ask("Broken {glm:cut}"));
  await finished(page);
  await expect(card(page, "GLM 5.3")).toHaveAttribute("data-status", "partial");
  await expect(card(page, "GLM 5.3")).toContainText("stopped with an error before finishing");
  await expect(card(page, "GLM 5.3").getByRole("button", { name: "Save" })).toHaveCount(0);
  await send(page, ask("Empty tank {gpt:daily}"));
  await finished(page);
  await expect(card(page, "gpt-oss-120b").last()).toContainText("free Cloudflare AI allowance is used up");
});

test("stop ends the run and says so", async ({ page }) => {
  await signIn(page);
  await send(page, ask("Take your time {gpt:slow}"));
  await page.getByRole("button", { name: "Stop" }).click();
  await finished(page);
  await expect(card(page, "gpt-oss-120b")).toHaveAttribute("data-status", "stopped");
  await expect(final(page)).toHaveCount(0);
});

test("closing the app mid-answer keeps the chat and marks it unfinished", async ({ page }) => {
  await signIn(page);
  const question = ask("Interrupted {gpt:slow}");
  await send(page, question);
  await expect(card(page, "GLM 5.3")).toContainText("Test answer");
  await page.waitForTimeout(1000);
  await page.reload();
  await open(page, "Library");
  await page.getByRole("button", { name: new RegExp(`^${question.slice(0, 11)}`) }).click();
  await expect(card(page, "gpt-oss-120b")).toContainText("The app was closed before this finished.");
  await expect(card(page, "GLM 5.3")).toContainText("Test answer");
});

test("hostile text from a model can't run code or load outside images", async ({ page }) => {
  await signIn(page);
  const outside = [];
  page.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1") && !/^(data|blob):/.test(r.url())) outside.push(r.url()); });
  await pick(page, "Compare");
  await send(page, ask("Attack {qwen:evil}"));
  await finished(page);
  const evil = card(page, "Qwen 3.8 27B");
  await expect(evil).toContainText("<script>");
  expect(await evil.locator(".body :is(img, script, b, a[href^='javascript'])").count()).toBe(0);
  expect(await page.evaluate(() => window.hacked)).toBeUndefined();
  expect(outside).toEqual([]);
});

test("history and saved answers: search, reopen, delete, survive a reload", async ({ page }) => {
  await signIn(page);
  page.on("dialog", (d) => d.accept());
  const question = ask("Remember the lighthouse");
  await send(page, question);
  await finished(page);
  await final(page).getByRole("button", { name: "Save" }).click();
  await expect(final(page).getByRole("button", { name: "Saved" })).toBeVisible();
  await page.reload();
  await open(page, "Library");
  await page.getByRole("searchbox").fill("nothing like this");
  await expect(page.getByText("Nothing matches that search.")).toBeVisible();
  await page.getByRole("searchbox").fill("lighthouse trial");
  await page.getByRole("button", { name: /^Remember the lighthouse/ }).click();
  await expect(final(page)).toContainText("Test final answer");
  await expect(final(page).getByRole("button", { name: "Saved" })).toBeVisible();
  await open(page, "Library");
  await page.getByRole("button", { name: "Saved answers" }).click();
  await page.getByText(question).click();
  await expect(page.getByText("Test final answer")).toBeVisible();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Tap Save under any answer to keep it here.")).toBeVisible();
  await page.getByRole("button", { name: "Chats" }).click();
  await page.getByRole("button", { name: /^Delete Remember/ }).click();
  await expect(page.getByText("Your chats will appear here.")).toBeVisible();
});

test("team: stand-ins are labelled, and a chosen model is the one really used", async ({ page }) => {
  await signIn(page);
  await open(page, "Team");
  const dept = (name) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
  await expect(dept("GPT").locator(".pill")).toHaveText("Connected");
  await expect(dept("Qwen").locator(".pill")).toHaveText("Connected");
  for (const name of ["Claude", "Gemini", "Grok", "DeepSeek"]) await expect(dept(name).locator(".pill")).toHaveText("Not connected");
  await expect(dept("Claude")).toContainText("Anthropic offers no free API access");
  await expect(page.locator("option", { hasText: "GPT-6" })).toHaveCount(0); // paid models are never offered
  await dept("GPT").getByRole("combobox").selectOption({ label: "Nemotron 3 Ultra (OpenRouter)" });
  await expect(dept("GPT").locator(".pill")).toHaveText("Using a stand-in");
  await page.reload();
  await pick(page, "Ask");
  const question = ask("Who answers?");
  await send(page, question);
  await finished(page);
  await expect(card(page, "Nemotron 3 Ultra")).toBeVisible();
  expect((await requestsFor(page, question)).map((r) => r.id)).toEqual(["nvidia/nemotron-3-ultra-550b:free"]);
});

test("usage counts requests, failures and tokens", async ({ page }) => {
  await signIn(page);
  await pick(page, "Compare");
  await send(page, ask("Count me {glm:busy}"));
  await finished(page);
  await open(page, "Usage");
  await expect(page.getByRole("row", { name: "GLM 5.3 1 1 0" })).toBeVisible();
  await expect(page.getByRole("row", { name: "gpt-oss-120b 1 0 500" })).toBeVisible();
  await expect(page.getByText(/of 1000 free requests/)).toBeVisible();
  await expect(page.getByText("Charges reported by providers: $0.00")).toBeVisible();
});

test("theme choice is applied and remembered", async ({ page }) => {
  await signIn(page);
  await open(page, "Usage");
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  expect(await background()).toBe("rgb(16, 20, 24)");
  await page.reload();
  await expect(page.getByLabel("Your question")).toBeVisible();
  expect(await background()).toBe("rgb(16, 20, 24)");
  await open(page, "Usage");
  await page.getByRole("button", { name: "Light", exact: true }).click();
  expect(await background()).toBe("rgb(242, 244, 246)");
});

test("backup restores everything after an erase, and damaged files are refused", async ({ page }) => {
  await signIn(page);
  page.on("dialog", (d) => d.accept());
  await page.evaluate(() => { navigator.canShare = () => false; }); // use a download, which a test can read
  await send(page, ask("Keep this chat"));
  await finished(page);
  await open(page, "Usage");
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Back up" }).click();
  const backup = await readFile(await (await downloading).path());
  await page.getByRole("button", { name: "Erase everything" }).click();
  await expect(page.getByText("Requests are counted here once you ask something.")).toBeVisible();
  await page.locator("#restore-file").setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from("{oops") });
  await expect(page.locator("#toast")).toHaveText("That file is not a Super AI HQ backup.");
  await page.locator("#restore-file").setInputFiles({ name: "b.json", mimeType: "application/json", buffer: backup });
  await expect(page.locator("#toast")).toContainText("Restored");
  await open(page, "Library");
  await expect(page.getByRole("button", { name: /^Keep this chat/ })).toBeVisible();
});

test("setup problems explain what to do", async ({ page }) => {
  await page.route("**/api/session", (r) => r.fulfill({ json: { app: "super-ai-hq", signedIn: false, setupProblem: "ACCESS_CODE is not set on the server yet." } }));
  await page.goto("/");
  await expect(page.getByText(/ACCESS_CODE is not set on the server yet\. Set it in/)).toBeVisible();
  await page.route("**/api/session", (r) => r.fulfill({ status: 404, contentType: "text/html", body: "<h1>404</h1>" }));
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Server not found" })).toBeVisible();
  await page.route("**/api/session", (r) => r.abort());
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Can't connect" })).toBeVisible();
});

test("every screen fits small phones, with large tap targets and no zooming text box", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout");
  await signIn(page);
  await send(page, ask("Averyveryverylongwordwithoutanyspacesinitatallwhichcouldbreakthelayout"));
  await finished(page);
  for (const width of [320, 375, 430]) {
    await page.setViewportSize({ width, height: 640 });
    for (const screen of ["Chat", "Team", "Library", "Usage"]) {
      await open(page, screen);
      await expect(page.locator("nav [aria-current]")).toHaveText(screen);
      const report = await page.evaluate(() => ({
        overflow: [document.documentElement, ...document.querySelectorAll(".page, .thread")].map((e) => e.scrollWidth - e.clientWidth),
        small: [...document.querySelectorAll("button, select, summary")].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 40).map((b) => b.textContent),
      }));
      expect(report, `${screen} at ${width}px`).toEqual({ overflow: report.overflow.map(() => 0), small: [] });
    }
  }
  await open(page, "Chat");
  expect(await page.getByLabel("Your question").evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16);
});

for (const colorScheme of ["light", "dark"]) {
  test(`no accessibility violations (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const check = async (where) => {
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), where).toEqual([]);
    };
    await page.goto("/");
    await expect(page.getByLabel("Access code")).toBeVisible();
    await check("sign-in");
    await signIn(page);
    await check("empty chat");
    await send(page, ask("Check me {glm:busy}"));
    await finished(page);
    await check("finished debate");
    for (const screen of ["Team", "Library", "Usage"]) {
      await open(page, screen);
      await expect(page.getByRole("heading", { level: 1, name: screen })).toBeVisible();
      await check(screen);
    }
  });
}
