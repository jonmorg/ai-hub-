import { api, ApiError, streamChat } from "./api.js";
import { announce, copyText, formatNumber, formatWhen, h, icon, toast } from "./dom.js";
import { renderMarkdown } from "./markdown.js";
import { createTurn, markInterrupted, MODES, Orchestrator, planRequests } from "./orchestrator.js";
import { loadSettings, saveSettings, store } from "./store.js";
import { plainTextWithSources, TurnView } from "./turn-view.js";
import { summarizeUsage, utcDay } from "./usage.js";

const root = document.getElementById("app");
const settings = loadSettings();
const state = {
  catalog: null, view: "chat", conversation: null, views: new Map(),
  run: null, // { controller } while models are working
  saved: new Set(), proven: new Set(), // saved answers; providers that have really answered
  draft: "", options: false, libraryTab: "chats", filter: "",
};
const newId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const persistSettings = () => saveSettings(settings);
const isTouch = () => matchMedia("(hover: none)").matches;

/* ---------- Seats: which model does which job ---------- */

const departments = () => state.catalog?.departments || [];
const modelByRef = (ref) => state.catalog?.models.find((m) => m.ref === ref);

function seatFor(deptId) {
  const dept = departments().find((d) => d.id === deptId);
  const model = dept && (modelByRef(settings.models[deptId]) || modelByRef(dept.defaultModel));
  return model ? {
    dept: dept.id, short: dept.short, lens: dept.lens, ref: model.ref, modelName: model.name, maker: model.maker,
    provider: model.provider, providerLabel: model.providerLabel, namesake: dept.familyModels.includes(model.ref),
  } : null;
}

function activeSeats() {
  const ids = MODES[settings.mode].multi
    ? departments().map((d) => d.id).filter((id) => settings.seats.includes(id))
    : [settings.solo];
  return ids.map(seatFor).filter(Boolean);
}

const writerSeat = (seats) => Math.max(seats.findIndex((s) => s.dept === settings.writer), 0);

/* ---------- Saving chats, answers and the usage log ---------- */

const unsaved = { timer: null, conversation: null };

function saveConversation(now = false) {
  if (state.conversation?.turns.length) unsaved.conversation = state.conversation;
  const { conversation } = unsaved;
  if (!conversation) return;
  // Save at a steady pace while text streams in. Waiting for a pause instead
  // could mean never saving, and losing finished answers if the app is closed.
  if (!now) { unsaved.timer ??= setTimeout(() => saveConversation(true), 500); return; }
  clearTimeout(unsaved.timer);
  unsaved.timer = null;
  store.put("conversations", conversation).catch(() => toast("This chat could not be saved on this device."));
}

function forgetConversation() {
  clearTimeout(unsaved.timer);
  state.conversation = unsaved.conversation = unsaved.timer = null;
  state.views.clear();
}

function logRequest({ call, stage, seat }) {
  if (call.status === "done") state.proven.add(seat.provider);
  store.put("usage", {
    id: newId(), ts: Date.now(), day: utcDay(), provider: seat.provider, ref: seat.ref, modelName: seat.modelName, stage,
    ok: call.status === "done", code: call.error?.code || null,
    input: call.usage?.input ?? null, output: call.usage?.output ?? null, cost: call.usage?.cost || 0, neurons: call.usage?.neurons ?? null, ms: call.ms ?? null,
  }).catch(() => {});
}

const savedId = (turn, kind, call) => `${turn.id}:${kind}:${kind === "final" ? "final" : call.seat}`;

/* ---------- Running the models ---------- */

const orchestrator = new Orchestrator({ ask: streamChat, search: api.research, onRequest: logRequest, onChange: scheduleDraw });

const pending = new Set();
function scheduleDraw(turn) {
  saveConversation();
  if (pending.has(turn)) return;
  pending.add(turn);
  setTimeout(() => { pending.delete(turn); drawTurn(turn); }, 80);
}

function drawTurn(turn) {
  const view = state.views.get(turn.id);
  if (!view) return;
  const scroller = document.querySelector(".thread");
  const before = view.finalSlot.getBoundingClientRect();
  const readingBelow = scroller && before.bottom < scroller.getBoundingClientRect().top;
  view.update();
  // The final answer grows above the cards. Keep whatever is being read in place.
  if (readingBelow) scroller.scrollTop += view.finalSlot.getBoundingClientRect().height - before.height;
}

async function whileRunning(turn, work) {
  if (state.run) return;
  const controller = new AbortController();
  state.run = { controller };
  state.views.get(turn.id)?.setLocked(true);
  drawComposer();
  let wakeLock;
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* low power mode or unsupported */ }
  try {
    await work(controller.signal);
  } catch (error) {
    console.error(error);
    toast("Something went wrong. Your chat is saved; try again.");
  } finally {
    wakeLock?.release().catch(() => {});
    state.run = null;
    state.views.get(turn.id)?.setLocked(false);
    saveConversation(true);
    drawComposer();
    announce(turn.final?.status === "done" ? "The final answer is ready." : "The models have finished.");
  }
  if ([...turn.answers, ...turn.critiques, turn.final].some((c) => c?.error?.code === "signed_out")) {
    toast("You were signed out. Your chat is saved on this device.");
    return start();
  }
  refreshUsage();
}

async function send() {
  const input = document.getElementById("prompt");
  const question = input.value.trim();
  const seats = activeSeats();
  if (!question || state.run || !seats.length) return;
  if (MODES[settings.mode].multi && seats.length < 2) return toast("Pick at least two models, or use Ask.");
  state.conversation ??= { id: newId(), title: question.replace(/\s+/g, " ").slice(0, 80), updatedAt: Date.now(), turns: [] };
  const { conversation } = state;
  const earlier = [...conversation.turns];
  const turn = createTurn({ id: newId(), question, mode: settings.mode, research: settings.research, seats, writer: writerSeat(seats) });
  conversation.turns.push(turn);
  conversation.updatedAt = Date.now();
  state.draft = input.value = "";
  state.options = false;
  if (isTouch()) input.blur(); // put the keyboard away on phones
  addTurnView(turn);
  state.views.get(turn.id).el.scrollIntoView({ block: "start" });
  saveConversation(true);
  navigator.storage?.persist?.().catch(() => {});
  await whileRunning(turn, (signal) => orchestrator.runTurn(turn, earlier, signal));
}

const earlierTurns = (turn) => state.conversation.turns.slice(0, state.conversation.turns.indexOf(turn));

const turnActions = {
  retry: (turn, kind, call) => whileRunning(turn, (signal) => orchestrator.retry(turn, kind, call, earlierTurns(turn), signal)),
  writeFinal: (turn) => whileRunning(turn, (signal) => orchestrator.runFinal(turn, signal)),
  changeModels: () => show("team"),
  isSaved: (turn, kind, call) => state.saved.has(savedId(turn, kind, call)),
  async toggleSave(turn, kind, call) {
    const id = savedId(turn, kind, call);
    try {
      if (state.saved.has(id)) {
        await store.remove("saved", id);
        state.saved.delete(id);
        toast("Removed from saved answers");
        return false;
      }
      const name = turn.seats[call.seat].modelName;
      await store.put("saved", {
        id, question: turn.question, text: call.text, sources: turn.research?.sources || [], createdAt: Date.now(),
        by: kind === "final" ? `Final answer, written by ${name}` : kind === "critique" ? `Critique by ${name}` : name,
      });
      state.saved.add(id);
      toast("Saved to Library");
      return true;
    } catch {
      toast("This device would not save that change.");
      return state.saved.has(id);
    }
  },
};

/* ---------- Chat screen ---------- */

const EXAMPLES = [
  "Should I learn to code with AI tools or start with the basics?",
  "What are the strongest arguments for and against a four-day work week?",
  "Is it better to rent or buy a home if I might move in five years?",
];

function addTurnView(turn) {
  const view = new TurnView(turn, turnActions);
  state.views.set(turn.id, view);
  const thread = document.querySelector(".thread-inner");
  if (!thread) return;
  thread.querySelector(".empty")?.remove();
  thread.append(view.el);
  view.redraw(); // measure again now that the cards have a size
}

function chatView() {
  const inner = h("div", { class: "thread-inner" });
  const composer = h("form", {
    class: "composer", id: "composer",
    onsubmit: (e) => { e.preventDefault(); if (state.run) state.run.controller.abort(); else send(); },
  });
  return {
    content: [h("h1", { class: "sr-only" }, "Chat"), h("div", { class: "thread" }, inner), composer],
    ready() {
      drawComposer();
      const turns = state.conversation?.turns || [];
      if (!turns.length) return inner.append(emptyChat());
      for (const turn of turns) addTurnView(turn);
      const last = state.views.get(turns.at(-1).id);
      if (state.run) last.setLocked(true);
      last.el.scrollIntoView({ block: "start" });
    },
  };
}

function emptyChat() {
  if (!state.catalog.models.length) {
    return h("div", { class: "empty" }, h("h2", {}, "No models are connected yet"),
      h("p", {}, "Add at least one free connection in Cloudflare, then redeploy and reopen the app."),
      h("ul", { class: "plain" }, state.catalog.providers.map((p) => h("li", {}, h("strong", {}, p.label), h("p", { class: "fine" }, p.message)))));
  }
  return h("div", { class: "empty" }, h("h2", {}, "Put your question to the whole team"),
    h("p", {}, "Each model answers on its own. In Debate they also pick apart each other's answers before one final answer is written."),
    h("div", { class: "examples" }, EXAMPLES.map((text) => h("button", {
      type: "button",
      onclick: () => {
        const input = document.getElementById("prompt");
        input.value = state.draft = text;
        fitInput(input);
        drawPlan();
        input.focus();
      },
    }, text))));
}

function fitInput(input) {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 168)}px`;
}

function drawComposer() {
  const composer = document.getElementById("composer");
  if (!composer) return;
  const chipsLeft = composer.querySelector(".chips")?.scrollLeft || 0;
  const typing = document.activeElement?.id === "prompt";
  const busy = Boolean(state.run);
  // On a phone, fold the controls away once a chat is under way to leave room to read.
  const started = Boolean(state.conversation?.turns.length);
  composer.classList.toggle("folded", started && !state.options);
  const { multi } = MODES[settings.mode];

  const modeButtons = Object.entries(MODES).map(([id, mode]) => h("button", {
    type: "button", "aria-pressed": String(settings.mode === id), disabled: busy,
    onclick: () => { settings.mode = id; persistSettings(); drawComposer(); },
  }, mode.label));

  const chips = departments().map((d) => {
    const seat = seatFor(d.id);
    if (!seat) return null;
    const on = multi ? settings.seats.includes(d.id) : settings.solo === d.id;
    return h("button", {
      type: "button", class: `chip tone-${d.id}`, "aria-pressed": String(on), disabled: busy,
      onclick: () => {
        if (!multi) settings.solo = d.id;
        else settings.seats = on ? settings.seats.filter((id) => id !== d.id) : [...settings.seats, d.id];
        persistSettings();
        drawComposer();
      },
    }, h("small", {}, d.short), h("span", {}, seat.modelName));
  });

  const input = h("textarea", {
    id: "prompt", rows: 1, "aria-label": "Your question", placeholder: state.conversation?.turns.length ? "Ask a follow-up" : "Ask anything",
    oninput: (e) => { state.draft = e.target.value; fitInput(e.target); drawPlan(); },
    onkeydown: (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing || isTouch()) return;
      e.preventDefault();
      if (!state.run) send();
    },
  });
  input.value = state.draft;

  composer.replaceChildren(
    h("div", { class: "segmented", role: "group", "aria-label": "How the models work together" }, modeButtons),
    h("div", { class: "chips", role: "group", "aria-label": multi ? "Models taking part" : "Model to ask" }, chips),
    h("div", { class: "entry" },
      h("button", {
        type: "button", class: "research", "aria-pressed": String(settings.research), "aria-label": "Research: find sources first", disabled: busy,
        onclick: () => { settings.research = !settings.research; persistSettings(); drawComposer(); },
      }, icon("search"), h("span", {}, "Research")),
      input,
      h("button", { class: "send", id: "send", type: "submit", "aria-label": busy ? "Stop" : "Send" }, icon(busy ? "stop" : "send"))),
    h("div", { class: "plan-row" }, h("p", { class: "plan", id: "plan" }),
      started && !busy && h("button", {
        type: "button", id: "options", "aria-expanded": String(state.options),
        onclick: () => { state.options = !state.options; drawComposer(); document.getElementById("options").focus(); },
      }, state.options ? "Done" : "Change")));
  composer.querySelector(".chips").scrollLeft = chipsLeft;
  fitInput(input);
  drawPlan();
  if (typing) input.focus();
}

function plannedRequests() {
  const seats = activeSeats();
  const counts = {};
  const add = (provider, n) => { counts[provider] = (counts[provider] || 0) + n; };
  for (const seat of seats) add(seat.provider, settings.mode === "debate" ? 2 : 1);
  if (seats.length && ["combine", "debate"].includes(settings.mode)) add(seats[writerSeat(seats)].provider, 1);
  if (seats.length && settings.research) add(seats[writerSeat(seats)].provider, 1);
  return { seats, counts, total: seats.length ? planRequests(settings.mode, seats.length, settings.research) : 0 };
}

function drawPlan() {
  const plan = document.getElementById("plan");
  if (!plan) return;
  const { seats, counts, total } = plannedRequests();
  const tooFew = MODES[settings.mode].multi && seats.length < 2;
  const left = state.catalog.providers.find((p) => p.id === "openrouter")?.usage?.remaining;
  const short = left != null && (counts.openrouter || 0) > left;

  const { label, hint } = MODES[settings.mode];
  const folded = document.getElementById("composer").classList.contains("folded");
  const who = seats.length === 1 ? seats[0].modelName : `${seats.length} models`;
  let text = `${folded ? `${label} with ${who}.` : hint} Uses ${total} free ${total === 1 ? "request" : "requests"}.`;
  let alert = true;
  if (state.run) { text = "Keep the app open while the models answer."; alert = false; }
  else if (!state.catalog.models.length) text = "Connect a model to start.";
  else if (tooFew) text = "Pick at least two models.";
  else if (!seats.length) text = "Pick a model.";
  else if (short) text = `Needs ${counts.openrouter} OpenRouter requests, but only ${left} left today. Some models may fail.`;
  else alert = false;

  plan.textContent = text;
  plan.classList.toggle("alert", alert);
  document.getElementById("send").disabled = !state.run && (!state.draft.trim() || !seats.length || tooFew);
}

/* ---------- Team screen ---------- */

const PROVIDER_STATE = {
  connected: ["Connected", "ok"], configured: ["Set up, not used yet", "ok"], not_configured: ["Not connected", "off"], error: ["Problem", "bad"],
};
const SEARCH_NOTE = {
  wikipedia: "Background facts with links. Not suited to news.",
  tavily: "Optional. Adds the whole web, including recent pages, with a free key.",
};

function departmentCard(dept) {
  const { models } = state.catalog;
  const seat = seatFor(dept.id);
  const ownFamily = (m) => dept.familyModels.includes(m.ref);
  const [label, tone] = seat?.namesake ? ["Connected", "ok"] : dept.connected ? ["Using a stand-in", "alt"] : ["Not connected", "off"];
  const groups = [[`${dept.name} family`, models.filter(ownFamily)], ["Stand-ins", models.filter((m) => !ownFamily(m))]]
    .filter(([, list]) => list.length)
    .map(([name, list]) => h("optgroup", { label: name }, list.map((m) => h("option", { value: m.ref, selected: m.ref === seat?.ref }, `${m.name} (${m.providerLabel})`))));
  const note = seat && modelByRef(seat.ref).note;
  return h("li", { class: `dept tone-${dept.id}` },
    h("div", { class: "line" }, h("h2", {}, dept.name), h("span", { class: `pill ${tone}` }, label)),
    h("p", { class: "muted" }, dept.role),
    seat && h("label", {}, h("span", {}, seat.namesake ? "Model" : "Stand-in doing this job"), h("select", {
      id: `model-${dept.id}`,
      onchange: (e) => { settings.models[dept.id] = e.target.value; persistSettings(); show("team", true); },
    }, groups)),
    !dept.connected && h("p", { class: "fine" }, dept.missing),
    note && h("p", { class: "fine" }, note));
}

function teamView() {
  const { catalog } = state;
  const seated = departments().filter((d) => seatFor(d.id));
  const row = (title, [label, tone], text) => h("li", {}, h("div", { class: "line" }, h("strong", {}, title), h("span", { class: `pill ${tone}` }, label)), h("p", { class: "fine" }, text));
  return { content: h("div", { class: "page" },
    h("h1", {}, "Team"),
    h("p", { class: "muted" }, "Six jobs, each named after the model family it was made for. A job says Connected only when a model from that family is really doing it."),
    h("ul", { class: "depts" }, departments().map(departmentCard)),
    seated.length > 0 && h("label", {}, h("span", {}, "Who writes the final answer"),
      h("select", { id: "writer", onchange: (e) => { settings.writer = e.target.value; persistSettings(); } },
        seated.map((d) => h("option", { value: d.id, selected: d.id === settings.writer }, `${d.short}: ${seatFor(d.id).modelName}`))),
      h("small", { class: "muted" }, "If that model is not taking part, the first one that is writes it.")),
    h("h2", {}, "Connections"),
    h("ul", { class: "list" }, catalog.providers.map((p) => row(p.label, PROVIDER_STATE[p.state === "configured" && state.proven.has(p.id) ? "connected" : p.state], p.message || `${p.modelCount} free models available.`))),
    h("h2", {}, "Research sources"),
    h("ul", { class: "list" }, catalog.search.map((s) => row(s.label, s.configured ? ["On", "ok"] : ["Not connected", "off"], SEARCH_NOTE[s.id] || ""))),
    h("button", {
      class: "wide", type: "button",
      onclick: async (e) => {
        e.target.disabled = true;
        e.target.textContent = "Checking…";
        try { await loadCatalog(); } catch { return start(); }
        show("team", true);
      },
    }, "Check connections again")) };
}

/* ---------- Library screen ---------- */

async function libraryView() {
  const isChats = state.libraryTab === "chats";
  const name = isChats ? "conversations" : "saved";
  const items = (await store.all(name)).sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
  const results = h("ul", { class: "list" });

  const remove = async (item) => {
    if (isChats && state.run && state.conversation?.id === item.id) return toast("Models are still answering. Stop them first.");
    if (!confirm(`Delete this ${isChats ? "chat" : "saved answer"}? It can't be undone.`)) return;
    if (isChats && state.conversation?.id === item.id) forgetConversation();
    await store.remove(name, item.id);
    state.saved.delete(item.id);
    show("library", true);
  };
  const chatRow = (c) => h("li", { class: "entry-row" },
    h("button", { class: "open", type: "button", onclick: () => openConversation(c) }, h("strong", {}, c.title),
      h("small", {}, `${formatWhen(c.updatedAt)} · ${c.turns.length} ${c.turns.length === 1 ? "question" : "questions"} · ${MODES[c.turns.at(-1)?.mode]?.label || "Chat"}`)),
    h("button", { class: "small", type: "button", "aria-label": `Delete ${c.title}`, onclick: () => remove(c) }, "Delete"));
  const savedRow = (s) => h("li", {}, h("details", {},
    h("summary", {}, h("strong", {}, s.question), h("small", {}, `${s.by} · ${formatWhen(s.createdAt)}`)),
    h("div", { class: "prose", html: renderMarkdown(s.text, s.sources) }),
    h("div", { class: "actions" },
      h("button", { class: "small", type: "button", onclick: () => copyText(plainTextWithSources(s.text, s.sources)) }, "Copy"),
      h("button", { class: "small", type: "button", onclick: () => remove(s) }, "Delete"))));
  const searchable = (item) => (isChats
    ? item.turns.map((t) => [t.question, t.final?.text, ...t.answers.map((a) => a.text)].join(" ")).join(" ")
    : `${item.question} ${item.text}`).toLowerCase();

  const draw = () => {
    const words = state.filter.toLowerCase().split(/\s+/).filter(Boolean);
    const found = words.length ? items.filter((item) => { const text = searchable(item); return words.every((w) => text.includes(w)); }) : items;
    const emptyText = words.length ? "Nothing matches that search." : isChats ? "Your chats will appear here." : "Tap Save under any answer to keep it here.";
    results.replaceChildren(...(found.length ? found.map(isChats ? chatRow : savedRow) : [h("li", { class: "muted" }, emptyText)]));
  };
  draw();

  return { content: h("div", { class: "page" }, h("h1", {}, "Library"),
    h("div", { class: "segmented", role: "group", "aria-label": "Show" }, [["chats", "Chats"], ["saved", "Saved answers"]].map(([id, label]) => h("button", {
      type: "button", "aria-pressed": String(state.libraryTab === id),
      onclick: () => { state.libraryTab = id; state.filter = ""; show("library", true); },
    }, label))),
    h("input", {
      type: "search", value: state.filter, placeholder: isChats ? "Search chats" : "Search saved answers", "aria-label": isChats ? "Search chats" : "Search saved answers",
      oninput: (e) => { state.filter = e.target.value; draw(); },
    }),
    results) };
}

function openConversation(conversation) {
  if (conversation.id !== state.conversation?.id) {
    if (state.run) return toast("Models are still answering. Stop them first.");
    saveConversation(true);
    conversation.turns.forEach(markInterrupted);
    forgetConversation();
    state.conversation = conversation;
  }
  show("chat", true);
}

function newChat() {
  if (state.run) return toast("Models are still answering. Stop them first.");
  saveConversation(true);
  forgetConversation();
  show("chat", true);
}

/* ---------- Usage and settings screen ---------- */

async function refreshUsage() {
  try {
    const usage = await api.usage();
    for (const p of state.catalog.providers) if (usage[p.id]) p.usage = usage[p.id];
    drawPlan();
    if (state.view === "usage") show("usage", true);
  } catch { /* the numbers simply stay as they were */ }
}

function meter(title, value, note, bar) {
  return h("div", { class: "meter" },
    h("div", { class: "line" }, h("strong", {}, title), h("span", {}, value)),
    bar && h("progress", { max: bar[1], value: Math.min(bar[0], bar[1]), "aria-label": title }),
    h("p", { class: "fine" }, note));
}

async function usageView() {
  const { rows, today, neurons, cost } = summarizeUsage(await store.all("usage"), state.catalog.models);
  const provider = (id) => state.catalog.providers.find((p) => p.id === id);
  const count = (id) => `${today[id] || 0} ${today[id] === 1 ? "request" : "requests"}`;
  const off = (id) => !provider(id) || provider(id).state === "not_configured";
  const live = provider("openrouter")?.usage;
  const fileInput = h("input", { type: "file", id: "restore-file", accept: "application/json,.json", hidden: true, onchange: restoreBackup });

  return { content: h("div", { class: "page" }, h("h1", {}, "Usage"),
    h("h2", {}, "Today"),
    live?.limit != null
      ? meter("OpenRouter", `${live.used} of ${live.limit} free requests`, "Live count from OpenRouter. Resets at midnight UTC.", [live.used, live.limit])
      : meter("OpenRouter", off("openrouter") ? "Not connected" : count("openrouter"), off("openrouter") ? "Add a free OpenRouter key to use it." : "Counted on this device. OpenRouter did not report a limit."),
    off("workers-ai") ? meter("Cloudflare AI", "Not connected", "Comes with Cloudflare once the app is deployed there.")
      : meter("Cloudflare AI", `${formatNumber(neurons)} of 10,000 units`, `${count("workers-ai")}. Reported by Cloudflare for this device. Other devices and apps on your account share the same allowance.`, [neurons, 10_000]),
    meter("Google Gemini", off("gemini") ? "Not connected" : count("gemini"), off("gemini") ? "Optional. Add a free Google AI Studio key to use it." : "Counted on this device. Google AI Studio shows your exact limit."),
    h("p", { class: cost > 0 ? "problem" : "fine" }, cost > 0
      ? `Providers reported charges of $${cost.toFixed(4)}. This app should only use free models, so check your provider accounts.`
      : "Charges reported by providers: $0.00"),

    h("h2", {}, "By model, last 60 days"),
    rows.length ? h("div", { class: "table-scroll", tabindex: "0", role: "group", "aria-label": "Requests by model" }, h("table", { class: "numbers" },
      h("thead", {}, h("tr", {}, ["Model", "Requests", "Failed", "Tokens"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, rows.map((r) => h("tr", {}, h("th", { scope: "row" }, r.name), [r.requests, r.failed, r.tokens].map((n) => h("td", {}, formatNumber(n))))))))
      : h("p", { class: "muted" }, "Requests are counted here once you ask something."),

    h("h2", {}, "Appearance"),
    h("div", { class: "segmented", role: "group", "aria-label": "Theme" }, [["auto", "Match device"], ["light", "Light"], ["dark", "Dark"]].map(([id, label]) => h("button", {
      type: "button", "aria-pressed": String(settings.theme === id),
      onclick: () => { settings.theme = id; persistSettings(); applyTheme(); show("usage", true); },
    }, label))),

    h("h2", {}, "Your data"),
    h("p", { class: "muted" }, "Chats and saved answers are stored only on this device. Back them up now and then: deleting the app or clearing Safari's data erases them."),
    h("div", { class: "actions" },
      h("button", { class: "small strong", type: "button", onclick: downloadBackup }, "Back up"),
      h("button", { class: "small", type: "button", onclick: () => fileInput.click() }, "Restore"), fileInput,
      h("button", { class: "small", type: "button", onclick: eraseAll }, "Erase everything"),
      h("button", { class: "small", type: "button", onclick: signOut }, "Sign out"))) };
}

async function signOut() {
  if (state.run) return toast("Models are still answering. Stop them first.");
  try { await api.signOut(); } catch { return toast("Could not sign out. Check your connection."); }
  start();
}

async function downloadBackup() {
  saveConversation(true);
  const name = `super-ai-hq-${utcDay()}.json`;
  const file = new File([JSON.stringify(await store.exportAll())], name, { type: "application/json" });
  // A Home Screen app on iPhone can't download files, but it can share them to Files.
  if (isTouch() && navigator.canShare?.({ files: [file] })) {
    try { return await navigator.share({ files: [file] }); } catch (error) { if (error.name === "AbortError") return; }
  }
  const url = URL.createObjectURL(file);
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function restoreBackup(event) {
  const [file] = event.target.files;
  if (!file) return;
  try {
    const count = await store.importAll(JSON.parse(await file.text()));
    await loadSaved();
    toast(`Restored ${count} ${count === 1 ? "item" : "items"}`);
    show("usage", true);
  } catch (error) {
    toast(error instanceof SyntaxError ? "That file is not a Super AI HQ backup." : error.message);
  }
}

async function eraseAll() {
  if (state.run) return toast("Models are still answering. Stop them first.");
  if (!confirm("Erase every chat, saved answer and usage record on this device? It can't be undone.")) return;
  forgetConversation();
  state.saved.clear();
  for (const name of ["conversations", "saved", "usage"]) await store.clear(name);
  toast("Everything on this device was erased");
  show("usage", true);
}

/* ---------- Frame, sign-in and start-up ---------- */

const TABS = { chat: ["Chat", chatView], team: ["Team", teamView], library: ["Library", libraryView], usage: ["Usage", usageView] };
let showing = 0;

async function show(view, redraw = false) {
  if (view === state.view && !redraw) return;
  const ticket = ++showing;
  const keepScroll = view === state.view ? document.querySelector(".page")?.scrollTop : 0;
  const focusId = document.activeElement?.id;
  state.view = view;
  let screen;
  try { screen = await TABS[view][1](); } catch (error) {
    console.error(error);
    screen = { content: h("div", { class: "page" }, h("p", { class: "problem" }, "This browser would not open the app's saved data. Private Browsing may be on.")) };
  }
  const main = document.getElementById("screen");
  if (ticket !== showing || !main) return; // another tab was tapped while this one loaded
  main.replaceChildren(...[screen.content].flat());
  screen.ready?.();
  if (keepScroll) main.querySelector(".page").scrollTop = keepScroll;
  if (focusId && focusId !== "prompt") document.getElementById(focusId)?.focus({ preventScroll: true });
  for (const button of document.querySelectorAll("nav button")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

const mark = (size) => h("img", { src: "icons/icon.svg", alt: "", width: String(size), height: String(size) });

function drawFrame() {
  root.replaceChildren(
    h("header", { class: "top" }, h("span", { class: "brand" }, mark(28), "Super AI HQ"),
      h("button", { class: "small", type: "button", onclick: newChat }, icon("plus"), "New chat")),
    h("main", { id: "screen" }),
    h("nav", { "aria-label": "Main" }, Object.entries(TABS).map(([id, [label]]) => h("button", { type: "button", "data-view": id, onclick: () => show(id) }, icon(id), label))));
}

function messageScreen(title, text, action) {
  root.replaceChildren(h("main", { class: "gate" }, mark(64), h("h1", {}, title), h("p", {}, text), action));
}

const retryButton = () => h("button", { class: "wide", type: "button", onclick: start }, "Try again");

function signInScreen() {
  const problem = h("p", { class: "problem", role: "alert" });
  const code = h("input", { type: "password", name: "password", id: "code", autocomplete: "current-password", required: true });
  const button = h("button", { class: "wide strong", type: "submit" }, "Sign in");
  const onsubmit = async (e) => {
    e.preventDefault();
    button.disabled = true;
    problem.textContent = "";
    try { await api.signIn(code.value); } catch (error) {
      problem.textContent = error.message;
      button.disabled = false;
      return code.select();
    }
    start();
  };
  messageScreen("Super AI HQ", "Enter the access code you chose during setup.", h("form", { onsubmit },
    h("input", { type: "text", name: "username", value: "Super AI HQ", autocomplete: "username", hidden: true }),
    h("label", { for: "code" }, h("span", {}, "Access code"), code), problem, button));
}

async function loadCatalog() {
  try { state.catalog = await api.catalog(); } catch (error) {
    if (error.code === "signed_out" || !state.catalog) throw error;
    toast(error.message);
  }
}

async function loadSaved() {
  state.saved = new Set((await store.all("saved")).map((s) => s.id));
  state.proven = new Set((await store.all("usage")).filter((u) => u.ok).map((u) => u.provider));
}

async function start() {
  try {
    const session = await api.session();
    if (session.setupProblem) return messageScreen("Almost ready", `${session.setupProblem} Set it in your Cloudflare Pages project under Settings, Variables and Secrets, then redeploy.`, retryButton());
    if (!session.signedIn) return signInScreen();
    messageScreen("Super AI HQ", "Checking which models are connected…");
    await loadCatalog();
  } catch (error) {
    if (error.code === "signed_out") return signInScreen();
    if (error.code === "no_backend") return messageScreen("Server not found", `${error.message} Open the app at its Cloudflare Pages address instead.`, retryButton());
    if (!(error instanceof ApiError)) console.error(error);
    return messageScreen("Can't connect", "The app could not reach its server. Check your connection and try again.", retryButton());
  }
  try {
    await loadSaved();
    await store.pruneUsage();
  } catch {
    toast("This browser won't let the app save chats. Private Browsing may be on.");
  }
  drawFrame();
  await show("chat", true);
}

function applyTheme() {
  if (settings.theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = settings.theme;
  const dark = settings.theme === "dark" || (settings.theme === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = dark ? "#101418" : "#f2f4f6";
}

// iPhone's keyboard covers the page instead of shrinking it. Size the app to the
// part of the screen that is actually visible so the text box is never hidden.
function fitToScreen() {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale > 1.01) return; // pinch-zoomed: leave the layout alone
  document.documentElement.style.setProperty("--app-height", `${viewport.height}px`);
  const typing = /^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement?.tagName || "");
  document.documentElement.classList.toggle("keyboard", typing && screen.height - viewport.height > 280 && isTouch());
  if (viewport.offsetTop || window.scrollY) window.scrollTo(0, 0);
}
window.visualViewport?.addEventListener("resize", fitToScreen);
window.visualViewport?.addEventListener("scroll", fitToScreen);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveConversation(true); });
window.addEventListener("pagehide", () => saveConversation(true));

fitToScreen();
applyTheme();
start();
