// Shared response helpers. Every error the browser sees goes through AppError,
// so the UI always gets a stable `code` plus a sentence a person can act on.

export class AppError extends Error {
  constructor(code, message, { status = 500, retryAfter = null } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const BASE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function json(data, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export function eventStream(body) {
  return new Response(body, {
    headers: { ...BASE_HEADERS, "content-type": "text/event-stream; charset=utf-8" },
  });
}

export function errorResponse(error) {
  if (error instanceof AppError) {
    return json(
      { error: { code: error.code, message: error.message, retryAfter: error.retryAfter } },
      { status: error.status },
    );
  }
  // Unknown failure: log the detail on the server, never send it to the browser.
  console.error("Unhandled error:", error?.stack || error);
  return json(
    { error: { code: "internal", message: "Something went wrong on the server. Try again.", retryAfter: null } },
    { status: 500 },
  );
}

export async function readJson(request, maxBytes = 300_000) {
  if (!(request.headers.get("content-type") || "").includes("application/json")) {
    throw new AppError("bad_request", "Expected a JSON request.", { status: 415 });
  }
  const text = await request.text();
  if (text.length > maxBytes) {
    throw new AppError("too_large", "That message is too long to send. Shorten it or start a new chat.", { status: 413 });
  }
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* handled below */ }
  throw new AppError("bad_request", "The request was not valid JSON.", { status: 400 });
}

// fetch() that gives up if the other side sends no response headers in time.
// Once headers arrive the timer stops, so long streamed answers are not cut off.
export async function fetchWithTimeout(url, init = {}, ms = 45_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
