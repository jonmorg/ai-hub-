// The six AI departments are jobs. Each one prefers its namesake model family,
// but only shows as connected when a model from that family is really reachable.
// Otherwise the job is done by a clearly labelled stand-in.

export const DEPARTMENTS = [
  {
    id: "gpt", name: "GPT", role: "Strategy and coordination", short: "Strategy",
    family: /(^|\/)gpt-/i, standIns: [/nemotron-3-ultra/i, /glm-5/i, /intellect/i],
    missing: "No free GPT model is reachable right now.",
    lens: "Focus on strategy: goals, trade-offs, priorities and the clearest next step.",
  },
  {
    id: "claude", name: "Claude", role: "Coding and technical analysis", short: "Coding",
    family: /claude/i, standIns: [/glm-5/i, /glm-4/i, /intellect/i, /nemotron-3-ultra/i],
    missing: "Anthropic offers no free API access, so Claude is not connected.",
    lens: "Focus on technical accuracy: implementation details, edge cases and how to verify the answer.",
  },
  {
    id: "gemini", name: "Gemini", role: "Research and document analysis", short: "Research",
    family: /gemini/i, standIns: [/gemma-4-31b/i, /gemma/i, /nemotron.*super/i],
    missing: "Add a free Google AI Studio key to connect Gemini.",
    lens: "Focus on evidence: what is well established, what is contested, and what a source would need to show.",
  },
  {
    id: "grok", name: "Grok", role: "Trends and current information", short: "Trends",
    family: /grok/i, standIns: [/nemotron-3-ultra/i, /flint/i, /mistral/i, /lightning/i],
    missing: "xAI offers no free API access, so Grok is not connected.",
    lens: "Focus on what may have changed recently. Say plainly when your knowledge may be out of date.",
  },
  {
    id: "deepseek", name: "DeepSeek", role: "Reasoning", short: "Reasoning",
    family: /deepseek/i, standIns: [/intellect/i, /gpt-oss-20b/i, /nemotron/i],
    missing: "No free DeepSeek model is available right now.",
    lens: "Focus on reasoning: state assumptions, work step by step and check the conclusion.",
  },
  {
    id: "qwen", name: "Qwen", role: "Specialized tasks", short: "Specialist",
    family: /qwen/i, standIns: [/lightning/i, /mistral/i, /gemma/i],
    missing: "No free Qwen model is available right now.",
    lens: "Focus on the specialist details a generalist would miss.",
  },
];

// models: [{ ref, id, ... }] from every connected provider.
export function staffDepartments(models) {
  const taken = new Set();
  const staffed = new Map();
  const take = (department, model, isFamily) => {
    taken.add(model.ref);
    staffed.set(department.id, { defaultModel: model.ref, connected: isFamily });
  };

  // Namesakes first, so a stand-in never takes a model its own department needs.
  for (const d of DEPARTMENTS) {
    const match = models.find((m) => d.family.test(m.id) && !taken.has(m.ref));
    if (match) take(d, match, true);
  }
  for (const d of DEPARTMENTS) {
    if (staffed.has(d.id)) continue;
    const free = models.filter((m) => !taken.has(m.ref));
    const preferred = d.standIns.map((pattern) => free.find((m) => pattern.test(m.id))).find(Boolean);
    const standIn = preferred || free[0];
    if (standIn) take(d, standIn, false);
  }

  return DEPARTMENTS.map((d) => ({
    id: d.id, name: d.name, role: d.role, short: d.short, lens: d.lens,
    connected: staffed.get(d.id)?.connected || false,
    defaultModel: staffed.get(d.id)?.defaultModel || null,
    familyModels: models.filter((m) => d.family.test(m.id)).map((m) => m.ref),
    missing: d.missing,
  }));
}
