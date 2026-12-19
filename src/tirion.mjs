import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import { pickEnv, tail } from "./exec.mjs";

const TIRION_TIMEOUT_MS = 20 * 60_000;

/**
 * Builds the function the Fixer calls to hand a failing upgrade to Tirion. Tirion runs as an Omega
 * CLI subagent in the target checkout, inside a sandbox that passes only the allowed variables.
 */
export function createTirion({ dir, env = pickEnv(), runner = new CommandSubagentRunner() }) {
  const sandbox = new LocalSandbox({ mode: "local", root: dir, inheritEnv: false });
  return async (task) => {
    const profile = createShellSubagentProfile({
      id: "tirion",
      name: "Tirion",
      runtime: "code-agent",
      command: "tirion",
      args: ["--prompt", task, "--access", "workspace"],
      cwd: dir,
      env,
      timeoutMs: TIRION_TIMEOUT_MS
    });
    const result = await runner.run({ task, profile, sandbox });
    return {
      ok: result.status === "succeeded",
      status: result.status,
      exitCode: result.exitCode,
      stderr: tail(result.stderr, 1500),
      summary: tail(result.stdout || result.stderr, 1500)
    };
  };
}
