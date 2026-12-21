// One-person sign-in. Without it, anyone who found the web address could spend
// the owner's free quota. The server refuses to run until ACCESS_CODE is set.

import { AppError } from "./http.js";

const COOKIE = "hq_session";
const SESSION_DAYS = 90;
const MIN_CODE_LENGTH = 12;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

const encoder = new TextEncoder();
const failures = new Map(); // ip -> { count, since }; per-server-instance speed bump

const toHex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hmac(key, message) {
  const cryptoKey = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message)));
}

// Inputs are always equal-length hex digests, so this leaks nothing useful by timing.
function sameDigest(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function accessCodeProblem(env) {
  const code = env.ACCESS_CODE || "";
  if (!code) return "ACCESS_CODE is not set on the server yet.";
  if (code.length < MIN_CODE_LENGTH) return `ACCESS_CODE must be at least ${MIN_CODE_LENGTH} characters.`;
  return null;
}

function readCookie(request) {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=");
  }
  return null;
}

export async function isSignedIn(request, env, now = Date.now()) {
  if (accessCodeProblem(env)) return false;
  const [expires, signature] = (readCookie(request) || "").split(".");
  if (!expires || !signature || !(Number(expires) > now)) return false;
  return sameDigest(signature, await hmac(env.ACCESS_CODE, `session:${expires}`));
}

function cookie(request, value, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

export async function signIn(request, env, code, now = Date.now()) {
  const problem = accessCodeProblem(env);
  if (problem) throw new AppError("setup_needed", problem, { status: 503 });

  const ip = request.headers.get("cf-connecting-ip") || "local";
  const record = failures.get(ip);
  const active = record && now - record.since < FAILURE_WINDOW_MS ? record : null;
  if (active && active.count >= MAX_FAILURES) {
    const retryAfter = Math.ceil((active.since + FAILURE_WINDOW_MS - now) / 1000);
    throw new AppError("rate_limited", "Too many wrong codes. Wait 15 minutes and try again.", { status: 429, retryAfter });
  }

  const [given, expected] = await Promise.all([hmac("compare", String(code ?? "")), hmac("compare", env.ACCESS_CODE)]);
  if (!sameDigest(given, expected)) {
    failures.set(ip, { count: (active?.count || 0) + 1, since: active?.since || now });
    throw new AppError("wrong_code", "That access code is not right.", { status: 401 });
  }

  failures.delete(ip);
  const expires = now + SESSION_DAYS * 86_400_000;
  return cookie(request, `${expires}.${await hmac(env.ACCESS_CODE, `session:${expires}`)}`, SESSION_DAYS * 86_400);
}

export const signOutCookie = (request) => cookie(request, "", 0);

// Blocks other websites from sending commands with the owner's cookie.
export function requireSameOrigin(request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    throw new AppError("bad_origin", "Request blocked: it came from another site.", { status: 403 });
  }
}
