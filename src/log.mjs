import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_DETAIL = 300;

/** Fixer outcomes that mean a package is done for tonight. */
export const FINAL_FIXER_STATUSES = ["pr_opened", "needs_human"];

export const logFile = (runsDir, date) => join(runsDir, date, "log.jsonl");

/** Reads every complete JSON line; a half-written last line (a kill mid-write) is skipped. */
export function readLog(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return text.split("\n").filter(Boolean).flatMap(parseLine);
}

function parseLine(line) {
  try {
    return [JSON.parse(line)];
  } catch {
    return [];
  }
}

/** The fixer's final log entry for each package ("pkg@version") it finished tonight. */
export function handledEntries(entries) {
  const done = entries.filter((e) => e.agent === "fixer" && FINAL_FIXER_STATUSES.includes(e.status));
  return new Map(done.map((e) => [e.step, e]));
}

/** An append-only JSON-lines log: one line per step event, flushed as it is written. */
export function createLog(file, now = () => new Date()) {
  mkdirSync(dirname(file), { recursive: true });
  return {
    file,
    write(agent, step, status, detail = "") {
      const entry = { time: now().toISOString(), agent, step, status, detail: String(detail).slice(0, MAX_DETAIL) };
      appendFileSync(file, `${JSON.stringify(entry)}\n`);
      return entry;
    },
    read: () => readLog(file)
  };
}
