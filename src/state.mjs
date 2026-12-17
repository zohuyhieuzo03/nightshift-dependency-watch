import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Writes JSON to a temp file and renames it, so a kill mid-write leaves the old file intact. */
export function writeJsonAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(data, null, 2));
  renameSync(temp, file);
}

/** Returns the parsed file, or undefined when it does not exist. A corrupt file throws. */
export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw new Error(`cannot read ${file}: ${error.message}`);
  }
}

export const checkpointFile = (omegaDir, runId) => join(omegaDir, "checkpoints", `${runId}.json`);
export const nightFile = (omegaDir) => join(omegaDir, "night.json");

export const saveCheckpoint = (omegaDir, runId, checkpoint) => writeJsonAtomic(checkpointFile(omegaDir, runId), { runId, checkpoint });
export const loadCheckpoint = (omegaDir, runId) => readJson(checkpointFile(omegaDir, runId));

/** An Omega onEvent handler that saves each checkpoint to disk before the next superstep starts. */
export function checkpointSaver(omegaDir, runId) {
  return (event) => {
    if (event.kind === "workflow.checkpointed") saveCheckpoint(omegaDir, runId, event.checkpoint);
  };
}

export const loadNight = (omegaDir) => readJson(nightFile(omegaDir));
export const saveNight = (omegaDir, night) => writeJsonAtomic(nightFile(omegaDir), night);

const pad = (number) => String(number).padStart(2, "0");

/** The local calendar day as YYYY-MM-DD. */
export const localDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** The record of one night. It is the source of truth for a restart: hours and interval come from here. */
export function newNight({ hours, heartbeatMinutes }, now = new Date()) {
  const date = localDate(now);
  return {
    runId: `night-${date}-${now.getTime().toString(36)}`,
    date,
    startedAt: now.toISOString(),
    hours,
    heartbeatMinutes,
    resumes: 0,
    status: "running"
  };
}
