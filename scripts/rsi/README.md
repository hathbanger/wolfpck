# Repair outcomes

Use Node 24 to read the directory that holds the Pack folders. Each source database opens read-only in a separate snapshot. The evaluator makes no model calls, issues no tasks and never contacts GitHub.

```sh
node scripts/rsi/run.ts --packs "/path/to/packs"
open "$HOME/.wolfpack/harness-eval/rsi/index.html"
```

Pass `--out /path/to/private-directory` for a separate report. Keep reports private. They contain Pack names, PR numbers, short revisions and counts. Prompts, repository paths, thread text and test paths stay out of the report. The journal identifies each Pack, watch, revision and path combination by a digest.

## Read the overview

Choose **24 hours** or **7 days** to compare your jobs, feedback, repeat issues and GitHub repairs with the same length of time immediately before it. The week opens by default.

- **Finished without asking you** counts jobs marked complete without a posted input card in that period. Jobs with a request for input stay in their own group, even after they finish. The remaining jobs may still be running, stopped or unsuccessful. A finished job can still have a wrong answer.
- **Your feedback** shows ratings for the selected period. Its suggested action uses the current review queue across all Packs, even if a session began earlier. When a fix has been tried on real work, look for the number of later checks it passed. Expand the card to see all six ratings.
- **What keeps happening?** ranks repeat issues by the number of jobs or tasks that saw them at least twice. Expand the card to include one-off incidents and check coverage.

Under **More detail**, expand the rows for GitHub repair attempts, Workshop verification and the dependency warning experiment. Workshop and experiment figures have their own time ranges. The prediction percentage measures how often a blocked test was blocked again. It cannot measure overall job quality.

## Reply feedback

On an admin device, hover over a desktop chat reply or tab to **Feedback**. Select a rating, change it or remove it. Each reply has one current Pack rating. Rate routine successes as well as misses. Emoji and silence carry no rating. The report compares explicit ratings by the time they were last set. The mix is self-selected and cannot estimate overall success.

The server stores references to the reply, task or conversation turn, available memory versions and skill versions with model and tool evidence when recorded. Work usage covers calls by the task owner on that task through the reply, including earlier steps. A mid-run reply can precede its own usage record. Only single-call quick replies have usage totals. Unknown costs stay unscored. Current task, turn and verified goal states are read separately. Reports contain aggregate feedback counts only.

Two distinct jobs or quick turns with the same miss for one agent in one Pack surface a review in **Agent details → Library → Therapy**. The report counts repeats within the selected period. Therapy looks back to the last applied fix of that kind. A cluster suggests an investigation and may include unrelated requests. Review the example, remove private details, choose a phrase to match future requests and save a check only when it represents the problem. Saving creates a reusable Pack regression case. Changing a rating later does not erase an explicitly saved case.

Ask the agent for a fix in the session. The current instructions must miss the reviewed check twice and the proposal must pass twice, along with the other active cases. Unusable plans give no credit. Only an owner can apply the change. Simulations run no tools. **Too expensive** stays under review until actual metered runs can establish savings. The dashboard counts later matching completed work separately, grouped by the period when the session opened.

## Recurring session issues

Compare the last day or week with the preceding period. The first two rows count tasks with non-watch Codex checkpoints or contradictory budget instructions. The other rows count root jobs with denied full log reads, unknown Pack tables or missing workflow files. Repeats count tasks or jobs with at least two occurrences of the same signal within each period. A checkpoint records the work even when chat groups the notices. Workflow counts require a retained, readable input. The Packs column shows how many databases have the required tables.

Start with the largest repeat count, replay an example and check the same row after the fix has run for a full window. Compare workloads before attributing a change to the fix. Counts can include several builds. These rows do not change permissions, score correctness or enable reminders.

## Refresh on a Mac

```sh
node scripts/rsi/install.ts --packs "/path/to/packs"
launchctl print "gui/$(id -u)/com.wolfpack.repair-eval"
```

The installer copies the current evaluator to `~/.wolfpack/harness-eval/rsi/worker` and starts a user LaunchAgent. Rerun the installer to update that copy. The first run starts on load. Later runs start every 15 minutes while signed in. Check `runs.log`, `errors.log` and the last exit code. The page reloads every five minutes and marks the last successful snapshot stale after 35 minutes. Use `node scripts/rsi/install.ts --remove` to unload the job and keep the reports.

## Read the evidence

- The seven-day and 24-hour views compare adjacent intervals. Current task states and retained receipts can change. One immutable report per 15-minute bucket is saved to a local history database for the source directory. Use the daily harness scorecards to trace builds. Overlapping snapshots cannot establish the effect of a change.
- New rounds count a push only when GitHub confirmed a published revision. A formatting or merge check that changed nothing earns no push credit. Older rounds use successful update receipts as an estimate that can include those cases. A successful thread resolution also counts as an action. Missing receipts and useful diagnoses can both appear in the investigation list. A report, completion or changed PR head alone earns no credit. Recorded uncached input includes stopped calls. The ratio divides the measured total across all rounds by rounds with a recorded action. Check coverage before comparing costs.
- The owner metric uses top-level owner messages with tool activity and counts unscreened input cards. Historical jobs lack a trustworthy flag for eligibility. The 98% all-job comparison shows the size of the gap. It cannot certify correct outcomes or justify skipping a decision.
- Workshop verification requires the receiving Pack to check every originally blocked suite on the current revision in another task after handoff. Keep the original incident and both receipts. Closed incidents, missing Packs and absent test selectors remain unverified.

## Learn and test

For each Pack, the learner compares a warning after one missing dependency with a stricter warning after two consecutive misses. Evidence expires after 48 hours for the same watch, revision and path. The provisional rule requires 85% repeats among up to 60 recent rechecks within 14 days, at least 12 observations, 8 tasks and 3 watches. It withdraws when neither threshold qualifies. The trial excludes hinted labels from calibration.

Historical replay uses only checks available before assignment, approximated by the first recorded model start on older builds. The forward journal separately records predictions against open watches. A later settled task must start after the prediction and check the same suite before expiry. Untested paths never count as hits. Older builds retained edited failures but omitted edited passes. This can inflate historical rates. On upgrade, the experiment starts cold. Only new rounds with an assignment record count toward the threshold. New builds retain setup clearance separately for edited checks, so these checks cannot certify the unmodified tree. An in-flight check made before expiry waits for settlement. A forecast that crosses into the reminder arm is excluded from scoring. Check both precision and the share of all recorded blockers caught.

The server-side trial is separate from the local evaluator. An eligible automated repair or behavior review gets a stable half split by repository and PR. The treatment adds a short prerequisite reminder. Owner requests, Workshop verification and escalation strategies never receive advice or initiate enrollment. Existing permissions, checks and review rules apply in both arms. Every later repair round on an enrolled PR stays in its arm for accounting, including escalations and retests, even if warnings turn off or the revision changes. Every new round retains an observation signature. The server records the commit it actually pushed. Two complete green observations at least 24 hours apart on that commit, with zero open threads and no newer repair, count as sustained evidence. A quickly merged PR may lack that evidence.

Incomplete usage holds new assignments to the experiment. After ten distinct PRs per arm per Pack, the server stops this trial version if either action rate or sustained verification falls by more than ten percentage points, or measured uncached input per PR with an action rises by more than 25%. These are provisional harm limits. There is no automatic promotion. Review paired evals, independent PR counts, cost coverage, later regressions and Workshop verification before expanding a trial.

## Side quests and managed checks

Open **More detail → Side quests**. The first table groups work quests by when they started. Each one counts once, with its current outcome. A quest brought back early may be short of its goal. Only a verified return counts as met. Ideas stay out of these counts.

The second table groups managed checks by request time. A pass requires exit zero and a passing project receipt with matching file fingerprints before and after the command. **Cited in a verified return** counts the passing checks whose invocation IDs appear in the evidence of a verified quest report. A reply during a check measures whether the main chat responded before the command finished. It says nothing about whether the reply solved the problem. Inspect failed and unverified checks in the quest record before adding a regression case.

### Enable a pilot

Pick one member of a Pack where side quests are already on. An admin can use the member ID from `wolfpackctl agent list --pack PACK` and the existing side session command.

```sh
wolfpackctl run sideSessions --pack PACK --json-args '{"on":true,"checkMember":"MEMBER_UUID"}'
```

To stop the pilot while leaving side quests enabled, send the same command with `"checkMember":null`. Turning off side quests clears the selection. This setting grants no tools.

The selected wolf can split an independent goal into a work quest with `work.side`. For a long check it can end a quest step with `{"action":"check","check":"typecheck"}` for Wolfpack’s independent TypeScript compiler with `--noEmit --noCheck false --extendedDiagnostics` or `{"action":"check","check":{"tests":["tests/example.test.ts"]}}` for up to eight named Node test files. The pilot allows one check per step and three per quest. Typechecking needs the native TypeScript 7 package in the Wolfpack host installation, outside the project. Its version may differ from the project’s own compiler. Without that independent installation, the check reports a setup problem. Routines, idea sessions, read-only tasks and wolves with a separate assigned worktree are excluded.

After the model yields, the host uses the quest's existing tool budget, command timeout and local workspace sandbox. The command occupies the quest's worker slot. The main conversation remains available. Steering before launch skips the command. Steering during a run arrives with its receipt in the next step. Stop cancels a running check. An interrupted launch with no receipt remains unknown. Inspect the work before any retry. The quest cannot start another managed check after an unknown outcome.
