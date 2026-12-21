// Everything personal stays on this device: chats, saved answers and the usage
// log live in the browser's own database and are never uploaded.

const NAME = "super-ai-hq";
const STORES = ["conversations", "saved", "usage"];
const USAGE_DAYS = 60;
let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => { for (const name of STORES) request.result.createObjectStore(name, { keyPath: "id" }); };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      // iPhone can drop the connection while the app sleeps; reopen next time.
      request.result.onclose = () => { opening = null; };
      resolve(request.result);
    };
    request.onerror = () => { opening = null; reject(request.error); };
  });
  return opening;
}

async function run(store, mode, action, retried = false) {
  const db = await open();
  let transaction;
  try {
    transaction = db.transaction(store, mode);
  } catch (error) {
    if (retried) throw error;
    opening = null;
    return run(store, mode, action, true);
  }
  return new Promise((resolve, reject) => {
    const request = action(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });
}

export const store = {
  put: (name, item) => run(name, "readwrite", (s) => s.put(item)),
  get: (name, id) => run(name, "readonly", (s) => s.get(id)),
  all: (name) => run(name, "readonly", (s) => s.getAll()),
  remove: (name, id) => run(name, "readwrite", (s) => s.delete(id)),
  clear: (name) => run(name, "readwrite", (s) => s.clear()),

  async exportAll() {
    const data = {};
    for (const name of STORES) data[name] = await this.all(name);
    return { app: "super-ai-hq", version: 1, exportedAt: new Date().toISOString(), data };
  },

  // Adds a backup to what is already here. Returns how many items were added.
  async importAll(backup) {
    const data = checkBackup(backup);
    let count = 0;
    for (const name of STORES) for (const item of data[name]) { await this.put(name, item); count++; }
    return count;
  },

  async pruneUsage(now = Date.now()) {
    const cutoff = now - USAGE_DAYS * 86_400_000;
    for (const entry of await this.all("usage")) if (entry.ts < cutoff) await this.remove("usage", entry.id);
  },
};

const isText = (v) => typeof v === "string";
const isSource = (s) => s && Number.isInteger(s.n) && isText(s.title) && /^https?:\/\//.test(s.url);
const isCall = (c) => c && Number.isInteger(c.seat) && isText(c.status) && isText(c.text);
const isTurn = (t) => t && isText(t.id) && isText(t.question) && isText(t.mode) && Array.isArray(t.seats) &&
  t.seats.every((s) => s && isText(s.ref) && isText(s.modelName)) &&
  [t.answers, t.critiques].every((list) => Array.isArray(list) && list.every((c) => isCall(c) && t.seats[c.seat])) &&
  (t.final === null || (isCall(t.final) && t.seats[t.final.seat] && Array.isArray(t.final.basedOn) && Array.isArray(t.final.missing))) &&
  (t.research === null || (t.research && Array.isArray(t.research.sources) && t.research.sources.every(isSource) && Array.isArray(t.research.warnings) &&
    (t.research.plan == null || (isText(t.research.plan.query) && Array.isArray(t.research.plan.topics)))));

const CHECKS = {
  conversations: (c) => isText(c.title) && Number.isFinite(c.updatedAt) && Array.isArray(c.turns) && c.turns.every(isTurn),
  saved: (s) => isText(s.question) && isText(s.text) && isText(s.by) && Number.isFinite(s.createdAt) && Array.isArray(s.sources) && s.sources.every(isSource),
  usage: (u) => Number.isFinite(u.ts) && isText(u.day) && isText(u.provider) && isText(u.modelName),
};

// A backup file could be damaged or edited, so every item is checked before use.
export function checkBackup(backup) {
  if (backup?.app !== "super-ai-hq" || !backup.data) throw new Error("That file is not a Super AI HQ backup.");
  return Object.fromEntries(STORES.map((name) => {
    const list = Array.isArray(backup.data[name]) ? backup.data[name] : [];
    return [name, list.filter((item) => item && isText(item.id) && CHECKS[name](item))];
  }));
}

const DEFAULTS = { theme: "auto", mode: "debate", research: false, seats: ["gpt", "claude", "qwen"], solo: "gpt", writer: "gpt", models: {} };

export function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("hq-settings") || "{}") }; } catch { return { ...DEFAULTS }; }
}
export function saveSettings(settings) {
  try { localStorage.setItem("hq-settings", JSON.stringify(settings)); } catch { /* private mode: settings last until closed */ }
}
