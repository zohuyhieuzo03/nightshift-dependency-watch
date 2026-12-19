import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { fixPackage } from "./fixer.mjs";
import { handledEntries } from "./log.mjs";
import { report } from "./reporter.mjs";
import { heartbeat, scout } from "./scout.mjs";

/** One Fixer step per queued package, up to this many a night. The rest wait for a later night. */
export const MAX_FIXERS = 10;

const MINUTE_MS = 60_000;

export const heartbeatCount = (night) => Math.max(1, Math.floor((night.hours * 60) / night.heartbeatMinutes));
export const heartbeatTime = (night, number) => Date.parse(night.startedAt) + number * night.heartbeatMinutes * MINUTE_MS;

const indexes = (count, first = 0) => Array.from({ length: count }, (_, i) => i + first);
const QUEUE = "{{nodes.scout.content.queue}}";

/**
 * The night as an Omega graph: Scout, one Fixer step per slot, the heartbeat passes, then the Reporter.
 * The graph depends only on the night record, so a restarted process rebuilds the identical graph.
 */
export function buildWorkflow(night) {
  const fixSlots = indexes(MAX_FIXERS);
  const beats = indexes(heartbeatCount(night), 1);
  return defineWorkflow({
    id: "dependency-night-watch",
    name: "Dependency Night Watch",
    steps: [
      inputStep(),
      toolStep("scout", "scout"),
      ...fixSlots.map((i) => toolStep(`fix_${i}`, "fix_package", { arguments: { index: i, queue: QUEUE } })),
      ...beats.map((n) => toolStep(`heartbeat_${n}`, "heartbeat", { arguments: { number: n, known: QUEUE, fixes: fixSlots.map((i) => `{{nodes.fix_${i}.content}}`) } })),
      toolStep("reporter", "reporter", {
        arguments: {
          scout: "{{nodes.scout.content}}",
          fixes: fixSlots.map((i) => `{{nodes.fix_${i}.content}}`),
          heartbeats: beats.map((n) => `{{nodes.heartbeat_${n}.content}}`)
        }
      }),
      outputStep("final", { inputFrom: "nodes.reporter.content" })
    ]
  }).workflow;
}

/** Runs one step: logs its start and end, and turns an unexpected throw into an error result. */
async function guarded(log, agent, step, work, describe) {
  log.write(agent, step, "started");
  try {
    const result = await work();
    log.write(agent, step, result.status === "ok" || !result.status ? "done" : result.status, describe(result));
    return result;
  } catch (error) {
    log.write(agent, step, "error", error.message);
    return { status: "error", error: error.message, reason: error.message };
  }
}

const describeQueue = (queue) => `${queue.length} upgrade(s) queued: ${queue.map((i) => `${i.name}@${i.to}`).join(", ") || "none"}`;

function scoutTool(ctx) {
  const { log, deps, config } = ctx;
  const handled = () => new Set(handledEntries(log.read()).keys());
  return tool({
    name: "scout",
    description: "Clone or update the target, install it and queue upgrades by risk.",
    inputSchema: { type: "object", properties: {} },
    execute: async () => {
      const work = async () => ({ status: "ok", queue: (await scout({ run: deps.run, config, handled, log, qualityGate: deps.qualityGate, openIssues: deps.openIssues })).queue });
      const result = await guarded(log, "scout", "scout", work, (r) => describeQueue(r.queue));
      return { queue: [], ...result };
    }
  });
}

function fixTool(ctx) {
  const { log, deps, config } = ctx;
  const previous = (key) => handledEntries(log.read()).get(key);
  return tool({
    name: "fix_package",
    description: "Upgrade the queued package at an index on its own branch and open a PR.",
    inputSchema: { type: "object", properties: { index: { type: "number" }, queue: { type: "array" } } },
    execute: async ({ index, queue }) => {
      const item = queue[index];
      if (!item) {
        log.write("fixer", `slot-${index}`, "idle", "no package queued");
        return { status: "idle", key: `slot-${index}` };
      }
      const work = () => fixPackage(item, { run: deps.run, tirion: deps.tirion, config, previous, log });
      const result = await guarded(log, "fixer", item.key, work, (r) => r.prUrl ?? r.reason ?? "");
      return { key: item.key, name: item.name, from: item.from, to: item.to, risk: item.risk, ...result };
    }
  });
}

function heartbeatTool(ctx) {
  const { log, deps, config, night } = ctx;
  const handled = () => new Set(handledEntries(log.read()).keys());
  return tool({
    name: "heartbeat",
    description: "Wait for the heartbeat's time, then look for new upgrades and failing PR checks.",
    inputSchema: { type: "object", properties: { number: { type: "number" }, known: { type: "array" }, fixes: { type: "array" } } },
    execute: async ({ number, known, fixes }) => {
      const due = heartbeatTime(night, number);
      await deps.sleepUntil(due);
      const step = `heartbeat-${number}`;
      if (deps.now().getTime() - due > night.heartbeatMinutes * MINUTE_MS) {
        log.write("scout", step, "skipped", "the night ran past this heartbeat");
        return { status: "skipped", newItems: [], failedPrs: [] };
      }
      const work = async () => ({ status: "ok", ...(await heartbeat({ run: deps.run, config, handled, log, qualityGate: deps.qualityGate, openIssues: deps.openIssues }, known, fixes)) });
      const describe = (r) => `${r.newItems.length} new upgrade(s), ${r.failedPrs.length} PR(s) with failing checks`;
      const result = await guarded(log, "scout", step, work, describe);
      return { newItems: [], failedPrs: [], ...result };
    }
  });
}

function reporterTool(ctx) {
  const { log, deps, config, night } = ctx;
  return tool({
    name: "reporter",
    description: "Write the morning report and send it to Telegram when configured.",
    inputSchema: { type: "object", properties: { scout: { type: "object" }, fixes: { type: "array" }, heartbeats: { type: "array" } } },
    execute: async ({ scout: scouted, fixes, heartbeats }) => {
      const input = { scout: scouted, fixes, heartbeats, resumes: night.resumes };
      const work = async () => ({ status: "ok", ...(await report(input, { config, date: night.date, fetchFn: deps.fetchFn })) });
      return guarded(log, "reporter", "morning-report", work, (r) => `${r.file}, telegram: ${r.telegram}`);
    }
  });
}

/** `ctx` is { night, config, log, deps }; `deps` holds run, tirion, sleepUntil, now and fetchFn (and optionally qualityGate and openIssues for Sonar). */
export function createRunner(ctx, onEvent) {
  const tools = new ToolRegistry();
  for (const make of [scoutTool, fixTool, heartbeatTool, reporterTool]) tools.register(make(ctx));
  return new AgentWorkflowRunner({ runtime: new OmegaRuntime({ tools }), onEvent });
}
