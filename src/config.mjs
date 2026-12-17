import { join } from "node:path";
import { parseArgs } from "node:util";

const DEFAULT_REPO = "https://github.com/zohuyhieuzo03/nightshift-sandbox-app";
const DEFAULT_SONAR_PROJECT = "zohuyhieuzo03_nightshift-sandbox-app";

function positiveNumber(name, value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`${name} must be a positive number, got "${value}"`);
  }
  return number;
}

function parseFlags(argv) {
  const options = { hours: { type: "string" }, "heartbeat-minutes": { type: "string" } };
  return parseArgs({ args: argv, options, strict: true }).values;
}

/** Reads the night's settings from CLI flags, then environment variables, then defaults. */
export function loadConfig({ env = process.env, argv = [], cwd = process.cwd() } = {}) {
  const flags = parseFlags(argv);
  return {
    targetRepo: env.TARGET_REPO || DEFAULT_REPO,
    baseBranch: env.TARGET_BRANCH || "main",
    sonarProject: env.SONAR_TARGET_PROJECT || DEFAULT_SONAR_PROJECT,
    hours: positiveNumber("hours", flags.hours ?? env.NIGHT_HOURS ?? "6"),
    heartbeatMinutes: positiveNumber("heartbeat minutes", flags["heartbeat-minutes"] ?? env.HEARTBEAT_MINUTES ?? "20"),
    telegramChatId: env.TELEGRAM_CHAT_ID || "",
    telegramTokenFile: env.TELEGRAM_BOT_TOKEN_FILE || "",
    targetDir: join(cwd, "work", "target"),
    runsDir: join(cwd, "runs"),
    omegaDir: join(cwd, ".omega")
  };
}
