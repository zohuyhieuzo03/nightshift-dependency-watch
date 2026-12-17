import { existsSync } from "node:fs";
import { loadConfig } from "./config.mjs";
import { run } from "./exec.mjs";
import { createLog, logFile } from "./log.mjs";
import { checkpointSaver, loadCheckpoint, loadNight, newNight, saveNight } from "./state.mjs";
import { createTirion } from "./tirion.mjs";
import { buildWorkflow, createRunner } from "./workflow.mjs";

export function sleepUntil(timeMs) {
  const wait = timeMs - Date.now();
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, wait)));
}

export function createDeps(config) {
  return { run, tirion: createTirion({ dir: config.targetDir }), sleepUntil, now: () => new Date(), fetchFn: fetch };
}

/** Continues the night that is still running, or starts a new one. */
export function beginNight(config, now) {
  const existing = loadNight(config.omegaDir);
  if (existing?.status === "running") {
    const night = { ...existing, resumes: existing.resumes + 1 };
    saveNight(config.omegaDir, night);
    return { night, resumed: true };
  }
  const night = newNight(config, now());
  saveNight(config.omegaDir, night);
  return { night, resumed: false };
}

async function execute(runner, night, saved) {
  const workflow = buildWorkflow(night);
  const input = { input: { runId: night.runId, date: night.date } };
  if (!saved) return runner.run(workflow, input);
  if (saved.checkpoint.phase === "finished") return { status: "succeeded", steps: [] };
  return runner.resume(workflow, input, { checkpoint: saved.checkpoint, runId: night.runId });
}

/**
 * Runs one night as a single checkpointed Omega workflow. Called again after a kill, it reads the
 * saved night and checkpoint and carries on from the last finished step.
 */
export async function runNight(config, deps, { saver = checkpointSaver } = {}) {
  const { night, resumed } = beginNight(config, deps.now);
  const log = createLog(logFile(config.runsDir, night.date), deps.now);
  log.write("night", night.runId, resumed ? "resumed" : "started", `${night.hours}h, heartbeat every ${night.heartbeatMinutes} min`);
  const runner = createRunner({ night, config, log, deps }, saver(config.omegaDir, night.runId));
  const result = await execute(runner, night, loadCheckpoint(config.omegaDir, night.runId));
  log.write("night", night.runId, result.status, `${result.steps.length} step(s) run in this process`);
  if (result.status === "succeeded") saveNight(config.omegaDir, { ...night, status: "finished" });
  return { night, result };
}

function loadDotEnv() {
  if (existsSync(".env")) process.loadEnvFile(".env");
}

async function main() {
  try {
    loadDotEnv();
    const config = loadConfig({ argv: process.argv.slice(2) });
    const { night, result } = await runNight(config, createDeps(config));
    console.log(`night ${night.runId}: ${result.status}`);
    process.exitCode = result.status === "succeeded" ? 0 : 1;
  } catch (error) {
    console.error(`night failed: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === import.meta.filename) await main();
