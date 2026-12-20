import test from "node:test";
import assert from "node:assert/strict";
import { DEPARTMENTS, staffDepartments } from "../../server/departments.js";

const model = (id) => ({ id, ref: `p/${id}` });
const byId = (list) => Object.fromEntries(list.map((d) => [d.id, d]));

test("with no models, nothing claims to be connected", () => {
  for (const d of staffDepartments([])) {
    assert.equal(d.connected, false);
    assert.equal(d.defaultModel, null);
  }
});

test("a stand-in is never reported as the real thing", () => {
  const d = byId(staffDepartments(["@cf/openai/gpt-oss-120b", "@cf/google/gemma-4-26b-a4b-it", "z-ai/glm-5.3:free"].map(model)));
  assert.equal(d.gpt.connected, true);
  assert.equal(d.gemini.connected, false, "Gemma is not Gemini");
  assert.equal(d.gemini.defaultModel, "p/@cf/google/gemma-4-26b-a4b-it");
  assert.equal(d.claude.connected, false);
  assert.equal(d.claude.defaultModel, "p/z-ai/glm-5.3:free");
  assert.match(d.claude.missing, /not connected/);
});

test("namesakes win over stand-ins and no model holds two seats", () => {
  const staffed = staffDepartments(["qwen/qwen3.8-27b", "gemini-3.8-flash", "openai/gpt-oss-20b", "deepseek/deepseek-v4:free", "a/one", "a/two"].map(model));
  const d = byId(staffed);
  for (const id of ["gpt", "gemini", "deepseek", "qwen"]) assert.equal(d[id].connected, true, id);
  const seats = staffed.map((x) => x.defaultModel).filter(Boolean);
  assert.equal(new Set(seats).size, seats.length);
  assert.equal(seats.length, DEPARTMENTS.length);
});
