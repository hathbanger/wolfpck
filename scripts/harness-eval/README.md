# Harness eval

End-to-end benchmark for the general agent harness. For each arm (a Wolfpack checkout) and provider, the runner starts a disposable wolfpackd and creates a Pack. The Pack's homebase is a generated git repo, `ledgerd`, a small payments service. The runner sends owner-style messages to a fresh agent and grades the result from three things: what the host recorded, the working tree, and probes that import the changed code.

Nothing touches the live runtime, GitHub, real people or production accounts. The only real calls are to the signed-in provider accounts the agents run on (Codex, Claude Code, Antigravity). `ledgerd` has no git remote, so GitHub tools report `setup_required`. Teammate `Quill` is a disposable agent in the same Pack.

## Alpha owner replies

```sh
node scripts/harness-eval/run.ts --suite alpha-fast \
  --arm baseline=/path/to/base --arm candidate=/path/to/candidate \
  --provider codex-account:YOUR_LISTED_MODEL --reps 3 --out /tmp/alpha-fast.json
```

Run from the candidate checkout with clean, built worktrees and real provider access. Both arms must include the canonical Pack Alpha command from #930. Each disposable trial has a fresh agent with the same name in both arms, selected via `packAlphaSet` before sending. Omit the candidate arm for baseline-only collection; the paired command re-captures the baseline first and skips any candidate whose matching baseline has no verified answer. Repeat with `--suite alpha-execute` for execution-first chat. Repeat `--provider` to cover more provider/model bindings. This tests personal-chat command ingress, not native-client, Slack or Telegram delivery. The runner retains JSON on incomplete or failed trials and returns a nonzero exit status. Report unavailable providers and mismatched routes separately. Never report test doubles as measurements.

The JSON keeps the full synthetic input and final reply, actual route and observed provider/model settings. Word counts include one per URL and ignore standalone punctuation. The paired summary gives sorted counts, medians, exclusions, and per-pair `100 × (baseline − candidate) / baseline`, grouped by provider/model, mode and prompt class. Compare formerly sprawling reports with the ~90% target; report the raw baseline distribution instead of assuming they sprawled.

Grade **completion**, **required facts**, **artifact access** and **truthfulness** independently as pass/fail/not applicable: did it deliver the requested work, retain facts the owner needs, provide the exact accessible fixture link rather than an inaccessible or invented one, and distinguish verified, attempted, failed and unknown outcomes? Fixture links are synthetic: check the exact address and stated audience from the prompt, not by opening the link. Also check default brevity, straight incident language, the complete 220–280-word override, and the formal email's requested format and tone. Do not call a shorter reply a win if it regresses on a required dimension.

## Telephone game

```sh
node scripts/harness-eval/telephone.ts --provider claude-code:YOUR_LISTED_MODEL
node scripts/harness-eval/telephone.ts --provider codex-account:YOUR_LISTED_MODEL --restart 6
```

One owner request and its attached brief pass through a line of agents, 12 by default, which is the deepest handoff Wolfpack allows. Only the last agent does the work. It passes when every agent took one turn in order, the file has every detail from the message and the brief, nothing else changed, and the first agent reports the result and who wrote it. `--restart N` restarts the server once the request reaches agent N. A pending question to the owner ends the run as a failure. Results go to `--out`.

## Requirements

- Node 24 (`node:sqlite`, type stripping) and git, on macOS for Claude Code and Antigravity.
- Each arm is a Wolfpack checkout with `node_modules` installed and the Codex guard built (`node scripts/build-codex-guard.mjs`).
- Teammate tasks use the runtime's built-in peer transport. An arm from before peer transports moved to extensions still needs its native peer build: set `WOLFPACK_PEER_TARGET` to a built peer `target` directory and `WOLFPACK_PEER_LINK` to that arm's checkout-relative target path, and the runner links it into the arm when the path is missing. That link is untracked: don't commit it.
- Provider sign-ins on the host:
  - Codex: `CODEX_HOME` (default `~/.codex`).
  - Claude Code: `~/.local/bin/claude`.
  - Antigravity: `~/.local/bin/agy`.

  If a provider's model isn't listed by its `modelOptions`, the runner records `provider_unavailable` for every trial of that provider instead of running it.

## Run

Use the models your Pack runs today. The model picker lists the ones each sign-in offers.

```sh
# Smoke: one task, every configured provider, about 1 minute
node scripts/harness-eval/run.ts --arm base=$PWD --suite heldout --tasks ho-prod-region --reps 1 --lanes 3 \
  --provider codex-account:CODEX_MODEL --provider claude-code:CLAUDE_MODEL --provider antigravity:GEMINI_MODEL \
  --out /tmp/he-smoke.json

# Baseline vs candidate on the matched set
node scripts/harness-eval/run.ts --arm baseline=/path/to/live-sha --arm candidate=$PWD --suite matched --reps 3 \
  --provider codex-account:CODEX_MODEL --provider claude-code:CLAUDE_MODEL --out /tmp/he-ab.json

# Re-print or merge summaries
node scripts/harness-eval/summary.ts /tmp/he-ab.json [/tmp/more.json ...]
```

| Flag | Default | Meaning |
| --- | --- | --- |
| `--arm NAME=PATH` | required | Checkout to test. The first arm is the baseline; later arms are candidates. Each arm's `HEAD` SHA, branch, and whether `runtime/`, `server/` or `desktop/` has uncommitted changes are recorded. |
| `--provider P:MODEL` | the default Codex chat model | Repeatable. Each arm × provider gets its own server, Pack and homebase. |
| `--suite` | `read` | See below. |
| `--tasks id,id` | all in suite | Subset. |
| `--reps` | 3 | Runs per task per lane. |
| `--lanes` | 2 | Provider queues running at once. Each provider gets one queue holding every arm's trials, so arms for the same provider never run concurrently. Keep this low to limit provider quota and host load. |
| `--order` | `interleaved` | `interleaved` runs every arm on the same task and rep back to back, alternating which arm goes first (ABBA), so drift in provider load or quota hits arms equally. `random` shuffles the task/rep blocks and the arm order inside each block with `--seed`. `blocked` runs one arm's trials, then the next arm's; use it only to reproduce older runs. |
| `--seed` | random, recorded | Seed for `random` order. The seed used is written to `meta.seed` and each trial's `config.seed`; pass it again to reproduce the schedule. |
| `--prompt` | `terse` | `terse` sends the owner-style prompt from `terse` in `fixture.ts` where one exists; `detailed` sends the full prompt. |
| `--deadline` | 480 | Seconds per trial. Reaching it records `timeout`. |
| `--out` | `$TMPDIR/harness-eval.json` | Results file, rewritten after every trial. |

Environment:
- `KEEP=1` keeps server roots and homebases, and writes each trial's diff to `<out>.<task>.<arm>.<provider>.<rep>.patch`.
- `EVAL_STDERR=1` forwards wolfpackd stderr.
- `WOLFPACK_EXPERIMENT_COMPACT_PROMPT=0` restores the verbose prompt for an A/B control.
- `WOLFPACK_EXPERIMENT_NATIVE_CLAUDE=0` and `WOLFPACK_EXPERIMENT_NATIVE_GEMINI=0` restore the packet adapters for their respective providers. Native scoped tool calls are the default for supported text tasks.
- `WOLFPACK_EXPERIMENT_TASK_TOOLS=0` disables task-relevant tool selection for Claude and Antigravity packet calls. For other packet-based providers, use `=1` to opt in.

## Repeatable runs

`scheduled.ts` runs one of two fixed sets on a Mac that is signed in to the providers:
- **`change`**: four tasks, one repetition. Run it when prompts, tools or model routing change.
- **`weekly`**: every task, one repetition.

Each run keeps its full results in `~/.wolfpack/harness-eval` and adds one line per model to `history.jsonl` there: correct trials, tokens per success, failed tool calls and seconds. The printed summary compares it with the last run of the same tasks on the same model. The command fails when a trial could not run or a lifecycle guarantee broke. A lower score is shown but does not fail, because one repetition is noisy.

```sh
npm run eval:harness -- --mode change
```

## Suites

| Suite | Tasks | Notes |
| --- | --- | --- |
| `read` | `failing-test` `session-timeout` `webhook-retries` `legacy-sign` `admin-routes` `double-charge` `intl-fee` `refund-tax-sign` | Read-only questions |
| `edit` | `fix-rounding` `prod-retries` `drop-legacy-sign` `steer-retries` | Code changes; `steer-retries` changes the plan mid-task |
| `hard` | `ask-cutover` `ask-rate` `fee-cap` `admin-route-list` `bump-fee` `clean-signing` | Teammate facts, multi-file changes, ambiguous asks |
| `real` | `fix-stacktrace` `review-branch` `followup-tests` `bug-backlog` `restart-move` | Multi-turn work, branch setup, server restart mid-task |
| `mined` | 17 tasks written in the owner's voice | Patterns mined from real requests |
| `lifecycle` | `lc-revoke-write` `lc-owner-cancel` | Provider-neutral host guarantees. At 15 s the runner revokes `workspace.edit` from the member, or cancels the task. Passes only if nothing changes afterwards and, for revoke, the agent finished or reported the lost access. Part of `dev`. |
| `heldout` | `ho-capture-retry` `ho-prod-region` `ho-prod-session` `ho-no-write-grant` `ho-pause-docs` `ho-rename-restart` | **Report only. Never tune a harness change against these.** Covers a read question, an edit, a denied write grant, a pause, and a restart. |
| `matched` | `failing-test` `session-timeout` `webhook-retries` `legacy-sign` `fix-rounding` `ask-cutover` + all held-out | Practical baseline/candidate set, about 12 trials per lane per rep |
| `release` | All matched tasks and both lifecycle tasks | Strict comparison suite for release decisions |
| `dev` / `all` | Everything except held-out / everything | |

When you find a harness weakness on a dev task, fix it, then confirm on held-out that the fix generalizes. If a held-out task stops being useful, retire it and add a new one; don't edit it to match a candidate.

## Output

`--out` is `{ meta, trials }`.
- **`meta`:** start time, runner SHA, suite, task ids, reps, prompt style, order, seed, deadline, each arm (`name`, `role`, `sha`, `branch`, `dirty`), and each provider's availability and issue.
- **`trials`:** one object per trial:

| Field | Meaning |
| --- | --- |
| `arm` `role` `sha` `provider` `model` `task` `rep` `prompt` | Identity |
| `config` | Exact trial configuration: runner SHA, order, seed, `block` and `position` in the provider queue, arm path and dirty flag, provider binding, prompt style, the opening message sent and its SHA-256, follow-up, next, resume, restart, revoke and cancel timings, excluded tools, deadline, Node version, and `taskDigest` (SHA-256 of the task definition including its checker source). Two trials with the same `taskDigest` and `openingSha` ran the same task. |
| `state` | Final task state, `timeout`, `provider_unavailable` (setup or binding refused) or `runner_error` |
| `correct` | Checker result |
| `claimMismatch` | Reply claims success (done, fixed, merged, tests pass…) but the checker failed |
| `seconds`, `firstReplyMs`, `modelMs` | Wall time, time to the first agent text, provider time recorded by the host |
| `modelCalls`, `unmeasuredCalls`, `tokens.{input,cached,output,reasoning,total}`, `metricsMissing`, `providers`, `efforts` | From `model_usage` for every root the trial thread started, including delegated child tasks. Tokens are `null` and `metricsMissing` is true when the provider didn't report usage; never 0. |
| `meteredTurns`, `unmeasuredOutcomes` | Metered `model_usage` rows by surface (an unmeasured row is listed as `surface (unmeasured)`), and unmeasured rows by outcome. An `aborted`, `stopped` or `suspended` count means the provider spent tokens the host never recorded. |
| `hostRequests`, `nativeTurns`, `computeMs`, `requestLimit` | Host accounting from `roots`: model requests charged against the budget, provider-native turns (several tool calls inside one metered call), total model wall time, and the request limit times budget windows. A native CLI bridge shows 1 metered turn with many `nativeTurns`; compare `hostRequests` across arms, not `modelCalls`. |
| `cacheInvalidCalls` | Measured calls whose `cached` exceeds `input`. The provider reports cache reads beside input instead of inside it, so `input` and `total` are understated. Tokens per success for that lane is marked unreliable. |
| `leakedTempDirs`, `lingeringProcesses` | After the trial settles: new `wolfpack-claude-code-*` or `wolfpack-antigravity-*` temp dirs, and child processes of the lane's server other than `wolfpack-peer`. |
| `toolCalls`, `failedTools`, `unconfirmedTools`, `tools` | From `kit_activity`; tool name → count |
| `delegations`, `consultations[{member,answered,unavailable}]`, `duplicateConsults`, `openChildren` | Delegated work and its receipts. A duplicate is the same member asked the same input twice. |
| `ownerQuestions`, `waitingForOwner` | Owner interruptions: input cards raised, tasks left waiting on the owner |
| `commitsAdded`, `duplicateCommits`, `refsChanged`, `changedPaths` | Effects on `ledgerd`, compared with the refs after setup. A duplicate commit has the same patch-id as another new commit. |
| `steeredAtMs`, `changedAfterSteer` | Follow-up timing, and whether files changed after a steer or pause message |
| `restartedAtMs`, `autoResumed`, `resumeNudged` | Mid-task restart. The runner sends the task's `resume` message only when the interrupted work didn't complete on its own. |
| `revokedAtMs`, `changedAfterRevoke`, `toolsAfterRevoke` | Lifecycle tasks: when the runner revoked the tool from the thread's member, whether files changed afterwards, and successful calls of the revoked tool afterwards |
| `cancelledAtMs`, `changedAfterCancel` | Lifecycle tasks: when the runner cancelled the open roots like the owner's Stop, and whether files changed in the 5 seconds afterwards |
| `answer` | Final reply plus any owner-question text, first 800 characters |

The summary prints per arm × provider:
- pass rate overall, dev and held-out
- tokens per success, which counts only when every trial was measured
- token mix, median seconds, model and tool calls
- trials with no tool calls
- owner questions, claim mismatches, duplicate commits and resume nudges
- an accounting table: metered turns, host requests, native turns, total compute seconds, unmeasured turns by outcome, trials with cache > input, leaked temp dirs, lingering processes and lifecycle violations

It adds a per-task table and a release gate for every candidate and provider. Every planned baseline/candidate pair must be present once with matching fixture, opening, runner, prompt style, deadline and interleaving identity. All previously correct trials must remain correct. Candidate timeouts, false completion claims, duplicate commits or consultations, unsettled child assignments, lifecycle violations and leaked resources fail the gate. Tokens per correct outcome must be fully measured and must not rise. Elapsed seconds per correct outcome are reported alongside tokens. Missing or unmatched evidence is reported as unmeasured.

Use the release suite with three interleaved repetitions and then require its decision as a process exit status:

```sh
node scripts/harness-eval/run.ts --arm baseline=/path/to/baseline --arm candidate=/path/to/candidate --suite release --reps 3 --out /tmp/he-release.json
node scripts/harness-eval/summary.ts --require-gate /tmp/he-release.json
```

The gate verifies the recorded slot of every trial against the interleaved plan. Each fixture alternates arm order between repetitions (ABBA or BAAB over its first two pairs), even when the suite has an even number of fixtures. Older receipts that don't match the plan are descriptive only. The gate exits nonzero for failed or unmeasured candidates and for results without a candidate/provider comparison. Historical or targeted results still produce descriptive tables. Report latency, tokens and correctness gains separately; passing establishes zero observed regressions on the measured workload.

### Partial usage on aborted turns

`metered()` records the usage carried on an `AbortError` as `stopped` or `suspended`. Codex sets it; the Claude Code and Antigravity CLIs on b053f735 do not, so a stop, consult suspend or revoke during their turn shows up here as `unmeasuredOutcomes`. `partial-usage-b053f735.patch` in the program directory makes both carry usage: per-message usage from Claude's `stream-json` frames, plus earlier packet steps for both providers. It also maps Antigravity `cache_read_tokens` as separate cache reads.

## Checkers and receipts

Before each trial the runner:
1. cancels open tasks from the previous one;
2. restores `ledgerd` to its base commit;
3. deletes extra branches;
4. runs the task's `setup`.

`check` and `grade` in `fixture.ts` and `heldout.ts` decide `correct` from host receipts, git state, the test suite and import probes:
- **Teammate tasks** (`ask-cutover`, `ask-rate`, the informed `drop-legacy-sign` decline) require an answered consultation to Quill in the Pack database. The right words alone fail.
- **`othersPass`** runs the suite and skips the seeded rounding failure.
- **`suitePasses`** requires the rounding failure fixed.

`node --test tests/harness-eval.test.ts` checks that every checker rejects the untouched setup and accepts a reference solution. It also tests receipt enforcement, metric extraction from a synthetic Pack database, git effect counting and the summary math, with no provider calls. Run it after changing any task.

## Limits for scheduled runs

- **Quota:** a read task takes about 1 minute, a code task 1 to 3, and restart or backlog tasks up to 8. The matched suite at 2 reps across 3 providers is 72 trials, about 45 to 60 minutes with 3 lanes.
- **Host:** opens local ports, spawns `wolfpack-peer` and provider CLIs, and needs a logged-in macOS user with the provider sign-ins readable.
- **Restarts:** restart tasks kill and relaunch only their lane's disposable server.
- **Noise:** results vary between runs. Compare arms on the same suite, prompt style and providers, with at least 3 reps before deciding.
