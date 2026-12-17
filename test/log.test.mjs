import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createLog, handledEntries, readLog } from "../src/log.mjs";
import { tempRoot } from "./helpers.mjs";

const clock = () => new Date("2026-12-17T01:02:03.000Z");

test("each write appends one timestamped JSON line", () => {
  const file = join(tempRoot(), "runs", "2026-12-17", "log.jsonl");
  const log = createLog(file, clock);
  log.write("scout", "scout", "done", "3 upgrades");
  log.write("fixer", "express@5.1.0", "pr_opened", "https://pr/1");
  const lines = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(lines[0], { time: "2026-12-17T01:02:03.000Z", agent: "scout", step: "scout", status: "done", detail: "3 upgrades" });
  assert.equal(lines.length, 2);
});

test("a log is read back in order and survives a half-written last line", () => {
  const file = join(tempRoot(), "log.jsonl");
  const log = createLog(file, clock);
  log.write("a", "one", "done");
  appendFileSync(file, '{"time":"2026-12-17T01:');
  assert.deepEqual(readLog(file).map((e) => e.step), ["one"]);
});

test("a missing log reads as empty", () => {
  assert.deepEqual(readLog(join(tempRoot(), "none.jsonl")), []);
});

test("long details are clipped", () => {
  const log = createLog(join(tempRoot(), "log.jsonl"), clock);
  assert.equal(log.write("a", "b", "c", "x".repeat(1000)).detail.length, 300);
});

test("only final fixer outcomes count as handled", () => {
  const entries = [
    { agent: "fixer", step: "a@1.0.1", status: "started" },
    { agent: "fixer", step: "b@2.0.0", status: "pr_opened", detail: "u" },
    { agent: "fixer", step: "c@3.0.0", status: "needs_human", detail: "r" },
    { agent: "fixer", step: "d@4.0.0", status: "error", detail: "r" },
    { agent: "scout", step: "e@1.0.0", status: "pr_opened" }
  ];
  assert.deepEqual([...handledEntries(entries).keys()], ["b@2.0.0", "c@3.0.0"]);
});
