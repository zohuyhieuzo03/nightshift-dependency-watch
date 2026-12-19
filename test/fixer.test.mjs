import assert from "node:assert/strict";
import { test } from "node:test";
import { STAGE_ARGS, buildPrBody, buildTirionTask, fixPackage } from "../src/fixer.mjs";
import { fail, fakeRun, ok, tempRoot, testConfig } from "./helpers.mjs";

const item = { name: "express", from: "4.17.1", to: "5.1.0", risk: "major", branch: "nightshift/express-5.1.0", key: "express@5.1.0" };

function setup({ script = [], tirionOk = true, tirionAnswer } = {}) {
  const run = fakeRun([...script, ["gh pr list", ok("[]")], ["gh pr create", ok("https://github.com/o/r/pull/7\n")]]);
  const tasks = [];
  const tirion = async (task) => {
    tasks.push(task);
    return tirionAnswer ?? { ok: tirionOk, status: "succeeded", summary: "changed app.js" };
  };
  const logged = [];
  const log = { write: (...entry) => logged.push(entry) };
  return { deps: { run, tirion, log, config: testConfig(tempRoot()), previous: () => undefined }, run, tasks, logged };
}

const failingThenGreen = (failures) => (line, count) => (count <= failures ? fail("1 failing test") : ok("all green"));

test("green tests right after the upgrade: PR opened, Tirion never called", async () => {
  const { deps, run, tasks } = setup();
  const result = await fixPackage(item, deps);
  assert.equal(result.status, "pr_opened");
  assert.equal(result.prUrl, "https://github.com/o/r/pull/7");
  assert.equal(tasks.length, 0);
  assert.ok(run.calls.includes("git checkout -f -B nightshift/express-5.1.0 origin/main"));
  assert.ok(run.calls.includes("npm install express@5.1.0"));
});

test("red tests: Tirion is asked to adapt the code, then the PR is opened", async () => {
  const { deps, tasks } = setup({ script: [["npm test", failingThenGreen(1)]] });
  const result = await fixPackage(item, deps);
  assert.equal(result.status, "pr_opened");
  assert.equal(result.attempts, 1);
  assert.equal(tasks.length, 1);
  assert.match(tasks[0], /smallest change/);
  assert.match(tasks[0], /1 failing test/);
});

test("still red after two Tirion attempts: branch discarded, needs a human", async () => {
  const { deps, run, tasks } = setup({ script: [["npm test", fail("still broken")]] });
  const result = await fixPackage(item, deps);
  assert.equal(result.status, "needs_human");
  assert.equal(result.attempts, 2);
  assert.equal(tasks.length, 2);
  assert.match(result.output, /still broken/);
  assert.ok(run.calls.includes("git branch -D nightshift/express-5.1.0"));
  assert.equal(run.count("git push"), 0);
  assert.equal(run.count("gh pr create"), 0);
});

test("a failed Tirion call is logged and its stderr tail is in the needs_human reason", async () => {
  const tirionAnswer = { ok: false, status: "failed", exitCode: 1, stderr: "error: This Claude plan is unavailable.\nCheck the provider", summary: "" };
  const { deps, logged } = setup({ script: [["npm test", fail("still broken")]], tirionAnswer });
  const result = await fixPackage(item, deps);
  assert.equal(result.status, "needs_human");
  assert.match(result.reason, /^tests still failing after 2 Tirion attempt\(s\); Tirion failed: failed \(exit 1\): error: This Claude plan is unavailable\. \| Check the provider$/);
  const entries = logged.filter(([agent]) => agent === "tirion");
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0].slice(0, 3), ["tirion", item.key, "failed"]);
  assert.match(entries[0][3], /exit 1.*plan is unavailable/);
});

test("a successful Tirion call writes no tirion log line and leaves the reason plain", async () => {
  const { deps, logged } = setup({ script: [["npm test", fail("still broken")]] });
  const result = await fixPackage(item, deps);
  assert.equal(result.reason, "tests still failing after 2 Tirion attempt(s)");
  assert.equal(logged.filter(([agent]) => agent === "tirion").length, 0);
});

test("a failing npm install is a needs-a-human result without calling Tirion", async () => {
  const { deps, tasks } = setup({ script: [["npm install", fail("ERESOLVE peer conflict")]] });
  const result = await fixPackage(item, deps);
  assert.equal(result.status, "needs_human");
  assert.match(result.output, /ERESOLVE/);
  assert.equal(tasks.length, 0);
});

test("only the nightshift branch is ever pushed, never main", async () => {
  const { deps, run } = setup();
  await fixPackage(item, deps);
  const pushes = run.calls.filter((c) => c.includes(" push "));
  assert.equal(pushes.length, 1);
  assert.ok(pushes[0].endsWith("push --force origin HEAD:refs/heads/nightshift/express-5.1.0"));
});

test("staging uses exactly `git add -A`, with no pathspec that names an ignored path", async () => {
  const { deps, run } = setup();
  await fixPackage(item, deps);
  assert.deepEqual(STAGE_ARGS, ["add", "-A"]);
  const adds = run.calls.filter((c) => c.startsWith("git add"));
  assert.deepEqual(adds, ["git add -A"]);
  assert.ok(run.calls.indexOf("git add -A") < run.calls.findIndex((c) => c.includes(" commit ")));
});

for (const [step, prefix] of [["git add", "git add"], ["git commit", "git -c user.name"], ["git push", "git -c credential.helper="], ["gh pr create", "gh pr create"]]) {
  test(`a failure at ${step} is an error result that names the step`, async () => {
    const { deps } = setup({ script: [[prefix, fail("nope")]] });
    const result = await fixPackage(item, deps);
    assert.equal(result.status, "error");
    assert.match(result.reason, new RegExp(`^${step} failed \\(exit 1\\): nope`));
  });
}

test("an already open PR is reported, not duplicated", async () => {
  const { deps, run } = setup({ script: [["gh pr list", ok('[{"url":"https://github.com/o/r/pull/3"}]')]] });
  const result = await fixPackage(item, deps);
  assert.equal(result.prUrl, "https://github.com/o/r/pull/3");
  assert.equal(run.count("npm install"), 0);
});

test("a package the log says is done is not redone and keeps its outcome", async () => {
  const { deps, run } = setup();
  const result = await fixPackage(item, { ...deps, previous: () => ({ status: "pr_opened", detail: "https://pr/9" }) });
  assert.equal(result.status, "pr_opened");
  assert.equal(result.prUrl, "https://pr/9");
  assert.equal(run.calls.length, 0);
});

test("an unexpected git failure becomes an error result", async () => {
  const { deps } = setup({ script: [["git checkout -f -B", fail("fatal: bad ref")]] });
  const result = await fixPackage(item, deps);
  assert.equal(result.status, "error");
  assert.match(result.reason, /fatal: bad ref/);
});

test("the PR body states test results and what Tirion changed", () => {
  const body = buildPrBody({ item, attempts: 1, sourceChanges: " app.js | 2 +-", tirionSummary: "adapted app.js" });
  assert.match(body, /express.*4\.17\.1.*5\.1\.0/);
  assert.match(body, /passed after 1 Tirion attempt/);
  assert.match(body, /app\.js \| 2/);
  assert.match(buildPrBody({ item, attempts: 0, sourceChanges: "", tirionSummary: "" }), /passed right after the upgrade/);
});

test("the Tirion task asks for the smallest change and keeps tests green", () => {
  const task = buildTirionTask(item, "FAIL app.test.js");
  assert.match(task, /smallest change/);
  assert.match(task, /FAIL app\.test\.js/);
});
