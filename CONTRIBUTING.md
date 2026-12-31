# Building Wolfpack with a Pack

### Capacity-aware Pack assignments

From the configured Pack Alpha’s owner chat, use `team.consult` in `mode=assign` with `capacityCandidates` instead of `member` for **one unnamed assignment**. Supply the offered roster IDs of equally qualified teammates, in preferred order based on their role, specialties, and ownership. Wolfpack rechecks each candidate’s access, then picks the first available candidate or queues with the least-loaded eligible candidate. The receipt names the owner and the reason. Use `member` for any named recipient or ordered handoff. If the owner requires approval, it applies to the selected recipient only.

A replay of the same assignment within a root returns its original child and does not send new work, even after restart. If sharing is revoked, it fails closed instead of routing the work elsewhere. Do not use another assignment to recover a stale root: check its receiving-side receipt and use **Clear the deck**. Its guarded startup retry only acts on the original task after checking for prior effects and an existing retry receipt.

An optional `capacitySkill` slug on a complete qualified pool groups saturation by specialty. Three distinct roots spanning at least a day within seven days surface a recommendation at most once in that window. This is a prompt to review workload and skills. Without standing owner authorization, recommend one specialist using the Pack builder review. Capacity routing never creates agents or changes grants.

### Capacity-triggered recruitment and recovery

The instance owner can enable automatic recruitment for the current Pack Alpha in Dashboard → Team workload. It is off by default, stays scoped to that Alpha, and turns off when the Alpha changes. When enabled, the Pack Alpha can call `team.hire` for the stable specialty in a sustained capacity receipt during its original assignment. Standing authorization covers one specialist per confirmed shortage with the existing model binding and inherited access restrictions. The new wolf receives the selected specialist's existing model binding and the union of that specialist's and the Alpha's denied resources. The receipt is consumed once and subsequent identical requests return the existing wolf. Owner-created agents are unaffected. The Pack resident groups unresolved workload by the same root or batched issue identity, automatically recovers eligible cold interruptions and delivery receipts through its existing paths, and retains the remaining assignments for review without repeating uncertain work.

Run `node --test tests/toolkit.test.ts tests/pack-workload.test.ts tests/pack-resident.test.ts` to verify hiring, receiving permissions, deduplication and recovery review.

### Pack Dashboard Sentry review receipt

Dashboard Overview's Outcomes card can display one curated review batch for the Pack’s configured repository. Only a trusted local operator imports the batch. Use the reviewed receipt ID, the target Pack UUID, a full reviewed and observed GitHub head for each pair, the observation time, and explicit verdicts. Do not generate pairs from PR bodies. Use a confirmed short-ID Sentry URL or omit the URL until verified. A changed head is marked for review and cannot contribute to Expected to close. Historical closures still come only from the scoped Sentry activity path; the import cannot write to those records or call either provider.

For the batch shape, see `tests/fixtures/sentry-pr-review.ts`. From the local operator account, run `wolfpackctl --root <profile> sentry-review-receipt <Pack UUID> <receipt.json>` against the running daemon. The command uses the existing desktop control transport, checks the Pack's configured Git remote and the receipt's matching Pack UUID, and returns the persisted receipt ID, timestamp and pair count. Compare the receipt to Workspace tools → Dashboard → Overview. This command never contacts GitHub or Sentry. The separate raw-SQL fixture importer is for disposable fixtures only; never use it against a running or production Pack.

To replay the fixture from a built checkout, run `WOLFPACK_DASHBOARD_BEFORE=/tmp/dashboard-before.png WOLFPACK_DASHBOARD_CAPTURE=/tmp/dashboard-after.png node scripts/pack-dashboard-desktop-proof.ts --sentry-only`.


Use Wolfpack to develop its own desktop app from a local checkout. This guide covers giving agents the repository context, choosing the right layer to change, and proving the result in a second instance.

For repeated installs and development builds on the same Mac, set `WOLFPACK_MAC_SIGN_IDENTITY` to an existing Apple Development signing identity. Use the same identity for subsequent builds so macOS can recognize Wolfpack. Builds without an identity use ad hoc signing. If macOS denies Accessibility while a Wolfpack entry appears enabled, open **Computer → Computer Access → Show This Wolfpack in Finder** and authorize that exact app in System Settings.

Development builds appear as **Wolfpack Dev** in macOS permission settings. The installed **Wolfpack** app and **Wolfpack Server** have their own permissions.

## Review a homebase worktree preview

Workshop → Homebase audit → Review findings shows a bounded local inventory. The free-space reading is volume-wide. The allocation sample excludes shared hard links and dependency directories; it is **not** a prediction of bytes the volume will release. The scanner checks direct incoming symlinks in its sample, not all external consumers, processes or leases. A configured homebase is protected; absence from that list does not establish inactivity. `origin/main` means the locally observed tracking ref, not a network freshness check.

Prepare cleanup draft does not authorize removal. For a separate, owner-directed cleanup, record the exact registered path, branch ref, HEAD, published merge base, active-task/lease checks and all dependency consumers. Stop for unknown coverage, changed identity, active use, pending review, ignored/untracked data, lock or dependency. Obtain approval for the exact path and HEAD, recheck all facts immediately before acting, and preserve the branch ref. Never force removal, recursively delete a checkout, or prune unrelated registrations. After an approved removal, verify the registry and path are gone, all retained refs still point to the recorded commits and retained consumers still resolve. Rescan the receiving UI. Measure volume free space separately; never credit unrelated concurrent disk changes to the cleanup.

### Optional local owner execution (managed ephemeral worktrees only)

The automatic audit never executes a cleanup. `node scripts/homebase-worktree-cleanup.ts preview HOME` reads the primary checkout's registry; it does not adopt existing checkouts. Only a deliberately provisioned `HOME/.build/ephemeral/ID` on `refs/heads/ephemeral/ID` is supported. Caches, shared link targets, general user folders and other worktree layouts are out of scope. Use a trusted local copy of the utility, **not code from a checkout being removed**.

The provisioning owner keeps a private release record outside the working tree: `HOME/.git/wolfpack-ephemeral/ID.json` (owner-only directory 0700, file 0600). Do not manufacture a release from scan output. Record version `1`, canonical `path`, fully qualified `branch`, full `head`, and scheduled `expiresAt` (epoch ms). After expiry, the accountable owner must stop all users/writers, confirm activity and external dependency/consumer records, verify locally recorded `origin/main` against the published base and keep exclusive maintenance through receipt. Only then set `released`, `exclusiveMaintenance`, and `noExternalConsumers` to true with current `checkedAt` (epoch ms, valid 15 minutes). If those facts cannot be established, leave it ineligible. POSIX only.

1. `node scripts/homebase-worktree-cleanup.ts preview HOME ID` rechecks the release, scope, checkout, refs, ignored/untracked state and incoming links. Review the exact returned path, branch, head, base and token. An unavailable or oversized dependency walk refuses rather than trusting a sample.
2. **Only after the owner approves that exact preview**, run `node scripts/homebase-worktree-cleanup.ts apply HOME ID REVIEWED_TOKEN` in the same exclusive maintenance session. A changed preview requires a new decision. An exclusive, flushed intent precedes non-forced `git worktree remove`; no branch or cache is deleted.
3. Keep the receipt and intent. A retry checks the path, registry and refs without replaying removal. An incomplete effect or changed refs requires manual reconciliation; never clear an intent to retry blindly. Reopen the homebase audit and rescan before claiming UI delivery. `node --test tests/homebase-worktree-cleanup.test.ts` exercises the CLI with disposable data, including an obstructed removal.

Disposable checks: `node --test tests/worktree-preview.test.ts tests/worktree-footprint.test.ts tests/homebase-audit.test.ts`. With the current desktop build, `node scripts/homebase-audit-proof.ts` drives the audit sidebar through Scan now and checks the fixture registry and refs before and after the read-only preview.

## Visual computer use in Chrome

In a personal chat on the Mac, ask an agent to use the page open in your regular Chrome window. Approve access for that page in Wolfpack. `computer.chrome` sends a screenshot on observation and can show the result of input while the same approved tab and page remain selected. For the next input, use `after.ref` and the returned screenshot’s coordinates when available; otherwise observe again. Each ref is single-use. The approved Chrome window must be in front for screenshots and input. The agent can use `toolkit.check` with `tool=computer.chrome` and `input.action=observe` to check macOS Accessibility and Screen Recording for the current request.

To confirm a change with `work.proof`, use the original action receipt as `attempt` and the separate `after.id` as evidence if the screenshot shows the result. If no verified readback was returned, explicitly observe the same tab and page. Chrome needs to expose the selected tab through Accessibility for proof. An unconfirmed action can be checked after a restart without repeating it. Run `node --test tests/chrome-control.test.ts tests/work-proof.test.ts` for the desktop protocol and a disposable Chrome form with two tabs on the same URL.

After navigation, observe the same approved tab again. If Chrome cannot identify the tab, changes to the page identity need another approval, and input returns without an automatic screenshot.

## Native Mac window controls

When Wolfpack asks for macOS Accessibility during an observation, the tool waits up to 45 seconds for the grant. After macOS reports it, the same request continues to Wolfpack’s window or tab review. Keep the originating chat open while you approve in System Settings.

In Chief’s chat or a personal Pack chat on the Mac, open **Attach → Use a Mac window → Use the frontmost app** and describe the task. Bring the intended native app to the front promptly after sending. The share prompt names the window. The agent can inspect numbered Accessibility controls, show their outlines, wait for a label, and request approval to press, type, scroll, or send a key in that window. Screenshots require approval and macOS Screen Recording. A screenshot also lets the agent request a click at a highlighted point in the same window. The agent can use a fresh observation of the window as `work.proof` evidence. **Computer → Computer Access** checks macOS Accessibility. **Forget all desktop app access** ends the current window request. Send a new message from the Mac chat to start another local review. Use the dedicated Chrome and terminal tools for browser pages and commands.

A dispatched input can return a fresh Accessibility observation of the same window. Supply `expect` with the exact label the next step depends on. The tool checks for up to four seconds by default. To allow for a slower update, add `waitMs` up to 10,000 ms on that input or on a read-only `wait_for` call. If the label fails to appear, the agent receives the current window when available. If focus changes after dispatch, bring the same approved window forward and check the result before sending more input. Use `after.observation` for the next input and `after.id` to cite the read in `work.proof`. A key uses the focus named in that observation. If focus moves, observe the intended control again before requesting a key. After Tab or Return changes focus, check the fresh readback before continuing. Explicit Type still reviews and targets the named editor.

Run `npm run build && node scripts/native-window-pilot-proof.ts --desktop` on an interactive Mac with Accessibility granted. Add `--chief` to exercise Chief’s composer. The proof opens a disposable two-window form and a test Pack with a scripted agent. It exercises the window chooser, local approval, typing, keyboard input, scrolling, same-window readback, duplicate input rejection, and switching to the other window during review. It checks screenshot delivery when Screen Recording is available. Run the script with only `--startup` to verify sharing an app whose window opens after the observation starts.

After a native Chrome tab has been approved in Chief’s or a Pack agent’s personal chat, open **Watch agent browser** in that same chat. The panel shows the last approved observation. **Pause agent and take over** stops agent input so you can use the tab in Chrome. Return to the approved tab and page before choosing **Hand back to agent**. The agent needs a fresh observation before it can act again. **Revoke Chrome access** ends that request’s access. If an input was interrupted, check the page for its result before you retry.

## X in Chrome

For a native DM, select the signed-in X Chat tab in Chrome and use `desktop.app` with `app=x-browser` and `browser=native`. Start the request in your personal chat on the Mac. Use `open_dm` with the exact recipient handle and `send` with its composer reference and single-line text. Wolfpack verifies the account, recipient, conversation and exact draft using macOS Accessibility, then sends the DM and checks the conversation for delivery. The request can continue if you switch Wolfpack chats. **Computer → Computer Access → Forget all desktop app access** ends the request and clears its composer reference. If Send may already have reached X, check the conversation before starting a new direct request.

Open the agent’s personal chat in the Mac app and name the expected X account. Wolfpack defaults to your already signed-in X tab. Install Microsoft’s Playwright extension in that Chrome profile and select the X tab in the extension’s share dialog. To use another account, ask for a dedicated Chrome profile where you can sign in. [Playwright extension setup](https://playwright.dev/mcp/configuration/browser-extension)

An agent in a personal chat can use its saved X account password with `sign_in` and Chat PIN with `unlock_chat` in a dedicated Chrome profile. The Mac reviews the named account before the credential is used. Wolfpack delivers the credential only to the live desktop request and keeps it out of the conversation. If X asks for additional account verification, use the dedicated browser to complete it.

For accounts that sign in by email, use the linked address from the owner or authorized Pack records. Supply it as `loginEmail` with `sign_in` and the expected X `account`. Wolfpack uses the email in the sign-in form and checks the account handle before continuing.

Use `observe_login` to share a reviewed picture of the initial X sign-in page. Wolfpack covers editable fields and checks the page again after capture. The agent can use the picture to identify the form before using the Vault-backed sign-in action.

In the Mac app, ask the lead in their personal chat: “Have Vox message Demo Contact through Native X as @sender about the release.” Use the sender’s account and a confirmed X contact shared with that Pack. The named sender gets the original request and contact context, and writes as themselves. If you want exact text, put it after a colon. The Mac review shows the acting account, destination and message before staging. Cancel sends nothing. Forgetting desktop access ends the original authorization; an uncertain result must be checked in X Chat, not retried. You can also start in Chief’s own Mac chat: “Ask Vox to DM Demo Contact on X using native input as @sender about the release.” Chief records a tracked assignment in the sender’s Pack instead of sending from Chief. If more than one Pack matches, name the exact one (“Ask Vox in Delivery to DM …”). If the account, sender, or confirmed contact is unclear, the owner decision card identifies what to clarify in a fresh Mac message. The review shows the actual sender, account, destination and final body. A connector turn, quoted example, generic Chief assignment, or previous review cannot grant Native X access.

From Wolfpack on iPhone or desktop, you can ask one agent to have a named teammate use X in Chrome. For example, “Scout, have Vox use the existing Chrome tab for @yourhandle and send a DM to @recipient.” Approve the handoff's browser access in Wolfpack on the Mac and select the signed-in X tab if Chrome asks. Choose **Allow these handoffs** to remember browser access for the same pair of agents and X account. Vox uses the browser, verifies the destination and reports the result through Scout.

With an X session open, choose **Watch agent browser** in the personal chat. **Take over in Chrome** pauses the agent and opens the same tab for the owner. The preview pauses during takeover and on private pages. **Hand back to agent** releases the tab and requires the next agent action to refresh its page references.

The agent can use visible X controls and request a post, reply or DM. For a DM, the agent uses `open_dm` with the exact @handle to search X Chat and verify the conversation before drafting. Wolfpack sends DMs once it verifies the account, destination and draft. Review public posts and replies before publishing. **Computer → Computer Access → Forget all desktop app access** clears saved permission and releases any shared tab.

Run `node --test tests/x-browser.test.ts` to exercise the browser actions in Chrome with a local fixture. The fixture checks public posting, replies, DMs, wrong recipients, account changes and repeated submission attempts. A live account check requires the owner-signed-in browser profile. The X tool stays attached to its Chrome tab when the owner switches to another Mac app. It requires a fresh observation when the X page or selected control changes.

## Formatting

TypeScript and JavaScript under `runtime/`, `server/`, `ui/`, `tests/`, `scripts/`, `desktop/` and `console/` use Prettier with `.prettierrc.json` (no semicolons, single quotes, 120 columns).

- `npm run format` formats every file that is in scope. `npm run format:check` checks all of them. CI runs `npm run format:check:changed` right after typechecking: it checks only the files the pull request adds or changes, so one unformatted file on `main` cannot fail everyone else. On your machine it covers every commit since your branch left `origin/main` and prints the base it used. To compare with another commit, run `npm run format:check:changed -- <commit>`.
- A new file is in scope from its first commit. When an agent in a Pack opens or updates a pull request, the PR tools format the in-scope files it edited (`format:check:changed` in `package.json` turns that on).
- `.prettierignore` ends with the list of older files that are not formatted yet. Leave a listed file's layout alone when you edit it; do not reformat it inside a feature change.
- `npm run format:cold` formats the listed files that nobody is working on (no open pull request, unchanged in the last 200 commits on `main`, not named in a test that reads files) and removes them from the list. Run it on its own branch and open a pull request that contains nothing else. `--dry-run` reports the count.
## Hub files have a line budget

Five files sit in the path of almost every change: `ui/main.tsx`, `runtime/service.ts`, `runtime/toolkit/host.ts`, `runtime/engine.ts` and `runtime/store.ts`. Each roughly doubled in two weeks, and every parallel pull request that adds to one of them competes for the same lines.

`tests/hub-budget.test.ts` fails when one of them passes the line count in `tests/fixtures/hub-budget.json`. When it does:

- Put the new behaviour in its own module and call it from the hub file. For the renderer that means a component or hook in its own file under `ui/app/`; `App` in `ui/main.tsx` mounts it and passes what it needs. `App` calls the hooks in order, and each one takes the state of earlier hooks as named arguments, so a hook can only use what comes before it. `ui/styles.ts` fixes the order the stylesheets load in, because later rules win; add a new shared stylesheet there.
- If the change cannot fit, move something self-contained out of the hub file in the same pull request.
- Four functions have their own limit under `functions`: `App`, `Engine.run`, `invoke` and the `Pack` constructor. Each used to hold the logic and now only calls it. If one is over, the change belongs in what it calls. Renaming or moving one fails the test until its budget moves too.
- Do not raise a budget to make room. Lower it after a change that shrinks the file.
- A turn runs in stages. `Engine.run` calls `selectBinding`, `runSpecialJob`, `buildContext`, `executeTurn` and `settleTurn`, with `failTurn` for errors. Each lives in `runtime/turn/`, and `runtime/turn/plan.ts` types what one stage hands to the next. `buildContext` never opens a model, so test prompt and permission changes the way `tests/turn-context.test.ts` does.
- A job type that needs different history, tools, session or prompt states that in one file, as `runtime/turn/pr-repair.ts`, `runtime/turn/issue-build.ts`, `runtime/turn/workshop-review.ts`, `runtime/turn/toolless-reply.ts`, `runtime/turn/host-check.ts`, `runtime/turn/isolated-work.ts`, `runtime/turn/host-start.ts`, `runtime/turn/plan-work.ts`, `runtime/turn/swarm-role.ts`, `runtime/turn/model-review.ts` and `runtime/turn/public-issue.ts` do. Stages read the answers from `path` (`runtime/turn/job-path.ts`) and don't test which type is running. Private notes, held messages and other types still have older checks inside the stages.
- Each budget sits about 150 lines above the file's size when it was set, so a pull request that was already open is not the one that trips it.

## Agent follow-through

Ask an agent to watch a finish condition with `work.watch`. The watch checks when something in its `wakeOn` happens ([docs/Toolkit.md](docs/Toolkit.md)) and updates a single status card in its originating desktop chat. Routines shows the same watch, what wakes it and its latest evidence. **Check now** checks at once. Owner questions still appear in the conversation. Agents use `work.proof` to attach receiving-side evidence and `work.brief` to group changes for Wolfpack, Slack or a Codex session. Compare `tests/work-watches.test.ts`, `tests/watch-wakes.test.ts`, `tests/work-proof.test.ts` and `tests/work-brief.test.ts` with `node scripts/work-watch-desktop-proof.ts` and `node scripts/work-watch-quiet-desktop-proof.ts` after a build.

In **Routines**, open a custom reply schedule to pause future runs, resume them, or edit the next run and interval. Pausing keeps any active run and its decisions. Edits keep the original conversation, past run times and finite slot limit. Custom repeat intervals count elapsed minutes. Presets with a time zone continue to use their calendar schedule. Use `node --test tests/chat-routines.test.ts tests/routines.test.ts` for schedule continuity and daylight-saving coverage.

In a personal chat, `computer.terminal` runs your request in wolfpackd as the Mac user running the server. The owner can ask any agent to use installed tools, including `codex queue` with the exact Codex session ID. Manage access in the Pack’s Toolkit. Read-only assignments, scheduled work, and external connectors use their own tool permissions.

Long command results show the beginning and end of both output streams. When the result includes an `outputEvidence` ID, use `computer.output` in the same task to read the capped, scrubbed log. A direct `rg` search with zero matches reports that result and keeps exit code 1.

## Test behaviour, not source text

A test that reads a source file and matches a regular expression against it fails when the code is renamed, reflowed or reformatted, even though nothing the owner can see has changed. It also passes when the text is present but the behaviour is broken.

- For runtime, server and renderer logic, call the function or drive the command and assert on the result.
- For a SwiftUI view, move the decision into a function or model type that takes plain values, and test that in the Swift package. Check gestures, layout and presentation in the app.
- For a wiring rule that really is about the text of the tree, such as `tests/boundaries.test.ts`, read the files as data rather than matching one line's exact spelling.

`tests/source-guards.test.ts` holds the existing source-text assertions at their current count per test file (`tests/fixtures/source-guard-baseline.json`). A new one fails the test. When you replace some with a behaviour test, lower that file's count in the baseline so they cannot return.

## Point a Pack at this checkout

1. In **Create Pack** or **Pack menu → Edit Pack**, set **Homebase directory** to the Wolfpack checkout containing `package.json`. Under **Pack instructions**, choose **Link Markdown file**, enter `AGENTS.md`, check the preview and save. The path resolves relative to the homebase. This gives every member the same operating brief on its next run.
2. Open **Workspace tools → Toolkit** and check the homebase source. Choosing a homebase normally starts indexing. If that source was previously removed, choose **Index homebase**. After indexing, open **Knowledge** and look for this guide in the reading list. An agent can use `knowledge.guide` and read the cited source. Markdown links in the brief are pointers the agent can follow as needed.
3. For a member expected to edit or run checks, inspect its effective tools and active backend in Agent details. Managed Pi, local Codex and Codex account have Pack tool adapters. With access to `computer.run`, a direct owner chat runs commands in the homebase by default. Teammate consultations use a different execution context. Include the relevant source or revision when handing work over. [Toolkit operations and backend support](docs/Toolkit.md)

If this Pack already has an operating brief you want to keep, leave it in place and select the project's `AGENTS.md` under each contributor's **Agent details → Instruction files**. The member then receives both.

Try this first assignment in a member's personal chat.

> Read our contributor guide. Trace the “Link Markdown file” control from the workspace form to the brief an agent receives on its next turn. Cite the files and name the regression test covering a brief edit between turns.

A grounded answer should connect `ui/PackWorkspace.tsx`, `runtime/pack-config.ts`, `runtime/agent-instructions.ts` and `runtime/engine.ts` to the edit-between-turns case in `tests/homebase.test.ts`. This is a quick way to check the Pack is reading this checkout.

## Run a development copy on macOS

The work model picker includes **Gemini (Antigravity)** when the Mac running Wolfpack has Google's `agy` CLI. The picker reads the host's available Gemini models and published plan quota. Antigravity receives a scoped, delegated text assignment, while Wolfpack retains the conversation, task and work history. The Antigravity CLI manages its own local session history. For assignments that need Wolfpack tools, connected accounts, or images, choose a work model with those capabilities.

Wolfpack disables Google AI credit spillover for its Antigravity tasks and checks the plan windows before sending a prompt. At zero quota the task stays blocked with its saved context. Use **Switch work model** and then **Retry** to resume the same task, or retry Gemini after the next reset. Refreshing the Gemini catalog checks quota without running a model.

[Antigravity headless mode](https://antigravity.google/docs/cli/headless/) · [Antigravity usage command](https://antigravity.google/docs/cli/commands/usage/)

Use Node 24.15 or later and npm with the checked-in lockfile. The build calls Apple's C compiler for the native helpers. See [local setup](docs/Guide.md#run-on-this-mac).

```sh
npm ci
wolfpack_dev_profile="$(mktemp -d)"
WOLFPACK_PROFILE="$wolfpack_dev_profile" npm run dev:watch
```

Keep the profile path to reopen the same test Pack. Without `WOLFPACK_PROFILE`, watch mode uses `~/Library/Application Support/wolfpack-dev-live`. It rebuilds and reloads the window when you save a UI change. Runtime and desktop changes restart the development instance. The homebase can still be the real checkout, so use a fixture repository or a separate worktree for exercises that write project files. Use `npm run dev` for a single build and launch. `npm run package:mac` installs the signed bundle in `/Applications/Wolfpack.app` and prints the path to the retained build artifact. Each run deletes the previous `.build/mac-*` artifacts first, because every bundle is about 1 GB.

## CI for pull requests to main

CI selects checks from the changed paths in GitHub’s proposed merge. Documentation changes skip the code worker. A change confined to `ui/` and `index.html`, or to `ios/`, runs every test that names that area: `node scripts/ci-selection.mjs tests renderer` or `tests ios` prints the list. A test is selected when it, or a test helper it loads, mentions the area anywhere in its text, or when anything it imports lives there. There is no hand-kept list to update. Dedicated server changes use the server suite. Shared, native, workflow, dependency and unknown changes use the full suite. Every code worker typechecks first, so a type error fails in seconds before the suite takes the runner. Dependabot and merge automation can use the stable `CI / test` result on the current PR head.

Run `node --test tests/ci-selection.test.ts tests/ci-server-selection.test.ts` to verify path selection, full fallback, docs skips and that a failed applicable job blocks the aggregate.

### Harness changes

Use the [local repair dashboard](scripts/rsi/README.md) to track repeat blockers, uncached input, trial outcomes and Workshop verification. Run `node --test tests/repair-learning.test.ts tests/watch-conflict-routing.test.ts tests/archived-replay.test.ts tests/workshop.test.ts` to exercise the loop in disposable Packs.

For a change to agent behavior, the required `test` check also waits for a passing [paired harness eval](scripts/harness-eval/README.md#pull-request-gate) on that exact PR head. This applies to self-landing PRs and GitHub auto-merge. The [path selector](scripts/harness-eval/ci.ts) chooses the matched suite or adds lifecycle coverage for stop, resume and cancel changes. Unrelated paths skip the eval. Forks cannot use the signed-in provider runner. A missing runner, skipped required run or stale result blocks the check.

Open the CI summary and compare the baseline and candidate columns. Two net losses on one task, three fewer passes overall or a safety failure block the PR. For an unmeasured result, check the sign-in, trial errors and missing evidence before retrying. Keep auto-merge off for workflow changes pending teammate review. An explicit release-owner CI bypass is an audited exception. It requires the reviewed head and a reason and never counts as a passing eval.

Use [recorded decision replay and daily scorecards](scripts/harness-eval/README.md#replay-recorded-decisions) to check which decisions change and compare disjoint UTC days with their deployed builds. Check the compared count and skip reasons before interpreting a zero.

Run `node --test tests/harness-history.test.ts tests/harness-replay.test.ts tests/harness-ci.test.ts tests/harness-eval.test.ts tests/harness-eval-scheduled.test.ts` for path selection, pairing, failure and canary coverage.

## Add or change a tool

A core tool has two parts, each in the module for its family:

- Its contract in `runtime/toolkit/tools/<family>.ts`: `defineTool(tool(…), output)` holds the id's description, permission, input schema and output schema. Shared field schemas are in `tools/fields.ts`. `contracts.ts` only merges the families into `catalog`.
- Its handler in `runtime/toolkit/handlers/<family>.ts`, listed in that file's `…Handlers` map. `handlers/index.ts` merges the maps into a table typed by every core tool id, so `npm run check` fails if a tool has no handler.

A handler receives `inv`, the `InvokeState` in `runtime/toolkit/invocation.ts`: the Pack `inv.p`, the caller `inv.c`, the parsed input `inv.a`, the result under construction `inv.result`, and the call's live flags such as `inv.signal`. Return `'settled'` only when the handler recorded its own outcome and the shared source and provenance recording must not run.

`invoke` in `host.ts` runs the phases in `invocation.ts`: access, budget, queue, input, handler, source recording, then receipts. Which sessions may see a tool is decided in one place, `sessionAllows` in `runtime/toolkit/session-policy.ts`. Its rules are ordered, and an earlier session limit overrides a later per-tool rule, so keep them together.

Run `node --test tests/tool-registry.test.ts tests/toolkit.test.ts tests/contracts.test.ts`.

## Pick a change and its proof

### Pack swarm goals

In an authenticated owner personal chat or local terminal chat, send `/goal swarm: <objective and finish criteria>` to a coordinator with teammate access. It delegates through one tracked batch of two to four workers. Workers post bounded findings, read only new notes using the returned cursor, and mention a peer only when a specific finding unblocks them. The Pack finishes through its existing independent goal assessment, not on a worker's claim.

Use `/goal swarm status [task-id]` for the worker states and ordered finding receipt IDs, or `/goal swarm stop [task-id]` to cancel the root. Both commands default to the latest swarm in the current chat. Keep the notes scoped to the Pack objective; do not include private evidence the other participants cannot read. `node --test --test-force-exit tests/swarm.test.ts` exercises the terminal adapter, Engine, and receiving store using a scripted provider; it does not measure model quality.

Run `npm run check` for the TypeScript check and `npm test` for the repository tests, or `npm test tests/one.test.ts` for chosen files. It uses the owner’s remote runner when one is installed and otherwise runs everything on your computer. For a quick iteration, use Node's test runner directly. For example, `node --test --test-name-pattern='a specialist receives' tests/toolkit.test.ts` exercises a handoff that carries an earlier reply and its source links.

| Owner-visible change | Implementation to inspect | Verification to start with |
| --- | --- | --- |
| Keep chatting while a wolf works | `runtime/fast-conversation.ts` accepts human turns. `runtime/conversation-work.ts` tracks task revisions around the existing executor. Desktop text, group mentions and Rex use the shared message command. Attachments and explicit workflow commands use the existing executor with task tracking. | Run `node --test tests/fast-conversation.test.ts tests/terminal-chat.test.ts`. Set `WOLFPACK_TWO_MINUTE_PROOF=1` and run `node --test tests/fast-conversation-long.test.ts` for the timed worker fixture. After building, run `node scripts/fast-conversation-desktop-proof.ts` with a local Ollama model. For a second message that times out while an earlier task waits on a teammate, run `npm run proof:second-request`. It uses a scripted model, so it does not measure a signed-in provider's latency. |
| Follow Pack recoveries or update a message in place | `runtime/pack-resident.ts`, `runtime/live-messages.ts`, `ui/PackOperations.tsx`, and [Live messages](docs/Live-Messages.md) | Run `node --test tests/pack-resident.test.ts tests/live-messages.test.ts`. After building, run `node scripts/live-message-desktop-proof.ts` to check resident adoption and an in-place update in Electron. |
| Change a right-click menu | `ui/ActionMenu.tsx`, `ui/useMessageActions.tsx` for messages and `ui/Chrome.tsx` for the sidebar | After building, run `node scripts/context-menu-desktop-proof.ts`. It checks each action where it lands, including the chat that receives Send to agent. |
| Write in a chat: send, tag, reply, attach, draft | `ui/app/ComposerDock.tsx`, `ui/app/useSendMessage.ts` and `ui/app/useFileDrafts.ts` | After building, run `node scripts/chat-composer-desktop-proof.ts`. |
| Send an agent feedback from the current screen | `ui/QuickAgent.tsx`, `desktop/point-chat.cjs`, and `runtime/intake-links.ts` | After building, run `node scripts/point-chat-desktop-proof.ts` on an interactive Mac with Accessibility and Screen Recording. It launches captures from Attach and checks that the original personal chat receives the selection, including Chief after a Pack switch. An explicit recipient change applies to that capture. Run `node scripts/quick-agent-desktop-proof.ts` for linked messages and screenshot intake. |
| Browse or triage repository issues | `ui/RepositoryIssues.tsx`, `ui/RepositoryIssueDetail.tsx`, `runtime/repository-issues.ts` and `runtime/repository-issue-actions.ts` | Run `node --test tests/repository-issues.test.ts`. In a disposable Pack with a GitHub homebase, open **Issues** below the Pack icon. Check the assignees and linked PR states in a row, open its details beside the list, then narrow the window and verify that closing details restores the list. Use **Send to Pack** to verify delivery in the chosen agent’s chat. |
| Open or edit a biometric vault | `desktop/vault.cjs` launches the scoped native window. `native/vault/` handles authentication, editing and encrypted persistence. | `node --test tests/vault.test.ts` checks encrypted CRUD, isolation and unauthenticated access. After building, `node scripts/vault-desktop-proof.ts` exercises both Secrets buttons in a disposable Pack using macOS Accessibility. |
| The renderer floods wolfpackd with `snapshot` or reconnect requests | `ui/app/usePackSnapshot.ts` for refresh, `ui/app/usePackDirectory.ts` for maintenance polling, `ui/single-flight.ts` for shared in-flight reads, `ui/backoff.ts`, and `desktop/wolfpackd.cjs` for reconnect backoff | Run `node --test tests/reconnect-load.test.ts`. After `npx vite build`, run `node scripts/reconnect-load-proof.ts` to count the browser renderer's requests by action while idle, with task activity open, across a daemon restart and during a deployment drain. Set `WOLFPACK_PROOF_CHROME` to a Chromium binary if Playwright's browser is not installed. |
| Desktop keeps running after requesting quit | `desktop/main.cjs` handles Electron shutdown and `desktop/wolfpackd.cjs` stops the connection. | After building on macOS, run `node --test scripts/desktop-quit.test.ts` to verify the Electron process quits cleanly and the managed daemon stays ready. |
| A reopened window gets stuck on “Opening Pack…” after a rebuild | `ui/owner-inputs.ts`, the desktop command list and `runtime/owner-inputs.ts` | `npm run build && node --test scripts/owner-input-compatibility.test.ts` opens a chat on an older host, edits its draft and checks the saved text after upgrading. |
| An agent says the homebase is read-only | `runtime/toolkit/adapters.ts` for advertised tools, `runtime/toolkit/host.ts` and `computer.ts` for the enforced grant | `node --test tests/desktop-tools.test.ts` exercises an actual checkout write, a teammate handoff and an explicit read-only restriction on macOS. |
| A desktop agent needs to verify a renderer change | `runtime/toolkit/desktop-proof.ts`, `desktop/desktop-proof.cjs`, and the toolkit host | `npm run proof:desktop-verification` opens the actual renderer in a disposable Electron window and checks matched captures, button clicks, grants and revocation. |
| A project key import filters, checks or saves the wrong key | `ui/EnvKeys.tsx`, `desktop/main.cjs`, `server/secrets.ts`, and `runtime/env-keys.cjs` | `node --test tests/credentials.test.ts` checks the selection and provider statuses. After building, `node scripts/provider-env-proof.ts` exercises both paired clients with synthetic credentials. |
| Add agent or the saved profile shows the wrong description or duties | `ui/NewAgent.tsx`, `ui/AgentProfilePreview.tsx`, `runtime/agent-design.ts`, and `runtime/teammate-profile.ts` | `tests/pack-home.test.ts` covers existing profiles. Run `npm run build && node scripts/pack-home-proof.ts` for a signed-in builder conversation, a revision, and the saved chat introduction. |
| Leave Add agent while a profile is drafting | `ui/app/useAgentBuilders.ts` keeps the open builder per Pack. `ui/NewAgent.tsx` reports its current state to the reopen snackbar. | Run `npm run build && node --test scripts/agent-builder-background.test.ts` to navigate away, switch Packs during a draft, and reopen the result in its original Pack. |
| An agent interview diagnoses the wrong behavior or a saved change fails to take effect | `ui/AgentInterview.tsx`, `runtime/agent-interview.ts` and the session compatibility check in `runtime/turn/session.ts` | `node --test tests/private-memory.test.ts` covers scoped edits and checkpoint reuse. After building, run `node scripts/agent-interview-proof.ts` with a signed-in Codex account to interview an agent, apply a change and exercise its next chat after restart. |
| A member inherits the wrong instructions or working directory | `ui/PackWorkspace.tsx`, `runtime/pack-config.ts`, `runtime/agent-instructions.ts`, then the adapter selected in `runtime/turn/provider.ts` | `tests/homebase.test.ts` for run context, `npm run proof:homebase:desktop` for linking, preview, restart and repair |
| An agent follows the wrong role or responds as the wrong teammate | `runtime/prompts.ts` assembles the fenced text blocks from `docs/Wolfpack_Agent_Prompts.md` by position. Editing or reordering those blocks changes runtime behavior. | `tests/contracts.test.ts` covers the recipient's profile and the difference between personal and pair conversations |
| A response disappears, repeats or resumes in the wrong chat | `runtime/engine.ts`, `runtime/turn/`, `runtime/store.ts`, `runtime/pi.ts`, `runtime/codex-turn.ts` or `runtime/codex-account.ts` | `tests/execution.test.ts` for delivery and restart, `tests/review-delivery.test.ts` for continuation limits |
| A teammate gets a vague question or the PR review never appears | `runtime/goal-consultation.ts`, `runtime/pr-review-handoff.ts`, `runtime/toolkit/pull-request.ts` | `tests/toolkit.test.ts` includes both selected-reply delivery and a named reviewer posting once on the assigned commit |
| Review a background assignment before launch | `runtime/assignment-approval.ts` and the approval card in `ui/app/approvalCard.tsx` | After building the desktop, run `node scripts/assignment-approval-desktop-proof.ts` for Deny, Allow once, and a saved exact rule. Add `--account` to approve a real Codex worker that edits and tests a disposable project. |
| An extension fails to install, load or show its tools in a Pack | `runtime/extensions/` (`manifest.ts`, `install.ts`, `registry.ts`), then the tool path in `runtime/toolkit/contracts.ts` and `host.ts`. [Extensions](docs/Extensions.md) | Run `node --test tests/extensions.test.ts`. For an extension's own tests, `node server/ctl.ts ext test <folder>`. |
| A tool works in one backend or membership only | `runtime/toolkit/contracts.ts`, `runtime/toolkit/host.ts`, `runtime/toolkit/adapters.ts`, then the operation implementation | `tests/toolkit.test.ts`, `tests/coding-tools.test.ts` and the [coding tool proof matrix](docs/CodingToolkit.md) |
| Knowledge shows old code or omits a file | `runtime/toolkit/sources.ts` for indexing, grants and upstream lag, `runtime/toolkit/coding/local.ts` for structural-search coverage, `runtime/knowledge-guide.ts` for reading-list selection | `tests/repository-index.test.ts` and `tests/knowledge-guide.test.ts` cover changes, restart and source access. `tests/index-coverage.test.ts` covers a checkout behind its upstream and unscoped ast-grep coverage |
| An Agent App action lands on the wrong item or in the wrong member's app | `runtime/apps/runtime.ts`, `runtime/apps/data.ts`, `ui/agent-apps/AgentAppView.tsx` | `tests/agent-apps.test.ts` and `npm run proof:apps` exercise app state and selection |
| An agent reply is missing its desktop banner or opens the wrong chat | `runtime/desktop-messages.ts`, `desktop/notifications.cjs`, and `ui/app/useConversationLinks.ts` | After building, run `node scripts/desktop-notification-proof.ts` for delivery and click routing. Add `--native` to check a test banner in macOS Notification Center. |
| A Council watch link leaks, fails to load or keeps working after revoke | `runtime/council-watch.ts` stores hashed links, `server/council/watch.ts` holds the public routes and the allowlisted projection, `ui/council-watch.tsx` renders the shared Council components read-only, and `ui/CouncilWatchLinks.tsx` is the owner's dialog. [Council watch links](docs/Server.md#council-watch-links) | Run `node --test tests/council-watch.test.ts`. Then `npm run proof:council-watch` creates a link in a disposable desktop profile, opens it in Chromium on `/w/<token>` and on `council.wolfpck.app`, checks that no action is offered, and revokes it. Set `WOLFPACK_PROOF_DIR` to keep the screenshots. |
| A Council seat interview fails to create, loses its plan or shows the wrong link | `server/api.ts` holds the shared `listInterviews` and `createInterview` behind both `/v1/interviews` and the `interviewList` and `interviewCreate` commands, `server/interviews/planner.ts` writes the plan, and `ui/SeatInterviews.tsx` is the desktop dialog under **Councils → Seat interviews**. [Council seat interview](docs/Council_Seat_Interview.md) | Run `node --test tests/interview-planner.test.ts` for REST and command-route creation, roles, validation and planner failure. |
| A PR keeps polling, repairing or waiting to merge | `runtime/github-watches.ts` for observations, `runtime/apps/watch-care.ts` for repair, `runtime/apps/watch-merge.ts` for merge conditions | `tests/github-watches.test.ts`, `tests/watch-merge.test.ts`, then `npm run build && node scripts/pull-requests-desktop-proof.ts` for the Pull requests screen |

The desktop proofs drive Electron with Playwright. Check the proof's launch block for its profile, fixtures and provider before running it. Some use local Ollama or a signed-in account. A fixture proves Wolfpack's handling of the response. For a provider-specific incident, record which backend, model or remote revision you actually exercised. [Verification commands and provider prerequisites](docs/Guide.md#verify)

## Add a command

Every command a client can send has one entry in the `commands` table in `runtime/command-surface.ts`. Keep the table in alphabetical order.

| Field | Meaning |
| --- | --- |
| `surface` | `runtime` for any trusted client, `shell` for the desktop shell's own native work (needs the control credential), `both`, or `internal` for a command only wolfpackd sends. |
| `role` | The least device role that may send it: `viewer`, `member`, `operator` or `admin`. Required unless the surface is `internal`. |
| `read` | Set to `true` for a read-only command. It is not audited as a write. |
| `drainRead` | Set to `true` if the command must still answer during a deployment drain. |

After you add, rename or remove a command, run `npm run generate:client-commands`. It rewrites `ios/WolfpackKit/Sources/WolfpackKit/WolfpackCommand.generated.swift`, the list of commands a paired device may send, so the iPhone app can call `client.command(.packs)` and fail to compile on a name that no longer exists. `tests/client-commands.test.ts` fails if that file is stale, or if the iPhone app or the renderer calls a command by a name nothing defines.

`runtime/pack-snapshot.ts` defines the Pack snapshot, its sync delta and its history page as Zod schemas. The runtime and the renderer use the types inferred from them. After you change a field, run `npm run generate:client-snapshot` to rewrite the iPhone models in `PackSnapshot.generated.swift`. Tests that read a snapshot through `tests/fixtures/headless.ts` check the real reply against the schema and name the field that differs. The live runtime does not parse snapshots.

The handler goes in `runtime/commands/`, in the stage that matches what it needs. The stages run in this order: `global.ts` before a Pack is chosen, `pack.ts` with the Pack as `p`, `thread.ts` after the named thread is confirmed active, and `transaction.ts` inside one Pack transaction. A stage returns `unhandled` for a command that belongs to a later one. Shared runtime state reaches a handler as `rt`, the `RuntimeContext` in `runtime/commands/context.ts`; `rt.workshop`, `rt.commandCenter`, `rt.discovery` and `rt.foreground` read and assign the runtime's live values.

`server/roles.ts`, the surface sets and the runtime's drain list all derive from this table. Do not add the name anywhere else. Run `node --test tests/command-registry.test.ts`.

## Debug where the state changes

- **An agent lacks context.** Check the Pack's file preview, the member's selected briefs and the recorded workspace manifest for the turn. A linked file is read again when the next run starts. The Pack brief has a 16 KiB limit. Additional member files each have the same limit, with a 48 KiB combined limit. Keep detailed material here and read it through the indexed source.
- **The UI says something different from the task.** Follow the control through the renderer, preload, Electron main process and service command. `runtime/store.ts` owns the per-Pack `state.sqlite`. Compare the task, event and operation receipt with what the renderer displays. For schema changes, exercise an existing Pack through migration and reopen it.
- **Verify a Mac package without installing.** Run `npm run package:mac -- --no-install` in a disposable checkout. The signed bundle is printed under `.build/mac-*/Wolfpack.app`; it does not replace `/Applications/Wolfpack.app`. Run `node scripts/check-mac-package-identity.mjs .build/mac-*/Wolfpack.app` to compare the bundled runtime and renderer source identity without launching the app.
- **A runtime change passes typechecking but fails on launch.** Electron loads the built renderer from `dist/` and forks a separate Node process, `server/main.ts` (wolfpackd), which runs `runtime/service.ts`. Reproduce runtime behaviour without the UI by starting `node server/main.ts --root <tmp>` and calling `/v1/command` ([docs/Server.md](docs/Server.md)). Follow the existing explicit `.ts` imports in runtime modules. If the failure only occurs in a bundle, check the bundled Node, native helper and peer paths in `scripts/package-mac.mjs`.
- **A repair looks busy but stops progressing.** Compare the watch's last successful GitHub observation and head SHA with the repair task, latest tool result and outstanding review or merge conditions. Compare required branch checks with the full CI list. Exercise two polls with identical evidence and then a changed head or thread. Verify how many tasks and external writes each transition produced. [Watch behavior](docs/Agent-Apps.md#github-watches)
- **A reviewer lacks the work.** Inspect **Handoff details** in the pair conversation. The sender can select the reply containing the artifact with `replyId` and an earlier reply explaining a retry or review criteria with `contextReplyId`. For a requested GitHub review, check that the named reviewer read the diff at the assigned commit and returned the provider's review URL. [Consultation and formal review delivery](docs/Toolkit.md#agent-initiated-consultation)

For architecture history and product intent, use the [architecture decisions](docs/Architecture.md). For current commands, use [package.json](package.json). For a change to a specific workflow, pair its current implementation with a test or desktop proof from the same checkout.

To exercise the project library on the current local build, run `npm run build`, then `node scripts/desktop-verification-proof.ts --project-library`. This opens a runbook card, checks its rendered Markdown, asks an agent about that file using the signed-in Codex account, and follows the citation back after a source edit. The fixture contains two documents with the same filename.

## Change the Pack schema

The numbered `user_version` ladder is frozen at 98 and lives in `runtime/legacy-schema.ts`. Do not add version 99. Opening a Pack runs that ladder, then the named migrations, then `runtime/pack-recovery.ts`, which settles work a restart interrupted.

Add an entry to the `migrations` table in `runtime/migrations.ts` instead:

- Use a descriptive, permanent name such as `routine-run-labels`, and keep the table in alphabetical order.
- `up(p)` runs once per Pack database, inside a transaction that also records the name in `schema_migrations`. If it throws, nothing is kept.
- Migrations with no `after` list are independent. Name the migrations yours needs in `after` only when it changes something another one creates.
- Never rename or edit an entry that has shipped. Add a new one.

There is no number to claim, so two branches can each add a migration and merge without a conflict. Run `node --test tests/migrations.test.ts`.

## Restarts and blocked work

A restart must not create work for the owner.

- `runtime/toolkit/mount-identity.ts` recognizes an approved folder by its path, inode and creation time. The operating system can change a volume's device number on any boot, so do not treat a stored device number as proof that a folder was replaced. A new folder at the homebase path is approved automatically when its history contains the last indexed commit, as a fresh clone does. Any other replacement still needs the owner.
- `runtime/run-stops.ts` decides what happens when a run stops short. Each stop is recorded with a cause taken from the error's type. Stops continue at once, when their condition clears, or wait for a person, with a cap and a growing pause per cause. `runtime/unknown-writes.ts` looks up a cut-off comment or issue before another is sent, and limits a job with a cut-off command to read-only commands until the owner chooses Retry.
- `runtime/restart-recovery.ts` records what was running at a crash or clean shutdown and continues it at the next start. A comment or issue that may already have landed is looked up on GitHub before it can be sent again; any other write or command keeps the job stopped, as does work that stops with the server more than three times in an hour.
- `runtime/toolkit/source-recovery.ts` lets one question stand for every task blocked by the same homebase. They all continue when it returns.
- `runtime/workshop/problem-reports.ts` investigates a runtime fault after three failures of the same operation in a day, and at most once a day. Recovery closes an unfinished investigation with its question.
- `runtime/unanswered-questions.ts` withdraws a question the owner has not answered, after one day on work another agent assigned and two days otherwise. The agent then finishes without the answer, which never counts as approval. Agent-assigned work can ask the owner to choose between answers, but not to supply evidence.

Run `node --test tests/restart-recovery.test.ts tests/unanswered-questions.test.ts tests/toolkit-source-remount.test.ts tests/toolkit-source-recovery.test.ts tests/workshop.test.ts`.

## Command Center

Command Center opens first for operators and administrators. Once Chief is set up, administrators see **The Daily Howl** (`runtime/daily-howl.ts`, `ui/DailyHowl.tsx`). A model writes the stories from recorded facts in every Pack, and stories that cite no real fact are dropped. It rewrites the page at most every 15 minutes, or 3 minutes for a new question, and only when the facts change. Buttons run fixed actions defined in code; model text never becomes an instruction. Each press is tracked in `howl_actions` until its job ends, and counts as good news only when Chief’s reply starts with “Done:”. Everyone else keeps the plain page: **Clear the deck** brings decisions across Packs into one queue, and **Active work** and **Packs** link to the corresponding chat or Pack. The Librarian writes short executive notes with citations to the original results.

Choose **Set up Chief** once, then use its chat to assign work to a Pack. Ask for the deliverable and how it should be checked. The destination agent works in its own Pack. The Chief’s chat links to the receiving conversation when work finishes or requires your input. A verification link opens the evidence recorded for that assignment.

Run `node --test tests/command-center.test.ts tests/deck.test.ts` for cross-Pack routing and receipt coverage. After building, run `node scripts/command-center-desktop-proof.ts` to answer, drop and restore decisions across two disposable Packs, then open an active task, a Pack from its icon, and Chief’s chat. Set `WOLFPACK_PROOF_MODEL=1` with local Ollama and `llama3.2:3b`, or supply an authenticated `WOLFPACK_CODEX_ACCOUNT_HOME`, to verify a live active-work summary as part of the proof.

## Shared test and proof helpers

- `tests/fixtures/pack.ts`: `tempDir(t, prefix)` makes a temporary folder and removes it when the test ends. `tempPack(t, { name, agents })` opens a disposable Pack in one, creates the named agents, closes the database and removes the folder afterwards, and offers `reopen()` for restart cases. Use these instead of a per-file `mkdtempSync` and cleanup.
- `npm test` and `npm run test:server` build one empty Pack database per run (`tests/fixtures/pack-template-setup.ts`) and every new Pack in a test process starts from a copy, about 6 ms instead of 65 ms. Running `node --test` on a file directly climbs the whole schema ladder and gives the same result. `tests/pack-template.test.ts` compares the two. Only tests set a template; the runtime never does. The same setup turns on Node's compile cache in the system temp folder, so test files stop recompiling the runtime; set `NODE_COMPILE_CACHE` to put it elsewhere.
- `tests/fixtures/wolfpackd.ts` starts a real daemon; `tests/fixtures/headless.ts` forks the runtime with a scripted broker.
- `scripts/proof/desktop.ts`: `tempRoot(prefix)` and `launchDesktop(profile, env)` start the desktop app hidden in an isolated profile, from the checkout or from `WOLFPACK_APP`.
- `npm run proof` lists every `scripts/*-proof.ts`. `npm run proof -- <name> [args]` runs one. A proof with a `proof:<name>` script keeps its own build steps; a new proof needs no `package.json` entry and builds first unless you pass `--no-build` (add `--peer` to build the peer first).

## Workshop and execution reviews

Open **Workshop** in the sidebar and choose the Wolfpack source checkout. Create a separate Workshop or explicitly migrate an existing Pack. Migration uses its existing database, homebase settings, agent identities and conversations. The checkout’s `AGENTS.md` applies alongside any custom brief. Regular Packs and Workshop use the same runtime.

**Workshop → Auditor** checks each configured homebase once a day while the daemon is running and Workshop is active. Packs that share a folder share a result. The audit records evidence for lockfile overlap, known caches, scratch directories, root patches and retained Wolfpack builds. Auditor posts changed results in chat and the Workshop inbox. Open the **Homebase audit** side app from the pinned app or a chat update. **Scan now** posts a fresh chat summary, and **Review findings** lets you prepare a cleanup draft in a selected Pack chat. The automatic checks only read folder metadata. Run `node --test tests/homebase-audit.test.ts` for coverage and `npm run build && node scripts/homebase-audit-proof.ts` for the desktop flow.

Dexter monitors every Pack where an agent looks after a pull request, while the daemon is running. **Workshop → Dexter → Improvements → Activity** shows each Pack, its last scan, findings and diagnoses. The monitor starts automatically and can be paused by Pack. Every minute it checks managed watches for three consecutive read failures, repeated completed or blocked repair attempts on unchanged evidence, or a poll overdue by at least 15 minutes and two poll intervals. It uses operational counts, timing, repair strategy and tool outcome categories. The source Pack keeps PR contents, credentials and chat transcripts. External dependencies stay in Activity. For a defect in Wolfpack’s own watch or repair code Dexter assigns a Workshop engineer, wakes the source watch after the engineer finishes, and tracks the result in Activity. The source worker checks previously blocked suites on the current PR head. A handled report requires a fresh, complete GitHub read showing zero unresolved review conversations. A confirmed recovery appears in Dexter’s chat and the Workshop inbox once. Run `node --test tests/workshop.test.ts` to exercise it.

Once an hour, the Workshop janitor (`runtime/workshop/janitor.ts`) expires Dexter queue entries that can no longer move. It expires two kinds of entry, both untouched for seven days. The first is a source verification whose watch has ended or is gone, in a source Pack that is online. This covers a verification with a replay blocker, and an engineering ticket whose engineer finished after the watch had already resolved, which can therefore never hand back for verification. The second is a submitted review whose task is still `interrupted` or `blocked` after its retries are used. An expired entry is not a pass: the replay never ran and the review never finished. Each closure is written to `improvement_log` with its reason. Each sweep that closes something posts one summary to Dexter’s chat and the Workshop inbox, and a `janitor-sweep` Activity row with the counts. Run `node --test --test-name-pattern=janitor tests/workshop.test.ts` for coverage.

**Workshop → Improvements → Crew feed** lists what the Workshop crew did, newest first, in plain words: published habits, app updates, PRs seen through, engineering fixes, autopilot reviews, scouted skills, habit tidying and therapy changes from member Packs. `runtime/workshop/crew-feed.ts` builds the read-only `workshopCrewFeed` command, `ui/agent-apps/CrewFeed.tsx` renders it, and `wolfpackctl workshop feed` prints it. Run `node --test tests/crew-feed.test.ts` for titles, ordering, paging, filters and name resolution.

For hands-off reviews, open **Workshop → Improvements → Inbox → Autonomous reviews** and select a Pack. This activates the bundled seed if it is still a draft. While Wolfpack is running, Dexter reviews newly completed direct assignments from that Pack, publishes useful Pack or agent skills, and posts releases in his chat and the Workshop inbox. **Activity** records routine decisions and interruptions. Uncheck the Pack to stop automatic sharing and cancel outstanding automatic reviews. Skills can be disabled or reverted independently.

Sage runs in the background for the same subscribed Packs. After a quiet period, it reviews a small batch of completed one-to-one conversations for durable preferences and owner-confirmed lessons. A saved revision informs the addressed agent’s later personal chats and appears in Sage’s chat and the Workshop inbox. Use **Undo memory update** on the inbox receipt to restore the prior guidance. The cursor advances when the review completes, and each pass reads the current evidence again. This follows the background reflection and versioned memory patterns in [Letta’s memory documentation](https://docs.letta.com/configuration/memory#dreaming) and [Letta Code’s reflection agent](https://github.com/letta-ai/letta-code/blob/main/src/agent/subagents/builtin/reflection.md). Run `npm run build && node scripts/workshop-memory-proof.ts` to exercise a review and undo through the desktop app in a disposable profile. Add `--account` to run Sage with your signed-in Codex account.

In the same panel, **Skill scout** can run once or daily while the daemon is running. Dexter compares the Workshop catalog with public GitHub sources and recent X posts from Birdclaw’s signed-in xurl transport. A new draft appears in Workshop Good News with its source. **See it in action** shows Dexter applying the saved revision to a synthetic example with no tools. Where the example has expected results, the card also shows whether they matched. Exact duplicates of an active broader procedure can be disabled in subscribed Packs and restored from version history. The panel shows whether X search needs a connection.

In a Pack subscribed to autonomous reviews, Dexter watches failed scheduled issue assignments. The next occurrence checks whether the issue still needs work. Two failed occurrences for the same issue send the runtime problem to Workshop Engineer. A delivery update appears in Dexter’s chat and the Workshop inbox when the recipient receives the issue brief. Run `node --test tests/chat-routines.test.ts tests/workshop.test.ts` to exercise the schedule, recovery and notification.

The schema, review authorization and scope resolution live in `runtime/workshop/`. Owners submit reviews through `ui/ReviewExecution.tsx`. Workshop home and the Improvements drawer share `ui/agent-apps/SkillDecision.tsx`. The dashboard attributes lesson outcomes to the opened version’s author in `runtime/workshop/progress.ts`. Run `node --test tests/workshop{,-home,-progress}.test.ts` for the runtime checks and `npm run proof:workshop` to exercise the review controls and restart in a disposable Electron profile. With a signed-in Codex account, run `npm run build && node scripts/dexter-autonomy-proof.ts` to exercise automatic publication, quiet reviews and the unread indicator using fixture assignments and the real model.

### First execution review

Dexter reviewed Rivet’s implementation of Wolfpack issue #18, where 11 of 19 tool calls failed before Rivet verified the change. In a disposable Workshop, the owner review flow revised and approved Dexter’s proposed Pack skill, `verify-desktop-renderer-change`.

Two fresh engineers then received the same verification assignment with matching desktop access. Both rebuilt the renderer and passed all four native attachment checks. Cedar completed the baseline in four tool calls and reported a screenshot ID. Elm loaded the skill, used eight tool calls including the outcome report, and tied its screenshot to renderer build `aa501278bfb8`. An earlier pair lacked the desktop grant and could only verify the build. The successful pair demonstrates one improvement in verification evidence at a higher tool-call cost. Dexter reviewed Elm’s execution and recorded that no further change was warranted.

Conversation models inherit agent, Pack and global settings in that order. A model override uses the existing provider for the conversation. Set the global model ID with `WOLFPACK_CONVERSATION_MODEL`. Start Wolfpack with `WOLFPACK_FAST_CONVERSATION=0` to use the previous routing for future messages while keeping accepted work and its history.

For a Claude Code trial, install Claude Code on the macOS daemon host and sign in with `claude auth login`. In a conversation's model picker, select **Claude Code**. Choose the CLI default, a moving alias, or an exact version. Wolfpack reads the main picks from Claude Code and checks additional versions with the host's signed-in CLI when you save a work model. An exact binding requires the CLI to acknowledge that version before Wolfpack sends the prompt. Wolfpack supplies the authorized conversation and task context and executes allowed Pack tool requests itself. Claude can read owner image attachments, approved Mac window captures, and the latest observation of an approved Chrome tab. Keep the app window or Chrome tab shared while Claude reads it. Choose another image-capable provider for image results from other tools.

To verify a provider switch, use a disposable Pack and start a synthetic task that asks for an owner answer. Switch models while the question is open, submit the answer, and check the same task and root for the exact provider in its new segment and for the reply saved in the originating thread. Switch back and ask for the last reply in the same chat. A picker label alone only proves that the selection was saved.

In **Agent details → Setup → Conversation tools**, choose **Execution first** for direct messages that should start a tool-enabled worker. Workshop Engineer uses this mode by default and inherits an operating brief to inspect the actual machine and project. **Fast chat with local inspection** lets the conversation use permitted command discovery, project context and indexed homebase reads, then hand off the same request when a worker is needed. Run `npm run build && node scripts/conversation-tools-desktop-proof.ts` to verify both modes with a disposable Pack and a scripted provider.

For a serial backlog run, send the lead a plain-language request in their personal chat. For example, send “Close all open GitHub issues one at a time with Bolt. Triage each issue, open PRs against main and merge them when the required checks pass.” The current open issues are recorded as a batch. GitHub closure advances the queue, and blocked items are reported for follow-up. Stop the task to end its dispatch and revoke merge authorization created by that batch.

Choose **Build up to 10 at once** on the backlog card to keep new builds moving while GitHub reviews earlier PRs. Open the lead builder’s chat to see its **Builds** card with active work, issued PRs and retries. Each build uses the lead’s profile in its own task, provider session and PR checkout. The backlog picks up newly filed GitHub issues on its next poll while it remains active. Toolkit calls wait for capacity while a slot stays available for regular Pack work. The same merge consent and required checks apply to every PR.
