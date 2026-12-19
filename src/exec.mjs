import { execFile } from "node:child_process";

/** The only variables a child process (git, npm, gh, tirion) receives from the parent environment. Tirion needs USER to find the Claude account. */
export const ALLOWED_ENV = ["PATH", "HOME", "USER", "TMPDIR", "TIRION_BUILD_PROVIDER_PROFILE", "TIRION_BUILD_BASE_MODEL", "GH_TOKEN"];

const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30 * 60_000;

export function pickEnv(source = process.env) {
  const picked = {};
  for (const name of ALLOWED_ENV) {
    if (source[name] !== undefined) picked[name] = source[name];
  }
  return picked;
}

/** Runs a program without a shell and resolves with its exit code and output; it never rejects. */
export function run(command, args, { cwd, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const options = { cwd, env: pickEnv(), timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES };
  return new Promise((resolve) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout, stderr });
      const code = typeof error.code === "number" ? error.code : -1;
      resolve({ code, stdout, stderr: stderr || error.message });
    });
  });
}

/** The last `max` characters of a command's combined output. */
export function tail(text, max = 3000) {
  const trimmed = String(text ?? "").trim();
  return trimmed.length > max ? `...${trimmed.slice(-max)}` : trimmed;
}

export function outputOf(result) {
  return tail(`${result.stdout}\n${result.stderr}`);
}

/** Returns the result when the command succeeded, else throws an error that names the step. */
export function ensureOk(result, what) {
  if (result.code !== 0) throw new Error(`${what} failed (exit ${result.code}): ${outputOf(result)}`);
  return result;
}
