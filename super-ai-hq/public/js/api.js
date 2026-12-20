import { SseParser, readEvent, stripThinking } from "./sse.js";

const IDLE_LIMIT_MS = 90_000;

export class ApiError extends Error {
  constructor(code, message, retryAfter = null) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const dropped = () => new ApiError("connection", "The connection dropped. iPhone pauses requests when you leave the app, so keep it open while models answer.");

async function call(path, { method = "GET", body, signal } = {}) {
  let response;
  try {
    response = await fetch(`/api/${path}`, {
      method, signal, credentials: "same-origin",
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw dropped();
  }
  if (response.ok) return response;
  const data = await response.json().catch(() => null);
  if (data?.error) throw new ApiError(data.error.code, data.error.message, data.error.retryAfter);
  throw new ApiError("no_backend", response.status === 404 || response.status === 405
    ? "This address has the app's screens but not its server."
    : `The server returned an unexpected error (${response.status}).`);
}

const getJson = async (path, options) => {
  const response = await call(path, options);
  try { return await response.json(); } catch { throw new ApiError("no_backend", "This address has the app's screens but not its server."); }
};

export const api = {
  session: () => getJson("session"),
  signIn: (code) => getJson("session", { method: "POST", body: { code } }),
  signOut: () => getJson("session", { method: "DELETE" }),
  catalog: () => getJson("catalog"),
  usage: () => getJson("usage"),
  research: (question, signal) => getJson("research", { method: "POST", body: { question }, signal }),
};

function streamError(error) {
  const code = Number(error.code);
  if (code === 429) return new ApiError("rate_limited", "This free model got too busy and stopped. Wait a minute or pick another.");
  if (code === 402) return new ApiError("payment_required", "The provider asked for payment, so the request was stopped. Nothing was bought.");
  return new ApiError("provider_down", "The model stopped with an error before finishing.");
}

// Streams one model's answer. Resolves only with real text from the model;
// an empty or failed reply is always an error, never a blank "success".
export async function streamChat({ model, messages, maxTokens, signal, onText }) {
  const idle = new AbortController();
  let timer;
  const keepAlive = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), IDLE_LIMIT_MS); };
  const combined = AbortSignal.any ? AbortSignal.any([signal, idle.signal].filter(Boolean)) : signal;
  const result = { text: "", model: null, usage: null, truncated: false };
  let raw = "";
  keepAlive();

  const take = (events) => {
    let failure = null;
    for (const data of events) {
      if (data === "[DONE]") continue;
      let parsed;
      try { parsed = readEvent(JSON.parse(data)); } catch { continue; }
      if (parsed.error) { failure = streamError(parsed.error); break; }
      if (parsed.usage) result.usage = parsed.usage;
      if (parsed.model) result.model = parsed.model;
      if (parsed.finish === "length") result.truncated = true;
      if (parsed.text) raw += parsed.text;
    }
    const text = stripThinking(raw);
    if (text !== result.text) { result.text = text; onText?.(text); }
    if (failure) throw failure; // after saving the text that arrived with it
  };

  try {
    const response = await call("chat", { method: "POST", body: { model, messages, maxTokens }, signal: combined });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      keepAlive();
      take(parser.feed(decoder.decode(value, { stream: true })));
    }
    take([...parser.feed(decoder.decode()), ...parser.flush()]);
  } catch (error) {
    let failure = error;
    if (signal?.aborted) failure = new ApiError("stopped", "Stopped.");
    else if (idle.signal.aborted) failure = new ApiError("timeout", "The model went quiet for 90 seconds, so the request was ended.");
    else if (!(error instanceof ApiError)) failure = dropped();
    failure.partialText = result.text;
    failure.usage = result.usage;
    throw failure;
  } finally {
    clearTimeout(timer);
  }

  result.text = result.text.trim();
  if (!result.text) {
    const failure = new ApiError("empty", result.truncated
      ? "The model used its whole length limit thinking and never wrote an answer."
      : "The model replied with nothing.");
    failure.usage = result.usage;
    throw failure;
  }
  return result;
}
