import assert from "node:assert/strict";
import { test } from "node:test";
import { ALLOWED_ENV, pickEnv, tail } from "../src/exec.mjs";
import { createTirion } from "../src/tirion.mjs";

const parentEnv = {
  PATH: "/bin",
  HOME: "/home/u",
  USER: "someone",
  TMPDIR: "/tmp",
  TIRION_BUILD_PROVIDER_PROFILE: "p",
  TIRION_BUILD_BASE_MODEL: "m",
  GH_TOKEN: "gh-secret",
  TELEGRAM_CHAT_ID: "1",
  AWS_SECRET_ACCESS_KEY: "nope"
};

test("pickEnv passes only the allowed variables", () => {
  const env = pickEnv(parentEnv);
  assert.deepEqual(Object.keys(env).sort(), [...ALLOWED_ENV].sort());
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
});

test("pickEnv leaves out variables that are not set", () => {
  assert.deepEqual(pickEnv({ PATH: "/bin" }), { PATH: "/bin" });
});

test("tail keeps the end of long output", () => {
  assert.equal(tail("abcdef", 3), "...def");
  assert.equal(tail("  ok  "), "ok");
  assert.equal(tail(undefined), "");
});

test("Tirion runs as `tirion --prompt <task> --access workspace` in the checkout with a clean env", async () => {
  const inputs = [];
  const runner = {
    run: async (input) => {
      inputs.push(input);
      return { status: "succeeded", exitCode: 0, stdout: "fixed app.js", stderr: "" };
    }
  };
  const ask = createTirion({ dir: "/work/target", env: pickEnv(parentEnv), runner });
  const answer = await ask("adapt the code");
  const { profile, sandbox } = inputs[0];
  assert.equal(profile.command, "tirion");
  assert.deepEqual(profile.args, ["--prompt", "adapt the code", "--access", "workspace"]);
  assert.equal(profile.cwd, "/work/target");
  assert.deepEqual(Object.keys(profile.env).sort(), [...ALLOWED_ENV].sort());
  assert.equal(sandbox.mode, "local");
  assert.deepEqual(answer, { ok: true, status: "succeeded", exitCode: 0, stderr: "", summary: "fixed app.js" });
});

test("a failed or timed-out Tirion run is reported as not ok", async () => {
  const runner = { run: async () => ({ status: "timed_out", exitCode: 1, stdout: "", stderr: "too slow" }) };
  const answer = await createTirion({ dir: "/work/target", env: {}, runner })("task");
  assert.equal(answer.ok, false);
  assert.equal(answer.summary, "too slow");
});

test("a failed Tirion run reports its exit code and the tail of its stderr", async () => {
  const stderr = `${"x".repeat(2000)}This Claude plan is unavailable`;
  const runner = { run: async () => ({ status: "failed", exitCode: 3, stdout: "", stderr }) };
  const answer = await createTirion({ dir: "/work/target", env: {}, runner })("task");
  assert.equal(answer.status, "failed");
  assert.equal(answer.exitCode, 3);
  assert.ok(answer.stderr.endsWith("This Claude plan is unavailable"));
  assert.ok(answer.stderr.length < 1600);
});

test("USER is passed to Tirion so it can find the Claude account", () => {
  assert.ok(ALLOWED_ENV.includes("USER"));
  assert.equal(pickEnv(parentEnv).USER, "someone");
});
