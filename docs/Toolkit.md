# Pack Toolkit

For symbol navigation, structural edits, library documentation, browser tests and static scans, see [Pack coding tools](CodingToolkit.md).

Open **Workspace tools → Toolkit**. Tools shows a live overview. Expand a capability to inspect or test it. Choosing a homebase starts shared search and repository graph indexing in the background. Removing its source turns off automatic enrollment for that homebase. **Index homebase** enables it again. Wolfpack keeps approved sources current. The agent selector sets the membership used for tests and memory browsing. **Settings** has independent Pack enablement and agent permissions. The agent’s right sidebar shows inherited operations, effective access, the active chat backend and recent activity. A new member receives the current Pack configuration on its first turn.

## Open everything that is switched off

Ask a Pack's Alpha in your own chat to open permissions, for example `Open every permission in this Pack`. The Alpha uses `team.access` to show one card with the exact tools that are off and who they are off for. **Open all and continue** opens those settings and hands your tap back to the Alpha, so the work picks up again.

- A card opens only what it lists. Nothing opens when it is shown, and a tool you close afterwards cannot be reopened by an older card. Cards expire after seven days.
- It covers tools switched off in that Pack, for the whole Pack or one agent. It does not sign in to a service, change another Pack or grant a person access.
- Only the current Alpha can show a card, and only the signed-in owner can use it. Scheduled and read-only work cannot.

Run `node --test tests/access-proposals.test.ts` for the rules. After the desktop build, `node scripts/access-desktop-proof.ts` checks the card, the tap and the continued chat.

## When a tool is refused

An agent that Wolfpack refuses calls `workshop.permissions` with `request`. The answer comes from the refusal Wolfpack recorded, not from how the agent or the owner worded it.

| Why it was refused | What happens |
| --- | --- |
| The tool is off for this agent | It is turned on if the owner’s own words in this job clearly ask for exactly that. Otherwise the owner gets one card with **Turn it on** |
| The tool is off for the whole Pack | One card with **Turn it on for everyone**. Words alone never change a whole Pack |
| The service isn’t connected, another service refused, or the job isn’t allowed to use the tool | The agent gets the reason and who can fix it |
| The owner said no, or asked to hold access changes | It stays off, and the agent doesn’t ask again |
| Wolfpack itself failed | Latch gets the recorded fault and can send it to Workshop engineering |
| Nothing was refused | The agent is told so. No case is opened |

- Turning on access for one time, until a date or under a condition gets a card, because the switch stays on.
- Words from before the last time the tool was switched off, or more than 24 hours old, need a fresh yes.
- Messages in Telegram, groups and Slack channels can’t turn a tool on.
- After a checked fix, Wolfpack resumes the blocked job once, also after a restart.

`runtime/authority/refusals.ts` holds the refusal codes, `runtime/authority/grant.ts` the decision and the card, and `runtime/workshop/permissions-cases.ts` the case and the resumed job. Run `node --test tests/permission-request.test.ts` after a change. After any change to the wording in `grant.ts` or `reader.ts`, also run `node scripts/grant-eval/run.ts`. `node scripts/permission-scorecard.ts <packs directory> --replay` reads live Packs without changing them.

## Open and close routes with Latch

From a signed-in owner chat with Chief or Latch, send a standalone instruction using the exact Toolkit IDs, agent and Pack. For example, send `Open routes pack.query, pack.schema for Rook in Widgets`. To remove one, send `Close route pack.query for Rook in Widgets`. You can use IDs for members and Packs with ambiguous names. Enabled extension tools and mounted source IDs also work.

Latch checks the selection against the original owner message. An attachment or forwarded message can help identify a failure. Only the instruction selects routes. Each change stays with that member. Pack restrictions, assignment rules, provider access and operating system permissions still apply. A grant receipt confirms the local setting. Check the original operation for proof that it worked.

To give Scout live plugin reads, send `Open routes workshop.plugin_catalog, workshop.plugin_inventory for Scout in Workshop`. The two Workshop tools use the server’s catalog and installed plugin inventory from a private owner chat or an owner-created scheduled run. They omit settings and source locations and cannot modify plugins. Latch records each successful read separately. After revocation, opening a read again requires a new owner request.

## Set up a Pack

1. Open **Sources → Add source** and select a project folder or text document in the native picker. Choose the project directory containing its package manifest for code and documentation queries. The Knowledge Vault is included automatically. **Include shared memory** adds active Pack decisions and procedures to hybrid search using each member’s effective memory permissions. Personal chat history is opt-in and remains private to its membership. Image artifacts can contribute their labels to search.
2. For semantic search, start local Ollama with an installed embedding model such as `nomic-embed-text`. New Packs automatically select an installed, local-only embedding model. In **Toolkit → Settings → Local search**, choose **Automatic**, a specific installed model, or **Keywords only**. Previously configured Packs retain their selection. Search and indexing use the same Pack setting. The provider verifies the installed model digest and rejects remotely hosted Ollama models. Keyword search also works offline.
3. For browser verification, run a dedicated local test app and enter its exact `http://127.0.0.1:PORT` origin in **Settings**. Enable interaction to allow button clicks, text entry and form submissions on that origin. Install Google Chrome or the Chromium build for Playwright 1.65.1 on the host. A read-only visit needs only the origin.
4. **Memory → New memory** records a decision, constraint, attempt, procedure or handoff. Choose shared or private explicitly. Corrections and supersessions need the current version. Promoting a private entry copies its selected version into a new shared entry. Older private versions remain accessible to the original membership.
5. For optional Sentry issue metadata, request a **toolkit.sentry** secret in an agent’s chat, save a token with event-reading permission and approve its Pack use. Select that reference and one organization/project in Toolkit settings. Authorized members can then read issue IDs, counts, levels and timestamps. Only Electron’s broker opens the sealed credential. Clear the connector to disconnect the project, or revoke its grant in Secrets. The adapter uses the [Sentry project issues API](https://docs.sentry.io/api/events/list-a-projects-issues/).

**Tools → Test** uses the same provider dispatcher as agent sessions. Activity distinguishes owner tests and agent calls. Source results carry a file hash and line. Open a hit to inspect it or reveal the verified original in Finder. Browser calls attach a masked viewport screenshot and a structured accessibility and event report. Open evidence in **Activity**. Tests have separate browser contexts from agent runs.

## Find tools during a task

Agents receive the tools they use most often when a task starts. In a session with more tools, `tools.find` searches the tools available for that turn. Search by intent or send an exact tool ID to get its full input schema. `tools.call` runs the chosen tool with the same permissions, call budget, and activity record as a direct call. Narrow sessions can present their whole tool set directly. Native Codex keeps discovery registered so a resumed chat can reach the tools granted to its current task.

An active Codex task can continue with the tools registered when its session began. New tasks use the compact tool set and can work from the saved chat history.

## Watch Pack knowledge grow

Open **Pack menu → Knowledge graph**, choose **Graph** in the Toolkit, or search for “graph” with **⌘K**. The Pack builder also links here during indexing. The graph reads committed changes every two seconds while you watch. It does not start model turns.

Select a node to inspect its relationships. A vault note can link to another note, a shared decision connects to its author, and an agent can cite a current note. Select **Open shared note** or **Open memory** to read the record. Search narrows the displayed neighborhood, drag the background to pan, and use **Fit graph** to return to the overview.

Live job counters show how many paths a running index has processed. Its newest indexed files appear as each batch commits. Each indexed directory gets its own revision-matched graph. Wolfpack resolves local imports, imports eligible relationships from Graphify files, and infers file similarities from local passage embeddings. Similarity is an approximate nearest-neighbour result. It does not establish that either file calls the other. The graph shows the imported graph’s declared commit alongside the indexed checkout. Missing commit metadata is labeled unknown. The separate Pack builder snapshot records the audit used for team recommendations. Inferred imports and project-supplied confidence labels are identified in the relationship details. The graph shows a bounded neighborhood for large repositories. Source permissions apply to the selected membership. Private notebooks, private memory, personal transcripts and Secure Vault contents stay outside the graph.

## Start a recommended team

Review the Pack builder’s proposed roles and first assignments. **Start their first assignments** is selected initially. **Add and start** queues each selected agent’s reviewed assignment once. Pausing the Pack leaves the assignments queued across restarts. Resume the Pack to run them. Clear the checkbox to recruit now and start individual assignments later.

## Operations and coverage

On a Mac, `computer.run` commands that may write the homebase have the internet and localhost. A service that listens on a socket file, such as a container engine or a local database, is reachable only when that file is in the homebase, its Git folder or the command's temporary folder. The same service on a localhost port works. These commands can also listen on a socket file in the homebase or their temporary folder, which tools such as `tsx` need, but not in a Git folder.

Sandboxed commands reach only the macOS services they need for name lookup, certificates, watching files and running Chromium. Other apps and services on the Mac do not act for them. `pgrep` and `pkill` are refused because they show what every process was started with: keep a process's number and use `kill`.

On a Linux host with Bubblewrap, `computer.run` accepts `location=inputs` with stdin or permitted revision-pinned files. It runs installed system commands offline with a fresh temporary directory. Output can be returned to the conversation. Persistent homebase commands and `workspace.edit` continue to require the macOS workspace sandbox.

When a call fails, its `outcome` and `summary` say why. `limited` includes a spent GitHub request allowance and when it resets. Rejected inputs name the field and the rule it broke, never the value. Unexpected failures name their kind, such as a timeout, a lost connection or an internal error, and the server log records where they came from as `tool.fault`.

When an agent runs a test, type, lint or build command with `computer.run` in the homebase, Wolfpack keeps a check receipt: the command, its result and a fingerprint of the project files. Agents working on the same request see each other's receipts, marked `unchanged` or `changed since`, so a passing check need not run twice. Only a direct command counts. A standard system path such as `/bin/sh` runs as the plain program name, `npm test` sent whole as `command` runs as `npm` with `test` as its argument, and any other shell line runs as `sh -c` in the same sandbox. Exit code 0 from a shell pipeline, a run that changed files, or a run with no tests is never reported as passed. Files ignored by Git are not part of the fingerprint. Recipients need access to `computer.run` and the same sources. `github.pull_request` checks do not create receipts.

Wolfpack also observes outside content. When an agent reads text that people or systems outside the Pack can write (GitHub threads, mail, calendars, files, web pages, social posts, connected chats, monitoring, plugins or a guest's message), the job is labelled with the source and its link. Later actions in that job, such as an edit, a message or a publication, record which sources came first. Labels follow handoffs, replies and resumed sessions. This is observation only: nothing is blocked and agents are not told. It cannot tell your own GitHub comments from someone else's, and it shows what an agent had read, not what caused the action. `scripts/harness-report.ts` prints the totals.

| Category | Operations and provider | Boundaries |
| --- | --- | --- |
| Discovery and search | `toolkit.list`, `knowledge.search`, `source.read`. The host fuses lexical and local embedding ranks over permitted chunks. | Filter by source, extension or modification time. Disk sources index supported text files up to 256 KiB each. Current results are rechecked against disk. A disk source indexes its working tree. When the indexed branch has an upstream and is behind it, results add `freshness` with the commit count and last fetch time. The agent’s instructions and the Toolkit overview show the same lag. Wolfpack never fetches or pulls. Hidden paths (except the root `.github` directory), dependency/build outputs, credential files, symlinks and hardlinks are excluded. Images contribute metadata. There is no OCR or external reranker. |
| Computer | `workspace.edit` applies a unified diff to the mounted homebase. `computer.tools` discovers installed programs and `computer.run` runs commands, including local `git` (commit, branch, checkout, merge, rebase, stash, deleting branches) in the homebase and, when the homebase is a worktree, its repository. On a Mac these commands cannot change that repository's Git settings, hooks or attributes, the files its settings include, or the folders of its worktrees and submodules, so commands can't add or remove those. An agent that may edit the homebase can ask `workspace.edit` for one Git worktree of its own with `worktree=add`: a folder in `.worktrees` on a new `agent/` branch, starting at `from` or the current commit. Git ignores the folder. Asking again returns the same worktree. `worktree=remove` refuses while the worktree has uncommitted changes, unfinished merges, commits on no branch or another repository inside it, and it never deletes a branch. All jobs and side quests of an agent share that one worktree, so `worktree=add` says when another open job was given it, and `worktree=remove` refuses until no other open job was. Files Git ignores, such as build output, go with the folder. New repositories inside the homebase have no such limits, but Wolfpack takes one out of the Git index again if a command adds it there, and says so; its files stay. The project's own submodules stay in the index. So does an inner repository that was in the index before the command, and its settings are then protected like the project's own. `workspace.push` pushes a committed local branch to the Pack's GitHub repository with the signed-in GitHub CLI and can open a PR with `title`, `body` and `base`. | Agents can edit by default in owner chats, scheduled chat assignments and assigned teammate work. Remove **Edit homebase files** from an agent’s kit for read-only local commands. Source grants apply to everyone in the conversation. A command result records whether it ran in the persistent workspace or temporary inputs, and whether writes were permitted. Agents can create and clone Git repositories anywhere they can write, with their own settings and hooks. In the homebase's own repository, commands can never write `config`, `config.worktree`, hooks, `info/attributes` or gitdir pointers, so an agent cannot plant code there that git runs outside the sandbox. Above the homebase, commands can read one kind of file: a `package.json` in a direct parent folder, which Node needs to run scripts. They can't change it, list those folders or follow a link from it. Commits use the owner's global git name and email. `workspace.push` is available in owner chats and assigned teammate work, never in read-only tasks, scheduled runs or external conversations. Its pushes run outside the sandbox with hooks disabled, so agents never see the GitHub token. A rejected push returns `conflict`; `force=true` uses a lease. A push to the repository’s existing default branch is refused, forced or not, and so is any push while GitHub can’t say which branch that is. The first branch of an empty repository can still be pushed. |
| Repository and registry | `github.run_workflow` starts a GitHub Actions workflow on the default branch, such as a deploy or rollback, after the owner approves that exact run. The card shows the workflow, commit and inputs. One yes, pressed or typed, starts one run, lasts six hours and stops working if the branch moves. If a typed answer isn’t a clear yes, the card stays open and says why. `github.repository` with `job_log` reads the log of any finished job with secrets removed. For a check from another GitHub app, it reads the report that app left. The same tool reads files at a branch revision, the latest commit of one branch or all of them, workflow definitions, Actions runs, individual jobs with unsuccessful steps, deployment environment review rules and branch/tag patterns, and available Actions settings. Omitted policy fields are reported as unknown. In personal chats, `github.issue_update` lets an agent post to issues and pull requests, submit a comment review, open an inline thread at a specific revision and line, reply to a review thread by permalink, and close homebase issues. An explicit URL selects the repository and a #number uses the homebase. Confirmed comments appear with a link in chat. Agents can use `chat.suggest_actions` to offer one to three follow-up requests. Selecting one sends its text as a new owner message. The connection test only reads the tracker. `npm.trust` reads registry trusted publishers for a package in the homebase. | GitHub uses the signed-in `gh` account and the homebase Git remote. Some settings require repository administration read access. npm uses the local account and the public npm registry. Both tools report unavailable access explicitly. |
| Code | `code.inspect`. The TypeScript 5.9.3 language service resolves definitions, references, types, implementations, incoming calls and module imports. | JS/TS source snapshots include unsaved-to-Git changes already on disk. Results include the worktree revision and available branch/commit identity. Only approved files enter the compiler host. External declarations, project-specific aliases and other languages have incomplete coverage. |
| Memory | `memory.search`, `memory.write`, `memory.update`. Pack SQLite stores authorship, source invocation, history and visibility. A search of several words finds memories containing any of them: the exact phrase first, then the most words matched, then matches in the title. | Private records are eligible only in the member’s personal scope. Explicit promotion requires write permission. Transcripts and working notebooks have separate storage. |
| Documentation | `docs.lookup`. Reads the declared npm dependency, package-lock resolution when available, installed version and bundled README. | Returns an excerpt, selected and installed versions, file hash, retrieval time and package link. Missing coverage or a version mismatch is visible. Remote documentation catalogs and other package ecosystems have no adapter in this release. |
| Diagnostics | `diagnostics.query` and `diagnostics.issues`. Uses actual task events, tool traces, local runtime information and optionally Sentry. | Task/segment IDs establish local correlations. Error descriptions are allowlisted. Sentry can filter by a supplied release. An unconfigured local deployment or an absent remote grant reports setup required. |
| Browser | `browser.verify`. Playwright Core 1.65.1 and Chromium. | Session-specific cookies and pages. Restricted to one owner-approved loopback origin. Redirects, sockets, downloads and service workers are blocked. Evidence includes page structure, HTTP status, console/page error occurrences and failed requests. It excludes raw network payloads and browser storage. |

### Run an issue backlog

In the triage agent’s chat, ask to close the repository’s issues with a named builder and merge the PRs once verified. **Issue backlog** shows the queue and **Details** holds blockers and the repository’s Sentinel and Sentry settings. **Build up to 10 at once** opens separate builder sessions. An interrupted build gets one automatic recovery attempt after Wolfpack checks recorded branch and PR activity. A builder who loses access can be replaced by an engineer who already has the required grants.

The triage agent reviews the exact PR commit and attaches the result of an isolated test. A new commit requires a fresh review. Confirmed findings return to the builder on the same PR. GitHub’s required checks and reviews still apply. The backlog updates in place, and chat announces closures after GitHub verifies them.

In the lead builder’s chat, **Enable fast builders** turns on split assignments for the repository. Small independent fixes go to separate builder sessions with lower reasoning effort on signed-in Codex. Complex work stays with the lead builder. Fast PRs need the lead builder’s test and approval on the current commit before triage can review. Triage sends requests for changes to the lead builder on the same PR. The **Builders** panel shows each worker and the active review stage. **Disable fast builders** applies to future assignments.

### Work on a pull request

`github.pr` covers one existing pull request from a first look to a pushed fix. Wolfpack remembers the commit, the saved edits, the review comments and the page positions for the job, so an agent never passes them back.

| Action | What it does |
| --- | --- |
| `status` | Says what blocks the merge and numbers the checks and open review comments |
| `log` | Shows the end of every failing log, or one check's log when `check` names it. `find` filters lines |
| `read`, `diff` | Reads a file or folder on the pull request, or its changes. `fromTarget` reads the target branch |
| `try` | Tests edits on a copy and saves them. Nothing is published |
| `push` | Publishes the saved edits as one commit |
| `reply` | Answers a numbered review comment. `resolve` closes it |
| `rerun` | Retries a failed check on a pull request Wolfpack watches, with the reason the change did not cause it |

`more=true` continues a log, file or diff. `mergeTarget=true` merges the target branch in, and `format=true` fixes formatting.

A merge can be settled over several `try` calls. Each one saves its choices and lists the conflicts left. `takeTarget` takes files as they are on the target branch, `takePr` keeps conflicted files as they are in the pull request, and `edits` resolve the rest or build on a side already taken. Every try says which changes a choice drops and what the pull request still changes compared with its target. Only `try` accepts sides, so the loss is reported before a push. Protected files, such as workflows, accept only the target's unchanged version. Any other version needs a person who can push to the branch.

When a teammate finishes assigned work with unpublished edits, their answer to the lead carries the draft's id in `savedDrafts`. The agent that assigned the work can check that draft with `fromDraft`, with its own permissions: later in the same private chat, in the main chat after the side session that assigned it has returned, or in another side session of that chat. A stopped session, a cancelled assignment, another agent, or a chat that others have since joined cannot use it. If the code has moved, the answer names each edit that no longer fits. Using a draft approves nothing. A draft made on the target branch can also finish an existing pull request, with `mergeTarget=true`. The tests run again before anything is published.

`try` runs each chosen test the way the repository does. It finds the package or root script that covers the file, installs the locked packages, builds what the test imports, and uses that script's runner: `node --test`, `tsx`, Jest or Vitest. Tests run on macOS in a sandbox with no network, no credentials and no writes outside the copy. A test that needs a database container, or a pull request that changes the dependency lock, is listed as **Not run here** and left to CI. It never counts as a pass, and merging the target branch still needs one test that passed.

Before `workspace.push` or a `github.pr` push publishes a version, Wolfpack runs the changed packages' own type checks in the same kind of sandbox: `typecheck` or its equivalent, and `test:types` where a package has one. New type errors come back with their file and line, and nothing is published. Errors the base branch already has never hold a push. It is a warning, not a gate: pushing the same version again publishes it, and the result names the errors. Checks run one at a time. If a check can't run, or takes over 20 seconds with its install and builds, the push goes ahead and the result says the types were left to CI. Comparing errors with the base branch may take a minute more. A package that is too slow is skipped straight away for a day, or until the lockfile changes. A `git push` run as a command is not checked. `node scripts/push-type-failures.ts PACKS_FOLDER` counts pushed versions that later failed CI on types.

Each step runs as the existing GitHub tool, with that tool's permission check, limits and receipt, under the `github.pull_request` grant. `try` and `push` change nothing until the job has looked at the pull request, and a push is refused if the branch has moved since. `github.pull_request`, `github.issues`, `github.repository` and `github.issue_update` still work on their own.

### Point at something on your Mac

Press **⌘⌥Space**, choose **Computer → Point & Chat**, or start from **Attach → Point & Chat** in a chat. Click an accessible item, or press Return at the pointer. Wolfpack adds the selected label and app to a draft where you can choose an agent. Press Escape to cancel. Choose **Computer → Select Screen Region** if the agent needs a picture. The macOS selection appears in the draft before sending.

**Computer → Computer Access** opens the Accessibility setup. Picture capture uses the Mac’s Screen & System Audio Recording permission when required by macOS.

### Use Grok Bot from a personal chat

Open Grok Bot from Applications and send your request from an agent’s personal chat in Wolfpack on your Mac. Approve **Share once** or **Remember for this chat** when the agent requests the visible Grok Bot window. Remembered access lets that chat read visible text and independently toggle the sidebar or conversation details. Other controls still require confirmation on the Mac. **Computer → Computer Access → Forget all Grok Bot access** clears the remembered choices. Start with “Open Grok Bot’s conversation details and tell me what changed.” To draft or send a message, name the Grok Bot conversation and give the agent the text. Wolfpack checks the composer and exact text before sending. If the composer already contains a different draft, Wolfpack leaves it intact. If a submission is uncertain, check the Grok Bot conversation before trying again.

### Native desktop verification

Add **Verify the Wolfpack desktop** to an engineer’s kit in Agent details. Each membership opts in separately. The agent builds the renderer in the indexed Wolfpack homebase, calls `desktop.verify` for a baseline, edits and rebuilds, then calls it again with the baseline capture ID. To verify a built candidate in a checkout within the authorized homebase, pass its relative `directory` and reuse that directory for the comparison. The capture records the directory and actual renderer digest. The tool runs the built renderer in an offscreen Electron window at 1000 × 720 and 100% zoom. When the authenticated owner asks to see or open the local build, set `showPreview: true` to open a clickable **Wolfpack Preview — sample data** window after the native capture and grant recheck. The same authorization follows a verified Chief handoff. The window opens after the walkthrough passes and closes if the broker cannot confirm the reveal. A failed walkthrough retains its diagnostic screenshot. The window uses the isolated fixture and its existing renderer sandbox. A new preview replaces the previous one; the owner can close it from the Mac window controls. Use `scene=task-activity` to inspect the seven-row activity feed and exercise its View task link. Its disposable Pack contains Scout and Rivet. The built-in sidebar check clicks Rivet, checks the selected chat and measures the wolf and its button. For a sent PNG, caption and text file, use `scene=sent-attachments`. Capture it before editing even when the preview check fails, then compare after rebuilding. The `project-library` scene exercises document selection, the agent’s reply, its citation, and refresh after a file edit in a disposable native Pack. For a different screen, supply `flow.buttons` with up to six exact button names and `flow.heading` with the expected heading. A comparison replays the baseline flow.

Open the report and PNGs in Toolkit → Activity. Each capture records the renderer build digest. When opening a new homebase PR, pass the comparison ID as `desktopProof` to include both PNGs in its branch and embed them in the PR description. These images document local builds. Pack data, account connections, native system dialogs and backend mutations are outside the fixture.

### Agent-initiated consultation

Use `toolkit.check` with a tool name and its exact input to inspect the current assignment’s grants. For `team.consult`, the check validates the same handoff as sending. Each `member`, including those in `additional`, accepts the teammate’s stable member ID or a unique case-insensitive display name from the available roster. If an issue lookup is missing, `repair: true` reads the selected issue and checks again. Sending the handoff also performs this lookup when needed. External providers verify their own permissions during execution.

Set `team.consult` mode to `assign` to continue independent work. Each worker’s report resumes a separate follow-up on the lead’s original thread. The default mode, `ask`, waits for the requested answers. Repeating an identical background assignment on the same lead task reuses its receipt.

Dexter can use `workshop.activity` in Workshop to read subscribed Packs’ operational snapshots and numbered events, including task changes, delivery receipts, tool failures and miniapp operations. To resume, pass the Pack ID and the last sequence in `after`. When `resync` is true, read the returned snapshot and resume from its `snapshot_seq`. The owner can inspect the same feed under Improvements → Activity.

The feed also returns `problems`: one report per fault, built from the failure kind the host records for each agent tool call. Each report holds the operation, class, member, occurrence count, first and last sequence, suggested recovery and whether a later success can settle it. Error text and tool input stay in the source Pack.

When an agent calls a tool, the host records the call's scope: a keyed digest of the tool and its normalized input. The key never leaves the source Pack. Failures are grouped by operation, class, member and scope, so the same tool failing on two targets, or for two members, makes separate reports. A report closes only when the same member makes the same call and it succeeds. A later failure starts a new episode.

| Class | Host failure | Workshop action |
| --- | --- | --- |
| `transient` | rate limit, timeout or temporary condition | Report only; investigates after 3 failures in one episode |
| `unconfirmed` | effect could not be confirmed | Report only; investigates after 3 failures. Read the destination before retrying. A later success settles a read, but an uncertain write stays open. |
| `dependency` | `setup_required` connection, credential or resource | Report only; investigates after 3 failures. Asks the owner only for a setup step only they can take. |
| `runtime` | unexpected runtime exception | Queues one investigation at once |
| `grant` | Toolkit grant or scope denial, per member | Report only. Access is unchanged and the owner decides. |
| `unverified` | no failure receipt or no recorded scope | Report only; nothing is inferred and a later success does not settle it |

Agent input errors aren't reported. Calls recorded before scopes existed are unverified. A handoff without a diagnosis code becomes a quiet `team.consult` report instead of a blocked investigation. If it has a correlation, the recipient's receipt settles it. Miniapp calls keep their own investigation path. An investigation still queued when its operation recovers is cancelled silently. If one had already started, Dexter posts one recovery update. Workshop never opens an owner question for a report.

`team.consult` is available during ordinary owner requests in a personal chat. The owner can ask a question without naming a teammate or marking it as a goal. The lead can consult up to three distinct Pack members in parallel. Each question pairs a short excerpt from the owner’s request with the kind of input needed. Each specialist receives their assignment through the Pack's peer transport. For a filed issue, the lead selects it from `github.issues` and sends its canonical URL as `issueTarget` with focus `implement`. The builder receives the link in its work brief and reads the current acceptance criteria. The owner can assign the queue in one message. A chat reply is optional. The recipient can edit the shared homebase and run checks with the grants available to participants. Their names appear together in the lead’s chat. Click a name to inspect that conversation. The lead replies once, with the findings, disagreements and any missing input. Choose **Finish with available replies** to close outstanding questions early. When the owner asks a named teammate to post a GitHub review, the lead opens or inspects the PR and hands off its URL and commit. The reviewer reads the diff and posts a formal comment review on that commit. The handoff records the GitHub review permalink.

For ordered work, the lead sends the first step with `mode=ask`. Each delivered answer resumes the same assignment so the lead can send the next step, including a follow-up to an earlier specialist. Use `focus=plan` to draft or revise a plan, `review` to check the result and `closeout` to deliver the final plan. Planning, plan review and closeout have read-only workspace access. Use `replyId` to attach the completed handoff result and `contextReplyId` to include a second result with the criteria or review feedback. The specialist receives the selected replies with their Markdown and links. Open **Handoff details** in the pair conversation to see what was shared. Wolfpack checks access when the lead selects each reply and again when the specialist reads it.

An assigned specialist can ask another teammate for a revision or hand a published PR to a reviewer with its commit. `team.ask_owner` posts the specialist’s question in the originating conversation and triggers a desktop notification when enabled. The result travels back to the requester.

Asking does not stop the work. The run continues with everything that does not depend on the answer. An answer that arrives during the run appears as `ownerAnswers` in the next tool result. If the turn ends first, the task waits in `waiting_for_input` and the answer resumes it, including after a restart. A task is never completed while one of its questions is open. One question per task is posted at a time and up to three more wait behind it. `github.run_workflow`, `mcp.connect` and connected tools that change something still end the run, because their answer approves one exact action.

Before a question is posted, a small model without tools reads the owner's recent messages that the agent may already read and decides whether the question needs them (`runtime/question-screen.ts`). The reader runs on the same account as the agent, Claude Code or Codex. Other providers skip it. If the owner already answered, the agent gets their exact words, which the host checks against the message. If the choice is routine, the agent decides and records it with `screened` and `choice`. Neither result approves anything: every action still passes its own check. A question goes straight to the owner when the reader fails, takes longer than 15 seconds or quotes something the owner did not write, and when the agent asks again. Blocked sources and exact-action approvals are never screened. The chat shows each one as **Settled without you**, where the owner can choose **Change this** and give a different answer.

Run `node scripts/harness-eval/question-screen.ts` to test the reader on made-up questions, and `node scripts/harness-scorecard.ts PACKS_FOLDER` to measure questions, refusals and stalled time on a server. It also counts pull request tool errors apart from tests that failed or could not run, and how CI judged pushes whose tests were all left to it. `node scripts/care-scorecard.ts PACKS_FOLDER` measures the jobs that look after pull requests: failed calls and their causes, calls per job, jobs per landed pull request and time to land.

`team.leave_message` offers a separate action when the owner names a holder for an original message. The model chooses the action. The host composes a fresh line in a separate turn and stores it with the recipient for owner-only recall. The tool accepts a holder and a label, with no field for arbitrary transcript or notebook text.

The Pack Alpha or its Chief of Staff adjusts a teammate's behavior with `team.therapy_open`, `team.therapy_turn`, `team.therapy_case` and `team.therapy_submit`, and reviews flags with `team.therapy_list`. These tools are offered only to the Pack Alpha and its Chief of Staff outside read-only tasks, and the owner applies the result. See [Agent therapy](Agent_Therapy.md).

Pack and member permissions apply to the sender and recipient. The host checks the live task lease and charges each handoff to the original job. Completed steps survive restart. An interrupted planning or plan-review step that only read evidence can retry once. Wolfpack rejects duplicate foreground handoffs and deduplicates repeated deliveries. Undeliverable specialist branches close individually.

Use `npm run proof:team-chat -- --parallel --visible` for the desktop workflow with multiple specialists. To exercise the packaged workflow end to end, run `WOLFPACK_APP=/absolute/path/to/Wolfpack.app npm run proof:team-chat -- --goal`. By default the proof uses the signed-in Codex account. Set `WOLFPACK_GOAL_MODEL` to an installed Ollama tool-capable model to use Pi. For the Codex app-server with Ollama, also set `WOLFPACK_GOAL_BACKEND=codex-local`.

## Runtime compatibility

| Backend inspected | Integration |
| --- | --- |
| Pi coding-agent and pi-ai 1.7.0 | SDK-registered typed tools bind to the executing membership and segment. Pi’s native session tree remains under its session manager. |
| Codex 0.179.0 with local Ollama | Native app-server dynamic functions. The host registers Pack functions, validates the full model response and binds reverse tool requests to the active native thread and turn. Unknown native operations are rejected. The original text-only wire path is retained for tool-free turns. |
| Codex 0.179.0 with ChatGPT sign-in | The confined native exec adapter requests a structured action. The host validates and executes it, then resumes the same thread with the result. Each continuation uses the root job’s remaining request allowance. The runtime reserves capacity for the final answer and, during a consultation, the requesting agent’s follow-up. |
| Claude Code | Discovery only. Settings detected Claude Code 2.1.333 in the desktop walkthrough. Managed Claude sessions and Toolkit execution are unavailable. |
| Gemini CLI | Discovery only. Settings detected Gemini CLI 0.42.0 in the desktop walkthrough. Managed Gemini sessions and Toolkit execution are unavailable. |
| Custom executables | Registration and discovery only. |

After a teammate answers a goal consultation, the requesting agent can use its authorized Toolkit operations to finish the assignment and reply in its own chat. Dedicated flows such as a submitted human decision retain their original execution contract. The Pack’s grants govern access across roles. Teammate messages travel through the peer transport: in-process for Packs on the same server, or an extension's transport when one is installed ([Extensions](Extensions.md)).

## Storage and lifecycle

Each Pack database stores its registry settings, grants and denials, source mounts, indexing jobs and derived vectors, memory versions, activity, evidence, profile references and access lineage. A reusable profile can create a fresh membership in another Pack through **Add agent**. Its private notebook, chats, grants, cookies and searchable sources belong to the local membership.

The host generates invocation IDs and binds the actor, profile, membership, conversation, segment and root before dispatch. Each result carries a bounded payload, outcome, provenance and evidence references. Worker-supplied identity fields fail input validation. Activity stores metadata and references. It omits tool parameters, upstream error bodies and credential values.

Each Pack runs one indexing job at a time. A restarted job reconciles the directory and reuses persisted unchanged file chunks and embeddings. Source removal cascades through the index and documentation cache. Source refresh runs in the background, with a one-minute freshness interval and explicit reindex controls. Changed evidence is rejected on read. Memory writes support compare-and-swap and identified retry receipts. Interrupted model operations are recorded without automatic replay.

Four concurrent calls are admitted per Pack. Tool calls have a 25-second deadline. The default allowance is 64 per root across child work and model changes, and the Pack owner can set it from 1 to 512. A group Build is the exception for tool calls: each Build turn, with the work it delegates, has its own allowance instead of sharing the root’s. A turn that uses it up does not stop the Build, and the chat names the limit and says what happens next. When delegated work spends a job’s allowance, the lead’s chat shows one Continue notice after the other work ends. One `team.ask_owner` call may pass a spent allowance; every other tool stays refused. A root job also gets 60 minutes of model run time, shared the same way; when either runs out in a job from the owner's own chat, Wolfpack continues it with a fresh allowance up to three times, then waits for the owner. It stops sooner if a fresh allowance finished no further step. After a dropped model connection it tries again up to three times, with a longer pause each time. A job stopped by a sign-out or a usage limit moves to an allowed backup model, or waits up to two days and continues when the plan works again. If a GitHub comment, review or new issue was cut off, the job continues, and before anything else goes to the same item or tracker Wolfpack searches GitHub for the first one. It sends again only when that search was complete and found nothing. If a command was cut off, only read-only commands run in that job until the owner chooses Retry. After a restart, a job with a cut-off command stays stopped until then. Any other cut-off write keeps the job stopped. An action that is still unconfirmed when the job ends, or is cancelled, stays on its record as unconfirmed. Wolfpack never continues a job that has an open question or approval, or that the owner cancelled, paused or wrote about after it stopped. Owner tests have a separate daily allowance per membership. The Pack owner can also adjust evidence retention (1–30 days). Revocations reject subsequent dispatch, abort affected in-flight calls and retire affected model context. Past owner-visible chat remains part of the record. A browser action already processed by the preview cannot be undone by cancellation.

## Reproduce the gates

Use Node 24.15.0 and the [developer setup](Guide.md#run-on-this-mac).

```sh
npm ci
npm run check
npm test
npm run package:mac
WOLFPACK_APP="/absolute/path/to/Wolfpack.app" npm run proof:toolkit -- desktop
npm run proof:toolkit -- semantic
npm run proof:toolkit -- pi
npm run proof:toolkit -- codex-local
npm run proof:toolkit -- codex
```

The semantic gate uses `nomic-embed-text:latest`. The Pi and local Codex gates use `qwen2.5:14b` in Ollama. The account gate uses the existing signed-in Codex client and synthetic test content. Each proof creates a disposable Pack. The integration suite uses a deterministic model for the two-member all-category journey and a real SQLite database, compiler and browser. The separate live-model gates require an actual host tool call and recovery of a random value absent from the prompt. The local Codex gate first sends a tool-free turn and then checks that the same native thread can use Pack memory.

The Sentry adapter has a tested missing-grant state. The legacy diagnostics connector requires an explicit project and Vault grant. The Pack integration can also use the Sentry CLI sign-in through the official MCP server. Native subscriptions and tooling outside the matrix have no verified orchestration tier.

### Project connections and first assignments

Agents can use `project.context` to discover the current checkout's remotes, package homepage and tracker, deployment configuration, and project environment hints. An optional homebase-relative directory selects a subproject. Recognized website settings contribute origins, provider credentials contribute provider names only, and example or environment-specific files retain their source labels. A reference to a provider does not verify a connection.

Process-level hints (labeled `Launcher`) come from `wolfpackd`'s own environment, not the Electron client's environment or an agent shell. This also applies when the desktop starts a local daemon: only variables passed to that daemon are available. Wolfpack uses these hints only when the daemon's launch workspace resolves to the Pack homebase. Project `.env` files are a separate source.

`github.create_issue` files an issue in the Pack's GitHub repository from a personal owner chat. The title and Markdown body go through the signed-in GitHub CLI. Use the returned issue number and URL as the receipt. Its connection test reads repository metadata. After an uncertain write, repeating the same title checks the remote issue marker before another filing.

`github.issues` reads issues and pull requests for a checkout through the installed GitHub CLI. Without filters it lists open issues. `state`, `base`, `head`, `author` and `search` narrow the list, 50 short rows a page, and the answer says what rows leave out. As in `gh`, `closed` includes merged. `allProjects` searches every project in the homebase that the agent may read, and names any it could not reach. Filter by label, select a configured remote, or look up an issue or pull request by number. A lookup reports the record type, state, and canonical link, including after a repository rename. Results retain the configured repository name for comparison. The CLI needs a sign-in with repository access. Pack operation permissions apply in personal chats and teammate consultations.

GitHub counts each account's requests, so wolfpackd keeps up to 128 MB of REST answers in memory (`runtime/toolkit/github-cache.ts`). A folder or file with a known Git object ID comes from there once GitHub has answered another read in the same call that needs access to that repository's code, and none was refused. Everything else is asked for again with the version Wolfpack holds, and an unchanged answer is free. Entries belong to one GitHub account and one repository. Tool permissions, path rules and redaction apply to every read, held or not. Refusals, errors, writes, logs and GraphQL answers are not kept.

A recruited agent can start its first assignment from the recommendation card or its detail drawer. The owner-approved interview and evidence references are saved with the assignment. The agent can read long briefs with `assignment.brief` in its own assignment. Opening the assignment again returns to the same chat and task. A paused Pack queues the work until resumed.

### Follow a work handoff

Open a specialist conversation and expand **Handoff details** under the question. The specialist receives the same success criteria, earlier checks, and versioned references when starting the work. Wolfpack collects these from knowledge searches, source reads and memory searches on the current task. Both participants must have access to each reference. A moved, revised or revoked reference drops out of the brief.

For a Sentry triage, the lead can pass a URL it read on the current task as `sentryIssue` with `focus=review`. The specialist gets the issue link in Handoff details and checks it with their existing read grant. Use `mode=ask` and add the other checks in the same call so their replies feed one report.

When the specialist replies, the lead resumes the original task. A Pi delegated report still has its own review step. In **Knowledge graph**, select the lead’s agent scope and a **Task outcome** to open the final reply. If the lead saves a shared decision during that reply, teammates can find the decision and see who contributed and which shared sources were reviewed. Select **Read reviewed file** on a repository evidence node to open the indexed revision. Wolfpack checks the file hash when opening it. The original personal reply stays in the lead’s chat.


### Pack integrations

Open **Edit Pack → Integrations** or **Toolkit → Settings**. Pick the agent scope for a connection test. Connections apply to new members too.

| Integration | Setup | Operations |
| --- | --- | --- |
| Sentry | Paste an organization issues URL or scoped Sentry MCP URL. Sign in to the host Sentry CLI. | Reads live issues through the bundled official Sentry MCP server. Dashboard project and time filters are retained. Pass an issue link or ID in `issue` to look it up directly. A Pack owner can append `inspectIssue=<issue-id>` to the connection URL to allow a specific issue from another project in the same organization. Searches keep the original project and time filters. |
| Sentry MCP tools | Connect an organization or project MCP URL using the host Sentry CLI sign-in. | Use `sentry.mcp` to list, describe and call the provider’s live tool catalog. Private owner assignments can use writes allowed by Sentry. Slack and read-only assignments can inspect Sentry. Results can include Toolkit evidence for images and long responses. |
| Google Drive | Install and authenticate `gog`, then select the Google account in the Pack. | Search or list Drive file metadata. |
| Bird | Configure an installed Bird or Birdclaw CLI and enter the X handle. | Read recent posts by the configured account. |
| GitHub | Select a checkout with a GitHub remote and sign the local `gh` CLI into that repository. | Inspect issues and PRs. Personal agent sessions can prepare, check and open PRs on isolated feature branches when the write operation is enabled. |

A GitHub connection test inspects the base branch. Publication additionally requires push and PR access. The PR tool checks the selected base SHA, applies exact edits, runs diff checks and any supported selected Node or Python tests, then opens or reuses a pull request. Current isolated test execution requires macOS. Source edits and Git credentials stay in the host. Existing owner requests can be retried explicitly from chat or Tasks.

### Routines and assistant connections

In a personal chat, ask an agent “Send a different joke every five minutes for the next hour.” The shared `routine.chat` tool schedules twelve normal agent replies, with the first due five minutes later. It also supports ongoing intervals until stopped. Each turn can use that agent’s current Pack tools. Ask in the same chat to list or stop a routine, or open **Routines** and select its row. Finished and stopped routines appear under **Past**. Schedules survive restart. wolfpackd runs them while its host is awake. A standalone daemon continues to run them with the desktop disconnected. After a gap, Wolfpack runs at most the latest due slot within the schedule’s window.

A run that failed can be resumed until it is out of date: once a later run of the same routine exists, or the routine has finished and the run's own interval has passed. After that, Resume is refused with the reason, and the service closes the run so the assignments list stops offering it (`staleRoutineTick` and `closeStaleRoutineTicks` in `runtime/chat-routines.ts`). Ask again if the check still matters.

Use `work.watch` for evidence-based updates that should stay quiet when the facts are unchanged. `wakeOn` says what starts a check, any one of up to eight conditions:

| Condition | Starts a check when |
| --- | --- |
| `{"on":"pull_request","watch":"<github.watch ID>","changes":["checks","review"]}` | one of the changes happens: `checks` (they all finished), `review`, `comment`, `head`, `target`, `merged`, `closed` |
| `{"on":"job","task":"<job ID>"}` | a job of the agent, or one it assigned, ends |
| `{"on":"time","minutes":30}` | the time has come, at least 5 minutes from now |

A watch with `wakeOn` makes no first check unless `everyMinutes` asks for one. The check is told what happened. Events that come while it runs give one more check. A job or a time counts once, a pull request goes on. A report can set a new `wakeOn`, which replaces the old one; without it the rest stays. When nothing is left that could wake the watch, the report’s answer, the card and **Routines → Watches** say so, and the watch stops after three days. A paused Pack ends no watch, and neither does an event the watch has not seen yet. A pull request followed in a side quest moves to the main chat with the watch and keeps merge when ready. A watch checks at most six times an hour, and a timed one that keeps finding nothing new goes on hourly. A check that ends without a report is tried again twice, within the same six an hour. That includes a check cut off by a restart during a command: the command is not run again, and the next check is told its result is unknown. `runtime/watch-wakes.ts` holds this; the conditions themselves are those of a side session (`runtime/side-waits.ts`). A condition gives no access: what the agent may not read cannot wake its watch.

Without `wakeOn`, `everyMinutes` delays the first check: 10 minutes by default and at least 5 without a linked GitHub watch. A linked GitHub watch can start that check earlier when GitHub reports a change. Each check, including Check now and GitHub wakes, requests the light model tier and runs on the provider’s light model at low effort when one is configured. Open the watch in **Routines** to pause it or edit its next run and interval. Each check can see when the last verified read began, even if a later check was blocked or failed. The timestamp helps the agent choose an overlapping search window after a gap. Each report still needs fresh receipts.

In **Routines → New routine**, choose **Sentry & open PRs** to schedule triage for a member. Choose weekdays, every day, or every hour. Hourly schedules start at the selected local minute and then repeat every 60 minutes. **Run now** starts a separate check. Wolfpack uses the member’s existing Pack grants to compare unresolved Sentry issues with identifiers and issue links in open GitHub PRs. The routine records newly flagged issues once and reads up to three of them directly for current status, impact, assignment and event evidence. Issues confirmed inactive are skipped. Unmatched issues stay pending if the PR comparison is incomplete. Each scan covers up to 50 Sentry issues and 240 open PRs and reports limited coverage. Routine history retains quiet checks and original errors. A successful retry marks its earlier chat warning as recovered.

**Pack dashboard → Outcomes** shows confirmed recent Sentry resolutions with the original issue link, provider timestamp, and reporting agent. The routine rechecks recently seen issues that drop out of the unresolved list. Agents can also record a closure by reading the exact issue’s `get_issue_activity` through Sentry MCP. Wolfpack records only explicit resolution events and keeps one row per event.

Wolfpack must be running on an awake Mac. The scheduler coalesces missed occurrences into the latest check. For weekday and daily schedules, repeated wall times run once and nonexistent times are skipped. A restarted read-only check can resume. The host records the notification in the same transaction as its receipt.

Under **Edit Pack → Assistant connection**, enable local access and copy the displayed MCP configuration into a trusted local assistant. This opt-in grant authorizes roster inspection, specialist creation, the existing frontier Pack builder and recruitment flow, and triage routine management in that Pack. The named grant file is private to the current OS account. Disconnecting disables new management calls. Keep Wolfpack running while using the stdio client. A model only making an ordinary Pack tool call does not acquire roster-management authority. Use [live messages](Live-Messages.md) to create and update a stable card from an MCP client.

Use `wolfpack_pack` to inspect the active roster, then `wolfpack_create_agent` with the agent’s role, specialties, ownership, model binding and a UUID. Retrying the same request ID returns the original membership. For a team recommendation, use `wolfpack_team_builder` to start the assessment, poll status and answer the interview, then `wolfpack_recruit_team` with the reviewed revision and specialty IDs. `wolfpack_routine` handles configuration, run history, pause, resume and manual dispatch.

**Connect signed-in Google services** enables the local gog account’s authorized Gmail, Calendar and Drive readers. For several signed-in accounts, choose the intended email in each integration. Queries use the CLI’s read-only mode. Gmail returns thread metadata, Calendar returns upcoming event titles and times, and Drive returns file metadata. Bird requires an X handle, and a separate Sentry service requires that Pack’s organization or project.

### Diagnose a missing homebase file from agent chat

Use `index.coverage` with a relative path. If an eligible file has not been indexed yet, use `index.refresh` and pass the returned job to `index.status` until it completes. Duplicate refresh requests share a job. `indexed` describes the snapshot, not a byte-for-byte comparison with the current working tree. `index.status` reports `freshness` relative to the branch’s upstream, and an `excluded or absent` path in a lagging checkout carries the same lag note. A missing or excluded path need not be disclosed to explain why it has no coverage.

With Graphify installed, use `graph.refresh` after native indexing finishes, then `graph.query` with a symbol or question. The graph uses indexed code in a disposable directory; it does not overwrite the homebase’s `graphify-out`. Graph snapshots are per source and revision. A read-only task cannot refresh either index.

Reproduce the two-member before/after proof with `WOLFPACK_GRAPHIFY_PROOF=1 node --test tests/repo-index-tools.test.ts`.


### Job coordination artifacts

Use `work.artifact_publish` for a short immutable note containing a verified revision, test result or shared decision. `work.artifact_read` lists or opens notes available within the current root job. Each note inherits the publishing run’s source and grant dependencies. Access is checked again for the receiving worker, and the receiving run inherits that lineage. Artifact metadata and bodies are available through these scoped tools. The general Pack SQL interface cannot read artifact contents.
### Generic owner goals

`/goal <criteria>` in the authenticated owner's personal chat preserves the original criteria. A final reply or `work.proof` with `goalCompletion: true` cannot close the goal by itself. The host automatically considers bounded current-run receipts, checks their scope, current grants, freshness and unresolved operations, then evaluates the exact closed-GitHub-issue form deterministically or uses a separate bounded, tool-free review of the final response and supported structured receipts. Text-only deliverables can pass on the delivered response itself. Claims about external effects require current scoped tool evidence, such as a receiving-side read or an execution receipt. Unsupported, unavailable or inconclusive evidence leaves the goal open. This does not change `/goal release:` checks.

A goal with no evidence and nothing running that would produce it goes back to its own agent twice to get the evidence. Each time it is told which criterion the review could not establish and which read or test would establish it. If the proof still cannot be had, the goal stops and says what is unproven and the one next step.

A waiting goal can resume on a linked watch or teammate receipt, or when the owner sends `/goal evidence <task ID> <new evidence>` in the same chat. A plain owner message in that chat that says "evidence" and names exactly one open goal's task ID does the same, with no command or button. This includes a goal that was interrupted, which is requeued. The chat confirms that the evidence was attached. This resumes the existing task with its original criteria. Owner-supplied context is not itself a verified receiving-side receipt. Requests and evidence wakes are bounded; waiting does not start a poller.
