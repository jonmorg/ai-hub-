// OpenRouter: one key, many models. This app only ever uses its $0 models.
//
// Three independent locks keep it free:
//   1. the list shown to the user keeps only models whose every price is zero;
//   2. chat() refuses any id that does not end in ":free";
//   3. each request tells OpenRouter the maximum acceptable price is $0.

import { AppError, fetchWithTimeout } from "../http.js";

const DEFAULT_BASE = "https://openrouter.ai/api/v1";
const LIST_TTL_MS = 10 * 60_000;
let listCache = null; // { base, at, models }

const base = (env) => env.OPENROUTER_BASE_URL || DEFAULT_BASE;
const auth = (env) => ({ authorization: `Bearer ${env.OPENROUTER_API_KEY}` });

// Some models list free tokens but charge per request, so check every price.
export function isCompletelyFree(model) {
  const prices = Object.entries(model.pricing || {}).filter(([name]) => name !== "discount");
  return prices.length > 0 && prices.every(([, price]) => Number(price) === 0);
}

export function isUsable(model, now = Date.now()) {
  const output = model.architecture?.output_modalities || [];
  const input = model.architecture?.input_modalities || [];
  const expired = model.expiration_date && Date.parse(model.expiration_date) < now;
  return (
    typeof model.id === "string" &&
    model.id.endsWith(":free") &&
    !model.id.startsWith("~") && // "~" ids are moving aliases of models already listed
    isCompletelyFree(model) &&
    output.length === 1 && output[0] === "text" &&
    input.includes("text") &&
    !expired
  );
}

function toModel(raw) {
  const [maker, name] = raw.name.includes(": ") ? raw.name.split(/: (.*)/) : [raw.id.split("/")[0], raw.name];
  return {
    id: raw.id,
    name: name.replace(/\s*\(free\)$/i, ""),
    maker,
    contextLength: raw.context_length || null,
    note: null,
  };
}

async function listModels(env) {
  const now = Date.now();
  if (listCache && listCache.base === base(env) && now - listCache.at < LIST_TTL_MS) return listCache.models;
  // max_price=0 shrinks the download from ~960 KB to ~28 KB.
  const response = await fetchWithTimeout(`${base(env)}/models?max_price=0`, {}, 15_000);
  if (!response.ok) throw new AppError("provider_down", "OpenRouter's model list is unavailable right now.", { status: 502 });
  const { data } = await response.json();
  const models = data.filter((m) => isUsable(m, now)).map(toModel);
  listCache = { base: base(env), at: now, models };
  return models;
}

async function keyInfo(env) {
  const response = await fetchWithTimeout(`${base(env)}/key`, { headers: auth(env) }, 15_000);
  if (response.status === 401 || response.status === 403) {
    throw new AppError("bad_key", "OpenRouter rejected the key. Make a new one and update OPENROUTER_API_KEY.", { status: 502 });
  }
  if (!response.ok) throw new AppError("provider_down", "OpenRouter could not be reached to check the key.", { status: 502 });
  return (await response.json()).data || {};
}

export function mapError(status, body, headers = new Headers()) {
  const message = String(body?.error?.message || "");
  const retryAfter = Number(headers.get("retry-after")) || null;
  if (/data policy|privacy|guardrail/i.test(message)) {
    return new AppError("privacy_setting", "OpenRouter is blocking free models for this account. Allow free model endpoints at openrouter.ai/settings/privacy, then retry.", { status: 403 });
  }
  if (status === 401) return new AppError("bad_key", "OpenRouter rejected the key. Update OPENROUTER_API_KEY.", { status: 502 });
  if (status === 402) return new AppError("payment_required", "OpenRouter asked for payment, so the request was stopped. Nothing was bought.", { status: 402 });
  if (status === 429) {
    return /per-day|daily/i.test(message)
      ? new AppError("daily_limit", "Today's free OpenRouter requests are used up. They reset at midnight UTC.", { status: 429, retryAfter })
      : new AppError("rate_limited", "This free model is busy right now. Wait a minute or pick another model.", { status: 429, retryAfter });
  }
  if (status === 403) return new AppError("refused", "The provider's filter refused this prompt.", { status: 403 });
  if (status === 404) return new AppError("model_gone", "This model is no longer offered free. Pick another one in Team.", { status: 404 });
  if (status === 408 || status === 504) return new AppError("timeout", "The model took too long to respond.", { status: 504 });
  if (status === 400 || status === 413) return new AppError("bad_request", "The model could not accept this request. It may be too long.", { status: 400 });
  return new AppError("provider_down", "This model's provider is having problems. Try again or pick another model.", { status: 502, retryAfter });
}

export default {
  id: "openrouter",
  label: "OpenRouter",
  secret: "OPENROUTER_API_KEY",
  setup: "Add a free key from openrouter.ai/keys as OPENROUTER_API_KEY.",

  isConfigured: (env) => Boolean(env.OPENROUTER_API_KEY),

  async connect(env) {
    const [models, key] = await Promise.all([listModels(env), keyInfo(env)]);
    return { models, usage: usageFrom(key), verified: true };
  },

  async usage(env) {
    return usageFrom(await keyInfo(env));
  },

  async chat(env, { model, messages, maxTokens }) {
    if (!model.endsWith(":free")) {
      throw new AppError("not_free", "That model costs money, so this app will not call it.", { status: 403 });
    }
    const response = await fetchWithTimeout(`${base(env)}/chat/completions`, {
      method: "POST",
      headers: { ...auth(env), "content-type": "application/json", "x-title": "Super AI HQ" },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        max_tokens: maxTokens,
        provider: { max_price: { prompt: 0, completion: 0, request: 0 } },
      }),
    });
    if (!response.ok) {
      throw mapError(response.status, await response.json().catch(() => null), response.headers);
    }
    return response.body;
  },
};

function usageFrom(key) {
  const daily = key.free_model_daily_requests;
  return {
    used: daily?.used ?? null,
    limit: daily?.limit ?? null,
    remaining: daily?.remaining ?? (daily ? Math.max(0, daily.limit - daily.used) : null),
    spentUsd: key.usage ?? null,
  };
}

export const resetCacheForTests = () => { listCache = null; };
