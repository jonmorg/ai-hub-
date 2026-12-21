// The whole API. server/worker.js calls handle(); tests call it directly.

import { AppError, errorResponse, eventStream, json, readJson } from "./http.js";
import { accessCodeProblem, isSignedIn, requireSameOrigin, signIn, signOutCookie } from "./auth.js";
import { parseModelRef, providers } from "./providers/index.js";
import { staffDepartments } from "./departments.js";
import { research, searchStatus } from "./search/index.js";

const MAX_MESSAGES = 30;
const MAX_CHARS = 160_000;
const ROLES = new Set(["system", "user", "assistant"]);

async function catalog(env) {
  const results = await Promise.all(providers.map(async (p) => {
    const info = { id: p.id, label: p.label };
    if (!p.isConfigured(env)) return { ...info, state: "not_configured", message: p.setup, models: [], usage: null };
    try {
      const { models, usage, verified } = await p.connect(env);
      return {
        ...info,
        state: verified ? "connected" : "configured",
        message: null,
        models: models.map((m) => ({ ...m, ref: `${p.id}/${m.id}`, provider: p.id, providerLabel: p.label })),
        usage,
      };
    } catch (error) {
      if (!(error instanceof AppError)) console.error(`${p.id} connect failed:`, error?.message || error);
      const message = error instanceof AppError ? error.message : `${p.label} could not be reached.`;
      return { ...info, state: "error", message, models: [], usage: null };
    }
  }));
  const models = results.flatMap((p) => p.models);
  return {
    providers: results.map(({ models: list, ...p }) => ({ ...p, modelCount: list.length })),
    models,
    departments: staffDepartments(models),
    search: searchStatus(env),
  };
}

function checkMessages(messages) {
  const valid = Array.isArray(messages) && messages.length > 0 && messages.length <= MAX_MESSAGES &&
    messages.every((m) => m && ROLES.has(m.role) && typeof m.content === "string" && m.content.length > 0);
  if (!valid) throw new AppError("bad_request", "The conversation was not in the expected format.", { status: 400 });
  if (messages.reduce((sum, m) => sum + m.content.length, 0) > MAX_CHARS) {
    throw new AppError("too_large", "This conversation is too long for the free models. Start a new chat.", { status: 413 });
  }
  return messages.map(({ role, content }) => ({ role, content }));
}

async function chat(request, env) {
  const body = await readJson(request);
  const target = parseModelRef(body.model);
  if (!target) throw new AppError("bad_request", "Unknown model.", { status: 400 });
  if (!target.provider.isConfigured(env)) {
    throw new AppError("not_connected", `${target.provider.label} is not connected. ${target.provider.setup}`, { status: 503 });
  }
  const messages = checkMessages(body.messages);
  const maxTokens = Math.min(Math.max(Number(body.maxTokens) || 2500, 256), 4096);
  try {
    // The stream is passed straight through: parsing it here would use up the
    // free plan's 10 ms of processing time. The browser does the parsing.
    return eventStream(await target.provider.chat(env, { model: target.model, messages, maxTokens }));
  } catch (error) {
    if (error?.name === "AbortError") throw new AppError("timeout", "The model took too long to start answering.", { status: 504 });
    if (error instanceof TypeError) throw new AppError("provider_down", `${target.provider.label} could not be reached.`, { status: 502 });
    throw error;
  }
}

async function usage(env) {
  const entries = await Promise.all(providers.filter((p) => p.isConfigured(env)).map(async (p) => {
    try { return [p.id, await p.usage(env)]; } catch { return [p.id, null]; }
  }));
  return Object.fromEntries(entries);
}

async function route(request, env) {
  const { pathname } = new URL(request.url);
  const action = `${request.method} ${pathname.replace(/\/+$/, "")}`;
  if (request.method !== "GET") requireSameOrigin(request);

  switch (action) {
    case "GET /api/session":
      return json({ app: "super-ai-hq", signedIn: await isSignedIn(request, env), setupProblem: accessCodeProblem(env) });
    case "POST /api/session": {
      const { code } = await readJson(request, 2_000);
      return json({ signedIn: true }, { headers: { "set-cookie": await signIn(request, env, code) } });
    }
    case "DELETE /api/session":
      return json({ signedIn: false }, { headers: { "set-cookie": signOutCookie(request) } });
  }

  if (!(await isSignedIn(request, env))) {
    throw new AppError("signed_out", "Sign in with your access code first.", { status: 401 });
  }

  switch (action) {
    case "GET /api/catalog":
      return json(await catalog(env));
    case "GET /api/usage":
      return json(await usage(env));
    case "POST /api/chat":
      return chat(request, env);
    case "POST /api/research": {
      const { question, plan } = await readJson(request);
      if (typeof question !== "string" || !question.trim()) throw new AppError("bad_request", "Nothing to search for.", { status: 400 });
      return json(await research(env, question.trim(), plan || {}));
    }
  }
  throw new AppError("not_found", "No such API address.", { status: 404 });
}

export async function handle(request, env) {
  try {
    return await route(request, env);
  } catch (error) {
    return errorResponse(error);
  }
}
