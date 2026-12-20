# Night Shift: Dependency Night Watch

A small crew of AI agents that keeps a Node.js project's dependencies up to date overnight, built for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (WeMakeDevs × Sonar × Future AGI).

- Built with **Tirion** (Sonar's coding agent) and checked with **SonarQube**.
- Runs on **Omega** (Future AGI's agent framework, `@future-agi/omega-core` 1.4.2): progress is saved to disk after every step, so a killed run continues from its last step.
- In the morning, the crew leaves a short report of what it upgraded (PR links), what failed and what needs a human.

Default target: [zohuyhieuzo03/nightshift-sandbox-app](https://github.com/zohuyhieuzo03/nightshift-sandbox-app), a deliberately outdated Express app. Change it with `TARGET_REPO`.

## Architecture

```
Scout  ->  Fixer (one step per package, + Tirion)  ->  heartbeats  ->  Reporter
```

One night is one Omega workflow run (`src/workflow.mjs`), a chain of tool steps. After every superstep the runner's `onEvent` handler writes the checkpoint to `.omega/checkpoints/<runId>.json` (temp file, then rename).

| Agent | File | Job |
| --- | --- | --- |
| Scout | `src/scout.mjs` | Clone or update the target into `work/target`, `npm ci`, `npm outdated --json`. Queue upgrades patch, then minor, then major. Skips packages already handled tonight and packages with an open `nightshift/<pkg>-<version>` PR. |
| Fixer | `src/fixer.mjs`, `src/tirion.mjs` | Per package: branch `nightshift/<pkg>-<version>` from main, `npm install <pkg>@<version>`, `npm test`. If red, run Tirion (`tirion --prompt "<task>" --access workspace`, as an Omega `CommandSubagentRunner` subagent in `work/target`) and re-test, at most 2 attempts. Green: commit, push the branch, `gh pr create`. Still red: discard the branch and record "needs a human" with the failing output. Never pushes to main. |
| Heartbeat | `src/scout.mjs` | Every N minutes (default 20) a light Scout pass: anything new? Did a PR's checks fail? |
| Reporter | `src/reporter.mjs` | Writes `runs/<YYYY-MM-DD>/morning-report.md`; sends it to Telegram if configured. |

The agents also read SonarQube Cloud results: Scout logs the target's main quality gate and open issues, heartbeats check each nightshift PR's quality gate, and the morning report has a SonarQube section.

Other modules: `night.mjs` (the loop and restart logic), `log.mjs` (JSONL log), `state.mjs` (atomic writes, checkpoints, the night record), `exec.mjs` (child processes), `config.mjs`.

Child processes (git, npm, gh, tirion) get only `PATH`, `HOME`, `USER`, `TMPDIR`, `TIRION_BUILD_PROVIDER_PROFILE`, `TIRION_BUILD_BASE_MODEL` and `GH_TOKEN`. Tirion also runs in an Omega `LocalSandbox` with `inheritEnv: false`.

Every step appends a line `{time, agent, step, status, detail}` to `runs/<date>/log.jsonl`.

## Run it

Needs Node 22+, `git`, `gh` (logged in, or `GH_TOKEN` set) and `tirion` on `PATH`.

```bash
npm install
cp .env.example .env     # fill in GH_TOKEN etc.
npm run night -- --hours 6
```

Settings (flag, then environment, then default): `--hours` / `NIGHT_HOURS` (6), `--heartbeat-minutes` / `HEARTBEAT_MINUTES` (20), `TARGET_REPO`, `SONAR_TARGET_PROJECT` (SonarQube Cloud project key of the target, default `zohuyhieuzo03_nightshift-sandbox-app`), `TELEGRAM_CHAT_ID`, `TELEGRAM_BOT_TOKEN_FILE` (the token is read from that file and never logged).

Tests (no network; git, npm, gh and tirion are mocked): `npm test`.

## The pull-the-plug test

1. `npm run night -- --hours 1 --heartbeat-minutes 10`
2. While it works, kill it hard: `kill -9 <pid>`.
3. Run `npm run night` again. It reads `.omega/night.json`, the last checkpoint and the log, then continues. Steps that already finished are not run again.

If the kill lands after a package's PR was opened but before its checkpoint was saved, the Fixer finds the outcome in `log.jsonl` (or an open PR on the branch) and does not open a second PR. The report notes how many times the process was restarted. Omega warns that tool steps are not journaled (`OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`); the log lookup is what covers that gap.

## Tools used

- **Tirion** was the main tool used to build the project.
- **Claude Code** (Anthropic) was used once to find out why sandboxed Tirion calls failed (`USER` was missing from `ALLOWED_ENV`; Tirion made the fix itself), and to record the demo video.
- **SonarQube Cloud** checks every push.

## Results

The unattended run of 2026-12-19:

- It ran for 6h00m.
- It opened 6 upgrade PRs, and every PR passed the SonarQube quality gate.
- It left 1 package (`mime`) for a human, because Tirion could not start.
- After the fix, Tirion upgraded `mime` in PR #13 of the sandbox app.

Files: [log.jsonl](runs/2026-12-19/log.jsonl), [morning-report.md](runs/2026-12-19/morning-report.md).

## Limits

- At most 10 packages per night (`MAX_FIXERS`); the rest wait for the next night and are listed in the report.
- A heartbeat that is more than one interval late after a restart is skipped and noted in the report.

## License

This project is MIT licensed. See [LICENSE](LICENSE).
