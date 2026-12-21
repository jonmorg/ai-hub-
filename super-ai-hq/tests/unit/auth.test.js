import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../../server/app.js";
import { isSignedIn } from "../../server/auth.js";
import { apiRequest, CODE, ORIGIN, signedInCookie } from "./helpers.js";

const env = { ACCESS_CODE: CODE };

test("the server stays locked until a long enough ACCESS_CODE is set", async () => {
  for (const bad of [{}, { ACCESS_CODE: "short" }]) {
    const signIn = await handle(apiRequest("/api/session", { method: "POST", body: { code: bad.ACCESS_CODE || "" } }), bad);
    assert.equal(signIn.status, 503);
    assert.equal((await handle(apiRequest("/api/catalog"), bad)).status, 401);
  }
});

test("every API address except sign-in needs a session", async () => {
  for (const [method, path] of [["GET", "/api/catalog"], ["GET", "/api/usage"], ["POST", "/api/chat"], ["POST", "/api/research"]]) {
    const response = await handle(apiRequest(path, { method, body: method === "POST" ? {} : undefined }), env);
    assert.equal(response.status, 401, path);
    assert.equal((await response.json()).error.code, "signed_out");
  }
});

test("the right code gives a locked-down cookie that works", async () => {
  const response = await handle(apiRequest("/api/session", { method: "POST", body: { code: CODE } }), env);
  const cookie = response.headers.get("set-cookie");
  for (const part of ["HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(cookie.includes(part), part);
  assert.ok(!cookie.includes(CODE), "the code itself must not be in the cookie");
  const session = await handle(apiRequest("/api/session", { cookie: cookie.split(";")[0] }), env);
  assert.equal((await session.json()).signedIn, true);
});

test("tampered, expired and old-code cookies are rejected", async () => {
  const cookie = await signedInCookie(handle, env);
  const check = (value, e = env, now) => isSignedIn(apiRequest("/api/session", { cookie: value }), e, now);
  assert.equal(await check(cookie), true);
  assert.equal(await check(cookie.replace(/=(\d)/, "=9$1")), false, "longer expiry");
  assert.equal(await check(cookie, env, Date.now() + 91 * 86_400_000), false, "expired");
  assert.equal(await check(cookie, { ACCESS_CODE: "a-different-long-code" }), false, "changing the code signs everyone out");
});

test("repeated wrong codes are slowed down", async () => {
  const attempt = () => handle(apiRequest("/api/session", { method: "POST", body: { code: "wrong" }, ip: "9.9.9.9" }), env);
  for (let i = 0; i < 10; i++) assert.equal((await attempt()).status, 401);
  const blocked = await attempt();
  assert.equal(blocked.status, 429);
  assert.ok((await blocked.json()).error.retryAfter > 0);
});

test("another website cannot use the owner's session", async () => {
  const cookie = await signedInCookie(handle, env);
  const response = await handle(apiRequest("/api/research", { method: "POST", body: { question: "x" }, cookie, origin: "https://evil.example" }), env);
  assert.equal(response.status, 403);
  assert.notEqual(ORIGIN, "https://evil.example");
});
