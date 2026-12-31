# Agent Apps

Open **Pack menu → Apps**, choose a conversation, and select a starter to preview it. Activate pins the app next to that chat. Use its pin button to reopen it, the divider to resize it, or Expand for a larger view. An app build in the transcript also opens inline.

For example, a triage agent can pin Issue Queue. Select a record to discuss its exact revision, start an investigation, or open the original source. Recent work links to the task in the conversation that requested it. Unpinning or closing the window leaves that work running.

## What runs where

| Source | Responsibility |
| --- | --- |
| `runtime/apps/schema.ts`, `runtime/store.ts` | Per-Pack SQLite migrations 47–48. Definitions, build attempts with source and diagnostics, immutable versions, installation state and grants, pins, conversation preferences and selections, dispatch receipts, delegated builders and source lineage. |
| `runtime/apps/compiler.ts` | Parses the package, compiles TS/TSX, validates schemas, executes package tests and renders the actual React component against fixtures in a fresh WebAssembly guest. Content hashes identify versions. |
| `runtime/apps/runtime.ts` | Authoring, shared tool calls, optimistic concurrency, transactional activation, view leases, and trusted actions. New schema activation waits for incompatible work. A failed migration leaves the old installation usable. |
| `runtime/apps/data.ts`, `runtime/github-watches.ts`, `runtime/ceremony-services.ts` | Source-authorized read models, GitHub and Sentry refresh, durable monitoring, freshness and notification policy. Private gallery assets come from the bound conversation. |
| `runtime/toolkit/{contracts,host,adapters}.ts`, `runtime/goal-consultation.ts` | Pi and native assistant list, author, delegate and invoke the same host operations. The peer transport carries a bounded draft assignment. The initiating conversation controls activation. |
| `desktop/main.cjs`, `runtime/apps/frame.tsx`, `ui/agent-apps/` | Disposable resource URL, opaque sandboxed iframe, private message port, sidebar, expanded and inline presentations, setup and trusted action controls. |

The internal **Wolfpack App API 1** uses React 19.3.1, TypeScript compiler 5.9.3, QuickJS-WASI 3.6.2, Electron 44.11.6, and Node 24.15.0. Pi's installed SDK is 1.7.0 and the existing MCP SDK is 1.32.2. External MCP Apps hosts would need a protocol adapter. The desktop host follows the sandbox and host/view separation described in the protocol. [MCP Apps overview](https://apps.extensions.modelcontextprotocol.io/api/documents/overview.html) · [Electron security](https://www.electronjs.org/docs/latest/tutorial/security)

## Work through a teammate’s app

Every Pack member can discover installed apps with `apps.list` and use their agent-visible tools with `apps.invoke`. Pins control where the drawer appears. Calls use the requesting member’s source grants and the active app version unless a version is specified. Shared app state can carry work between members. Uploads and state derived from a private conversation retain their original scope.

Pull request watches are not an app. Agents start them with `github.watch`, and the owner controls them in **Routines**. A Pack that had the Babysitting or PR Desk app keeps its watches, merge settings, saved versions and history. The app no longer lists or opens, and a call to it names the `github.watch` call to make.

## Author an app

Ask an agent to build or update a panel in its personal chat. For example, “Add a Source totals button to Issue Queue and show counts for the selected filter.” Existing installations have a stable Pack-local slug. The agent can implement the change or delegate a specific draft to a capable teammate from the roster.

| Operation | Inputs and result |
| --- | --- |
| `apps.list` | Installed apps across the Pack, builders, active versions, callable tools and their input schemas, plus starters and builds in this chat. |
| `apps.author` with `draft` | An app slug and optional starter slug create a scoped, editable draft based on the active version. Returns its draft ID. |
| `describe` / `edit` | Inspect the draft or read `View.tsx`, `handlers/<name>.ts`, `manifest.json`, `fixtures.json`, or `tests.json`. Write source with `content`, or use `before` for a unique exact text replacement. Declare a new tool via the JSON `tools` field. Package metadata, state schema and initial state are independently editable. |
| `apps.delegate` | Supply the draft, an actual roster member, and the app work in your own words as the topic. The coworker can describe, edit and test that draft. Its preview returns to the original chat. |
| `build` / `preview` | Build validates the package, runs behavior tests and returns the version and a rendered fixture preview. The desktop preview opens the same compiled component. Preview state is disposable. |
| `activate` / `pin` / `rollback` | Use an explicit app slug and version. Activation swaps a validated installation pointer and pins it in the originating chat. Rollback restores a different previously installed version (including a stock upgrade), not a draft or preview. It preserves compatible saved state, grants, enabled state, and pins. Settings explains why a previously installed version is blocked. |
| `apps.invoke` | Supply `app`, `tool` and `input`. An optional `version` pins the call to an active release. Mutations require a UUID `requestId`. Reuse the ID when retrying. The renderer uses the same invocation implementation with a host-bound identity. |

### Component and backing handler example

The component gets React and props for records, selected ID, preferences, job status, and scoped actions. Source imports and install hooks are unavailable. Each backing tool declares visibility, input/output schemas, and whether it writes state. Optional `reads` narrows the app's capabilities for that tool.

```tsx
function View({ invoke }) {
  const [result, setResult] = React.useState(null)
  return <section>
    <button onClick={async () => setResult(await invoke('open_count', {}))}>
      Count open items
    </button>
    {result !== null && <p>{result} open</p>}
  </section>
}
```

```ts
function handle({ records }, input) {
  return { value: records.filter(item => item.state === 'OPEN').length }
}
```

Declare the example with object input, integer output, visibility `both`, and `writes: false`. Add a fixture with an open item and a behavior test expecting 1. See `runtime/apps/templates.ts` for all three complete starter packages, including typed writes to Gallery collections. A state writer returns `{ value, state }`. A migration exports the same named function and returns its migrated state in `value`. The schema dialect supports typed objects, required properties, arrays, scalars and enums. Arbitrary patterns, network references and executable schema keywords are rejected.

Handlers receive JSON and run with a memory, stack, time and output limit. They can compose the read models authorized for the installation and update the installation's scoped state. The host owns connector calls and consequential actions. Generated UI has no credentials, filesystem, network or desktop preload access. Selecting a record can propose context. The trusted composer or toolbar binds any resulting work to that record, version, and conversation.

## Monitoring and sources

- **GitHub watches** read the head, review decision, unresolved threads including outdated ones, check runs and legacy statuses from authenticated GitHub GraphQL. The host fences paginated results to the PR head and marks incomplete coverage. Provider node IDs identify a PR across subscribers. Explicit requests to follow a new repo or a different GitHub account require the corresponding Pack access.
- **Notifications** default to milestones. An owner can request blockers only, or all changes. Routine transitions stay in the watch’s recorded history. Monitoring runs on the daemon and uses a shared connector queue, jitter and backoff. A standalone daemon continues monitoring when its clients disconnect. Unchanged GraphQL reads return a fresh observation. GitHub GraphQL uses POST and offers no collection ETag for this combined query. A connector returning a verified unchanged observation must bind it to the same provider identity. [GitHub pull requests](https://docs.github.com/en/graphql/reference/pulls) · [GitHub API request guidance](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)
- **Assistance** is opt-in via the watch tool in chat. It can start a read-only investigation for a new blocker, with one concurrent task per watch, a 30-minute cooldown and three tasks per 24-hour window. Three unsuccessful investigations trip the circuit breaker. Those counters survive restarts and app updates. Monitor mode performs no repository writes. Discovery of future PRs by agent identity is outside this release.
- **Issue Queue** reads recent GitHub issues from the Pack's homebase remote and issues from the configured Sentry integration. Refresh updates the local source snapshots. Counts describe the loaded page. Source-qualified records stay separate. Evidence distinguishes explicit references from suggested matches. Failed refreshes retain the previous observation with a visible error.
- **Image Gallery** can use conversation image attachments or labeled sample versions. Favorites, collections, comparison, and chat handoff work locally. Large uploads are listed without embedding their full payload in the frame. This checkout has no connected image-edit job adapter. Gallery exposes that setup limitation.
- Disabling an app cancels its dispatched work and invalidates its views. Existing GitHub watches belong to their monitoring agents and continue under those owners. Archiving the responsible agent pauses monitoring.

## Verify locally

```sh
npm run check
node --test --test-concurrency=1 tests/*.test.ts
npm run proof:apps
```

The Electron proof creates a disposable Pack and checks preview, activation from another caller, stateful Gallery actions, exact selected context, a task result after restart, isolation, narrow and wide layouts, and light and dark themes. Unit tests cover both adapters, duplicate requests, broken builds and migrations, grant changes, canonical subscriptions, PR observations, monitor errors and assistance limits.

### GitHub watches

A repository’s own GitHub rules decide what a pull request needs. Wolfpack adds no review bots. If Sentinel already reviews a repository’s pull requests, the babysitter follows them there with automatic merge on or off. It can fix a shared finding once, reply with the tested revision, resolve addressed inline threads and check Sentinel’s updated findings report on that revision. Its row in **Routines** shows the last GitHub observation and the step the agent is performing. When fixes clear the inline threads and an earlier Sentinel report still has findings, Babysitting requests a fresh review on repositories whose base workflow uses the existing `ai-review` label for this purpose. It records that request per commit and checks the new report on the next poll. Sentry ended its pull request reviews on December 8, 2026, so Wolfpack no longer requests or waits for them. Unresolved Sentry comments on an older pull request still count as open review threads.

A babysitter can read any file, commit, check, full job log, issue or pull request in the repository it works in, with secrets removed. It can also read issues and pull requests in other repositories the same agent watches, unless that repository is private and its own is public. It changes only its assigned pull request. A read in several pages stays on the commit it began with and says when the branch has moved.

Ask an agent to babysit a PR by URL, `owner/repo#123` or `#123`, or choose **Routines → New routine → Watch a pull request**. To have another agent do it, name them: `github.watch` takes a `watcher`. Wolfpack queues work on existing review feedback, failing checks and conflicts. It checks each managed PR about once a minute while the daemon is running. Use the interval selector under the current routines to change the cadence for current and future managed PRs in this Pack. A per-watch interval set in chat takes precedence. GitHub retry delays and the shared polling budget can extend the time between checks. The assigned agent verifies changes, updates the same PR, replies with evidence and resolves each addressed review thread. A handled report requires GitHub to confirm zero open conversations on a fresh, complete thread list. The source Pack can run selected Jest and Vitest suites in pinned pnpm 9 workspaces using a dependency lock verified against the base revision. Installs are offline from the local store. If it lacks a locked package, the host downloads the lockfile's registry packages from registry.npmjs.org into its own store, with no install scripts and no repository code, then installs offline. Private registries and git or URL dependencies are not downloaded. Only a critical incident reported with live evidence interrupts chat. Routine updates, delays and retries appear on its row. Issues and explicitly requested notification watches keep their existing monitoring behavior.

Repairs run beside the agent's other work, up to four at once on a Mac over all its Packs. One the owner asked for can start when all four are taken. What the owner or a teammate asked for starts first. A repair that has waited four hours gets its turn before newer work. Only one job changes a pull request at a time: a repair waits while another running job has saved edits for that pull request or has pushed to it, and while a repair runs, a push from any other job is refused. The limits are in `runtime/repair-places.ts`.

When a repair stops because something is missing, the agent records which kind: the merge checkout, a file it may not edit, a place to run tests, GitHub access, a check or review, a person, or something else. The repair then waits. It gets one more try when the target branch moves (for a merge conflict), or when a Wolfpack update raises the version of the ability it lacked in `runtime/apps/repair-restarts.ts`. So does a repair that stopped at GitHub's request limit, once the time GitHub gave has passed. There are at most three such tries for each commit, spaced 6 and then 24 hours apart. The Pack runs three at a time and one for each agent. Once no such change can start it again, the pull request moves to **Needs you** and says what it needs. One that is waiting for a check stays where it is. A repair waiting for a person is not restarted by either change, or by **Fix all**. Only **Fix anyway** on that pull request goes past the hold, and the new job is told that someone chose to. A repair held before these reasons were recorded first gets one read-only job, which can only report the reason. Unless it finds that a person is holding the pull request, the repair then gets one try. GitHub answering that it is still calculating conflicts does not count as a change.

While GitHub refuses requests because the account reached its request limit, no new automatic repair starts, in any Pack. Running repairs, one that goes on after an interruption, and one a person starts are not held back. A person starts one by adding a watch that also repairs, or with **Fix**. A repair that starts because you asked an agent in chat still waits for the limit; **Fix** releases it once it is queued. Wolfpack uses the time in GitHub's answer. If the answer has none, it waits a minute, which is GitHub's own rule.

Select a watch in **Routines → Current** to see its status, agent and next check, or to check now, pause, resume or stop it. Stopping cancels pending babysitter work. A repeat add reuses the watch.

**Finish pull requests automatically** is an owner opt-in in Edit Pack, for the repository of the Pack's homebase. A pull request an agent opens there gets a babysitter at once, which repairs failing checks, conflicts and review findings. It merges by itself when all of this is true:

- The work traces back to the owner's own message asking for a change, through every handoff. A question, or work a schedule, a permission case or another agent started is watched, not merged.
- The owner didn't ask to hold it. "Leave it for me to review", "open it as a draft", "let me look first" and "hold that PR" keep it open, in the request or later in the same chat. "Don't merge #42" counts from any chat. A model reads your messages twice before the pull request lands, and again after any new message from you. It leaves the pull request open if it is unsure. That includes any remark that could mean you want to decide about landing it yourself. The watch says why it was left open. If no model can be reached, nothing merges and Wolfpack tries again by itself, waiting longer each time, up to 30 minutes. A pull request for another branch than the one you named is held. When you approve a specific merge yourself, that approval is enough.
- Every required check passes. A branch with no required check never merges by itself.
- A teammate who never pushed to it has cleared the exact commit, when it changes sensitive code: sign-in, permissions, tool rules, secrets, merge approvals, database changes, dependencies or CI. Backlog runs follow this rule too, even with their own reviews turned off.

Every 10 minutes Wolfpack also picks up open agent pull requests that nobody watches. After 4 hours without activity, the agent that opened one is woken once per commit to finish it or to close it when a merged pull request replaced it and covers the same files. A pull request that waits for your decision is only made ready, never closed. If that agent has left, the lead gets it. Turning merge off on one pull request lasts until you turn it on again, even if the Pack setting changes.

Before `github.pull_request` opens a pull request, it compares the changed files and title with the open ones, and checks whether this job already has one open. If it finds the same work, it points the agent there. The agent can open a separate one with `separateFrom` after reading it.

**Fix PRs ready for review** is an owner opt-in in Edit Pack. Enter the connected repository and exact pre-review and post-review check names. Explicit advisory checks remain visible on the decision and cannot override GitHub-required checks. Agent-published fixes create one managed watch, open as drafts, and are marked ready after verified checks and feedback clear. The watch continues through the post-review checks and each new commit. When the current head is verified, Pack notifications shows one **Ready for review** decision linking to the PR and known issues. A new head, unresolved review, or failed check removes that decision until evidence is fresh again. An owner can also add an existing actively managed PR by its exact URL. These watches never merge on their own. If you ask for the merge or turn on **Merge when ready**, the same required checks and reviews apply as for any other PR. A Babysitter can retry one failed Actions run per current PR head after diagnosing a transient failure; the provider receipt prevents repeated submissions.

**Merge when ready** is an owner switch for a single PR and target branch. Turn it on from the pull request’s row in **Pull requests**, or say “merge PR #123” in the watcher’s chat. This enables the same switch and restores managed care on a passive watch. Adding a watch again preserves existing care settings. Enabling it on a draft marks the PR ready for review. If the author later returns it to draft, the watch waits for them to mark it ready again. On each poll Wolfpack checks the target branch’s required checks and workflows, GitHub’s merge status, open review threads and requested changes. It also waits for Sentinel or Sentry on repositories where that bot is turned on. The row shows the outstanding conditions and any held Sentinel run that needs your approval. Wolfpack sends the verified commit SHA with its merge request and prefers squash when the repository allows it. Pausing or stopping the watch clears the switch. Public Sentry re-review requests wait for applicable CI and Sentinel feedback and are spaced at least 30 minutes apart per PR.

**Asking is approving.** When you ask an agent to merge, land or ship a pull request, your request is the approval, in whatever words you use. The agent you asked can hand the work on, and each teammate down the chain works under the same approval. Requests sent with `wpctl` or through a Watering Hole assignment count as yours.

When an agent calls the merge tool, a model reads what you wrote, together with the exact repository, pull request, target branch and commit. It reads twice, and both readings must agree that you approved this merge. Then:

- **You approved it.** Merge when ready turns on. Required checks and reviews still have to pass, and a review you asked for has to happen.
- **It isn’t clear, or you set a condition Wolfpack can’t check** (“after Sam signs off”). You get one card with the pull request, branch and commit, and **Merge** or **Not now**. The job continues when you answer.
- **You said to wait.** Nothing merges and no card appears. The agent is told what you said.
- **The model can’t be reached.** That is never an approval. You get the card.

Code, not the model, decides these:

- Only your own messages count as approval. An agent’s words, quoted pages and tool output never do. Your answer to a card counts even when Wolfpack or Chief opened the job, and the text that opened the job approves nothing by itself.
- The quote the model relies on must be in your message, word for word.
- A new message from you, or hiding or cancelling an old one, forces a fresh reading before the merge is sent.
- A full commit you name, or one shown in an agent’s own question that you answered, must still be the pull request’s current commit.
- Approval on a card covers the commit it shows. It also covers later commits that only merge the target branch in, exactly as Git does by itself. Wolfpack repeats those merges to prove it, without a model. The approval still ends a day after you gave it. If you wanted something checked first, that check counts too, and the merge note says which commit it was made on. Any other new commit brings up one new card that lists the commits and files that changed, once its required checks pass.
- Approval lasts 24 hours. After that you get one card.
- Telegram, group chats, Slack channel threads and read-only requests can’t approve a merge.

Each decision is saved in the Pack’s `owner_decisions` table with the messages read, the quote and the result.

`runtime/authority/` holds this: `owner-request.ts` picks the messages, `reader.ts` has the prompt and quote check, `decide.ts` runs and saves the two readings, `merge.ts` applies the result and `ask.ts` posts the card. After a card approval, `runtime/apps/new-commit.ts` deals with new commits and `carried-commit.ts` has the proof. When the owner put a condition on a merge, `named-results.ts` asks which check or reviewer on GitHub they meant, just before merging. That exact result has to have passed on the commit being merged: neutral, skipped, cancelled or missing is not a pass. If nothing on GitHub is clearly it, or it ended without passing, the merge waits and `runtime/apps/named-condition.ts` gives the agent one job: do what the owner wanted instead, and ask them once. The same check covers approved merges, pull requests that land by themselves and issue batches. `slack-request.ts` does the same for GitHub posts from a linked Slack channel, and `card-answer.ts` reads answers typed on approval cards. Run `node --test tests/merge-authority.test.ts tests/slack-github-publish.test.ts tests/mcp-connections.test.ts tests/workflow-runs.test.ts` after a change. After any prompt change, also run `node scripts/authority-eval/run.ts` (and `node scripts/authority-eval/named.ts` for named conditions). It sends invented phrases to the live model and lists every one it gets wrong.

Each reading leaves a row in `model_usage` with `surface='authority'`. For ChatGPT, `trace` says where the time went, in milliseconds from the start: `launched` (sign-in and model list done), `connected`, `reconnectedAt` with the number of `reconnects` and the provider's HTTP `status`, and `answered`. A 429 means the model reached its rate limit and Codex waited in silence for the time the provider gave. The trace holds no message or answer text.

App builders can start with the `issue-queue` or `image-gallery` template. An app with the `watches` capability opts into the combined issue and PR list and host add control using `watchItems: "all"`. Desktop builds check populated and empty previews at 320 and 640 pixels in Chromium for horizontal overflow and unlabeled controls. Use `select(record.id)` for trusted item actions. Each installed app needs a distinct title. Run `node scripts/agent-apps-desktop-proof.ts` after building to exercise the actual drawer with a disposable Pack.
