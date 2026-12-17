import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.mjs";

test("defaults: the sandbox app, 6 hours, a heartbeat every 20 minutes", () => {
  const config = loadConfig({ env: {}, cwd: "/repo" });
  assert.equal(config.targetRepo, "https://github.com/zohuyhieuzo03/nightshift-sandbox-app");
  assert.equal(config.hours, 6);
  assert.equal(config.heartbeatMinutes, 20);
  assert.equal(config.targetDir, join("/repo", "work", "target"));
});

test("flags beat the environment, which beats the defaults", () => {
  const env = { NIGHT_HOURS: "3", HEARTBEAT_MINUTES: "10", TARGET_REPO: "https://example.invalid/x.git" };
  assert.equal(loadConfig({ env, argv: ["--hours", "8"] }).hours, 8);
  const config = loadConfig({ env });
  assert.deepEqual([config.hours, config.heartbeatMinutes, config.targetRepo], [3, 10, "https://example.invalid/x.git"]);
});

test("bad numbers and unknown flags are rejected", () => {
  assert.throws(() => loadConfig({ env: {}, argv: ["--hours", "abc"] }), /hours must be a positive number/);
  assert.throws(() => loadConfig({ env: { HEARTBEAT_MINUTES: "0" } }), /heartbeat minutes/);
  assert.throws(() => loadConfig({ env: {}, argv: ["--nope"] }), /nope/);
});
