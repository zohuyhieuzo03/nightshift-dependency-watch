import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkpointFile, checkpointSaver, loadCheckpoint, localDate, newNight, readJson, writeJsonAtomic } from "../src/state.mjs";
import { tempRoot } from "./helpers.mjs";

test("atomic writes replace the file and leave no temp file behind", () => {
  const dir = tempRoot();
  const file = join(dir, "sub", "state.json");
  writeJsonAtomic(file, { a: 1 });
  writeJsonAtomic(file, { a: 2 });
  assert.deepEqual(readJson(file), { a: 2 });
  assert.deepEqual(readdirSync(join(dir, "sub")), ["state.json"]);
});

test("a missing state file reads as undefined, a corrupt one throws", () => {
  const dir = tempRoot();
  assert.equal(readJson(join(dir, "none.json")), undefined);
  writeFileSync(join(dir, "bad.json"), "{nope");
  assert.throws(() => readJson(join(dir, "bad.json")), /cannot read/);
});

test("the saver writes .omega/checkpoints/<runId>.json for checkpoint events only", () => {
  const dir = tempRoot();
  const save = checkpointSaver(dir, "run-1");
  save({ kind: "workflow.step.started" });
  assert.equal(loadCheckpoint(dir, "run-1"), undefined);
  save({ kind: "workflow.checkpointed", checkpoint: { superstep: 4 } });
  assert.equal(checkpointFile("/omega", "run-1"), join("/omega", "checkpoints", "run-1.json"));
  assert.deepEqual(loadCheckpoint(dir, "run-1"), { runId: "run-1", checkpoint: { superstep: 4 } });
});

test("a new night records its local date and a unique run id", () => {
  const now = new Date(2026, 11, 17, 23, 30);
  const night = newNight({ hours: 6, heartbeatMinutes: 20 }, now);
  assert.equal(night.date, "2026-12-17");
  assert.equal(localDate(new Date(2026, 0, 5)), "2026-01-05");
  assert.match(night.runId, /^night-2026-12-17-/);
  assert.equal(night.status, "running");
});
