# wolfpack-desktop

## 0.2.6

### Patch Changes

- 4c9fe9c: Give Chief a scoped, auditable way to reconcile a proven duplicate owner question without changing the original task.
- 76ada6a: Look for interrupted and blocked Dexter retry candidates by task state before joining historical reviews, preserving the existing grant, cancellation, receipt and retry eligibility checks.
- b4fa6ac: Give assignments concise action titles that are generated in the existing conversation routing call or derived from the request. Preserve the full original brief, task identity, and routing match text, with readable titles for existing work too.
- 2473498: Open a reply’s full recorded public activity by selecting any progress line in desktop chat. The compact view keeps a short live preview, and expanded history links to the exact task from either end. New public updates are retained beyond the preview limit.
- f1d9c98: Place the current iPhone chat activity indicator immediately after the agent’s acknowledgement of that request, with the original task controls preserved.

## 0.2.5

### Patch Changes

- 4a5d8ff: Desktop personal chats group adjacent operator requests, status, failures and linked receipts into a compact Work updates row. Expand it to see the original messages and controls; human conversation and decisions stay in the chat.
- 2d775b6: Reduce chat snapshot work by driving publication receipt queries from actual Pages and materializing the active conversation set for historical consultation receipts.
- 564e87c: Keep iPhone personal chats focused on the human conversation. Group background assignments, instructions and older recoveries into a single expandable work summary with meaningful counts and direct task controls.

## 0.2.4

### Patch Changes

- ba321ee: Keep cached cost and usage reports accurate when a time window moves, including exact report timestamps, chart resolution, renamed members and revised task descriptions. Reuse priced results when indexed checks confirm the requested rows remain the same.
- 5be73b0: `wolfpackctl` Pack commands read the small list snapshot instead of the full Pack history, and `wolfpackctl snapshot` makes one windowed read by default, with `--history full` for every message.
- a067721: Speed up the server's slowest SQL. Cost and spend reports build their price lists once per query and are reused until a model call is recorded, pricing changes or a window edge reaches the next minute. Conversation work reads each delivery status and latest update once per query. Dexter's canary dispatch now looks only at pending proposals, and the skill activity baseline uses an index instead of parsing every review snapshot.
- 275ed1d: Open known iPhone chats immediately using available, device-scoped history and refresh messages in the background. Restore the saved Chats directory on launch, let network requests finish within their actual deadlines, and show a small progress spinner while opening a conversation.
- 3689d98: Stop the task activity panel from re-reading the Pack snapshot in a loop, share identical in-flight snapshot reads, and back off with jitter when reconnecting to wolfpackd or polling during a deployment drain.
- 16f221e: A follow-up message routed into open tracked work now shows that task's current status beside it on desktop and iPhone. Tasks started from the operator lane keep their Queued or Working status inside the folded operator row.

## 0.2.3

### Patch Changes

- 202a4c4: Keep active parallel-build blockers with the backlog lead while routing genuine owner questions to the visible wolf chat.
- bda7cfa: Ensure the release-owner CI bypass tool registers and is available only to its configured wolf.
- b586fb5: Give the configured release owner an explicit exact-head CI bypass with automatic restoration of the GitHub rule.
- 4c04913: Extensions can give a connector guest a draft publisher: tested draft PRs against `main` from a separate GitHub account, only in the guest's own task, with every write checked before it runs and the PR read back after.
- d914fd9: Answer wolf questions directly from Pack notifications and open build-session questions in the wolf's main chat, with the original task and answer choices intact.
- e2c4fa4: Use the onboarding wolf mark and cool light palette across public Pages, viewer sign-in, Council Watch, interviews, and share previews.

## 0.2.2

### Patch Changes

- 871d4e4: Keep the operator lane quiet: operator messages and their receipts no longer send banners, push alerts or unread counts, are never learned as owner preferences or profile facts, and stay out of chat previews. `wolfpackctl tasks steer` also sends as a labelled operator, and opening a link into a folded operator row expands it.
- 97a8c69: Allow supervised server updates when npm manifests change only the project's consistent release version metadata. Preserve the dependency guard for actual package changes and invalid metadata.

## 0.2.1

### Patch Changes

- 150fe0c: Agents write to the owner in one shared voice: a short "On it" first, then a message only when something lands, needs a decision or the plan changes, in plain sentences without commit SHAs, receipt IDs, tool names or teammate bookkeeping.
- ba1a80d: Tighten iPhone Chats spacing, keep short decision cards compact with reachable answers, show the matching wolf on cross-Pack decisions, and align notification settings copy.
- 50c4483: Animate Jump to latest in iPhone chats, respect Reduce Motion, and stop following when you scroll away.
- 90b3cd0: Send `wolfpackctl chat` and `agent message` as a labelled operator (`--as`, default Operator) with the owner's authority. Agents answer operator turns with short receipts, and the desktop and iPhone chats fold consecutive operator messages into one expandable row.
- b0c6b4c: Keep tests in step with the drain status fields and the Wolf profile entry on iPhone Pack Home.
- 00cc814: Move Add Den into the desktop sidebar’s existing Create (+) menu.

## 0.2.0

### Minor Changes

- 7d699eb: Meet Meter, a Workshop wolf that compares aggregate model performance across your Packs and recommends evidence-backed model choices, with support for recurring reviews.

### Patch Changes

- e67c625: Agent sessions (Codex, Claude Code and Antigravity) now start at a lower CPU priority, so the builds, tests and shells they run yield to wolfpackd and the desktop when the machine is busy.
- 7427130: Let Pack Alphas route one unnamed assignment to an available, equally qualified teammate or see why it queued. Keep named recipients and reuse the original assignment receipt on retry.
- 1877051: Let Pack Alphas recruit one additional specialist against a verified sustained capacity shortage. Reuse the selected teammate's model and existing access limits, retain a durable recruitment receipt, and expose root-deduplicated stalled work in the Pack resident's review queue.
- 7be2948: Lock in the faster PR merge status check in chats: a regression test confirms it shows the same pull requests as the slower check it replaced when context expires, tools are denied, the Pack is paused, the chat has a peer, or a newer live GitHub reading exists.
- 769a53e: A teammate's in-progress reply now stays at the bottom of the chat, right above the composer, so new messages appear above it instead of below. While it works it leaves up to five very short sentences behind as breadcrumbs, with no tool rows.
- 6c92341: Show a labeled card for instructions added with the plus button in iPhone Wolf chats. The pickup receipt stays below the thinking row without moving the rows underneath it.
- 08f0d1f: Show a single theme-aware focus border around the desktop chat composer without shifting its layout.
- a013cc4: Give the iPhone chat picker vertical breathing room so it no longer crowds the divider, including when a long title wraps.
- ee047c1: Show when a passing Therapy baseline does not prove the fix and suggest an alternate rehearsal case when it distinguishes the old and new settings.
- ab8f529: A Codex account turn that reads more than 1.5M input tokens now stops at a checkpoint. Wolfpack compacts the Codex session and continues the same task. The continuation prompt carries the objective, the agent's latest notes, and the operations it already ran with their receipts, so it does not repeat writes. Each checkpoint shows as a status line on the task. After two checkpoints the turn stops and the task is blocked, so one turn can't read without limit.
- 3fcc2fc: Keep the server responsive with long chat histories: listing conversation work no longer reads every queued delivery for each interrupted task, chat receipts check expired context with indexed lookups, and steering or cancelling a task looks up only that task.
- 248cdbf: Drag right from the iPhone chat to push the conversation aside and reveal Chats. Drag back or tap the visible conversation to return without losing your place.
- 9f475ba: Push Chats into a full-screen view on iPhone. Reversing an opening swipe stays continuous, and swiping back over a chat row keeps the current conversation and reading position.
- 659040f: Open Packs faster on iPhone: the app loads each chat's recent messages, with an Earlier messages button for older ones, shows the last copy of a recently opened Pack right away while it refreshes, and searches older messages on the server.
- 216b365: iPhone chats update from the Pack's change feed: each new message or edit downloads only what changed instead of the whole recent Pack view.
- 17b7400: Use the sending wolf's avatar in the leading identity slot of eligible iPhone notifications without exposing private message previews.
- d88fbac: Work watches wait 10 minutes for their first check by default (at least 5 without a linked GitHub watch), start early when a linked GitHub watch changes, and run each check on the light model tier when one is configured.
- 5ce6832: Send an exact, existing report Page link to the owner’s paired Slack or Telegram DM when asked directly in the same private chat. A reviewed owner profile can confirm self on an existing clarification without changing the paired destination.
- 363bc48: Give desktop Pack chats coordinated menu, transcript and composer colors in light and dark appearance, using the existing Pack color setting.
- 5e7d514: Show practical availability and distinct work assignments in the Pack Dashboard. Repeated attempts no longer inflate workload, and waiting, paused, and interrupted work remains visible separately from active and queued work.
- 372d3e2: Preserve an explicitly saved desktop profile when upgrading to the canonical macOS bundle.
- 31d7e80: Remove empty transcript rows without hiding Wolfpack notices that have text or actions.
- e0151f1: Show a static Wolfpack crest and explain that Pack and Chief destinations reopen automatically during confirmed server maintenance. Ordinary loading and connection failures still have their own treatment.
- 65a5ce7: Remove the duplicate Copy and More buttons below the latest iPhone chat reply. Press and hold the reply or use VoiceOver’s Message actions to open the existing menu and copy the full reply.
- 79d9fd5: Run routine teammate handoffs, reports and status updates on gpt-6.2-astra instead of gpt-6.2-sol, and give codex-account a built-in light model (gpt-6-luna) so relay and lookup turns use the light tier in every Pack. Owner-direct chat, goals, builds, reviews, explicit execution bindings, owner model switches and handoffs escalated to the standard tier keep the bound model. An owner light-model setting still overrides the default.
- d55777f: Move the iPhone Chats and Activity tabs and chat composer closer to the safe-area edge without shrinking their tap targets.
- 558060e: Focus the Mac chat composer when switching to a Wolf or reselecting the current Wolf, without resetting the draft or transcript position.
- 5ccacd4: Show a verified operating cost ledger alongside model usage, including all Packs, recurring commitments, dated invoices and receipts, explicit allocation, and cost evidence for Meter. Keep API reference estimates separate from cash payments.
- 0e1a8f0: Add Latch, the Workshop's on-call permissions specialist. Owners and Pack Alphas can route access problems, investigate actual grants, repair authorized tool and Telegram guest access, and send a verified retry message to the affected contact. Track the original request, repair, engineering escalation and delivery receipts.

## 0.1.1

### Patch Changes

- b279969: Agents can add `.changeset/*.md` files in their pull requests, so release notes travel with the change.
- b45c93b: Allow the owner to open authenticated Chief reports originating in their verified Slack or Telegram DMs and receive the normal report-ready phone notification, while preserving the original private thread and public publication controls.
- c3580e0: Keep Chief’s ordinary Slack and Telegram answers directly in the conversation. Preserve complete formatting, make requested reports accessible in the connected thread, and recover the exact saved report for a same-thread copy request without another model call.
- 35c0198: Honor report requests introduced by context and an explicit brief receipt in Chief's connected chat. Keep the complete report on the authenticated owner Page and allow the owner to retrieve it verbatim in the same thread.
- 5bb1847: Let Chief discover and amend work explicitly named in the owner's current native message without creating replacement tasks.
- b279969: When you ask Chief to review Clear the deck, it now opens the real queue and walks through pending items with you in chat without changing them.
- b279969: Resume Codex sessions only from the provider home that owns the checkpoint. If Codex confirms the checkpoint is missing before work starts, Wolfpack can recover once without replaying work that may already have run.
- 1eb548c: `wolfpack ext update <id>` installs the latest version your catalogs list, with its hash pinned, instead of re-downloading the URL the plugin was first installed from.
- b279969: Preserve coordinator prompts when an extension declares a role alias. Server updates now run an installation's deployment hook when present and roll back if it fails.
- 6b82f17: Five new plugins in the catalog: provider-status (OpenAI, Anthropic, GitHub, Cloudflare, npm and Fly status), release-radar (upstream GitHub releases), dns-check (records from two resolvers, SPF/DMARC), osv-scan (OSV vulnerabilities across npm, Cargo, Go and PyPI lockfiles) and model-radar (OpenRouter models, prices and new releases).
- b279969: Fix the macOS installer in the C locale and let you choose the app and command directories with `WOLFPACK_APP_DIR` and `WOLFPACK_BIN_DIR`. The download page now links to the source repository and shows a consistent background when scrolling.
- 2ce8674: Fix an iPhone crash when opening a push notification by completing notification callbacks on the main queue.
- 4844e6d: Give each Pack a saved color, with matching light and dark accents for wolf faces and navigation on iPhone and Desktop.
- 8dd08a8: Update the bundled Pi runtime dependencies to address upstream security advisories.
- 5bc4b38: Browse plugins at wolfpck.app/plugins and install them by name with `wolfpack ext install <id>`. `wolfpack ext catalog` shows what's available and what can update, and `wolfpack ext registry` adds more catalogs, including private ones.
- 6e24917: Long plugin results no longer fail. Wolfpack cuts an extension tool's summary to the 600-character limit instead of rejecting the reply after the tool ran, and hn-radar, npm-watch and uptime 0.1.1 keep their summaries within it.
- 0ae341a: Let an owner resolve an existing Alpha assignment question with an exact public issue and named workers, without sharing the private chat or changing Toolkit grants.
- 1aa74fd: Keep the Wolfpack app icon when a macOS notification cannot resolve its originating wolf’s portrait, rather than showing a default wolf face.
- 481f115: Send the owner's registered iPhone a distinct report-ready notification for every new published Page, with a durable delivery receipt and a link to the receiving conversation.
- 3644708: Recover selected work waiting on obsolete source questions from Toolkit → Sources, using the existing approved homebase and the original tasks.
- 8afda66: Allow an owner to route a scheduled Page report to the Pack Alpha and Chief, with durable delivery receipts for each occurrence.
- b279969: Update the bundled Anthropic SDK to 1.21.0 and the ignore-pattern library to 7.0.18.
- e2a08f2: Recognize short and concise report requests, preserve simple and explicitly formatted answers in chat, and let an authenticated owner return a selected Page's saved result directly to its conversation.
- 4a4d730: Recover interrupted Command Center summaries without rerunning the recipient, and keep unavailable Slack handoffs from delaying other completed replies.
- 727b51f: Three read-only extensions in `plugins/`: `hn-radar` searches Hacker News for what people are saying about a topic, `uptime` reports status, redirects, latency and TLS certificate expiry for a list of sites, and `npm-watch` checks npm packages, or the homebase `package.json`, for new versions, deprecations, downloads and security advisories.
- 62f5626: Manage Packs from the terminal with wolfpackctl commands for agents, chats, tasks, traces, and runs.
