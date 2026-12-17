import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createLog, logFile } from "../src/log.mjs";
import { buildReport, report, sendTelegram } from "../src/reporter.mjs";
import { tempRoot, testConfig } from "./helpers.mjs";

const upgraded = { key: "lodash@4.17.21", name: "lodash", from: "4.17.20", to: "4.17.21", risk: "patch", status: "pr_opened", prUrl: "https://github.com/o/r/pull/1" };
const failed = { key: "express@5.1.0", name: "express", from: "4.17.1", to: "5.1.0", risk: "major", status: "needs_human", reason: "tests still failing after 2 Tirion attempt(s)", output: "AssertionError: expected 200" };
const idle = { key: "slot-2", status: "idle" };

test("the report lists PR links, failures with output, and what waits", () => {
  const text = buildReport({
    date: "2026-12-17",
    scout: { queue: [upgraded, failed, { key: "chalk@5.3.0", name: "chalk", from: "5.0.0", to: "5.3.0", risk: "minor" }] },
    fixes: [upgraded, failed, idle],
    heartbeats: [{ status: "ok", newItems: [{ key: "zod@4.0.0", name: "zod", from: "3.0.0", to: "4.0.0", risk: "major" }], failedPrs: [] }]
  });
  assert.match(text, /# Morning report 2026-12-17/);
  assert.match(text, /lodash 4\.17\.20 -> 4\.17\.21 \(patch\): https:\/\/github\.com\/o\/r\/pull\/1/);
  assert.match(text, /express .* needs a human, tests still failing/);
  assert.match(text, /AssertionError: expected 200/);
  assert.match(text, /## Waiting[^#]*chalk 5\.0\.0 -> 5\.3\.0[^#]*zod 3\.0\.0 -> 4\.0\.0/);
});

test("honest notes cover scout failure, fixer errors, skipped heartbeats and restarts", () => {
  const text = buildReport({
    date: "2026-12-17",
    scout: { status: "error", error: "npm ci failed" },
    fixes: [{ key: "a@1.0.1", status: "error", reason: "git push failed" }],
    heartbeats: [{ status: "error", error: "gh not logged in" }, { status: "skipped" }],
    resumes: 2
  });
  for (const expected of [/Scout failed.*npm ci failed/, /Fixer error on a@1\.0\.1: git push failed/, /heartbeat check failed: gh not logged in/, /1 heartbeat\(s\) were skipped/, /restarted 2 time/]) {
    assert.match(text, expected);
  }
});

test("an empty night still produces a readable report", () => {
  const text = buildReport({ date: "2026-12-17", scout: { queue: [] }, fixes: [idle] });
  assert.match(text, /## Upgraded \(PRs to review\)\n- nothing/);
});

test("failing PR checks from heartbeats are listed once per branch", () => {
  const pr = { branch: "nightshift/a-1.0.1", url: "https://pr/5", failedChecks: ["build"] };
  const text = buildReport({ date: "d", scout: {}, heartbeats: [{ failedPrs: [pr] }, { failedPrs: [pr] }] });
  assert.equal(text.split("https://pr/5").length, 2);
});

test("the SonarQube section shows the main gate, open issues and each PR's latest gate", () => {
  const entry = (step, status, detail) => ({ time: "t", agent: "scout", step, status, detail });
  const logEntries = [
    entry("sonar", "warning", "quality gate ERROR, 9 open issues (9 MAJOR)"),
    entry("sonar", "ok", "quality gate OK, 3 open issues (2 MAJOR, 1 MINOR)"),
    entry("sonar-pr-1", "warning", "quality gate ERROR"),
    entry("sonar-pr-1", "ok", "quality gate OK"),
    entry("sonar-pr-12", "warning", "quality gate UNKNOWN (timeout)"),
    { agent: "fixer", step: "sonar-pr-99", status: "done", detail: "ignored" }
  ];
  const text = buildReport({ date: "d", fixes: [upgraded], logEntries });
  const section = text.split("## SonarQube\n")[1].split("\n\n## ")[0];
  assert.equal(
    section,
    [
      "- Main branch: quality gate OK, 3 open issues (2 MAJOR, 1 MINOR)",
      "- https://github.com/o/r/pull/1: quality gate OK",
      "- PR #12: quality gate UNKNOWN (timeout)"
    ].join("\n")
  );
});

test("the SonarQube section says so when nothing was logged", () => {
  const text = buildReport({ date: "d" });
  assert.match(text, /## SonarQube\n- Main branch: no SonarQube result was logged\n\n## Notes/);
});

test("report reads the SonarQube entries from the night's log file and survives an unreadable one", async () => {
  const root = tempRoot();
  const config = testConfig(root);
  const log = createLog(logFile(config.runsDir, "2026-12-17"));
  log.write("scout", "sonar", "ok", "quality gate OK, 0 open issues");
  const result = await report({ scout: {}, fixes: [] }, { config, date: "2026-12-17" });
  assert.match(readFileSync(result.file, "utf8"), /- Main branch: quality gate OK, 0 open issues/);
  mkdirSync(logFile(config.runsDir, "2026-12-18"), { recursive: true });
  const unreadable = await report({ scout: {}, fixes: [] }, { config, date: "2026-12-18" });
  assert.match(readFileSync(unreadable.file, "utf8"), /no SonarQube result was logged/);
});

test("sendTelegram posts to the bot API and truncates long text", async () => {
  const seen = [];
  const fetchFn = async (url, options) => {
    seen.push({ url, body: JSON.parse(options.body) });
    return { ok: true };
  };
  const result = await sendTelegram({ token: "T0KEN", chatId: "42", text: "x".repeat(9000), fetchFn });
  assert.deepEqual(result, { sent: true });
  assert.equal(seen[0].url, "https://api.telegram.org/botT0KEN/sendMessage");
  assert.equal(seen[0].body.chat_id, "42");
  assert.equal(seen[0].body.text.length, 4000);
});

test("a Telegram failure never leaks the token", async () => {
  const boom = async () => {
    throw new Error("connect failed for https://api.telegram.org/botT0KEN/sendMessage");
  };
  const result = await sendTelegram({ token: "T0KEN", chatId: "42", text: "hi", fetchFn: boom });
  assert.equal(result.sent, false);
  assert.ok(!result.error.includes("T0KEN"));
  const http = await sendTelegram({ token: "T0KEN", chatId: "42", text: "hi", fetchFn: async () => ({ ok: false, status: 401 }) });
  assert.match(http.error, /HTTP 401/);
});

test("report writes runs/<date>/morning-report.md and skips Telegram when unset", async () => {
  const root = tempRoot();
  const result = await report({ scout: { queue: [] }, fixes: [upgraded] }, { config: testConfig(root), date: "2026-12-17" });
  assert.equal(result.file, join(root, "runs", "2026-12-17", "morning-report.md"));
  assert.equal(result.telegram, "not configured");
  assert.match(readFileSync(result.file, "utf8"), /pull\/1/);
});

test("report reads the token from its file and notes a failed send", async () => {
  const root = tempRoot();
  const tokenFile = join(root, "token");
  writeFileSync(tokenFile, "T0KEN\n");
  const config = testConfig(root, { telegramChatId: "42", telegramTokenFile: tokenFile });
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    return { ok: false, status: 500 };
  };
  const result = await report({ scout: {}, fixes: [] }, { config, date: "2026-12-17", fetchFn });
  assert.equal(result.telegram, "failed");
  assert.ok(urls[0].includes("botT0KEN"));
  const text = readFileSync(result.file, "utf8");
  assert.match(text, /Telegram was not sent: Telegram answered HTTP 500/);
  assert.ok(!text.includes("T0KEN"));
});

test("report notes an unreadable token file", async () => {
  const config = testConfig(tempRoot(), { telegramChatId: "42", telegramTokenFile: "/nonexistent/token" });
  const result = await report({ scout: {}, fixes: [] }, { config, date: "2026-12-17" });
  assert.equal(result.telegram, "token file unreadable");
});
