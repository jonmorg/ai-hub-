// Cloudflare Workers AI: needs no key, only the "AI" binding in wrangler.toml.
// Free allowance: 10,000 neurons a day, shared by every app on the account.
//
// This list is curated by hand because Cloudflare retires models and reserves
// some for paid plans. Checked against its docs on 2026-12-20.
// Thinking is off for Qwen: in a live debate it took 105 seconds and most of the
// day's cost. GLM is cheap but thinks at length, so it gets more room to finish.
// `neurons` = [input, output] cost per million tokens, used for the estimate in Usage.

import { AppError } from "../http.js";

const MODELS = [
  { id: "@cf/openai/gpt-oss-120b", name: "gpt-oss-120b", maker: "OpenAI", contextLength: 128_000, neurons: [31818, 68182], note: "OpenAI's open-weight model. Not ChatGPT.", options: { reasoning_effort: "low" } },
  { id: "@cf/qwen/qwen3.8-27b", name: "Qwen 3.8 27B", maker: "Qwen", contextLength: 262_144, neurons: [40909, 290909], note: null, options: { chat_template_kwargs: { enable_thinking: false } } },
  { id: "@cf/zai-org/glm-4.7-flash", name: "GLM 4.7 Flash", maker: "Z.ai", contextLength: 131_072, neurons: [5500, 36400], note: null, minTokens: 4096 },
  { id: "@cf/google/gemma-4-26b-a4b-it", name: "Gemma 4 26B", maker: "Google", contextLength: 256_000, neurons: [9091, 27273], note: "Google's open-weight model. Not Gemini." },
  { id: "@cf/openai/gpt-oss-20b", name: "gpt-oss-20b", maker: "OpenAI", contextLength: 128_000, neurons: [18182, 27273], note: "OpenAI's smaller open-weight model. Not ChatGPT.", options: { reasoning_effort: "low" } },
  { id: "@cf/mistralai/mistral-small-3.1-24b-instruct", name: "Mistral Small 3.1", maker: "Mistral", contextLength: 128_000, neurons: [31876, 50488], note: null },
];

export const DAILY_NEURONS = 10_000;

export function mapError(error) {
  const text = `${error?.code ?? ""} ${error?.message ?? error}`;
  if (/\b3036\b|daily free allocation/i.test(text)) return new AppError("daily_limit", "Today's free Cloudflare AI allowance is used up. It resets at midnight UTC.", { status: 429 });
  if (/\b3040\b|capacity/i.test(text)) return new AppError("rate_limited", "Cloudflare is at capacity for this model. Wait a minute or pick another.", { status: 429 });
  if (/\b5035\b|paid plan/i.test(text)) return new AppError("not_free", "Cloudflare now requires a paid plan for this model. Pick another one in Team.", { status: 403 });
  if (/\b(5007|5028|3042)\b|no such model|deprecated/i.test(text)) return new AppError("model_gone", "Cloudflare has retired this model. Pick another one in Team.", { status: 404 });
  if (/\b(3007|3008)\b|time(d )?out/i.test(text)) return new AppError("timeout", "The model took too long to respond.", { status: 504 });
  if (/\b(3006|5004|3003)\b|too large|context/i.test(text)) return new AppError("bad_request", "The model could not accept this request. It may be too long.", { status: 400 });
  return new AppError("provider_down", "Cloudflare AI is having problems. Try again or pick another model.", { status: 502 });
}

export default {
  id: "workers-ai",
  label: "Cloudflare AI",
  secret: null,
  setup: "Built in. It turns on when the app is deployed with the AI binding.",

  isConfigured: (env) => Boolean(env.AI) && String(env.WORKERS_AI ?? "on").toLowerCase() !== "off",

  async connect() {
    return {
      models: MODELS.map(({ options, minTokens, ...model }) => model),
      usage: { limitNeurons: DAILY_NEURONS },
      verified: false, // Cloudflare offers no free "is it working" check; the first answer proves it.
    };
  },

  async usage() {
    return { limitNeurons: DAILY_NEURONS };
  },

  async chat(env, { model, messages, maxTokens }) {
    const known = MODELS.find((m) => m.id === model);
    if (!known) throw new AppError("model_gone", "That Cloudflare model is not on this app's free list.", { status: 404 });
    try {
      const result = await env.AI.run(model, { messages, stream: true, max_tokens: Math.max(maxTokens, known.minTokens || 0), ...known.options });
      const body = result instanceof Response ? result.body : result;
      if (!(body instanceof ReadableStream)) throw new Error("no stream returned");
      return body;
    } catch (error) {
      console.error("Workers AI error:", error?.message || error);
      throw mapError(error);
    }
  },
};
