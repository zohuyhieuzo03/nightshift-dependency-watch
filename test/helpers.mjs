import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
export const fail = (stderr = "boom", code = 1) => ({ code, stdout: "", stderr });

/**
 * A fake for the `run(command, args, options)` function. `script` is a list of
 * [commandLinePrefix, reply] pairs; a reply is a result or a function of (line, callNumber).
 * Anything unscripted succeeds with no output. `run.calls` records every command line.
 */
export function fakeRun(script = []) {
  const calls = [];
  const run = async (command, args) => {
    const line = [command, ...args].join(" ");
    calls.push(line);
    const count = calls.filter((c) => c === line).length;
    const match = script.find(([prefix]) => line.startsWith(prefix));
    if (!match) return ok();
    return typeof match[1] === "function" ? match[1](line, count) : match[1];
  };
  run.calls = calls;
  run.count = (prefix) => calls.filter((c) => c.startsWith(prefix)).length;
  return run;
}

export const tempRoot = () => mkdtempSync(join(tmpdir(), "nightwatch-"));

export function testConfig(root, overrides = {}) {
  return {
    targetRepo: "https://example.invalid/app.git",
    baseBranch: "main",
    hours: 1,
    heartbeatMinutes: 30,
    telegramChatId: "",
    telegramTokenFile: "",
    targetDir: join(root, "work", "target"),
    runsDir: join(root, "runs"),
    omegaDir: join(root, ".omega"),
    ...overrides
  };
}

export const OUTDATED = JSON.stringify({
  express: { current: "4.17.1", wanted: "4.21.2", latest: "5.1.0" },
  lodash: { current: "4.17.20", wanted: "4.17.21", latest: "4.17.21" },
  chalk: { current: "5.0.0", wanted: "5.0.0", latest: "5.3.0" }
});
