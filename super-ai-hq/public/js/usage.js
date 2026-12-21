// Turns the on-device request log into the numbers on the Usage screen.

// Free allowances reset at midnight UTC, so "today" means the UTC day.
export const utcDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);

export function summarizeUsage(entries, models, day = utcDay()) {
  const rates = new Map(models.map((m) => [m.ref, m.neurons]));
  const byModel = new Map();
  const today = {};
  let neurons = 0;
  let cost = 0;
  for (const entry of entries) {
    cost += entry.cost || 0;
    if (entry.day === day) {
      today[entry.provider] = (today[entry.provider] || 0) + 1;
      const rate = rates.get(entry.ref);
      // Use the real figure when Cloudflare sent one; otherwise estimate from tokens.
      if (entry.neurons != null) neurons += entry.neurons;
      else if (rate) neurons += ((entry.input || 0) * rate[0] + (entry.output || 0) * rate[1]) / 1e6;
    }
    const key = entry.ref || entry.modelName;
    const row = byModel.get(key) || { name: entry.modelName, requests: 0, failed: 0, tokens: 0 };
    row.requests++;
    if (!entry.ok) row.failed++;
    row.tokens += (entry.input || 0) + (entry.output || 0);
    byModel.set(key, row);
  }
  return { rows: [...byModel.values()].sort((a, b) => b.requests - a.requests), today, neurons, cost };
}
