// Google Gemini through Google AI Studio's free tier (optional).
// Uses Google's OpenAI-compatible endpoint, so streaming matches the other providers.
//
// Only models Google lists as "Free of charge" are allowed (checked 2026-12-20).
// With billing left off on the Google project, Google cannot charge for anything.

import { AppError, fetchWithTimeout } from "../http.js";

const DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";

const FREE_MODELS = [
  { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
  { id: "gemini-helium", name: "Gemini Helium" },
  { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
  { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash" },
  { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite" },
  { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash-Lite" },
];

const base = (env) => env.GEMINI_BASE_URL || DEFAULT_BASE;
const auth = (env) => ({ authorization: `Bearer ${env.GEMINI_API_KEY}` });

export function mapError(status, body, headers = new Headers()) {
  const error = Array.isArray(body) ? body[0]?.error : body?.error;
  const message = String(error?.message || "");
  const retryAfter = Number(headers.get("retry-after")) || null;
  if (/api key/i.test(message) || status === 401) return new AppError("bad_key", "Google rejected the key. Update GEMINI_API_KEY.", { status: 502 });
  if (status === 429) {
    return /per ?day/i.test(JSON.stringify(error || ""))
      ? new AppError("daily_limit", "Today's free Gemini requests are used up. They reset at midnight Pacific time.", { status: 429, retryAfter })
      : new AppError("rate_limited", "Gemini's free limit was hit. Wait a minute or pick another model.", { status: 429, retryAfter });
  }
  if (status === 403) return new AppError("refused", "Google refused this request for this key.", { status: 403 });
  if (status === 404) return new AppError("model_gone", "This Gemini model is no longer available. Pick another one in Team.", { status: 404 });
  if (status === 400 || status === 413) return new AppError("bad_request", "Gemini could not accept this request. It may be too long.", { status: 400 });
  return new AppError("provider_down", "Gemini is having problems. Try again or pick another model.", { status: 502, retryAfter });
}

export default {
  id: "gemini",
  label: "Google Gemini",
  secret: "GEMINI_API_KEY",
  setup: "Optional. Add a free key from aistudio.google.com/apikey as GEMINI_API_KEY.",

  isConfigured: (env) => Boolean(env.GEMINI_API_KEY),

  async connect(env) {
    const response = await fetchWithTimeout(`${base(env)}/models`, { headers: auth(env) }, 15_000);
    if (!response.ok) throw mapError(response.status, await response.json().catch(() => null), response.headers);
    const { data = [] } = await response.json();
    const offered = new Set(data.map((m) => String(m.id).replace(/^models\//, "")));
    return {
      models: FREE_MODELS.filter((m) => offered.has(m.id)).map((m) => ({ ...m, maker: "Google", contextLength: null, note: null })),
      usage: null, // Google shows remaining quota only inside AI Studio.
      verified: true,
    };
  },

  async usage() {
    return null;
  },

  async chat(env, { model, messages, maxTokens }) {
    if (!FREE_MODELS.some((m) => m.id === model)) {
      throw new AppError("not_free", "That Gemini model is not on the free tier, so this app will not call it.", { status: 403 });
    }
    const response = await fetchWithTimeout(`${base(env)}/chat/completions`, {
      method: "POST",
      headers: { ...auth(env), "content-type": "application/json" },
      body: JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true }, max_tokens: maxTokens }),
    });
    if (!response.ok) throw mapError(response.status, await response.json().catch(() => null), response.headers);
    return response.body;
  },
};
