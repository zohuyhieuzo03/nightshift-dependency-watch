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

function scoutDeps(overrides = []) {
  const run = fakeRun([...overrides, ["npm outdated", { code: 1, stdout: OUTDATED, stderr: "" }], ["gh pr list", ok("[]")]]);
  return { run, config: testConfig(tempRoot()), handled: () => new Set() };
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
});
