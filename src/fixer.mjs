import { ensureOk, outputOf, tail } from "./exec.mjs";

export const MAX_TIRION_ATTEMPTS = 2;

const AUTHOR = ["-c", "user.name=Dependency Night Watch", "-c", "user.email=nightshift@users.noreply.github.com"];
const SOURCE_CHANGES = ["--", ".", ":(exclude)package.json", ":(exclude)package-lock.json"];

/** `git add -A` stages package.json, the lockfile and Tirion's edits, and respects the target's .gitignore (node_modules). */
export const STAGE_ARGS = ["add", "-A"];

export function buildTirionTask(item, failure) {
  return [
    `Upgrading "${item.name}" from ${item.from} to ${item.to} made "npm test" fail in this repository.`,
    "Adapt the application code to the new version with the smallest change that makes the tests pass.",
    `Keep the upgrade: do not downgrade ${item.name} and do not weaken or delete tests.`,
    "Do not run git commit or git push; leave the changes in the working tree.",
    "",
    "Failing test output:",
    failure
  ].join("\n");
}

export function buildPrBody({ item, attempts, sourceChanges, tirionSummary }) {
  const tests = attempts === 0 ? "`npm test` passed right after the upgrade." : `\`npm test\` failed after the upgrade and passed after ${attempts} Tirion attempt(s).`;
  const changed = attempts === 0 ? "Nothing: only `package.json` and the lockfile changed." : `Tirion edited:\n\n\`\`\`\n${sourceChanges || "(no source changes recorded)"}\n\`\`\`\n\n${tirionSummary}`;
  return [
    `Bump \`${item.name}\` from ${item.from} to ${item.to} (${item.risk} update).`,
    "",
    "## Test results",
    tests,
    "",
    "## What Tirion changed",
    changed,
    "",
    "Opened by Dependency Night Watch. Review before merging."
  ].join("\n");
}

async function git(ctx, args, what) {
  return ensureOk(await ctx.run("git", args, { cwd: ctx.dir }), what ?? `git ${args[0]}`);
}

async function runTests(ctx) {
  const result = await ctx.run("npm", ["test"], { cwd: ctx.dir });
  return { green: result.code === 0, output: outputOf(result) };
}

/** Back to a clean base branch with the base dependencies installed; the fix branch is dropped. */
async function restoreBase(ctx, branch) {
  await git(ctx, ["checkout", "-f", ctx.base]);
  await ctx.run("git", ["branch", "-D", branch], { cwd: ctx.dir });
  await git(ctx, ["clean", "-fd"]);
  ensureOk(await ctx.run("npm", ["ci"], { cwd: ctx.dir }), "npm ci");
}

async function findOpenPr(ctx, branch) {
  const args = ["pr", "list", "--head", branch, "--state", "open", "--json", "url", "--limit", "1"];
  const result = ensureOk(await ctx.run("gh", args, { cwd: ctx.dir }), "gh pr list");
  return JSON.parse(result.stdout || "[]")[0]?.url;
}

const TIRION_LOG_TAIL = 200;
const TIRION_REASON_TAIL = 500;

function describeTirionFailure(answer, max) {
  const stderr = tail(answer.stderr, max).replaceAll(/\s*\n\s*/g, " | ") || "(no stderr)";
  return `${answer.status} (exit ${answer.exitCode ?? "unknown"}): ${stderr}`;
}

/** Logs a Tirion call that did not succeed (agent "tirion", status "failed") and returns the text for the needs_human reason. */
function noteTirionFailure(item, ctx, answer) {
  ctx.log?.write("tirion", item.key, "failed", describeTirionFailure(answer, TIRION_LOG_TAIL));
  return describeTirionFailure(answer, TIRION_REASON_TAIL);
}

/** Installs the new version, then lets Tirion adapt the code until tests pass or attempts run out. */
async function upgradeAndTest(item, ctx) {
  await git(ctx, ["checkout", "-f", "-B", item.branch, `origin/${ctx.base}`]);
  const install = await ctx.run("npm", ["install", `${item.name}@${item.to}`], { cwd: ctx.dir });
  if (install.code !== 0) return { green: false, attempts: 0, reason: "npm install failed", output: outputOf(install) };
  let tests = await runTests(ctx);
  let attempts = 0;
  let tirionSummary = "";
  let tirionFailure = "";
  while (!tests.green && attempts < MAX_TIRION_ATTEMPTS) {
    attempts += 1;
    const answer = await ctx.tirion(buildTirionTask(item, tests.output));
    tirionSummary = answer.summary;
    tirionFailure = answer.ok ? "" : noteTirionFailure(item, ctx, answer);
    tests = await runTests(ctx);
  }
  const reason = `tests still failing after ${attempts} Tirion attempt(s)`;
  return { ...tests, attempts, tirionSummary, reason: tirionFailure ? `${reason}; Tirion failed: ${tirionFailure}` : reason };
}

const prTitle = (item) => `chore(deps): bump ${item.name} from ${item.from} to ${item.to}`;

/** Stages and commits the upgrade; returns the staged diffstat of source files. */
async function commitChanges(item, ctx) {
  await git(ctx, STAGE_ARGS, "git add");
  const diff = await git(ctx, ["diff", "--cached", "--stat", ...SOURCE_CHANGES], "git diff");
  await git(ctx, [...AUTHOR, "commit", "-m", prTitle(item)], "git commit");
  return diff.stdout;
}

/** The branch is ours: a resumed step may push it again, so a non-fast-forward is allowed here. */
async function pushBranch(item, ctx) {
  const helper = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];
  await git(ctx, [...helper, "push", "--force", "origin", `HEAD:refs/heads/${item.branch}`], "git push");
}

async function createPr(item, body, ctx) {
  const args = ["pr", "create", "--base", ctx.base, "--head", item.branch, "--title", prTitle(item), "--body", body];
  const created = ensureOk(await ctx.run("gh", args, { cwd: ctx.dir }), "gh pr create");
  return created.stdout.trim().split("\n").pop();
}

/** Commits, pushes the nightshift branch and opens the PR; returns the PR URL. A failure names its step. */
async function openPr(item, outcome, ctx) {
  const diff = await commitChanges(item, ctx);
  await pushBranch(item, ctx);
  const body = buildPrBody({ item, attempts: outcome.attempts, sourceChanges: tail(diff, 1500), tirionSummary: outcome.tirionSummary });
  return createPr(item, body, ctx);
}

async function attemptFix(item, ctx) {
  const outcome = await upgradeAndTest(item, ctx);
  if (!outcome.green) {
    await restoreBase(ctx, item.branch);
    return { status: "needs_human", attempts: outcome.attempts, reason: outcome.reason, output: outcome.output };
  }
  const prUrl = await openPr(item, outcome, ctx);
  await restoreBase(ctx, item.branch);
  return { status: "pr_opened", attempts: outcome.attempts, prUrl };
}

/**
 * A step that was killed after finishing its work but before its checkpoint was saved runs again.
 * The log still holds its outcome, so the work is not repeated and the result is rebuilt from it.
 */
function recoverResult(entry) {
  const note = "recovered from the log after a restart";
  if (entry.status === "pr_opened") return { status: "pr_opened", prUrl: entry.detail, attempts: 0, reason: note };
  return { status: "needs_human", attempts: 0, reason: `${entry.detail} (${note})`, output: "(failing output was not kept)" };
}

/**
 * Fixer: upgrade one package on its own branch and open a PR when tests are green.
 * Never throws for an expected failure: the result says what happened.
 */
export async function fixPackage(item, { run, tirion, config, previous, log }) {
  const ctx = { run, tirion, log, dir: config.targetDir, base: config.baseBranch };
  const base = { name: item.name, from: item.from, to: item.to, risk: item.risk, key: item.key, branch: item.branch };
  const earlier = previous(item.key);
  if (earlier) return { ...base, ...recoverResult(earlier) };
  try {
    const existing = await findOpenPr(ctx, item.branch);
    if (existing) return { ...base, status: "pr_opened", prUrl: existing, attempts: 0, reason: "PR was already open" };
    return { ...base, ...(await attemptFix(item, ctx)) };
  } catch (error) {
    return { ...base, status: "error", reason: error.message };
  }
}
