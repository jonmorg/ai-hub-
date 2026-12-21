// The provider registry. To add a provider, write a module with the same shape
// as the others ({ id, label, secret, setup, isConfigured, connect, usage, chat })
// and add it here. chat() must return a stream of OpenAI-style server-sent events.

import openrouter from "./openrouter.js";
import workersAi from "./workers-ai.js";
import gemini from "./gemini.js";

export const providers = [workersAi, gemini, openrouter];

// Model references look like "openrouter/z-ai/glm-5.3:free": provider id, then that provider's model id.
export function parseModelRef(ref) {
  const slash = String(ref).indexOf("/");
  const provider = providers.find((p) => p.id === String(ref).slice(0, slash));
  return provider ? { provider, model: String(ref).slice(slash + 1) } : null;
}
