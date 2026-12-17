import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensureOk } from "./exec.mjs";

export const RISK_ORDER = ["patch", "minor", "major"];
export const BRANCH_PREFIX = "nightshift/";

const FAILED_CONCLUSIONS = ["FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED"];
const FAILED_STATES = ["FAILURE", "ERROR"];

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version));
  return match ? match.slice(1).map(Number) : undefined;
}

/** "patch", "minor" or "major". A version that cannot be read counts as the riskiest. */
export function classifyBump(current, latest) {
  const from = parseVersion(current);
  const to = parseVersion(latest);
  if (!from || !to || from[0] !== to[0]) return "major";
  return from[1] === to[1] ? "patch" : "minor";
}

/** `nightshift/<pkg>-<version>`; a scope's "@" and "/" become "-" so the name stays a plain branch. */
export function branchName(name, version) {
  return `${BRANCH_PREFIX}${name.replace(/^@/, "").replace("/", "-")}-${version}`;
}

export const itemKey = (name, version) => `${name}@${version}`;

/**
 * Turns `npm outdated --json` data into upgrades ordered patch, minor, major (then by name).
 * Packages already handled tonight, or with an open PR branch, are left out.
 */
export function buildQueue(outdated, { handled = new Set(), openBranches = new Set() } = {}) {
  const items = Object.entries(outdated)
    .filter(([, info]) => info.current && info.latest && info.current !== info.latest)
    .map(([name, info]) => toItem(name, info));
  return items
    .filter((item) => !handled.has(item.key) && !openBranches.has(item.branch))
    .sort((a, b) => RISK_ORDER.indexOf(a.risk) - RISK_ORDER.indexOf(b.risk) || a.name.localeCompare(b.name));
}

function toItem(name, info) {
  return {
    name,
    from: info.current,
    to: info.latest,
    risk: classifyBump(info.current, info.latest),
    branch: branchName(name, info.latest),
    key: itemKey(name, info.latest)
  };
}

/** `npm outdated --json` exits 1 when something is outdated, so only the output is judged. */
export function parseOutdated(result) {
  const text = result.stdout.trim();
  if (!text) {
    if (![0, 1].includes(result.code)) ensureOk(result, "npm outdated");
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`npm outdated returned unreadable output: ${text.slice(0, 200)}`);
  }
}

/** Clones the target on the first run, otherwise resets it to the base branch. */
export async function prepareTarget({ run, config }) {
  const dir = config.targetDir;
  if (existsSync(join(dir, ".git"))) {
    ensureOk(await run("git", ["fetch", "origin"], { cwd: dir }), "git fetch");
  } else {
    mkdirSync(dirname(dir), { recursive: true });
    ensureOk(await run("git", ["clone", config.targetRepo, dir]), "git clone");
  }
  ensureOk(await run("git", ["checkout", "-f", config.baseBranch], { cwd: dir }), "git checkout");
  ensureOk(await run("git", ["reset", "--hard", `origin/${config.baseBranch}`], { cwd: dir }), "git reset");
  ensureOk(await run("git", ["clean", "-fd"], { cwd: dir }), "git clean");
}

/** Open Dependency Night Watch PRs: branch, URL and whether a check failed. */
export async function listNightshiftPrs(run, dir) {
  const args = ["pr", "list", "--state", "open", "--limit", "100", "--json", "headRefName,url,statusCheckRollup"];
  const result = ensureOk(await run("gh", args, { cwd: dir }), "gh pr list");
  const prs = JSON.parse(result.stdout || "[]");
  return prs.filter((pr) => pr.headRefName.startsWith(BRANCH_PREFIX)).map(toPr);
}

function toPr(pr) {
  const failedChecks = (pr.statusCheckRollup ?? []).filter(isFailedCheck).map((check) => check.name ?? "check");
  return { branch: pr.headRefName, url: pr.url, failedChecks };
}

function isFailedCheck(check) {
  return FAILED_CONCLUSIONS.includes(check.conclusion) || FAILED_STATES.includes(check.state);
}

/**
 * Scout: refresh the target, install its dependencies and queue the upgrades by risk.
 * `install: false` is the light pass the heartbeat uses.
 */
export async function scout({ run, config, handled }, { install = true } = {}) {
  const dir = config.targetDir;
  await prepareTarget({ run, config });
  if (install) ensureOk(await run("npm", ["ci"], { cwd: dir }), "npm ci");
  const outdated = parseOutdated(await run("npm", ["outdated", "--json"], { cwd: dir }));
  const prs = await listNightshiftPrs(run, dir);
  const openBranches = new Set(prs.map((pr) => pr.branch));
  return { queue: buildQueue(outdated, { handled: handled(), openBranches }), prs };
}

/** Light Scout pass: anything new since the first scan, and did any open PR's checks fail? */
export async function heartbeat(deps, known) {
  const { queue, prs } = await scout(deps, { install: false });
  const knownKeys = new Set(known.map((item) => item.key));
  const newItems = queue.filter((item) => !knownKeys.has(item.key));
  return { newItems, failedPrs: prs.filter((pr) => pr.failedChecks.length > 0) };
}
