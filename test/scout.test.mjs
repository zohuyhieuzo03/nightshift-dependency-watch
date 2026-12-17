import assert from "node:assert/strict";
import { test } from "node:test";
import { buildQueue, branchName, classifyBump, heartbeat, parseOutdated, scout } from "../src/scout.mjs";
import { OUTDATED, fail, fakeRun, ok, tempRoot, testConfig } from "./helpers.mjs";

const outdated = JSON.parse(OUTDATED);

test("classifyBump tells patch, minor and major apart", () => {
  assert.equal(classifyBump("1.2.3", "1.2.9"), "patch");
  assert.equal(classifyBump("1.2.3", "1.4.0"), "minor");
  assert.equal(classifyBump("1.2.3", "2.0.0"), "major");
  assert.equal(classifyBump("garbage", "2.0.0"), "major");
});

test("queue is ordered patch, then minor, then major", () => {
  const queue = buildQueue(outdated);
  assert.deepEqual(queue.map((i) => [i.name, i.risk]), [["lodash", "patch"], ["chalk", "minor"], ["express", "major"]]);
});

test("equal risk is ordered by name", () => {
  const queue = buildQueue({ zed: { current: "1.0.0", latest: "1.0.1" }, abc: { current: "1.0.0", latest: "1.0.2" } });
  assert.deepEqual(queue.map((i) => i.name), ["abc", "zed"]);
});

test("packages handled tonight are skipped", () => {
  const queue = buildQueue(outdated, { handled: new Set(["lodash@4.17.21"]) });
  assert.deepEqual(queue.map((i) => i.name), ["chalk", "express"]);
});

test("packages with an open PR branch are skipped", () => {
  const queue = buildQueue(outdated, { openBranches: new Set(["nightshift/express-5.1.0"]) });
  assert.deepEqual(queue.map((i) => i.name), ["lodash", "chalk"]);
});

test("a package already at its latest version is not queued", () => {
  assert.deepEqual(buildQueue({ same: { current: "1.0.0", latest: "1.0.0" } }), []);
});

test("scoped package names make a plain branch name", () => {
  assert.equal(branchName("@scope/pkg", "1.2.3"), "nightshift/scope-pkg-1.2.3");
});

test("parseOutdated accepts npm's exit 1, empty output and rejects junk", () => {
  assert.deepEqual(parseOutdated({ code: 1, stdout: OUTDATED, stderr: "" }), outdated);
  assert.deepEqual(parseOutdated({ code: 0, stdout: "", stderr: "" }), {});
  assert.throws(() => parseOutdated({ code: 1, stdout: "<html>", stderr: "" }), /unreadable/);
  assert.throws(() => parseOutdated({ code: 2, stdout: "", stderr: "offline" }), /npm outdated failed/);
});

const GATE_OK = { status: "OK" };
const ISSUES = { total: 3, bySeverity: { MINOR: 1, MAJOR: 2 } };

function fakeLog() {
  const entries = [];
  return { entries, write: (agent, step, status, detail = "") => entries.push({ agent, step, status, detail }) };
}

function scoutDeps(overrides = [], extra = {}) {
  const run = fakeRun([...overrides, ["npm outdated", { code: 1, stdout: OUTDATED, stderr: "" }], ["gh pr list", ok("[]")]]);
  const calls = [];
  const qualityGate = async (project) => (calls.push(["gate", project]), GATE_OK);
  const openIssues = async (project) => (calls.push(["issues", project]), ISSUES);
  const config = testConfig(tempRoot(), { sonarProject: "org_app" });
  return { run, config, handled: () => new Set(), log: fakeLog(), qualityGate, openIssues, sonarCalls: calls, ...extra };
}

test("scout clones, installs, lists outdated packages and queues them", async () => {
  const deps = scoutDeps();
  const { queue } = await scout(deps);
  assert.equal(queue.length, 3);
  assert.ok(deps.run.calls[0].startsWith("git clone https://example.invalid/app.git"));
  assert.ok(deps.run.calls.includes("npm ci"));
});

test("scout leaves out a package whose PR branch is open", async () => {
  const prs = JSON.stringify([{ headRefName: "nightshift/lodash-4.17.21", url: "u", statusCheckRollup: [] }]);
  const { queue } = await scout(scoutDeps([["gh pr list", ok(prs)]]));
  assert.deepEqual(queue.map((i) => i.name), ["chalk", "express"]);
});

test("scout logs and returns the Sonar summary", async () => {
  const deps = scoutDeps();
  const { sonar, queue } = await scout(deps);
  assert.equal(queue.length, 3);
  assert.deepEqual(deps.sonarCalls.sort(), [["gate", "org_app"], ["issues", "org_app"]]);
  assert.equal(sonar.status, "ok");
  assert.equal(sonar.qualityGate, "OK");
  assert.equal(sonar.openIssues, 3);
  assert.deepEqual(sonar.bySeverity, { MINOR: 1, MAJOR: 2 });
  assert.deepEqual(deps.log.entries, [
    { agent: "scout", step: "sonar", status: "ok", detail: "quality gate OK, 3 open issues (2 MAJOR, 1 MINOR)" }
  ]);
});

test("scout warns when the quality gate is not OK", async () => {
  const deps = scoutDeps([], { qualityGate: async () => ({ status: "ERROR" }), openIssues: async () => ({ total: 1, bySeverity: { INFO: 1 } }) });
  const { sonar } = await scout(deps);
  assert.equal(sonar.status, "warning");
  assert.deepEqual(deps.log.entries.map((e) => [e.step, e.status, e.detail]), [
    ["sonar", "warning", "quality gate ERROR, 1 open issue (1 INFO)"]
  ]);
});

test("scout does not throw when Sonar reports errors or its calls throw", async () => {
  const soft = scoutDeps([], {
    qualityGate: async () => ({ status: "UNKNOWN", error: "responded 500" }),
    openIssues: async () => ({ total: null, error: "timeout" })
  });
  const first = await scout(soft);
  assert.equal(first.queue.length, 3);
  assert.equal(first.sonar.status, "warning");
  assert.deepEqual(first.sonar.errors, ["responded 500", "timeout"]);
  assert.match(soft.log.entries[0].detail, /quality gate UNKNOWN, open issues unavailable \(timeout\)/);

  const hard = scoutDeps([], {
    qualityGate: async () => {
      throw new Error("network down");
    }
  });
  const second = await scout(hard);
  assert.equal(second.queue.length, 3);
  assert.equal(second.sonar.status, "warning");
  assert.equal(hard.log.entries[0].status, "warning");
});

test("scout reports a failing npm ci", async () => {
  await assert.rejects(scout(scoutDeps([["npm ci", fail("lockfile out of sync")]])), /npm ci failed.*lockfile/);
});

test("heartbeat skips npm ci and reports new upgrades and failing PR checks", async () => {
  const prs = JSON.stringify([
    { headRefName: "nightshift/old-1.0.0", url: "https://pr/1", statusCheckRollup: [{ name: "build", conclusion: "FAILURE" }] },
    { headRefName: "nightshift/fine-1.0.0", url: "https://pr/2", statusCheckRollup: [{ name: "build", conclusion: "SUCCESS" }] },
    { headRefName: "feature/not-ours", url: "https://pr/3", statusCheckRollup: [{ name: "x", conclusion: "FAILURE" }] }
  ]);
  const deps = scoutDeps([["gh pr list", ok(prs)]]);
  const known = [{ key: "lodash@4.17.21" }, { key: "chalk@5.3.0" }];
  const { newItems, failedPrs } = await heartbeat(deps, known);
  assert.deepEqual(newItems.map((i) => i.key), ["express@5.1.0"]);
  assert.deepEqual(failedPrs, [{ branch: "nightshift/old-1.0.0", url: "https://pr/1", failedChecks: ["build"] }]);
  assert.equal(deps.run.count("npm ci"), 0);
  assert.deepEqual(deps.log.entries, [], "no PRs were opened by the Fixer, so nothing is logged");
});

test("heartbeat logs the quality gate of each PR opened tonight", async () => {
  const gateCalls = [];
  const qualityGate = async (project, options) => (options && gateCalls.push([project, options]), { status: options?.pullRequest === 8 ? "ERROR" : "OK" });
  const deps = scoutDeps([], { qualityGate });
  const fixes = [
    { status: "pr_opened", prUrl: "https://github.com/o/r/pull/7" },
    { status: "pr_opened", prUrl: "https://github.com/o/r/pull/8" },
    { status: "pr_opened", prUrl: "https://github.com/o/r/pull/7" },
    { status: "needs_human", prUrl: "https://github.com/o/r/pull/9" },
    { status: "idle", key: "slot-3" }
  ];
  await heartbeat(deps, [], fixes);
  assert.deepEqual(gateCalls, [["org_app", { pullRequest: 7 }], ["org_app", { pullRequest: 8 }]]);
  assert.deepEqual(deps.log.entries, [
    { agent: "scout", step: "sonar-pr-7", status: "ok", detail: "quality gate OK" },
    { agent: "scout", step: "sonar-pr-8", status: "warning", detail: "quality gate ERROR" }
  ]);
});

test("heartbeat does not throw when a PR gate check fails or its log write fails", async () => {
  const fixes = [{ status: "pr_opened", prUrl: "https://github.com/o/r/pull/4" }, { status: "pr_opened", prUrl: "https://github.com/o/r/pull/5" }];
  const thrown = scoutDeps([], {
    qualityGate: async () => {
      throw new Error("network down");
    }
  });
  await heartbeat(thrown, [], fixes);
  assert.deepEqual(thrown.log.entries.map((e) => [e.step, e.status, e.detail]), [
    ["sonar-pr-4", "warning", "quality gate UNKNOWN (network down)"],
    ["sonar-pr-5", "warning", "quality gate UNKNOWN (network down)"]
  ]);
  const brokenLog = scoutDeps([], {
    qualityGate: async () => ({ status: "UNKNOWN", error: "responded 500" }),
    log: {
      write() {
        throw new Error("disk full");
      }
    }
  });
  const result = await heartbeat(brokenLog, [], fixes);
  assert.deepEqual(result.failedPrs, []);
});
