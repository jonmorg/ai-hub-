// The collaboration workflow: search → answers → critiques → final answer.
// It knows nothing about the screen or the network: `ask` and `search` are
// passed in, which is also how the tests drive it.

import { answerMessages, critiqueMessages, finalMessages, historyMessages, readPlan, searchMessages } from "./prompts.js";

export const MODES = {
  ask: { label: "Ask", hint: "One model answers.", multi: false },
  compare: { label: "Compare", hint: "Every model answers, side by side.", multi: true },
  combine: { label: "Combine", hint: "Every model answers, then one final answer is written.", multi: true },
  debate: { label: "Debate", hint: "Models answer, criticize each other, then one final answer is written.", multi: true },
};

// How many model requests a run will use. Planning the search and writing the
// final answer each add one, both done by the writer.
export function planRequests(mode, seatCount, research = false) {
  const perSeat = mode === "debate" ? 2 : 1;
  const writing = mode === "combine" || mode === "debate" ? 1 : 0;
  return seatCount * perSeat + writing + (research ? 1 : 0);
}

const newCall = (seat) => ({ seat, status: "waiting", text: "", error: null, model: null, usage: null, ms: null, truncated: false });

export function createTurn({ id, question, mode, research, seats, writer = 0, now = Date.now() }) {
  return {
    id, question, mode, seats, writer, createdAt: now,
    research: research ? { status: "waiting", plan: null, sources: [], warnings: [], error: null } : null,
    answers: seats.map((_, i) => newCall(i)),
    critiques: [],
    final: null,
    notice: null,
  };
}

const usable = (calls) => calls.filter((c) => c.status === "done");
const sourcesOf = (turn) => turn.research?.sources || [];

export class Orchestrator {
  constructor({ ask, search, onChange = () => {}, onRequest = () => {} }) {
    Object.assign(this, { ask, search, onChange, onRequest });
  }

  async #run(turn, call, stage, messages, signal, seat = turn.seats[call.seat]) {
    Object.assign(call, { status: "running", text: "", error: null, model: null, usage: null, ms: null, truncated: false });
    this.onChange(turn);
    const started = Date.now();
    try {
      const result = await this.ask({
        model: seat.ref, messages, signal,
        onText: (text) => { call.text = text; this.onChange(turn); },
      });
      Object.assign(call, result, { status: "done" });
    } catch (error) {
      call.error = { code: error.code || "unknown", message: error.message, retryAfter: error.retryAfter || null };
      call.usage = error.usage || null;
      call.text = error.partialText || "";
      call.status = error.code === "stopped" ? "stopped" : call.text ? "partial" : "error";
    }
    call.ms = Date.now() - started;
    this.onRequest({ turn, call, stage, seat });
    this.onChange(turn);
    return call.status === "done";
  }

  async runTurn(turn, earlierTurns, signal) {
    if (turn.research) await this.runResearch(turn, earlierTurns, signal);
    if (signal?.aborted) return this.#stop(turn);

    await Promise.all(turn.answers.map((call) => this.runAnswer(turn, call, earlierTurns, signal)));
    if (signal?.aborted) return this.#stop(turn);
    if (turn.mode === "ask" || turn.mode === "compare") return;

    const good = usable(turn.answers).length;
    if (good < 2) {
      turn.notice = good
        ? "Only one model answered, so there was nothing to combine. Retry the others, then write the final answer."
        : "No model answered, so there is no final answer.";
      return this.onChange(turn);
    }
    if (turn.mode === "debate") await this.runCritiques(turn, signal);
    if (signal?.aborted) return this.#stop(turn);
    await this.runFinal(turn, signal);
  }

  #stop(turn) {
    for (const call of [...turn.answers, ...turn.critiques]) if (call.status === "waiting") call.status = "stopped";
    this.onChange(turn);
  }

  // If planning fails, the server falls back to the question's own keywords.
  async planSearch(turn, earlierTurns, signal) {
    const seat = turn.seats[turn.writer];
    const call = newCall(turn.writer);
    const messages = searchMessages({ question: turn.question, history: historyMessages(earlierTurns.slice(-2), seat.ref) });
    await this.#run(turn, call, "search", messages, signal);
    return call.status === "done" ? readPlan(call.text) : null;
  }

  async runResearch(turn, earlierTurns, signal) {
    Object.assign(turn.research, { status: "running", error: null });
    this.onChange(turn);
    try {
      const plan = await this.planSearch(turn, earlierTurns, signal);
      turn.research.plan = plan === "none" ? null : plan;
      const { sources, warnings } = plan === "none" ? { sources: [], warnings: [] } : await this.search({ question: turn.question, plan }, signal);
      Object.assign(turn.research, { status: "done", sources, warnings });
    } catch (error) {
      const why = signal?.aborted ? { code: "stopped", message: "Stopped before any sources were found." } : { code: error.code || "unknown", message: error.message };
      Object.assign(turn.research, { status: "error", error: why });
    }
    this.onChange(turn);
  }

  runAnswer(turn, call, earlierTurns, signal) {
    const seat = turn.seats[call.seat];
    return this.#run(turn, call, "answer", answerMessages({
      question: turn.question, seat, sources: sourcesOf(turn), history: historyMessages(earlierTurns, seat.ref),
    }), signal);
  }

  async runCritiques(turn, signal) {
    // Only models that answered get to criticize, and only finished answers are judged.
    turn.critiques = usable(turn.answers).map((a) => newCall(a.seat));
    await Promise.all(turn.critiques.map((call) => this.runCritique(turn, call, signal)));
  }

  runCritique(turn, call, signal) {
    return this.#run(turn, call, "critique", critiqueMessages({
      question: turn.question, answers: usable(turn.answers), own: call.seat, sources: sourcesOf(turn),
    }), signal);
  }

  async runFinal(turn, signal) {
    const answers = usable(turn.answers);
    const critiques = usable(turn.critiques);
    const messages = finalMessages({ question: turn.question, answers, critiques, sources: sourcesOf(turn) });
    turn.notice = null;
    turn.final = {
      ...newCall(turn.writer), stale: false, switchedFrom: null,
      basedOn: answers.map((a) => a.seat),
      missing: turn.answers.filter((a) => a.status !== "done").map((a) => a.seat),
    };
    // Prefer the chosen writer if it answered. If it is unavailable, let a model
    // that did answer write the final answer, and record the switch.
    const seats = answers.map((a) => a.seat);
    const order = seats.includes(turn.writer) ? [turn.writer, ...seats.filter((s) => s !== turn.writer)] : seats;
    for (const seat of order) {
      Object.assign(turn.final, { seat, switchedFrom: seat === turn.writer ? null : turn.writer });
      const ok = await this.#run(turn, turn.final, "final", messages, signal);
      if (ok || signal?.aborted || turn.final.status === "partial") break;
    }
  }

  // Runs one failed piece again. A final answer written before that is marked as out of date.
  async retry(turn, kind, call, earlierTurns, signal) {
    if (kind === "final") return this.runFinal(turn, signal);
    const ok = kind === "critique" ? await this.runCritique(turn, call, signal) : await this.runAnswer(turn, call, earlierTurns, signal);
    if (usable(turn.answers).length > 1) turn.notice = null;
    if (ok && turn.final?.status === "done") { turn.final.stale = true; this.onChange(turn); }
  }
}

// After the app was closed mid-run, nothing is still running. Say so.
export function markInterrupted(turn) {
  const interrupted = { code: "interrupted", message: "The app was closed before this finished." };
  for (const call of [...turn.answers, ...turn.critiques, turn.final]) {
    if (call && ["running", "waiting"].includes(call.status)) Object.assign(call, { status: call.text ? "partial" : "error", error: interrupted });
  }
  if (turn.research && ["running", "waiting"].includes(turn.research.status)) Object.assign(turn.research, { status: "error", error: interrupted });
  return turn;
}
