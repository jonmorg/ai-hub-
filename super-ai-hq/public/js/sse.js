// Reads the streamed answers. All providers send server-sent events, with small
// differences in shape that are ironed out here.

export class SseParser {
  #buffer = "";
  #data = [];

  // Takes a piece of text (which may stop mid-line) and returns the complete events in it.
  feed(chunk) {
    this.#buffer += chunk;
    const events = [];
    let end;
    while ((end = this.#buffer.indexOf("\n")) !== -1) {
      const line = this.#buffer.slice(0, end).replace(/\r$/, "");
      this.#buffer = this.#buffer.slice(end + 1);
      if (line === "") {
        if (this.#data.length) events.push(this.#data.join("\n"));
        this.#data = [];
      } else if (line.startsWith("data:")) {
        this.#data.push(line.slice(5).replace(/^ /, ""));
      } // lines starting with ":" are keep-alive comments; other fields are unused
    }
    return events;
  }

  // Some servers close the connection without the final blank line.
  flush() {
    return [...this.feed("\n"), ...this.feed("\n")];
  }
}

// Turns one decoded event into { text, thinking, error, usage, model, finish }.
export function readEvent(event) {
  const choice = event.choices?.[0];
  const error = event.error || choice?.error || null;
  const usage = event.usage || event.response?.usage || null;
  const delta = choice?.delta || {};
  let text = typeof delta.content === "string" ? delta.content : "";
  if (!text && typeof event.response === "string") text = event.response; // Cloudflare's older format
  if (!text && event.type === "response.output_text.delta") text = event.delta || "";
  return {
    text,
    thinking: Boolean(delta.reasoning || delta.reasoning_content),
    error,
    usage: usage && {
      input: usage.prompt_tokens ?? usage.input_tokens ?? 0,
      output: usage.completion_tokens ?? usage.output_tokens ?? 0,
      cost: Number(usage.cost) || 0,
      neurons: usage.neurons ?? null, // Cloudflare's unit; other providers don't send it
    },
    model: event.model || null,
    finish: choice?.finish_reason || null,
  };
}

// Some models write their private reasoning inline as <think>…</think>. Keep only the answer.
export function stripThinking(text) {
  const close = text.lastIndexOf("</think>");
  if (close !== -1) return text.slice(close + 8).trimStart();
  return /^\s*<think>/.test(text) ? "" : text;
}
