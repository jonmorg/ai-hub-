// Tiny helpers for building the screen without a framework.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "html") el.innerHTML = value; // only ever given icons or renderMarkdown output
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el && typeof value !== "string") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const svg = (body) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICONS = {
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  team: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v.01M19.4 7.8v.01M19.4 16.2v.01M12 20.5v.01M4.6 16.2v.01M4.6 7.8v.01" stroke-width="3.4"/>',
  library: '<path d="M6 4h12v16l-6-4-6 4z"/>',
  usage: '<path d="M5 20v-6M12 20V4M19 20v-9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
};
export const icon = (name) => h("span", { class: "icon", html: svg(ICONS[name]) });

let toastTimer;
export function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

export const announce = (message) => { document.getElementById("announce").textContent = message; };

export const formatNumber = (n) => new Intl.NumberFormat("en-US").format(Math.round(n));

export function formatWhen(ts) {
  const date = new Date(ts);
  const sameDay = date.toDateString() === new Date().toDateString();
  return date.toLocaleString("en-US", sameDay ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied");
  } catch {
    toast("Your browser blocked copying. Press and hold the text instead.");
  }
}
