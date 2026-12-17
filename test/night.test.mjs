import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { logFile, readLog } from "../src/log.mjs";
import { beginNight, runNight } from "../src/night.mjs";
import { checkpointSaver, loadCheckpoint, loadNight, saveNight } from "../src/state.mjs";
import { buildWorkflow, heartbeatCount, heartbeatTime } from "../src/workflow.mjs";
import { OUTDATED, fakeRun, ok, tempRoot, testConfig } from "./helpers.mjs";

const START = new Date("2026-12-17T01:00:00.000Z");

function fakeDeps({ clock = () => START, script = [] } = {}) {
  const run = fakeRun([
    ...script,
    ["npm outdated", { code: 1, stdout: OUTDATED, stderr: "" }],
    ["gh pr list --head", ok("[]")],
    ["gh pr list", ok("[]")],
    ["gh pr create", (line) => ok(`https://github.com/o/r/pull/${line.includes("lodash") ? 1 : 2}\n`)]
  ]);
  const tirion = async () => ({ ok: true, status: "succeeded", summary: "" });
  const slept = [];
  const sleepUntil = async (time) => slept.push(time);
  const qualityGate = async () => ({ status: "OK" });
  const openIssues = async () => ({ total: 0, bySeverity: {} });
  return { run, tirion, sleepUntil, slept, now: clock, fetchFn: async () => ({ ok: true }), qualityGate, openIssues };
}

/** Saves checkpoints like the real saver, then "dies" at the checkpoint number `dieAt`. */
function dyingSaver(omegaDir, runId, dieAt) {
  const save = checkpointSaver(omegaDir, runId);
  let seen = 0;
  return (event) => {
    if (event.kind !== "workflow.checkpointed") return;
    seen += 1;
    if (seen >= dieAt) throw new Error("simulated kill");
    save(event);
  };
}

test("heartbeats are spread evenly over the night", () => {
  const night = { startedAt: START.toISOString(), hours: 6, heartbeatMinutes: 20 };
  assert.equal(heartbeatCount(night), 18);
  assert.equal(heartbeatTime(night, 1) - START.getTime(), 20 * 60_000);
  assert.equal(heartbeatTime(night, 18) - START.getTime(), 6 * 3_600_000);
  assert.equal(heartbeatCount({ hours: 0.1, heartbeatMinutes: 20 }), 1);
});

test("the graph runs Scout, the Fixer slots, the heartbeats, then the Reporter", () => {
  const ids = buildWorkflow({ startedAt: START.toISOString(), hours: 1, heartbeatMinutes: 30 }).nodes.map((n) => n.id);
  assert.equal(ids[0], "input");
  assert.equal(ids[1], "scout");
  assert.ok(ids.includes("fix_0") && ids.includes("fix_9"));
  assert.deepEqual(ids.slice(-4), ["heartbeat_1", "heartbeat_2", "reporter", "final"]);
});

test("a whole night: PRs for the queue in risk order, heartbeats, report, finished record", async () => {
  const root = tempRoot();
  const config = testConfig(root);
  const deps = fakeDeps();
  const { night, result } = await runNight(config, deps);
  assert.equal(result.status, "succeeded");
  assert.equal(loadNight(config.omegaDir).status, "finished");
  const report = readFileSync(join(root, "runs", night.date, "morning-report.md"), "utf8");
  assert.match(report, /lodash .*\(patch\): https:\/\/github\.com\/o\/r\/pull\/1/);
  assert.match(report, /chalk .*\(minor\)/);
  assert.match(report, /express .*\(major\)/);
  const branches = deps.run.calls.filter((c) => c.startsWith("git checkout -f -B")).map((c) => c.split(" ")[4]);
  assert.deepEqual(branches, ["nightshift/lodash-4.17.21", "nightshift/chalk-5.3.0", "nightshift/express-5.1.0"]);
  assert.equal(deps.slept.length, 2);
  const log = readLog(logFile(config.runsDir, night.date));
  assert.ok(log.some((e) => e.agent === "scout" && e.step === "heartbeat-2" && e.status === "done"));
  assert.ok(log.every((e) => e.time && e.agent && e.step && e.status));
});

test("pull the plug: a killed night resumes from its checkpoint without redoing finished work", async () => {
  const root = tempRoot();
  const config = testConfig(root);
  const first = fakeDeps();
  const dying = await runNight(config, first, { saver: (omega, id) => dyingSaver(omega, id, 5) }).catch((e) => e);
  assert.ok(dying instanceof Error || dying.result.status === "failed");
  const interrupted = loadNight(config.omegaDir);
  assert.equal(interrupted.status, "running");
  const saved = loadCheckpoint(config.omegaDir, interrupted.runId);
  assert.ok(saved.checkpoint.completedNodeIds.includes("scout"));
  assert.ok(!saved.checkpoint.completedNodeIds.includes("reporter"));

  const second = fakeDeps();
  const { night, result } = await runNight(config, second);
  assert.equal(result.status, "succeeded");
  assert.equal(night.runId, interrupted.runId);
  assert.equal(night.resumes, 1);
  const scoutStarts = readLog(logFile(config.runsDir, night.date)).filter((e) => e.step === "scout" && e.status === "started");
  assert.equal(scoutStarts.length, 1, "Scout was not run again");
  const report = readFileSync(join(root, "runs", night.date, "morning-report.md"), "utf8");
  assert.match(report, /restarted 1 time/);
  assert.match(report, /lodash/);
});

test("a step that finished but was never checkpointed is recovered from the log, not redone", async () => {
  const root = tempRoot();
  const config = testConfig(root);
  const first = fakeDeps();
  const saver = (omega, id) => dyingSaver(omega, id, 4);
  await runNight(config, first, { saver });
  const prsOpened = first.run.count("gh pr create");
  assert.ok(prsOpened >= 1);
  const second = fakeDeps();
  await runNight(config, second);
  assert.equal(second.run.count("gh pr create") + prsOpened, 3, "each PR is opened exactly once");
  const report = readFileSync(join(root, "runs", loadNight(config.omegaDir).date, "morning-report.md"), "utf8");
  const upgraded = report.split("## Upgraded (PRs to review)\n")[1].split("\n\n## ")[0];
  assert.equal((upgraded.match(/github\.com\/o\/r\/pull\//g) ?? []).length, 3);
});

test("a night killed after its last checkpoint is closed without running anything again", async () => {
  const root = tempRoot();
  const config = testConfig(root);
  const { night } = await runNight(config, fakeDeps());
  saveNight(config.omegaDir, { ...night, status: "running" });
  const again = fakeDeps();
  const { result } = await runNight(config, again);
  assert.equal(result.status, "succeeded");
  assert.equal(again.run.calls.length, 0);
  assert.equal(loadNight(config.omegaDir).status, "finished");
});

test("after a finished night the next run starts a new one", () => {
  const config = testConfig(tempRoot());
  const first = beginNight(config, () => START);
  saveNight(config.omegaDir, { ...first.night, status: "finished" });
  const next = beginNight(config, () => new Date(START.getTime() + 1000));
  assert.equal(next.resumed, false);
  assert.notEqual(next.night.runId, first.night.runId);
});

test("a heartbeat that is far behind schedule is skipped and noted in the report", async () => {
  const root = tempRoot();
  const config = testConfig(root);
  const late = new Date(START.getTime() + 5 * 3_600_000);
  let calls = 0;
  const clock = () => (calls++ < 3 ? START : late);
  const { night } = await runNight(config, fakeDeps({ clock }));
  const report = readFileSync(join(root, "runs", night.date, "morning-report.md"), "utf8");
  assert.match(report, /heartbeat\(s\) were skipped/);
  assert.ok(existsSync(logFile(config.runsDir, night.date)));
});

test("a Scout failure is logged and reported, and the night still ends with a report", async () => {
  const root = tempRoot();
  const config = testConfig(root);
  const deps = fakeDeps({ script: [["npm ci", { code: 1, stdout: "", stderr: "registry down" }]] });
  const { night, result } = await runNight(config, deps);
  assert.equal(result.status, "succeeded");
  const report = readFileSync(join(root, "runs", night.date, "morning-report.md"), "utf8");
  assert.match(report, /Scout failed.*registry down/);
  assert.equal(deps.run.count("gh pr create"), 0);
});
