// Draws one question and everything the models did with it. Each card updates on
// its own, so a fast model streaming never disturbs the card you are reading.

import { copyText, formatNumber, h } from "./dom.js";
import { renderMarkdown } from "./markdown.js";
import { citationWarning } from "./citations.js";
import { letter } from "./prompts.js";

const STATUS = { waiting: "Waiting", running: "Writing…", done: "Done", partial: "Cut off", error: "Failed", stopped: "Stopped" };
const LIVE = new Set(["waiting", "running"]);

function metaLine(call) {
  const parts = [];
  if (call.ms) parts.push(`${(call.ms / 1000).toFixed(1)} s`);
  if (call.usage) parts.push(`${formatNumber(call.usage.input + call.usage.output)} tokens`);
  if (call.usage?.cost > 0) parts.push(`provider reported $${call.usage.cost}`);
  return parts.join(" · ");
}

export function plainTextWithSources(text, sources) {
  if (!sources?.length) return text;
  return `${text}\n\nSources found:\n${sources.map((s) => `[${s.n}] ${s.title}: ${s.url}`).join("\n")}`;
}

class Card {
  constructor(turn, kind, call, actions, { clamp }) {
    Object.assign(this, { turn, kind, call, actions, clamp, open: false, drawn: "" });
    const seat = turn.seats[call.seat];
    this.status = h("span", { class: "status" });
    this.body = h("div", { class: "body prose" });
    this.more = h("button", { class: "more", type: "button", hidden: true, onclick: () => this.toggle() }, "Show all");
    this.foot = h("div", { class: "card-foot" });
    this.el = h("article", { class: `card tone-${seat.dept}${clamp ? " clamp" : ""}`, "aria-label": `${seat.modelName}, ${kind}` },
      h("header", { class: "card-head" },
        h("span", { class: "badge", "aria-hidden": "true" }, letter(call.seat)),
        h("span", { class: "who" }, h("strong", {}, seat.modelName), h("small", {}, `${seat.short} seat · ${seat.maker}`)),
        this.status),
      this.body, this.more, this.foot);
  }

  toggle() {
    this.open = !this.open;
    this.el.classList.toggle("clamp", !this.open);
    this.more.textContent = this.open ? "Show less" : "Show all";
    if (!this.open) this.el.scrollIntoView({ block: "nearest" });
  }

  update(call = this.call, locked = false) {
    this.call = call;
    const signature = `${call.status}|${call.text.length}|${call.error?.message}|${locked}`;
    if (signature === this.drawn) return;
    this.drawn = signature;
    const sources = this.turn.research?.sources || [];
    this.el.dataset.status = call.status;
    this.status.textContent = STATUS[call.status];
    this.body.innerHTML = call.text ? renderMarkdown(call.text, sources) : LIVE.has(call.status) ? '<p class="thinking">Thinking…</p>' : "";
    if (this.clamp) this.more.hidden = !this.open && this.body.scrollHeight <= this.body.clientHeight + 4;
    this.foot.replaceChildren(...this.footer(call, sources, locked));
  }

  footer(call, sources, locked) {
    if (LIVE.has(call.status)) return [];
    const { turn, kind, actions } = this;
    const out = [];
    if (call.error) {
      const wait = call.error.retryAfter ? ` Try again in about ${Math.ceil(call.error.retryAfter / 60)} min.` : "";
      out.push(h("p", { class: "problem" }, call.error.message + wait));
    } else if (call.truncated) out.push(h("p", { class: "caution" }, "This answer hit its length limit and stops early."));
    const warning = call.text && citationWarning(call.text, sources, turn.research?.status === "done");
    if (warning) out.push(h("p", { class: "caution" }, warning));
    const buttons = h("div", { class: "actions" });
    if (call.status !== "done") {
      buttons.append(h("button", { class: "small strong", type: "button", disabled: locked, onclick: () => actions.retry(turn, kind, call) }, "Retry"));
      if (["model_gone", "not_free", "rate_limited", "daily_limit", "provider_down"].includes(call.error?.code)) {
        buttons.append(h("button", { class: "small", type: "button", onclick: actions.changeModels }, "Change model"));
      }
    }
    if (call.text) {
      buttons.append(h("button", { class: "small", type: "button", onclick: () => copyText(plainTextWithSources(call.text, sources)) }, "Copy"));
      if (call.status === "done") {
        const save = h("button", { class: "small", type: "button" }, actions.isSaved(turn, kind, call) ? "Saved" : "Save");
        save.addEventListener("click", async () => { save.textContent = (await actions.toggleSave(turn, kind, call)) ? "Saved" : "Save"; });
        buttons.append(save);
      }
    }
    buttons.append(h("span", { class: "meta" }, metaLine(call)));
    out.push(buttons);
    return out;
  }
}

export class TurnView {
  constructor(turn, actions) {
    Object.assign(this, { turn, actions, cards: new Map(), locked: false });
    this.finalSlot = h("div", {});
    this.sourceSlot = h("div", {});
    this.answerSlot = h("section", { "aria-label": "Answers" });
    this.critiqueSlot = h("section", { "aria-label": "Critiques" });
    this.el = h("section", { class: "turn" }, h("h2", { class: "question" }, turn.question), this.finalSlot, this.sourceSlot, this.answerSlot, this.critiqueSlot);
    this.update();
  }

  card(kind, call, options) {
    const key = `${kind}:${call.seat}`;
    if (!this.cards.has(key)) this.cards.set(key, new Card(this.turn, kind, call, this.actions, options));
    return this.cards.get(key);
  }

  row(slot, kind, calls, title) {
    const single = calls.length === 1 && this.turn.mode === "ask";
    if (slot.childElementCount === 0 && calls.length) {
      const cards = calls.map((c) => this.card(kind, c, { clamp: !single }));
      if (single) slot.append(cards[0].el);
      else {
        const scroller = h("div", { class: "row", tabindex: "0", role: "group", "aria-label": `${title}, side by side` }, cards.map((c) => c.el));
        this.tabs ??= {};
        this.tabs[kind] = calls.map((c, i) => h("button", {
          type: "button", class: `tab tone-${this.turn.seats[c.seat].dept}`,
          onclick: () => scroller.scrollTo({ left: cards[i].el.offsetLeft - scroller.offsetLeft - 16, behavior: "smooth" }),
        }, h("span", { class: "badge", "aria-hidden": "true" }, letter(c.seat)), h("span", { class: "tab-name" }, this.turn.seats[c.seat].modelName)));
        slot.append(h("div", { class: "row-head" }, h("h3", {}, title), h("div", { class: "tabs" }, this.tabs[kind])), scroller);
      }
    }
    calls.forEach((c, i) => {
      this.card(kind, c, {}).update(c, this.locked);
      const tab = this.tabs?.[kind]?.[i];
      if (tab) {
        tab.dataset.status = c.status;
        tab.setAttribute("aria-label", `${this.turn.seats[c.seat].modelName}: ${STATUS[c.status]}`);
      }
    });
  }

  update() {
    const { turn } = this;
    this.drawFinal();
    this.drawSources();
    this.row(this.answerSlot, "answer", turn.answers, "Answers");
    // Critiques are replaced, not added to, when a debate is run again.
    if (turn.critiques !== this.lastCritiques) {
      this.lastCritiques = turn.critiques;
      this.critiqueSlot.replaceChildren();
      for (const key of [...this.cards.keys()]) if (key.startsWith("critique:")) this.cards.delete(key);
    }
    this.row(this.critiqueSlot, "critique", turn.critiques, "Critiques");
  }

  progressText() {
    const { turn } = this;
    const finished = (list) => list.filter((c) => !LIVE.has(c.status)).length;
    if (["waiting", "running"].includes(turn.research?.status)) return "Searching for sources";
    if (finished(turn.answers) < turn.answers.length) return `${finished(turn.answers)} of ${turn.answers.length} models have answered`;
    if (turn.critiques.length && finished(turn.critiques) < turn.critiques.length) return `Debating: ${finished(turn.critiques)} of ${turn.critiques.length} critiques in`;
    return "Writing the final answer";
  }

  drawFinal() {
    const { turn, actions, locked } = this;
    const { final } = turn;
    if (turn.mode === "ask") return;
    const name = (i) => turn.seats[i].modelName;

    if (!final) {
      this.finalEl = null;
      const answered = turn.answers.filter((a) => a.status === "done").length;
      const children = [];
      if (locked) children.push(h("p", { class: "progress" }, this.progressText()));
      else {
        if (turn.notice) children.push(h("p", { class: "caution" }, turn.notice));
        if (answered >= 2) children.push(h("button", { class: "wide", type: "button", onclick: () => actions.writeFinal(turn) }, "Write one final answer from these"));
      }
      return this.finalSlot.replaceChildren(...children);
    }

    if (!this.finalEl) {
      this.finalStatus = h("span", { class: "status" });
      this.finalBody = h("div", { class: "body prose" });
      this.finalNote = h("div", { class: "final-note" });
      this.finalFoot = h("div", { class: "card-foot" });
      this.finalEl = h("article", { class: "final", "aria-label": "Final answer" },
        h("header", { class: "card-head" }, h("h3", {}, "Final answer"), this.finalStatus), this.finalNote, this.finalBody, this.finalFoot);
      this.finalSlot.replaceChildren(this.finalEl);
      this.finalDrawn = "";
    }
    const signature = `${final.status}|${final.seat}|${final.text.length}|${final.stale}|${locked}`;
    if (signature === this.finalDrawn) return;
    this.finalDrawn = signature;

    const sources = turn.research?.sources || [];
    this.finalEl.dataset.status = final.status;
    this.finalStatus.textContent = STATUS[final.status];
    const notes = [`Written by ${name(final.seat)} from ${final.basedOn.length} answers${turn.critiques.some((c) => c.status === "done") ? " and their critiques" : ""}.`];
    if (final.switchedFrom != null) notes.push(`${name(final.switchedFrom)} was unavailable to write it.`);
    if (final.missing.length) notes.push(`Not included: ${final.missing.map(name).join(", ")}.`);
    this.finalNote.replaceChildren(h("p", {}, notes.join(" ")));
    this.finalBody.innerHTML = final.text ? renderMarkdown(final.text, sources) : LIVE.has(final.status) ? '<p class="thinking">Weighing the answers…</p>' : "";
    const foot = new Card(turn, "final", final, actions, {}).footer(final, sources, locked);
    if (final.stale) foot.unshift(h("div", { class: "caution stale" }, "An answer changed after this was written.", h("button", { class: "small strong", type: "button", disabled: locked, onclick: () => actions.writeFinal(turn) }, "Write it again")));
    this.finalFoot.replaceChildren(...foot);
  }

  drawSources() {
    const { research } = this.turn;
    if (!research || research === this.sourcesDrawn?.ref && research.status === this.sourcesDrawn.status) return;
    this.sourcesDrawn = { ref: research, status: research.status };
    const notes = research.warnings.map((w) => h("p", { class: "caution" }, w));
    if (research.status === "error") return this.sourceSlot.replaceChildren(h("p", { class: "problem" }, ["stopped", "interrupted"].includes(research.error.code) ? research.error.message : `${research.error.message} Models answered without sources.`));
    if (research.status !== "done") return this.sourceSlot.replaceChildren(h("p", { class: "progress" }, "Searching for sources"));
    if (!research.sources.length) return this.sourceSlot.replaceChildren(...notes, h("p", { class: "caution" }, "No useful sources were found, so models answered without them."));
    this.sourceSlot.replaceChildren(...notes, h("details", { class: "sources" },
      h("summary", {}, `${research.sources.length} sources found`),
      research.plan && h("p", { class: "fine" }, `Looked up: ${[...new Set([research.plan.query, ...research.plan.topics].filter(Boolean))].join(", ")}`),
      h("ol", {}, research.sources.map((s) => h("li", {},
        h("a", { href: /^https?:\/\//.test(s.url) ? s.url : null, target: "_blank", rel: "noopener noreferrer" }, s.title),
        h("small", {}, [s.engine, s.date].filter(Boolean).join(" · ")))))));
  }

  // Forget what was drawn and draw again, e.g. once the cards have a real size.
  redraw() {
    for (const card of this.cards.values()) card.drawn = "";
    this.finalDrawn = "";
    this.update();
  }

  setLocked(locked) {
    this.locked = locked;
    this.redraw();
  }
}
