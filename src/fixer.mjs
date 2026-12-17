import { ensureOk, outputOf, tail } from "./exec.mjs";

export const MAX_TIRION_ATTEMPTS = 2;

const AUTHOR = ["-c", "user.name=Dependency Night Watch", "-c", "user.email=nightshift@users.noreply.github.com"];
const SOURCE_CHANGES = ["--", ".", ":(exclude)package.json", ":(exclude)package-lock.json", ":(exclude)node_modules"];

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

/** Installs the new version, then lets Tirion adapt the code until tests pass or attempts run out. */
async function upgradeAndTest(item, ctx) {
  await git(ctx, ["checkout", "-f", "-B", item.branch, `origin/${ctx.base}`]);
  const install = await ctx.run("npm", ["install", `${item.name}@${item.to}`], { cwd: ctx.dir });
  if (install.code !== 0) return { green: false, attempts: 0, reason: "npm install failed", output: outputOf(install) };
  let tests = await runTests(ctx);
  let attempts = 0;
  let tirionSummary = "";
  while (!tests.green && attempts < MAX_TIRION_ATTEMPTS) {
    attempts += 1;
    const answer = await ctx.tirion(buildTirionTask(item, tests.output));
    tirionSummary = answer.summary;
    tests = await runTests(ctx);
  }
  return { ...tests, attempts, tirionSummary, reason: `tests still failing after ${attempts} Tirion attempt(s)` };
}

/** Commits, pushes the nightshift branch and opens the PR; returns the PR URL. */
async function openPr(item, outcome, ctx) {
  await git(ctx, ["add", "-A", "--", ".", ":(exclude)node_modules"]);
  const diff = await git(ctx, ["diff", "--cached", "--stat", ...SOURCE_CHANGES]);
  await git(ctx, [...AUTHOR, "commit", "-m", `chore(deps): bump ${item.name} from ${item.from} to ${item.to}`], "git commit");
  // The branch is ours: a resumed step may push it again, so a non-fast-forward is allowed here.
  const refspec = `HEAD:refs/heads/${item.branch}`;
  await git(ctx, ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "push", "--force", "origin", refspec], "git push");
  const body = buildPrBody({ item, attempts: outcome.attempts, sourceChanges: tail(diff.stdout, 1500), tirionSummary: outcome.tirionSummary });
  const title = `chore(deps): bump ${item.name} from ${item.from} to ${item.to}`;
  const args = ["pr", "create", "--base", ctx.base, "--head", item.branch, "--title", title, "--body", body];
  const created = ensureOk(await ctx.run("gh", args, { cwd: ctx.dir }), "gh pr create");
  return created.stdout.trim().split("\n").pop();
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
export async function fixPackage(item, { run, tirion, config, previous }) {
  const ctx = { run, tirion, dir: config.targetDir, base: config.baseBranch };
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
