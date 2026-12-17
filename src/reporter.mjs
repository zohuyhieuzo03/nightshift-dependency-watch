import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tail } from "./exec.mjs";
import { logFile, readLog } from "./log.mjs";

const TELEGRAM_LIMIT = 4000;

export const reportFile = (runsDir, date) => join(runsDir, date, "morning-report.md");

const bullet = (lines) => (lines.length > 0 ? lines.join("\n") : "- nothing");
const unique = (items, keyOf) => [...new Map(items.map((item) => [keyOf(item), item])).values()];

/** The Fixer results that opened (or found open) a PR. */
export const openedPrs = (fixes) => (fixes ?? []).filter((f) => f?.status === "pr_opened");

/** The PR number of a `.../pull/<n>` URL, or undefined. */
export function prNumber(url) {
  const match = /\/pull\/(\d+)/.exec(String(url ?? ""));
  return match ? Number(match[1]) : undefined;
}

function upgradedLines(fixes) {
  return openedPrs(fixes).map((f) => `- ${f.name} ${f.from} -> ${f.to} (${f.risk}): ${f.prUrl}`);
}

function failedLines(fixes) {
  return fixes
    .filter((f) => f.status === "needs_human")
    .map((f) => `- ${f.name} ${f.from} -> ${f.to} (${f.risk}): needs a human, ${f.reason}\n\n  \`\`\`\n  ${tail(f.output, 600).replaceAll("\n", "\n  ")}\n  \`\`\``);
}

function waitingLines(scout, fixes, heartbeats) {
  const done = new Set(fixes.map((f) => f.key));
  const later = heartbeats.flatMap((h) => h.newItems ?? []);
  const waiting = unique([...(scout.queue ?? []), ...later], (item) => item.key).filter((item) => !done.has(item.key));
  return waiting.map((item) => `- ${item.name} ${item.from} -> ${item.to} (${item.risk})`);
}

function failingPrLines(heartbeats) {
  const failing = unique(heartbeats.flatMap((h) => h.failedPrs ?? []), (pr) => pr.branch);
  return failing.map((pr) => `- ${pr.url}: ${pr.failedChecks.join(", ")}`);
}

/** Latest SonarQube result from the log: the main branch ("sonar") and each PR ("sonar-pr-<n>"). */
function sonarLines(logEntries, fixes) {
  const latest = new Map();
  for (const entry of logEntries ?? []) {
    if (entry?.agent === "scout" && typeof entry.step === "string" && /^sonar(-pr-\d+)?$/.test(entry.step)) latest.set(entry.step, entry);
  }
  const main = latest.get("sonar");
  const lines = [main ? `- Main branch: ${main.detail}` : "- Main branch: no SonarQube result was logged"];
  const urls = new Map(openedPrs(fixes).map((f) => [prNumber(f.prUrl), f.prUrl]));
  const prSteps = [...latest.keys()].filter((step) => step !== "sonar").sort((a, b) => Number(a.slice(9)) - Number(b.slice(9)));
  for (const step of prSteps) {
    const number = Number(step.slice(9));
    lines.push(`- ${urls.get(number) ?? `PR #${number}`}: ${latest.get(step).detail}`);
  }
  return lines;
}

function noteLines({ scout, fixes, heartbeats, resumes }) {
  const notes = [];
  if (scout.status === "error") notes.push(`- Scout failed, so nothing was queued: ${scout.error}`);
  for (const fix of fixes.filter((f) => f.status === "error")) notes.push(`- Fixer error on ${fix.key}: ${fix.reason}`);
  for (const beat of heartbeats.filter((h) => h.status === "error")) notes.push(`- A heartbeat check failed: ${beat.error}`);
  const skipped = heartbeats.filter((h) => h.status === "skipped").length;
  if (skipped > 0) notes.push(`- ${skipped} heartbeat(s) were skipped because the night had run past their time.`);
  if (resumes > 0) notes.push(`- The process was restarted ${resumes} time(s) and continued from its last checkpoint.`);
  return notes;
}

/** The morning report as Markdown. Short on purpose: PR links, failures, what waits, honest notes. */
export function buildReport({ date, scout = {}, fixes = [], heartbeats = [], resumes = 0, logEntries = [] }) {
  const sections = [
    `# Morning report ${date}`,
    `## Upgraded (PRs to review)\n${bullet(upgradedLines(fixes))}`,
    `## Needs a human\n${bullet(failedLines(fixes))}`,
    `## Waiting for a later night\n${bullet(waitingLines(scout, fixes, heartbeats))}`,
    `## Open PRs with failing checks\n${bullet(failingPrLines(heartbeats))}`,
    `## SonarQube\n${bullet(sonarLines(logEntries, fixes))}`,
    `## Notes\n${bullet(noteLines({ scout, fixes, heartbeats, resumes }))}`
  ];
  return `${sections.join("\n\n")}\n`;
}

export function writeReport(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Sends text to Telegram. The token never appears in a returned error. */
export async function sendTelegram({ token, chatId, text, fetchFn = fetch }) {
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const body = JSON.stringify({ chat_id: chatId, text: text.slice(0, TELEGRAM_LIMIT) });
  try {
    const response = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body });
    return response.ok ? { sent: true } : { sent: false, error: `Telegram answered HTTP ${response.status}` };
  } catch (error) {
    return { sent: false, error: error.message.replaceAll(token, "[token]") };
  }
}

/** The night's log entries; a log that cannot be read just means no SonarQube section data. */
function safeReadLog(runsDir, date) {
  try {
    return readLog(logFile(runsDir, date));
  } catch {
    return [];
  }
}

/** Reporter: write the report file, then send it to Telegram when it is configured. */
export async function report(input, { config, date, fetchFn }) {
  const file = reportFile(config.runsDir, date);
  const text = buildReport({ logEntries: safeReadLog(config.runsDir, date), ...input, date });
  writeReport(file, text);
  if (!config.telegramTokenFile || !config.telegramChatId) return { file, telegram: "not configured" };
  let token;
  try {
    token = readFileSync(config.telegramTokenFile, "utf8").trim();
  } catch (error) {
    appendFileSync(file, `\n- Telegram was not sent: cannot read the token file (${error.code}).\n`);
    return { file, telegram: "token file unreadable" };
  }
  const sent = await sendTelegram({ token, chatId: config.telegramChatId, text, fetchFn });
  if (!sent.sent) appendFileSync(file, `\n- Telegram was not sent: ${sent.error}\n`);
  return { file, telegram: sent.sent ? "sent" : "failed" };
}
