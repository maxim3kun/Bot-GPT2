import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sunoErrorBody } from "../src/routes/suno.js";

// The Suno client throws errors embedding the upstream response body or
// config hints ("SUNO_API_KEY is not set", provider payloads). Routes must
// answer a generic code + clear French message and keep details in logs.
test("Suno route errors are generic codes with a clear French message", () => {
  assert.deepEqual(sunoErrorBody("generate"), {
    error: "suno_generate_failed",
    message: "La génération Suno a échoué. Réessaie dans quelques instants.",
  });
  assert.equal(sunoErrorBody("poll").error, "suno_poll_failed");
  assert.equal(sunoErrorBody("credits").error, "suno_credits_failed");
  for (const kind of ["generate", "poll", "credits"] as const) {
    const body = sunoErrorBody(kind);
    assert.match(body.error, /^[a-z_]+$/);
    assert.ok(body.message.length > 10);
    assert.doesNotMatch(JSON.stringify(body), /SUNO_API_KEY|api\.sunoapi|Bearer/i);
  }
});

test("Suno routes never forward the raw upstream error to clients", () => {
  const source = readFileSync("src/routes/suno.ts", "utf8");
  assert.doesNotMatch(source, /String\(err\)/);
  assert.doesNotMatch(source, /err instanceof Error \? err\.message/);
  // Detail is still logged server-side for each failure path.
  assert.equal(source.match(/req\.log\.error\(\{ err \}/g)?.length, 3);
  assert.equal(source.match(/res\.status\(502\)\.json\(sunoErrorBody\(/g)?.length, 3);
});
