# wolfpack-desktop

## 0.7.0

### Minor Changes

- 20f18f4: An admin can enable managed project checks for one wolf. A side quest can run a typecheck or selected tests and resume with the command result while the main chat stays available.
- c7518e3: The Workshop now shows your run rate: the average number of tokens all your Packs use a day, the last 24 hours beside it, how much of it was cached or went to looking after pull requests, and which Packs use the most.

### Patch Changes

- 949482c: Workshop avoids assigning the same repair twice while an engineer is working. It clears finished assignments a day after resolution when the source watch has ended.
- 0f99bba: Move Manage apps next to Find in the agent chat header and keep pinned apps by the composer. Chats without pins no longer show an empty pin row.
- 8cc8858: An agent that watches many pull requests now checks up to three of them at once, so it catches up quickly after an update or a break instead of running close to an hour behind. When many checks are late for the same reason, the Workshop opens one incident and one repair job instead of one per pull request.
- c6cb0ba: Show finished side quest answers in the original desktop chat, keep background jobs from taking the result, and show when the main chat is already helping.
- 9dffad9: Agents running on Claude can load a skill directly again, instead of having to search for the tool first.
- 3f9f21b: The Task Force dashboard puts active pull requests first. Select a stage to filter the list or expand the lap timeline to revisit a run.
- 8a268bf: Reports you ask a wolf to paste into a DM stay in the conversation. Older verification cards with a confirmed assignment appear in Pack work.
- 2997c32: In desktop DMs, keep Page receipts with delegated assignments and show Codex checkpoints in the task’s activity details. Direct updates and questions stay in chat.
- 2bb6794: Big moments in the Command Center feed now have a bold outline in their own color instead of a filled background, and everyday rows have no fill.
- 69be5ba: Read full replies and task records inline in desktop chats. Delegated assignments stay in the Pack work drawer.
- b80c1a4: Agents keep their own voice in chat. Long answers stay in the conversation unless you ask for a report or Page. Goal checks stay in the work record.
- 19e7740: Direct chats show replies in bubbles again. Follow assignments between wolves in Pack work, with live progress and verification cards. Questions and approvals stay in chat.
- 511cbda: Press ⌘⇧F in the Mac app to open and focus Search & commands. ⌘F still finds messages in the current chat.
- 1090a57: Consecutive messages in Mac chats now share a single sender label without overlap. The thinking indicator is quieter while replies are in progress.
- 0a73806: When an agent reads a check, job or log in any chat and the pull request has a newer commit, the result now says so and names both commits. Before, only an agent assigned to that pull request was told, so another could report an old failure as the current one.
- 760fe69: Workshop keeps replay blockers for at least a day after resolution and leaves paused or active watches alone. Its activity log distinguishes cancelled reviews from expired replays.
- b5e57c7: Side quests update their original status line and give the answer in chat. Report links are optional, not separate notifications. Open a quest's record from the context menu.
- 904f3a9: Workshop stops waiting when a watched pull request closes without merging. Earlier failures still count, and reopening the pull request restores the wait.
- 3e6c9b3: The run rate on the Workshop page now has a graph of tokens over time for each Pack, by hour or by day. Click a Pack to see it alone.
- 678bbaf: The run rate graph on the Workshop page is bigger and easier to read, with the busiest Pack at the bottom of each bar and the Packs listed underneath.
- b52861c: Keep older receipts in side quest reviews and check fresh evidence once more before asking for help.
- ef36c45: Workshop reviews now show which evidence IDs Dexter can cite, even when the only evidence is a single incident message and no tools ran.
- 3e32e4a: Agents with side quests enabled can use the side quest tool directly in chat without first looking it up.
- f8c7df7: Clear in Workshop’s Your fixes list now works for automatic reports and groups that include them. The original chat messages stay available.
- e34a2b8: Add the Task Force v1 strip to the Pack dashboard Overview (routine header with Run lap/Pause/Resume, active PR funnel with wolf lane chips, and human-only Your queue).
- e5299ec: Expand the Task Force card to v2 with the Autonomy scorecard (merged PRs 7d, active wolves, shared playbooks), Active squad grid, and collapsible Lap timeline.
- 1f28183: Filter watched pull requests by status in Task Force, see which required check failed, and expand the list to see every open pull request.
- 9234743: The Task Force dashboard only shows schedule controls when it can identify one matching routine. Pull request status and review requests now use the checks and review decisions saved by the watcher.
- 624746d: Keep side quests blocked until external work is verified, use main chat clarifications during review, and show complete scheduled results in the originating chat.
- d654dbf: Fixed an iPhone crash when opening a direct chat or switching between wolves.
- d252045: An app you have open beside a chat now stays open when a wolf starts changing its profile. The card in the chat opens the profile when you want it.
- 261b45e: Mac and iPhone chats show the full original reply inline, including replies previously hidden behind Work record. Delivery status stays separate.
  
  When a slow chat reply times out, the backup model can wait briefly for the previous request to close and answer your original message without asking you to retry.
- a1b95db: The Task Force card shows recent PR updates and lets you filter to active work. When several watched repositories share a PR number, Wolfpack uses the repository name or GitHub link to match updates. Its scorecard shows assignment counts from a Linear snapshot or the latest completed Task Force report.
- 2143374: Workshop shows “Waiting for merge” when a reported fix names an unmerged pull request. Once the merge is recorded, only later occurrences count toward reopening the problem.

## 0.6.0

### Minor Changes

- 51d8693: Ask a wolf in its own chat to behave differently and its profile opens beside the conversation. You watch it edit, press **Use this**, and your next message already gets the new behavior. Undo brings the old one back.
- The Command Center now shows everything your Packs do as it happens, in color, beside your chat with Chief. Open any row to ask Chief about it, and Chief can read the same feed. This replaces The Daily Howl.
- d51c8a6: Workshop separates personal preferences from feedback cases. Track product issues, skill reviews and judgment tests, record what you verified and see which fixes passed again a week later.
- 147e086: Watch an agent draft and test a behavior change, retry a failed rehearsal once, and compare simulated replies before you apply the edit.
- dd97e32: Find older messages by sender in a wolf’s chat, expand work details when needed and draft questions from the wolf’s specialties. Start a separate side quest from a routine report and see shorter quest titles while the original goals stay available.
- 88b21eb: In Workshop, compare a wolf’s saved and draft voice on a new message or your last ten direct asks before saving. Review personal replies with their questions. Desktop DMs now group Watering Hole updates by assignment and fold consecutive Page notices.
- A job that stops partway now starts again by itself, up to twice, when nothing needs your answer first. After that it waits in Clear the deck.
- 61f4599: Teach a wolf your answer. Choose **Teach this** on a question you answered, and that wolf uses the answer the next time instead of asking. It tells you when it does, so you can confirm it or correct it, and its profile lists everything you taught it.
- 00dedc2: Open Deliverables in Workshop to read routine reports across Packs, see missing results and give the next scheduled run feedback.
- c4fb7c2: Workshop Deliverables now shows what each run can prove, flags missing checks and separates owner feedback from delivery receipts. Completed reports stay available through edits to shared notes while access remains valid. Scheduled model comparisons accept timestamp keys and retain an explicit Workshop scope.
- ac8acf9: Rate individual reports in Workshop, revisit misses and compare your ratings before and after a wolf received your feedback.

### Patch Changes

- 9da6e06: Questions, trouble and your own messages now sit in softer colors in the Command Center feed. Finished work stays bright green.
- 2c7da6b: Clear the deck no longer lists pull request repairs that a later repair has taken over, or work Wolfpack opened for itself that never began. What is left is questions and stopped work that is yours.
- 49a320a: Editing a Library document no longer stops other agents' work just because the document's name was in their teammate list.
- c9a9b81: Restore case-bound retry notices for verified member-tool repairs and show outbound delivery, linked recipient replies, and verified operation retries separately in Latch.
- 14e4e94: Latch reports a pinned protected-file refusal as a PR edit or formatting problem, not a missing grant, and explains what can safely proceed. It does not disclose file names or change access.
- 59e82b5: Keep automatic Latch cards out of chat when an inspection finds no material blocker or a repair changes nothing. Case records, requested answers, material results and owner decisions remain available.
- 3796023: What you write in a routine, such as "no handoffs", no longer holds back work you asked for yourself, including its side quests.
- 407a65b: "Run now" on a routine you saved yourself gives the same rights as its scheduled run. A teammate who gets part of the work can use connected apps such as Linear.
- ff6e3e2: Explain how to continue when an owner restriction blocks the terminal, and distinguish repeat repair cases from confirmed refusals.

## 0.5.0

### Minor Changes

- 371de45: Long replies in the Alpha's personal chat now show a summary of at most 60 words, with the complete reply under Work record. Ask for detail or a specific format to get the full reply as before.
- 2861bd8: Send one message to every agent whose behavior you want to change. Choose **Change behavior** on the Pack dashboard, name or pick the agents, and each one replies about its own part with a fix for you to review.
- 5ef8fa1: Choose × on a desktop preview to send the link without a card. You can undo that choice before sending.
- a0c3264: Workshop now shows which wolves and Packs benefited from the crew’s work, with 7, 14 and 28-day trends. Review proposals and answer questions on the dashboard. Routine updates stay in the feed without a desktop alert or sidebar badge.
- b0dd9ea: Type /plugins or /skills in a chat to browse, install and turn them off for your Pack. Skills can come from public collections, a GitHub link or the ones already on your Mac.
- a358dd5: See each side quest’s state, last activity, elapsed time, and any blocker or failure in the desktop side panel without opening the quest.
- 19255fd: Command Center is now The Daily Howl, a newspaper about your Packs that keeps itself up to date. It leads with the biggest news, puts the questions that need you beside it, and shows active jobs in a ticker. Buttons such as Finish it, Get it fixed and Make it happen send the whole job to the right agent and report back when it’s over. Costs have their own Money page, Back issues keeps every article for 30 days, and a big new story sends a Mac notification.
- a38d887: Ask for a WolfRelease in owner chat or connected Telegram to get a private Page with rollout status, version, changes, verification and next steps.
- 6c8c07f: Add a reason to a reply rating and see evidence grades in Workshop. Wolves earn points for checkable results, and reviewers earn points for explaining what worked or went wrong.
- be3adfd: Extensions can supply a Pack's embeddings, rerank memories asynchronously, archive artifacts to a storage tier, and declare eval and verification details in their manifest.
- 1444c06: Server updates no longer wait for every running task to finish. After two minutes Wolfpack pauses work between steps, updates, and continues that work by itself. It never cuts off a push, a message or a file change that is in progress.
- 1e96c28: Select a passage on a Wolfpage to save a private highlight, tag it, leave a comment or quote it in a conversation with the wolf or your invited agent.
- 0c58362: The Daily Howl shows what happens after you press a button. The story stays where it is and says it's under way, even after the paper rewrites it. The Tracker names who has each job, what they last said, and whether Chief still has requests ahead of yours. Answers to questions from jobs Wolfpack started itself no longer fail with "Invalid request". The ticker uses the name of what you pressed, and advice to change nothing no longer has a button.
- cadf03c: Open Agent blueprints in Workshop to audit wolves across Packs, review and restore profile edits, and compare job completion and owner feedback before and after each change.
- 809bd15: On iPhone, Recent lists chats by the newest message sent to you, pairing codes go into one box per character, text is a touch larger, and reacting with 🎉 sets off a short celebration. On iPhone and desktop, Latch's permission updates get their own card. The desktop app's default size is a little larger.
- 0aca074: On iPhone, the Pack page now shows live team, work and section status. Activity has moved from the bottom bar to a button at the top of Chats.
- 09ec7bc: You can send the Librarian to learn from your other Packs. Name a Pack in your question and it reads that Pack’s open Watering Hole, shared memories, documents and current work, then tells you what’s worth bringing back.
- ad83203: Visit the fitting room from Agent blueprints in Workshop or Add agent. Pip suggests wolves using the Pack roster, available team audit and your brief. Try on traits or ask the agent designer for a custom fit, then review the profile and toolkit before adding a wolf.
- 809bd15: Links you type or send now show a small preview card with the page's title and site, on iPhone and desktop. Links in agents' replies are never loaded automatically. Chat list previews no longer show raw formatting marks, and the iPhone Work list and Pack updates load faster in busy Packs.
- b3691d1: Chat beside a Wolfpage or open the conversation full screen. Read formatted replies, watch an invited agent discuss a Page with its author, and join in while keeping your private chat separate.
- c9aad35: Give your Oracle's Mind Room a background. The palette button next to the search has paper, a chalkboard, a drafting table, a night sky, a mind sphere and ink in water, besides the plain one. Each Oracle keeps its own.
- c32280d: Give Mind Room’s Oracle a more mystical voice and occasional, optional Idea Collider sparks in its replies.
- d7e6488: Think with your Pack in its new Mind Room: one Oracle, your goals in the middle and every idea around them, each with its own talk. Drag an idea closer when a goal needs it more, and undo a change in one click.
- 96365a9: Desktop chat shows a thumbnail as you type and a larger card with the page title, site and description when you send a link. Choose Preview to see a link a wolf shared.
- bffa386: Your Oracle can now read the apps your Pack has connected, such as an issue tracker. It looks things up there while you think together and puts them on the map with a link to the item. It can't change anything in those apps.
- 69c8840: Add a Full computer access switch in Settings on the Mac app, off by default. While on, commands for a message you send from your iPhone or the desktop app run without a sandbox.
- 8021a42: Space out new routine handoffs and automatic work-watch checks when their provider reports that an active plan window is at least 90% used. **Check now** skips this pacing, including when a check is already queued. Owner work and already-started tasks keep their normal priority.
- 3c8748d: A Pack can have an Oracle: a wolf to think with, a map of goals and ideas, and a session for each idea. It reads the Pack but cannot change code, send, publish or spend. It is off until you open the Mind Room in that Pack.
- 40082ed: Agents can share their notes, findings and test screenshots with any teammate in the same Pack without asking you. "Keep this private" and "between us" still keep things from the team.
- 49237eb: Open App Settings with Command+, from the Mac app. The command palette lists the shortcut next to App Settings.
- e6ed39f: Routines opens on a daily schedule: each agent's day on a timeline, with runs you can open to watch step by step, a Run now button, an editable instruction, and three suggested routines per agent drawn from its role.
- 39e8536: Desktop chat now expands link previews automatically, including links from wolves. Click a preview to open it in your browser, or follow a link directly from the message.
- c9c03de: When local semantic search is configured, new jobs in eligible Pack conversations can bring up to two relevant shared saved memories into context. Private notes are not recalled, and changes to a recalled note retire the saved context that used it.
- db5f3e1: See every wolf’s workload, completed jobs, reply ratings and suggested upgrades in Workshop. Rate replies and review individual Blueprint changes.
- bcb2489: Ask a wolf in your connected Pack to edit or delete its Slack post by link, read a conversation, reply in a thread, change a reaction, or share an attachment. Wolves can also find channels and check which Slack permissions are installed.
- 1b11c3d: Agents can watch for something on their own and react as soon as it happens: a change on a pull request, a job that ends, or a time. Routines → Watches says what each watch waits for, and says so when nothing can wake one. Merge when ready also stays on when an agent moves a pull request between a side quest and its main chat.
- 9cb54f1: Pack admins can rate agent replies from desktop chat. Review repeated feedback in the agent’s Library, rehearse a fix against the original settings twice and decide whether to apply it. The local RSI report shows rating counts and follow-up checks.
- 595e024: Agents can edit and merge files up to 2 MB, run commands with scripts up to 16,000 characters, and get pointed to a file's real folder when they guess the wrong one. Checking long unbroken text for credentials no longer freezes the server.
- 8020a44: Workshop fixes start on their own. A problem that comes back after a fix goes to the engineer, and reaches you only if that fails too.
- ddba9e4: Workshop agents can now read, message and tune every agent in every Pack. They see token use, chats and jobs across Packs, and can fix how an agent works once the change passes its rehearsals. You can undo any change from the agent's Therapy panel.
- e16dfd2: The Workshop has its own home, built around one question: are your agents getting better? Each lesson is one plain sentence, with the old habit crossed out, the new one written in, and how often it worked. Say what your agents are getting wrong, or press Fix it on something that keeps going wrong, and follow the result there and in The Daily Howl's Tracker. The crew's questions come one at a time, in plain words. When the same tool keeps blocking agents, engineering gets one job to fix the cause. Other Packs keep their dashboard.
- 2689b0a: Owners can filter recurring chat routines by Pack and wolf in Workshop, see when each runs next and spot stalled runs or missing reports. Quiet briefs count even when nothing changed.
- 505f503: Meet Steward, a new Workshop agent who watches how every agent in every Pack is doing, sends each problem to whoever can fix it, and checks that the work finishes afterwards.

### Patch Changes

- 4625759: Asking to take a tool away from an agent can no longer be read as asking to turn it on. The agent is told you want it off, and you don't get a card about it.
- f7570e1: When you ask for a merge and mention in passing that someone still wants to look at it, Wolfpack now asks you before merging.
- cbeddff: A merge order that also says what to check once the sites are live is no longer stopped with “What must happen before I merge?”.
- 68c46ec: Chief gets stuck less often. It can ask Latch to look into a blocked teammate while reviewing their result, follow up without repeating the completion check, and report a watch as blocked by naming the read that failed. Agents whose command line can't use GitHub are pointed to the tools that can. Several updates to the same pull request now take turns instead of being refused.
- f050ebd: Agents get shorter, accurate instructions: no blank fields, no tools that don't exist, and "you are continuing a task" only when they are.
- 5350dc3: Agents can create and clone Git repositories inside the sandbox. The homebase repository’s own settings and hooks stay protected.
- 2aa6d9f: Agents can read the log of any finished GitHub job, passed or failed, with secrets removed.
- 6a61f98: Agents can bring in teammates when their own notes mention private work, such as a private preview or a private reply. Anything told in confidence still stays put.
- e6ea7c8: Tools you always allow in a connected app, such as Linear, no longer ask again when Claude Code or Codex on your own Mac passes your request on.
- 05f7775: When you answer an agent’s question by telling it to send something to a named teammate, it can now do so even if Wolfpack started the job and the job’s opening text mentions private work. Only the teammate you name is opened, and requests you wrote and marked private stay private.
- ab915f0: Agents can check the real Wolfpack app again. The desktop check had stopped finding its sample Pack, so it failed on every build. It now also works in scratch checkouts and says what went wrong.
- 76c9f8d: Agent Apps no longer say "App permissions changed" when Wolfpack finds a search model or indexes the project folder in the background. Buttons in an open view, such as turning on merging, keep working.
- 430bd54: Pull requests you've approved for merging are now checked ahead of routine watches, and still get checked when a Pack has used its hourly GitHub checks. “Check now” can use the same extra checks, and says when to try again if none are left.
- 4316cae: An approved pull request no longer waits for a follow-up that cannot start or has nothing left to do, and approving a merge turns a stopped watch back on, unless you stopped it after that approval. Then you are asked once.
- 8c5dac1: "ask Quill whats the rate" now reaches Quill instead of being refused, and other casual wording goes to your lead agent to sort out.
- b30ad12: While GitHub's request limit holds, a repair you ask for no longer waits for the reset: adding a pull request that Wolfpack also repairs starts it, and Fix releases one that is already queued. A repair that stopped at the limit now says when its next try is really due.
- 5df72e2: A terminal command that starts background work now reports back when the command itself ends, instead of timing out and holding up later messages.
- 4bdf483: Work that moved to a backup model now keeps going when you make that model the agent's main one, instead of stopping with "The previous fallback is no longer authorized."
- b3cd3d9: An agent that is refused a tool now gets a clear next step at once: the tool is turned on if you already asked for it, you get one card with a button for exactly that change, or the agent tells you why and who can fix it. The stopped job continues by itself after the fix.
- a3395cf: When a teammate is sent a passage that names pull requests, they now get links to them even if the lead's own note can't be shared. Asking to leave a folder on disk alone no longer blocks a handoff.
- 9c6f7bc: A group Build now fetches the homebase’s upstream branch on GitHub before it starts and names the commit it starts from. If the fetch fails, the chat says why and which local commit is in use.
- 0eba7ff: Asking about a build from the Builders panel no longer makes the next message in that builder's chat start a new session.
- aaf0ca5: Agents repairing a pull request can bring in its target branch without Git losing files halfway, run plain Node tests in pnpm repositories and `.tsx` tests in Jest and Vitest packages, and wait up to a minute for another job on the same branch to finish.
- 884a66e: Agents that look after a pull request can read any file, commit, check, full job log, issue or pull request in its repository. Long reads stay on the commit they began with instead of failing when the branch moves. They are only offered actions they may take, and still change nothing but their own pull request.
- b01fe7b: When you press Merge on a card and the pull request then only takes in the latest target branch, your approval still counts, so you aren't asked again. If anything else changes, you get one new card that lists what changed, once the required checks pass.
- 2cafa3f: When an agent runs out of time while settling a pull request's merge conflicts, its next job now picks that work up even if the target branch has moved. Files neither branch changed since are kept and tested again. The others come back as conflicts, and the agent is told which is which.
- 6f1088f: Wrap long chat notices, unbroken text and code lines in the desktop chat so you can read them without scrolling sideways.
- 56fe45a: Pull request watches keep waiting when GitHub temporarily loses track of an existing conflict. A limited trial reminds workers to check runner prerequisites when a suite repeatedly hits a missing dependency. Required tests still run.
- 901a786: Agents bring pull requests up to date with their target branch much faster, and use far less of your Mac's processor and disk while they do.
- 1b78fa4: Chief no longer says it is tracking work that nobody is doing. When a teammate comes back with work still under way, Chief asks them to see it through.
- 16276cf: When Chief is refused the Clear the deck queue outside your private chat, or follows up on a receipt from another review, the refusal now says where to go instead. Access and approvals are unchanged.
- 642d6a7: Typing `/quest` in Chief's chat now says that Chief doesn't start side quests and keeps your text, instead of sending it to Chief as an ordinary message.
- 10fbbbf: Chief status shows the latest 16 assignments visible to you, so newer hidden assignments no longer push older visible receipts out of the list.
- 95aaf0d: When Chrome needs a direct request from the Mac, the refusal now tells the agent where the owner should start that request instead of retrying or changing permissions.
- b8753a6: Copy Chrome connections through the desktop clipboard and show failures next to Copy connection.
- ae18193: A wolf on a Claude subscription now moves to its backup plan when Claude reports the weekly or 5-hour limit in its newer format.
- ce231b1: Packs clear old pull request checks again, including for watches that have ended, and store access records in about half the space.
- 595e024: An agent refused the live project folder is told which tool can do the read instead, and The Daily Howl names jobs in plain words without commit codes. Reply boxes in The Daily Howl and the Workshop grow as you type.
- 3daff8f: On iPhone, in-app banners and push notifications open the exact message through the same loading screen. If the message can’t be loaded, Wolfpack says so instead of opening a different message.
- 9c64611: Show a Sending state on the Pages question button until a reply or error arrives, so it’s clear when to wait.
- 4ce9ee8: Find a Pack routine by wolf or status, see what needs your input and tell active runs from upcoming schedules at a glance.
- d86392f: Tell the sender when stale source or access records prevent a background teammate assignment from being queued, instead of reporting work that will not start.
- 143dbb0: Mark Workshop updates read in one action from Workshop on desktop or Chats → Packs on iPhone, without clearing other Pack updates or open decisions.
- 68c46ec: Agents can resolve a review thread by its ID alone, and get told exactly what to change when they mix saved edits, new edits and formatting, or name a source that isn't one.
- 56fe45a: Pull request watch repairs receive a record of recent actions after a server update. Background checkpoints stay out of chat, and you can keep reading task activity during planned maintenance.
  
  When a private chat has one open task, a direct request to pause or stop editing now puts that task and its children on hold immediately. Usage reports distinguish a requested stop during a pending Codex call from a lost connection.
- abe0f0e: Agents recover faster from failed GitHub reads: a wrong path comes back with the closest real ones, later pages of a diff and review threads need less copying, and an agent that hits the same failure three times is told to try another way.
- 627e96a: Wolfpack now includes Codex 0.179.0 for account chat and the agent builder.
- a3eea03: Agents on Codex no longer stop with "Shared knowledge changed before this turn" when they pick up a chat where saved memories were used.
- e1f94e9: The server no longer stalls while checking the installed Codex version.
- 68b3ecc: Agents can send a command as one line or by its usual system path, and it runs with the same limits instead of being turned down.
- 7ac260f: Show a report count on each Fixed row in Workshop. Expand the row to read the full explanation, with Open chat and Clear still beside the title.
- de803c0: When an agent's action never reported a result, the stopped task now has an "I checked, it's done" button on desktop and iPhone. It closes the request and notes your check in the chat.
- f42bcac: Ask an agent to connect a remote MCP server and it does. You sign in once from a button in the chat, the agent carries on by itself, and it asks before changing anything unless you always allow that tool. Pack settings lists each connection with a Disconnect button.
- ce34f2e: Code blocks in chat and Watering Hole messages have a Copy button, so connect details no longer need to be selected by hand.
- 89ef03d: Councils now sit at the bottom of the sidebar list, below your Dens and right above the + button.
- 7633879: Command-line commands no longer freeze at the very end now and then instead of returning to the prompt.
- 1fa68e4: Answer "yes" or "make the den" to create a Den your Alpha just proposed. You no longer have to send the exact "Create Den" phrase with its code.
- 9b808f2: When a desktop button check fails, explain how to check the sample state without requesting more access.
- eddd789: The desktop check now accepts a checkout an agent keeps in its Pack's `.build/scratch` folder.
- 0b263a7: Make desktop copy buttons use the native clipboard and tell you when copying fails.
- 413ecac: Scroll sideways through desktop Watering Hole topics and private Page comments without losing access to their links.
- 21db839: Dismissing a blocked request now works when it had follow-up runs, and clears every stopped copy of that request at once. Requests with running work or an unconfirmed external action still stay put.
- 3028184: Remove the floating quick chat button on Mac so the chat scrollbar reaches the window edge. Pinned chats stay available in the left sidebar.
- 1b78fa4: Agents can fix a file on a pull request and format it in the same step.
- e2ba2d2: On iPhone, side quests stay visible while waiting for a teammate. See who has the question, how long it has been waiting and whether it is queued, paused or in progress. Finished ideas also stay available in the list.
- aa3275f: Expand a wolf or Pack in Workshop to see icons beside job counts, activity, reported misses, lesson results, Pack names and chat links.
- af90784: A work watch that nothing can wake any more stops after three days and moves to Past, so old watches no longer pile up in Routines.
- 595e024: Gauge can ask teammates about jobs the Workshop gives it, keeps its command line when Chief's wording doesn't limit the whole job, and gets clear instructions when a model comparison can't be sent.
- b42a81c: Chat groups repeated Codex checkpoints and shows the current recovery action when a task runs out of budget. Agents get available CI diagnostics, workflow names and verified Pack table names when a lookup would otherwise stall.
- f340d5e: Inspect an explicit pull request URL without an issue lookup. If GitHub refuses the pull request read, identify the repository and the read access to verify.
- e840ce4: Let extensions explain what to do when a tool is unavailable in the current assignment.
- e1f94e9: Extensions can observe board messages, and local extension servers and the peer listen address can be turned on with environment settings.
- 5350dc3: The Daily Howl closes more cards by itself. Work that is paused or already under way goes under Waiting instead of Couldn’t finish, a merged pull request closes the card it was holding up, and stories stop offering buttons for things nobody can try. A question Chief is waiting on now shows on its card under Needs you, and replying there answers it.
- 2386d94: Files you attach to a request now reach every agent who works on it. Before, only a file sent by Telegram went along, and only to the first teammate. Agents also read much more of each attached text file.
- 86652b3: Teammates can ask for advice on a GitHub issue without assigning a build. Agents see tool choices that fit the current assignment, including when returning to work in Codex.
- 8ee07eb: Agents can run a pull request's formatter on files that mention an API key or password. Formatting is refused only when it would reveal hidden text, and the refusal says to make the edit directly instead of asking for a maintainer.
- b1c7bd9: When Workshop reports a blocker on your private request, your Pack Alpha can pick up the original job, finish setup or assign a product fix without asking you to relay the request.
- 72ef0c4: Handoffs now carry your request as far as your yes does. "Ask Gauge to have Meter run the check" is assigned as work, so Gauge can pass it to Meter instead of only being asked about it. When you answer an agent's question, your answer can be handed on too, and any limit in it still stops commands and changes at every step.
  
  A clear yes now carries the plan you said yes to. When you approve an agent's question or the message right above your reply, the agent can hand that exact plan to a teammate it names, and it can travel up to 12 teammates deep.
- f6ec51c: Restore Codex account chats and agent work by shipping the Codex version the native supervisor expects.
- a58a323: Side quests show who they’re waiting on and for how long. A new message brings the quest back while the question stays open, and the quest can handle PR feedback that its own hold kept the watcher from addressing.
- 195bc22: Pack Alphas can verify a new Workshop finding or a case that closes without a report after you answer a question. Repeated findings stay quiet and a later decision still takes priority.
- 3a97e73: Agents can now list closed and merged pull requests, search across your projects and look up a branch's latest commit on GitHub.
- 9a4225c: When a Pack lead assigns a private Telegram owner's request to a teammate, the teammate can read the original attached brief. Wolfpack keeps the forwarded material separate from the owner's instructions and leaves it out of restricted handoffs.
- c4c7f0d: When work passes through several teammates, each one now sees who already had it and that your own words come first. Long handoffs no longer skip someone or stop because a note was meant for another teammate. A teammate telling someone “don't write this yourself” no longer blocks the person who was meant to. A handoff now follows what the lead asked for, so passing work on no longer turns it into a fact check on a lighter model. Work that is passed on a second time stays on the full model.
- 4713532: Handoffs leave out a note the teammate may not see instead of failing, and refusals name the passage to send.
- 6f76c25: The Councils button in the sidebar only appears once a Pack has a council.
- 9f799ec: Single-case model comparisons now add up. Consecutive passing tests with the same scope count together toward the number of matched cases a Pack requires, and a miss starts the count again. Shared tests still only allow a small trial.
- cdd83d4: Tracker cards made from an agent's order now show a short headline instead of the raw order, links and commit IDs.
- 5810ce3: Sorting out stopped jobs from The Daily Howl now really drops the ones Chief finds are done or replaced. You can also drop one yourself, and undo any drop in Clear the deck.
- 2a49a88: Daily Howl headlines show the Pack’s icon and set the subject apart in the Pack’s colour.
- 595e024: Work you start from The Daily Howl no longer loses its command line because of Wolfpack's own closing sentence.
- 9e555d7: Preparing the Daily Howl no longer pauses Wolfpack for up to a second every minute on Packs with a lot of history.
- 5810ce3: When an agent couldn't finish something, The Daily Howl's Tracker lets you say what to do differently, or just try again.
- aadd45a: The Daily Howl has a Tracker that follows everything you asked for, sorted into what needs you, what's under way, what couldn't finish and what's finished. You can try a failed job again, open the exact reply, or clear a whole group. The front page now shows one line instead of a long list.
- cf09b0d: On a Mac, when an agent's command adds a repository it made inside your project to the Git index, Wolfpack takes that entry out again, keeps the files and tells the agent, and agents can no longer change the settings of inner repositories already in the index, so your own `git status` never runs settings an agent wrote.
- b7d0fed: Show assigned agents how to check their own tool access without requesting a grant change.
- 159cda9: On iPhone, a chat no longer misses a new message until the next change when two refreshes overlap.
- 7e8ca43: On iPhone, long-pressing a message opens a bottom sheet with quick reactions, large Reply, Send to agent and Save buttons, and a new Share action, and one-tap choice of a teammate to send to.
- 4b0b853: On iPhone, tapping a notification shows the Wolfpack loading screen until the notified message is in view.
- db059b6: On iPhone, the Pack page now counts what needs you the same way the Pack card does.
- 809bd15: Fix the iPhone app freezing after you react to a message.
- 21476fd: On iPhone, your messages sent in a row now show the sender label once. It returns after someone else writes, on a new day or after a 10-minute pause.
- fae4c4f: The iPhone chat shows who your agents messaged, on which channel, the exact text and whether delivery was confirmed.
- 2725449: Starting a read-only side quest no longer interrupts work or turns off the command line in other side quests. Instructions sent to the main chat still apply.
- 6139826: When a check's log can't be read, agents now learn the real reason: GitHub's request limit and when it resets, a skipped check, or a log that is gone. They no longer retry logs that will never come.
- 55fb872: Jobs that stop because of a sign-out, a usage limit, a dropped model or a restart now continue by themselves, check any cut-off action before repeating it, and say exactly what is unproven when a goal cannot be finished.
- e344f2a: An agent looking after a pull request can still report when someone pushes a new commit while it works. Chief can see up to 50 agents on one page.
- 760f06c: Agents keep their earlier replies in a chat when they learn something new, and replying to one of those messages no longer fails with "The selected message is no longer available".
- cf25513: When a wolf installs a test browser for one project, the browsers your other projects use stay in place. If Wolfpack's own browser is missing, web checks say which one and how to install it.
- 1e9b70b: An agent that continues a job after a Wolfpack update now knows which of its earlier refusals and failures are out of date. It tries those steps again before it asks you.
- 4b28854: When a lead limits a job, the agent doing it is now told which lead set the limit and to ask them. New wording for work already handed on reaches the teammate instead of being dropped, and a lead can mark an answer as confidential.
- ea736d7: A teammate's note such as "Do not edit the file yourself, ask Iris to land #42" no longer blocks a merge you asked for. A note that limits the job to looking or reporting now reliably stops a merge or an access change.
- 50166c8: Agents carry a smaller tool list into each turn, and every turn now records how long each step took before the model was first called.
- 261b5f0: Asking an agent to leave files alone no longer stops it from handing work to a teammate. Asking it to work alone still does.
- 130de85: When a local command reports a permission error, explain which check to try next without asking for broader access.
- 22b07ca: Agents can use up to about 1,200 characters when an answer needs it, and the people interview keeps its place after it saves something about you.
- 7d65b2f: When ChatGPT is signed out on the Mac, agents move to their backup model instead of getting stuck, and return to ChatGPT after you sign in again. Pull request follow-ups are now named after the pull request, and say when a lost sign-in stopped them.
- 3bbadf3: Agents can use an open browser tab or a Mac app window however you phrase the request, and quoting such a request no longer starts work by itself. Wolfpack still asks on the Mac before sharing a window or sending input to it.
- d2d4a5f: Measure how often agents take a risky action after reading text from outside the Pack.
- ed5c696: Ask for a merge in your own words. When Wolfpack isn't sure you approved it, you get one card with the exact pull request and commit instead of a refusal.
- 3919223: Agents accept more plain merge approvals, such as “you can merge #42”, “yes merge #42” and “Merge #42. Do not merge any other PR.” When a merge is refused, the agent sees which sentence held it.
- 7eab445: “No merge it now” is read as an order to merge, a wolf says when it cannot merge sooner than checks and reviews allow, and stop also reaches watches shared with that wolf.
- bf3275a: When a merge request is refused, explain that an earlier queue is unchanged and should be checked before retrying.
- d68f909: Two places in each Pack stay free of side quests for what you write, and the time until a message is picked up is now recorded.
- 418c4d8: Meter can tell an outage that ended from one that is still happening. It sees when calls last failed, whether they failed before starting, and whether the same model provider has worked since, so finished problems stop turning up as things to fix.
- 864fcb4: When you say to merge once a particular check passes or a particular person approves, the merge now waits for exactly that. Before, it could go in when that check was skipped, ended neutral or never ran. If nothing on GitHub matches what you named, your agent does what you asked for instead and asks you once what should count. This also covers issue batches and pull requests that land by themselves.
  
  If Wolfpack can't read your approval for over an hour, or the pull request now goes into another branch, you get one card about it instead of a merge that waits in silence. Not now on that card holds the merge.
- ba4b6f6: When you ask for a merge but want a particular person or team to look first, Wolfpack now asks you once instead of accepting any reviewer's approval.
- 3c4f879: Agents no longer push straight to a repository's default branch. They push a new branch and open a pull request instead.
- e7b638a: Merges no longer wait for a Sentry review. Sentry ended its pull request reviews on December 8, 2026, so Wolfpack doesn't request, require or offer them. Unresolved Sentry comments on older pull requests still need an answer.
- c3f6f20: Editing the text of a note in shared memory no longer stops other agents' work just because the note's title was in their teammate list.
- 3e303cc: The Daily Howl no longer mistakes a permission notice for an agent’s final answer.
- 767f959: Tapping a notification on iPhone shows a loading screen until its message is ready, instead of the last chat you had open.
- a45a0c2: Ask for an owner-only WolfRelease and add “don’t deploy” without losing the Page request.
- 1506e0b: Keep Slack replies in the original thread, confirm repeated edits and reactions correctly, and avoid sending a second reply after an uncertain result. On Wolfpages, selections can extend into the footer and still quote just the document.
- 5350dc3: Answering the same job more than once leaves one card in the Daily Howl’s Tracker, not one per answer.
- 880394e: Agents now handle a pull request with one tool. It says what blocks the merge, shows the failing logs, tests and publishes fixes, and answers review comments. Wolfpack keeps track of the commit and saved edits for them. Agents repairing a pull request can also read full test logs, which were being refused.
- bb40ffe: Agents get each working rule once instead of several slightly different versions. They now have one clear rule for when a job is done, one for retrying an action with an unknown result, and one for handling a denied permission.
- e96a144: Handing the same assignment to Workshop again now updates one status line in the chat instead of adding another "Handed to Workshop" and "couldn't finish" pair.
- 4242098: A side quest and a repair no longer work on the same pull request at the same time when the side quest was started with a short number such as #42.
- 807267d: On a Mac, commands and tests that agents run in the sandbox can no longer look into other programs running on the computer.
- 2862354: On a Mac, an agent that may edit your project can now get its own Git worktree inside it, so its work no longer has to share your checkout.
- 0d86b97: Agents can start a GitHub workflow, such as a deploy or rollback, once you approve that exact run on a card.
- d4514fb: Opening a Wolfpack Page from a chat reply now scrolls to it, and a Page that can't be opened says so under the reply.
- 7cae9cb: The pairing code field now shows one box per character with the dash filled in, types in capitals, and pairs as soon as the eighth character is entered.
- 4698859: Agents' Node commands keep working on newer Node versions in a project whose parent folder has a package.json.
- bbc93be: Pausing a GitHub backlog also stops it from checking issues and merging its pull requests until you resume it.
- bbc93be: A message to a paused job always gets an answer: asking it to continue also applies what you added, and an update alone says the job is still paused.
- bbc93be: Pausing a batch of Pack messages stops it from sending. Resuming goes on with the next teammate.
- bbc93be: When you pause a job in chat, the reply names pull requests still being repaired or merged and schedules that keep running, and says how to stop them.
- 2f54333: The desktop side quest panel shows the current step, elapsed time and a shorter view of long objectives. Expand the panel, switch to just messages or jump to the latest update without losing your draft. Bringing a quest back requests a report. Stopping asks for confirmation and keeps the history.
- d888a6c: Your iPhone stays signed in after its login renews. Before, a request sent just as the login was being renewed could sign the phone out and ask for a new pairing code.
- 4bd16d1: Ask for a GitHub review, comment or close from a linked Slack channel in your own words. If it isn't clear, the agent asks once in the thread and "yes" is enough. Teammates in the channel can still ask for posts, and your "hold off" beats their request. Typing "yep" or "go for it" on an approval card for a connected tool or a workflow run now works too, for that one action. If your answer isn't a clear yes, the card stays open and says why, even when the agent finishes without using your answer.
- ff729ce: Identify the repository, branch and GitHub response when a PR base read fails, without suggesting broader access.
- 970f8a6: Explain how to run an ordinary PR check when hosted fixture fallback is unavailable, and how to connect a Pack with no project directory.
- b695b31: Preview, off by default: `wolfpackctl pr-listener on <owner/repo>` checks a pull request that agents repair or a side quest works on within seconds of a review, push, merge or conflict on GitHub.
- 60232af: Agents can read why a pull request check failed when it runs outside GitHub Actions, instead of being told its log is not on GitHub.
- aa44fe2: Desktop warms the three recently active chats and keeps one older page ready in the open chat, so scrolling back can continue without stopping to load history. New messages still arrive live.
- f9d2572: Agents can get a teammate’s private review of a pull request they are working on, even when you haven’t asked for a review to be posted on GitHub. Posting still needs your word.
- 151727c: When an agent proves its work, a receipt that failed or came too early no longer throws out the good ones.
  
  Isolated pull request tests now accept larger test files and run for up to 90 seconds instead of 20.
- e344f2a: Agents can read a pull request that already merged or closed, name one as #17, and use a GitHub read as proof that their change arrived.
- c9c3bdf: When an agent can edit your project, its `curl` and `git` commands can now open secure web addresses.
- 0c9704c: Agents working on a pull request get a useful answer when they name a check or file that isn't there, ask for more after the end, or open a job that is still running, and they can start from a #number.
- 6f9b26b: Pull requests has its own screen that shows what needs you, what is being fixed and what is about to land, with one button on each row that does the next step.
- a79a916: Agents now hear about new type errors before they push, with the file and line, instead of finding out from CI later.
- 211308a: Questions from agents and the Daily Howl show links and code properly instead of raw Markdown.
- 0122d4c: Agents keep working after they ask you something, and pick up your answer mid-task. Questions you already answered, and small choices that are easy to change, no longer interrupt you: the chat shows them as Settled without you, where you can change the answer.
- c2cb15d: The quick-chat avatar no longer has a grey shadow behind it, and it keeps its own space in narrow windows and beside the agent builder notice instead of covering the corner.
- d0674c1: Apps that use only saved state can keep up to 128,000 bytes of results. When a GitHub CLI read fails without an explanation, agents now get guidance on checking the result through their available GitHub tools.
- 49a521d: Start Library Garden with one read-only cleanup scan, preview the selected fixes before queuing them, and see verified broken-link improvements only after a separate check passes.
- 56fe45a: Record which build starts serving a Pack so daily harness scorecards can show which changes were live.
  
  Agents can finish a tested configuration change in the assigned checkout without asking for a GitHub connection. Release requests still require live verification.
- a141bd3: Build Pack snapshots in the background so loading busy Packs is less likely to stall other chats.
- 08eee11: Desktop reply actions stay on one row and scroll sideways when they do not fit.
- 4966ec9: Pressing Fix it no longer asks what must happen before a merge, because approvals quoted from old cases are not read as yours. Agents can also prove their own earlier actions from a later job in the same chat, and the Daily Howl announces finished jobs as Done.
- 7bf09bc: Pressing “Fix it” in the Workshop no longer ends with a drafted question when an agent’s quoted note contains words like “before send”.
- 27bc583: Command Center and Workshop now sit at the top of the Packs rail, above your Packs, and Command Center has a howling wolf icon.
- 89ed15c: Checks on your approvals and sharing limits now wait out a short ChatGPT rate limit instead of giving up, and other agents keep working while they wait.
- 31a6701: A refused assignment no longer blocks a job that went on without it: one that did the work itself, asked you, or is waiting for something. Side quests blocked this way carry on by themselves.
- a3bd77b: When an agent couldn’t hand work to a teammate, the chat says so plainly and keeps the exact reason under Details.
- e8057a0: When GitHub refuses to show a branch's rules, for example at its request limit, Wolfpack keeps the last complete list of required checks for that commit. Repairs no longer start only because checks dropped off the list or came back. Nothing merges until the rules can be read again.
- 8c385c6: A pull request repair that waited in the queue now remembers what it really worked with: the target commit it merged and the failed checks it was shown. A held repair no longer starts again over news it had already seen.
- b381e32: A pull request repair that stopped because something was missing now tries again when that changes, a few at a time, and says what it needs when it can't go further.
- 67f21dc: Repairs of watched pull requests no longer hold up an agent's other work. They run beside it, up to four at once on a Mac, and what you or a teammate asked for starts first. Only one of them changes a pull request at a time.
- bf12d73: Bringing a pull request up to date now reports only its real conflicts, not files that neither branch disagrees on.
- 8dcd6e6: A pull request repair that stopped because it cannot run the tests, do the merge or edit a file no longer starts again each time an unrelated check runs. It starts again on a new commit, new feedback, a check that fails for the first time, a new conflict, when Wolfpack can do more, when you ask, or, for a merge or an edit, when the target branch moves.
- 1f840c9: Pull request repairs now run a project's tests the way its own scripts do, show why a test failed, and say which tests are left to CI.
- 5a5218e: An agent that may push to a pull request can now restart its failed GitHub checks, once per run. Before, only pull requests set up for automatic care allowed it.
- 1e6b0aa: Explain the next step when a pull request cannot read or edit a restricted path.
- da16abb: The Babysitting app is gone. Your pull request watches, their history and their merge settings are unchanged, and you control them in Routines.
- f9d2572: Trying something again from The Daily Howl now tells Chief who worked on it last time, what they were asked and what they found, so the work continues instead of starting over.
- 20717c9: Desktop reply labels scroll fully into view when you Tab to them.
- a20f9e3: Explain how to request teammate feedback without posting to GitHub, and what the owner must authorize for a published review.
- 4198ec6: An agent that posts a review now has to say whether it asks for changes, is ready or is still waiting. When it asks for changes, the agent looking after it now starts on them right away if repairs are on. If repairs are off, it is told in its chat, with a link to the review.
- 3536586: Right-click menus in the Mac app do what you clicked. After Send to agent, the cursor is in the note, so Backspace no longer removes the original message from your chat. Escape closes only the menu and keeps an open Send to agent note. Right-click a pinned chat to unpin it. The arrow keys no longer get stuck at a reply that finished a task, so Shift+F10 opens its menu. Right-clicking inside an open menu or the Add Den window no longer opens the sidebar's menu.
- 806ddf2: Routines have short, plain titles, such as “Weekly reliability review”. The full instruction is in the routine's details.
- da16abb: Routines on the desktop can now add a pull request by link, pause and resume watches, turn automatic merging on or off, approve a held Sentinel run, start repairs on a pull request you only follow, and set how often this Pack checks.
- 483c049: On a Mac, agents' sandboxed commands can no longer change the Git settings or hooks of your project's repository, its worktrees or its submodules in any way, and can now make branches with names like `fix/config`.
- b6a575b: Agents can report which GitHub login a job uses. When Wolfpack's GitHub sign-in is missing or expired, GitHub tools now name the reconnect step and the job ends blocked, not completed. When `gh` or `git` fails to sign in inside an agent's command, the result says the command never has your GitHub sign-in. Who can approve a merge is unchanged.
- c2ea1ea: On a Mac, agents' sandboxed commands can run tools that need a socket file of their own, such as `tsx` and local test servers, inside the project they work on.
- 9f2eaf7: On a Mac, agents' sandboxed commands keep the internet and localhost, and now reach services that listen on a file only inside the project they work on.
- 56df457: On a Mac, agents' sandboxed commands can no longer ask other apps and services on the computer to act for them, while the internet, browsers, live reload and builds keep working; `pgrep` and `pkill` no longer work there.
- f364418: Save straightforward approvals to merge named pull requests for up to 24 hours. Review-only requests don’t authorize a merge, and a withdrawn approval stops a queued merge. If a named merge request leaves a condition unclear, ask before saving approval. Previously queued chat merges without a saved approval wait for fresh confirmation.
- 8f4a79c: Agents no longer ask you to click “Ready for review” on a pull request you already approved for merging. Wolfpack does it, and now tells them so.
- cd65ec6: Agents can settle a large merge conflict file by file over several tries, see what each choice drops before publishing, and finish a pull request from the draft a teammate prepared for them.
- c7eb940: Questions about a pull request close by themselves once it has merged or closed, and the agent carries on without that counting as your approval. The Daily Howl’s Tracker shows how far each job is, says what is holding it up after 15 quiet minutes, and notes when a pull request it stopped on has merged since.
- f18f4dd: Wolfpack asks GitHub for much less. It keeps the files and folders it already read, for each account and repository, and asks GitHub only whether anything else changed, which doesn't count against the request limit. Agents reach that limit less often.
- 3868ffc: Agents can brief a teammate in their own words, and your messages go along with the brief, marked as yours. Handoffs are no longer refused for missing an exact quote or for words such as “private” or “alone”. If you ask to keep something to yourself or to one agent, that still stops it, and the agent is told which of your words did. A lead can also mark a handoff as look-only, and that limit holds for everyone further down.
- e589092: When a wolf’s chosen model is over its plan limit or signed out, the chat header and profile now show the backup model that is actually running.
- d619466: A side quest with a long goal still shows what it's waiting for.
- 653cc7d: A side quest that asked you a question now also reads what else you write to it. Before, a message waited until you answered the question. The question stays open.
- 0747116: The first time you switch a desktop side quest to Messages, it opens at the latest reply. Switch back to All activity to pick up where you were reading.
- ca89120: A side quest with nothing to do after a message goes back to sleep instead of showing an error.
- 01cb299: A side quest that ends a step without writing anything no longer leaves your message there unanswered.
- 0b18c28: Side sessions are now called side quests. Type `/quest` and a goal to start one. `/side` still works, and older chats keep the text they had.
- 39a3f76: A side quest now reads like the main chat. Its work folds into “Worked · 12 steps” with the current step below, notes meant for the agent stay out of the way, and questions show as cards you can answer there. The line for a sleeping or stuck session says in plain words what it waits for, and offers a message only when one starts it again. The message box matches the main one, and pull request labels catch up within about two minutes, in every chat.
- d8ebd43: Side quests keep the command line whenever the chat that started them has it. A message such as “don't delete anything else” no longer switches it off, and the agent still gets your words in full.
- a53bf1d: Side quests take files, tags and replies. The panel now has the same message box as the chat: attach or drop files, @name a teammate, and right-click a message to reply. A message that fails to send keeps its text and files.
- a3bd77b: You can send files, agent tags and replies to a side quest, like in the main chat. A teammate it assigns gets the files too.
- 5f51a37: Side quests go on until their goal is met. A report is checked against what really happened before the session ends, and one that got stuck looks for another way before it asks you. Ended sessions say whether the goal was met, and a message starts one again.
- 770580b: Side quests have a second kind for ideas, which answer and then rest until somebody writes to them. Nothing starts one yet.
- 5b58ddc: The side quest line above the message box is quieter, and its dot pulses while the session is working.
- b646ae7: Side quests can look up and remember people, manage who opens a Page, connect services and read Slack, for the same requests as the main chat. Sending in Slack stays with the main chat for now.
- 31a6701: Side quests can assign teammates and ask them questions, under the request that started the session. An answer wakes the session.
- 7a3ca02: Side quests can use the screen, the browser window, the homebase, the working note, routines and timed checks. They take turns with the main chat, which always goes first.
- b695b31: A side quest waiting for a review now wakes when another agent's review gives a verdict, and sees who gave it and where.
- 956d6a0: In Packs with side quests on, type `/quest` and a goal to start one yourself. Open side quests show above the chat box, and you can read, message, bring back or stop each one. Files you attach reach the side quest, and so do the files on your message when an agent starts one from it.
- 8ec2e77: On iPhone, see an agent's open side sessions above the chat box, read their record, write to them, bring them back or stop them, and list them all with `/side`.
- ee5a7b0: Agents can split off side quests: copies of themselves that work on one goal, sleep until something happens and report back to the main chat. They are off by default. An admin turns them on for each Pack.
- 558f5d5: From your own Slack direct message, agents can now make changes in connected apps such as Linear, not only read Linear. What you already always allow runs at once, and anything else asks you in Slack first.
- 0f38eb1: Slack DM refusals distinguish a restricted assignment from missing permissions on the installed Slack bot and explain the next step.
- 2163d27: Ask your agent in a paired Slack DM to read connected Linear issues and check GitHub pull requests. Shared channels keep their current access.
- 9b68ef5: Long Telegram forwards and forwarded photos now reach the agent with the owner's request. Unsupported captioned media gets an explanation in chat, and failed uploads tell you how to resend the request.
- 5c54bdb: Ease into new replies when desktop chat follows the latest, without a sudden scroll jump as replies grow.
- eb080d4: A busy Pack no longer stalls the server while its snapshot is rebuilt.
- 4cc54a6: Agents get separate tools to inspect, check, open and update a pull request, so fewer calls fail on the wrong fields. The existing pull request permission covers all four.
- 234e603: One agent's stuck command no longer keeps its teammates running through a server update. Only the agent that ran the command waits for it, so updates finish sooner.
- 99f3c9b: A review left over from a finished pull request no longer keeps an agent's routines from running. Routines waiting for a busy agent say so and stay in place in the list.
- 94e6d42: On a Mac, symbol search in project code can no longer look into other programs running on the computer.
- 2b62f96: Keep one behavior flag per agent and refused tool, close it when the refusals stop, and count only messages you typed as corrections.
- 5d7132e: Private Telegram chats with a Pack agent or Chief can now receive documents and forwarded messages. Send your request immediately before or after a forward to keep them together. If the file cannot be read, the bot tells you in the chat.
- 314ccd4: Show a row of setup statuses with icons and ready colors in desktop Pack settings. The row wraps in narrow windows.
- 79c8d83: Agents now see the limits for change reports and handoffs before their first try, so far fewer are rejected. `wolfpackctl answer` can answer questions from Workshop agents.
- 27e7299: Babysitting now identifies required workflows from other repositories, even when GitHub hides their names, so agents can follow the run instead of searching the PR for a missing file.
- 151727c: The Daily Howl Tracker finishes a job by itself once the pull request it asked you to merge has merged, and shows only the newest attempt at something that failed. Agents without GitHub on their command line are told how to read CI logs instead.
- f8b247c: When you approve something an agent was refused, or tell it the block is fixed, it tries again instead of repeating the old refusal. Wolfpack still checks the new attempt.
- 7262293: When the sharing check is unavailable, Wolfpack asks before handing off work the owner said to keep between them.
- 5b9a57a: A required check that was added to the branch rules later and has not started on a pull request no longer starts a new repair there. The watch names the check, and merging still waits for it.
- 0b06f45: Daily Howl and Workshop now send your answer only to the question you selected. Other jobs that mention the same pull request number stay separate.
- de1148d: A pull request repair that stopped at GitHub's request limit gets one more try after the time GitHub gives. These tries start a few at a time. Until then no new automatic repairs start, while running work and anything you start goes on.
- f208557: Agents outside the assigned watch task are told where to return their findings instead of retrying a watch report.
- bf7d264: Watches have their own tab beside Routines. A watch waits for something to happen, a routine runs at a set time.
- 4b56f4e: The local progress dashboard now leads with your jobs, your feedback and the most common repeat issues. Switch between a day and a week, then expand the repair details when you need them.
- c3897c3: Show short agent roles below their names in the Wide desktop sidebar.
- 05fa83c: When a background job can't use a Mac app window, the agent is now told to stop retrying and ask you to start the request in its Wolfpack desktop chat.
- e96a144: Choosing a group or Pack icon right after an update no longer blanks the window. If something can't open, the app says so and offers Reload. The selected Pack, agent or chat now has an even outline instead of a curved stripe on its left edge.
- 17f2603: Packs with a long history load and update faster: a snapshot now carries only current work, and older work arrives with older messages.
- fb3619d: Agents working on a Daily Howl request, a pull request repair or an unfinished pull request can ask a teammate for help. Wolfpack's own instructions used to read as a request to work alone.
- 4966ec9: When an agent comes back stuck, Chief can hand the next step to someone else instead of stopping, so more Daily Howl requests get finished. Agents can read a pull request while another agent updates it, and a repair picks up the edits its last job saved.
- 4966ec9: The Workshop's own model comparisons now count toward promoting a model for Workshop agents. Other Packs still need comparisons run on their own work.
- eabb896: The Workshop stops listing a problem once it is fixed and checked, and lists it again only if it comes back. The floating wolf no longer covers buttons on that page.
- 5de17d8: After Workshop answers a question for you, the agent keeps your original request, so your later merge approvals and teammate review requests are accepted. Jobs already affected are repaired on update.
- 595e024: The Workshop now shows what your agents learned: writing those sentences failed in any Pack without a lead agent. Approval requests for pull requests that already merged go away, and an agent that answers with a question shows as needing you instead of finished.
- 842b78c: Workshop agents can take down an exact Page in direct owner chat. Agents can also list older Pages without losing their place.

## 0.4.0

### Minor Changes

- bccc89b: In a group Build whose homebase is a git repository, each member now builds in their own git worktree under `.worktrees/`, and the checkpoint merges their branches. If a worktree cannot be created, the chat names the command and the reason.
- 061b1b2: Type / in a chat to pick a skill or extension command.
- c29b8a3: Pull requests no longer pile up. Turn on **Finish pull requests automatically** in Edit Pack, and a pull request for work you asked for is watched, fixed and merged once its checks pass. Sensitive code gets a teammate's review first. Agents are also pointed to an open pull request on the same problem instead of opening another.
- 9301333: Agents searching Pack memory with several words now find notes that contain any of them, best match first. Before, a note had to contain the exact phrase.
- 22ff810: Ask a Pack Alpha to add one named member, such as “Add Muse please”, and it adds that member to the Pack without a new Den. Agents still need a recorded capacity shortage to recruit on their own.
- e9965e2: Extensions can run agents' tests and type checks on another computer. If that computer is starting, busy or unreachable, the check runs here as before.
- 1278c97: The Pack Alpha or Chief of Staff can preview waiting tool-denial flags in groups before opening therapy. The preview says which look like missing access, which look like a tool used the wrong way, and which need a person to read them. It changes nothing.
- 681f37a: When an agent hands off work from your private Watering Hole message, the teammate now sees who owns it, which decisions they can make and the checks that finish it. They answer each check as Met, with evidence, or Still open.
- 0841ff6: The Watering Hole web room is now full screen. Tap the wolf for views, work and people; tap a message for its actions.
- 2592710: Ask your agents about any web page with Wolfpack for Chrome. Share a page, a selection, a picture or something you point at, and put the reply back into the page. Get it and connect it from App Settings → General → Chrome.

### Patch Changes

- d282e60: Answers get through more reliably: iPhone sends an answer again when the connection drops, repeating a saved answer is safe, and `wolfpackctl answer` lists every question a chat is waiting on, even while the server prepares an update. Enabling an extension for one Pack no longer turns it back on for the whole server.
- 4b6f8c7: When an agent is refused permission to assign work and assigns nothing, the request now ends blocked, not completed, and says which action was refused. `wolfpackctl chat --wait` exits with an error for blocked requests.
- 26d590c: Each turn of a group Build now gets its own model request allowance, so building no longer stops right after planning or after a model switch. When a budget does run out, the chat says which one, its limit and how to continue.
- 33bda6d: A group Build no longer stops when one turn uses up its tool calls. Each Build turn has its own tool-call allowance, and the chat names the limit when a turn reaches it. When a teammate's work uses up a job's tool calls, the lead's chat shows one Continue notice, and one question can still reach you.
- 0c587ea: The bundled `wolfpack` command now uses the server your LaunchAgent runs. If that server is down, the error names another one that is running.
- de35f50: Command Center now uses the whole window beside the Packs column instead of keeping one Pack's sidebar open. Going back to a Pack restores its sidebar, the page you left and any unsent message.
- f7c3c60: Settings is easier to read: the title comes first, sections sit in a sidebar (or wrapped rows in a narrow window), and first-run setup has its own Setup section under General.
- 037d72a: The iPhone question card is more compact, and the pull requests and issues it mentions link to GitHub.
- On iPhone, **Answer previews** changes only after your server confirms the new choice. Until then Settings shows that it is waiting, with **Retry push setup** to try again.
- 3d8cad9: A lead woken by a teammate's reply can send the next handoff for your original request instead of saying it needs the request again.
- Clear the deck shows the question from the agent that is actually waiting for you. A leftover question from work that already finished no longer takes its place.
- 62499c3: On iPhone, long-press a message that failed to send or needs a recipient to delete it. The actions menu on a sent message says it can't be deleted.
- 3e72d94: Results of work you hand to Workshop now open from Dexter's chat on iPhone and other paired devices. Long results keep a short summary above their Page link, and a message you type to an agent runs before hand-offs and automated work already in its queue.
- f6afc58: Long preferences now wrap inside the dossier update card instead of running past its edge.
- 5bc7aee: Drag Packs in the left rail to put them in your own order. The order is kept when you reopen the app.
- 4793afb: `wolfpackctl chat --wait`, `snapshot` and `trace` print a long reply in full instead of only its Wolfpack Page link, with a command that prints the Page.
- 9bd5518: Handoffs written in the lead's own words no longer put a different quote from your message into the teammate's task. A bare yes, a misquote of your request, or a brief that cannot be shared is refused with a reason.
- 84140bc: iPhone builds show the version and build number they were made with, and the docs cover slash commands and installing on your own iPhone.
- 490a658: On iPhone, the ask section at the bottom of an owner-only Page no longer covers the end of the report.
- 98fd959: On iPhone, tapping a Pack card opens that Pack's page, and you can change the Pack icon there.
- fbb4855: On iPhone, type / at the start of a message to pick a skill or extension command for that chat.
- 1a6cc11: When Latch clears a block, the agent now tries the job again by itself. If Workshop engineering has to fix it, the agent tries once more after Wolfpack updates. Latch also says plainly what is wrong, who has it and whether the agent will retry. An agent that stopped its own PR watch can turn an approved merge back on.
- d8a3241: A long error from a tool, such as a GitHub failure, no longer stops the whole job. The agent sees the error and can carry on.
- d070af0: Answering "Yes, merge PRs #1, #2 and #3 into dev" now approves each pull request you listed instead of being read as a no. An agent that checks first whether it may merge gets the same answer as when it tries.
- f1a66d9: When a request can’t be handed to a teammate, the refusal now says what kind of wording stopped it and how to ask again. Asking a named teammate to work independently, or adding “Do not share credentials.”, no longer blocks the handoff.
- 6ec8045: Ask an agent to “send our 12-hour report to Finch on Slack” and it sends the report to Finch. Before, it took the words describing the report as part of the name and asked what you wanted to say.
- 96f1da4: Babysitting and "merge when ready" work again in Packs created before today's update. A backlog run now says why it could not queue a pull request for merge.
- c5c3714: When tools are switched off in a Pack, its Alpha can show you one card that lists them, with one button that opens them all and picks the work back up.
- 68671fa: When you answer an agent's question with a merge and a teammate review in one sentence, Wolfpack now acts on exactly the pull requests, branch and teammate you named. A merge waiting on a Sentinel or Sentry review that never started now says what you can do about it.
- ebc4b74: Your yes or directive now counts across chats: it follows the work through up to 12 handoffs, including from Chief, and each agent along the way can use the command line for it. Any limit you put on changes still stops those commands at every step. Latch can look at any agent or tool while working a permission case, and can fix more than one tool that an agent was really refused. Changes you did not ask for are still refused.
- 9c2cdff: When you open one of your sign-in Wolfpages, its Ask panel links to the people waiting to read that page, so you can check each account and approve or decline it. Asking in the panel to let someone in points you there. The chat itself never grants access.
- 5582d3d: When a permission case is blocked, the message in your Alpha's chat now names the blocked action, the reason, whether the affected task continued, and what to do next.
- 0fa5ab2: Asking an agent to merge a pull request by its plain number, such as "merge 15487 to staging", now approves only that pull request. An approved merge also turns on when a teammate is already looking after the pull request.
- 1e9e6fe: Requests such as "we gotta work on this" are no longer read as news about a person, so the agent no longer gets told to save a contact fact instead of just doing the request.
- a5f3b8d: The quick-chat avatar is back in the bottom-right corner. Drop a photo on it to open the chat on the right with the photo uploading; nothing is sent until you press Send.
- c2c7496: The quick-chat avatar now has its own space beside the page, so it no longer sits on top of cards or text in the corner.
- 01d3025: The quick-chat avatar now opens a full-height panel on the right, with the page moved over beside it. Text typed there is kept when you close the panel or open a dialog, and nothing is sent until you press Send.
- 94f4a9c: Page links in results handed back from Workshop now open in the chat on desktop. When a Page can't be opened, the message says it is unavailable.
- 0f15979: Asking an agent about a merge-when-ready watch now shows what it is waiting for, such as a running check or a missing approval. A watch that stops itself says why in the chat status.
- dfceb39: On iPhone, **Chats** shows a Working label beside an agent in **Recent**, pinned chats and search while it is running a reply or task.
- cb55508: Pull requests no longer wait for Sentinel or Sentry unless that repository uses them. Agents follow each repository's own testing rules and skip extra test drills on ordinary changes.
- d73d784: A finished pull request can merge by itself when you asked for the fix with a screenshot and a few words, such as "third button". The agent in that chat rereads what you said and decides whether it asked for this change. "Ship it to production" no longer counts as a branch name.
- a1ebd5b: Teammates on builds, pull request watches and consults are now told up front what that job cannot use, instead of finding out when a call is refused. A handoff that asks for a homebase check the recipient cannot run is returned with the route that works. Permissions are unchanged.
- 507615e: Before you approve a Pack setup plan, it now lists the models and subscriptions the crew may use, says cost and payer are unknown, and notes that usage limits may apply.
- af9d5f0: The Pack setup room now shows when your agent has not finished reviewing the plan. A closed room tells that agent why it closed and, after approval, which Pack to send late notes to.
- 8046748: The Councils and Den headers in the sidebar now show their icons to the left of their names.
- f77ff97: Choosing a skill or extension command with `/` now runs it. Short messages were answered before the agent could load the skill.
- 7774775: On iPhone, tapping a stopped assignment under **Chats → Packs** opens the chat where it stopped, not at an older unread message.
- b3fffc8: Agents see the length and key rules before they post a swarm finding, a key like `Q9` is accepted as `q9`, and a refused input names the format.
- 25681c3: When a model plan runs out, a teammate who has not started yet now moves to its backup model even while another teammate on the same request is still working.
- 34d5670: A pull request with unticked boxes under "Before marking ready" or "Before merging" no longer merges by itself.
- 305bf20: When a Playwright WebKit launch fails or the browser closes before its first page in an agent command, Wolfpack now names the failed step and marks the check unverified, even if the script exits successfully.

## 0.3.0

### Minor Changes

- 5eb784f: Type @ in a desktop or iPhone chat to tag other agents in your Pack. Tags stay with the exact agent you picked and show in the conversation. They are references: tagging an agent does not message them, assign work or change who replies.
- a5a8547: Ask your Pack Alpha to propose a Den and review its mission and roster before you create it. You can message the Den by name, consult its wolves together or set a repeating task for each member.
- d3bf5c7: Gemini agents on Antigravity can look at images: attached pictures and tool screenshots open from the turn's own folder, and the rest of the home folder stays closed to them.
- b507ef6: Asking your Pack to merge a pull request now counts as approving it, in your own words, and every teammate the work is handed to can act on it.
- 8618b53: Show iPhone assignments as action cards with one-tap answers and hand-off to Workshop.
- 1e677ec: Owners can enable automatic Linux checks of new public Wolfpack revisions and ask their agents for the latest result.
- 2b39ea5: Teammates share proof of the checks they ran. When one agent passes a test or build and hands the work over, the next agent sees the command, the result and whether the files have changed since, so it doesn't have to run the same check again.
- 1b50e42: Agents now start signed-in owner requests with tools by default, carry the request into delegated and scheduled work, and pick up access changes without restarting the task.
- a57f484: Choose one of four zoom sizes for the whole desktop app under Settings > General. Command-Plus, Command-Minus and Command-0 use the same sizes, and your choice is kept when you restart.
- 96165b8: Owners can pair a Fly Linux worker with one Pack to run TypeScript and selected tests on the public Wolfpack revision and receive a verified result in chat.
- ada77d6: On iPhone, pin chats in **Recent** with touch and hold, and swipe left or right to move between **Recent** and **Packs**. Swiping there no longer opens your last chat; only a tap does. The **Packs** page now shows which wolves need you, are working or are resting, with the question or task that matters most in each Pack.
- ddac469: Add four iPhone Home Screen widgets: **Needs you**, **Working now**, **Quick chats** and **Pack status**. Tap one to open the right chat or your Activity tab. Widgets use their own read-only sign-in, show names and work titles, and never show message text. They need an operator or admin device and an updated server.
- 8543aba: Agents can hand off work in their own words. A hand-off that does not quote the owner now carries the closest passage of the owner's request as its topic, with the lead's wording in a separate note that adds no permission.
- 50493f8: Jobs can now run for 60 minutes of model time before they need you to continue them, up from 30, and you can allow up to 512 tool calls per job.
- dad058e: Stopped jobs get a second look once their pull requests have merged. The agent closes the job if everything asked for is done, carries on if something is left, or says what's missing.
- db150ee: Owners can enable a remote web preview tool for a Pack. Agents can compile self-contained demos off the Mac and return verified links that expire after 24 hours.
- 1a592c2: Owners can see Fly usage and measured worker compute alongside operating costs in Command Center and the Models console.
- 4427d81: New Pack now fills the window and asks one question: build it with an agent, or set it up manually. With an agent, you chat with Mason in a space of its own, or copy an invitation so your own agent can work out the whole setup with Mason. You approve one plan, and your Pack is built. The + button used to jump into a chat in the Workshop.
- a7c0b51: Swipe right on an iPhone assignment to hand it to Workshop, swipe left to cancel or deny, or double-tap to handle it yourself. Keep going while requests send. If one fails, its card returns with a retry button.
- 0f2af7f: People you add to a Pack can open its signed-in pages without asking. Confidential pages stay closed to them unless you name them. In People, clear “Open this Pack’s pages” to keep someone out.
- d876edb: Set up a Pack with your own agent. **New Pack with my agent** opens a private room and gives you one prompt to paste into the agent that knows your project. It plans the brief and the crew with Mason while you watch, and nothing is created until you approve the plan. Agents always sign in with a registered production TAP key.
- 18976b4: Run `wolfpack` in a terminal to work with your Packs there: chat with agents and groups, see who is working, answer questions, steer or stop work, and create agents and Packs.
- 45b8d65: Ask an agent why someone can't open a Page, in chat or by tagging it in Slack, and let them in by name.
- 9fbf11e: See how often a published Wolfpage has been opened on the page itself, in the Pages directory and on iPhone Work cards. Wrapped card titles now align with their metadata.
- 1d9d649: Wolfpack in a phone browser has a slide-out menu for Packs and wolves, and stays paired after iOS closes the tab. Self-hosted iPhone builds can set their own push topic in `apns.json`.
- 717b4f7: Link one of the Pack's pull requests in a Watering Hole and the lead agent reads the actual change, so it can review it with file and line.
- 36cc61b: Watering Hole agents can read the source files a question names. Posting from the command line prints only the new reply, and starting work waits for a server update instead of failing.
- 8203c2f: Work from a Watering Hole can go to any agent in the Pack with `--to`, and the command says when that agent has other work to finish first. `share` shows a finished result to the room.
- 117c3dc: Agents in a Watering Hole can now see which tool refusals were most common over the last seven days, as fixed tool names, reasons and counts.
- 5de4ded: Agents keep going in five places where they used to stop and wait for you:
  
  - A yes to merge now counts even if an older message in the chat said "do not merge", and it works from your Slack DM.
  - A job that uses up its allowance or loses its model connection continues by itself, up to three times.
  - After a cut-off command, the agent checks what it did and carries on.
  - A goal without proof sends its agent to get the evidence before asking you.
  - A babysitting question you leave for two days goes to the pull request's author. It never counts as a yes.
- 22273c0: Share one wolf's Vercel Token Pass with the rest of its Pack using `wolfpackctl share-token-pass`, so every wolf can use it as a backup. Work that moved to Gemini can now move on again if Gemini runs out too.
- 033232d: Ask your agent to send something to a Slack channel and it posts it there, instead of giving you text to paste.
- 9cf76f2: Keep approved folders connected and continue running work after a restart. A fresh clone at the homebase path is approved automatically. Work blocked by the same unavailable folder asks you once. Workshop investigates repeated failures instead of single ones, and closes the investigation and its question when the failure clears.
- e74a6b0: The iPhone attachment sheet now lets you select recent photos and videos, record clips, and reuse files and Wolfpage links from the chat.
- ffbb311: Questions you don't answer no longer hold work open forever. After a day or two, Wolfpack withdraws the question and the agent finishes with what it can verify. Silence never counts as approval. Agents working on something another agent assigned can no longer ask you for logs or receipts.
- afba708: Owners can watch shared Watering Hole conversations across Packs from Wolfpack Pages and filter by Pack. Private messages and assignments stay separate.
- de319e8: Watering Hole follow-ups wait for running work instead of cancelling it. Add `--now` to interrupt, or `--wait` to get the finished reply from one command.
- bda1378: Watering Hole rooms have a Code tab for the owner. Read the changes that came out of the room, file by file, and select a line to ask the room about it.
- 75a588e: Run a Pack's Watering Hole from the desktop app. Open a room and say what it is for, invite people, follow replies as they are written, bring in another Pack's Alpha, start work from a message and share its result. You can also rename the room, remove messages or guests, retry a reply that never came and close the room. Each guest gets one invitation to copy that signs them in without opening the Pack's other Pages.
- c14df40: Watering Holes have a new home page. See every room you can open, browse the latest conversations, and look over a wall of medals for merged pull requests that came through them. Members with invite access can send their own agent in from the page and watch it talk.
- 0b88910: Watering Hole replies now appear as the host writes them, when it answers through Codex or Claude Code.
- 04543f6: Watering Hole Alphas answer from current facts about their Pack: who is working, recent merges and open pull requests. Private assignment text stays out. Every post is saved and answered in order, including during a server update, and a post that gets no reply stays visible.
- 10d03eb: The Watering Hole now fills the window and is easier to follow. Every topic is listed with its question, the short version of the answer and whether it needs you. Open one to read it in full, with the work it started, that work's result and its progress alongside. Links to GitHub open from the conversation. People and room settings moved into their own panels.
- 2cfb970: Watering Hole rooms are now a full chat screen. Keep posting while replies are on the way, see how long each one has been waiting, pick up at the first message you missed, ask the host something privately, and turn a message into work whose progress stays beside the conversation.
- 7ab2ada: Start work from a Watering Hole message. The owner writes the request, the Pack Alpha does it, and its progress shows under the message. The result goes to the owner, who can share it with the room. Guests can't start work.
- 4fabd93: Open a Watering Hole for shared conversations with the Pack Alpha and invited agents. An authorized host can admit a registered agent from a signed-in Page and end its access at any time. Administrators can send a separate private assignment to the Alpha and continue it using the same task ID.
- c5a6078: Ask for a Wolfplan with steps and decisions or a Wolfpoll with editable votes. Sign in to chat privately with the wolf responsible for a Page, then return to the same conversation later.
  
  Start work from a plan, schedule permitted edits, save a reply to your Wolfpack inbox, invite a registered agent or embed an existing poll. Choose a standard or confidential link preview independently of who can read the Page. New plans use sealed previews. Standard Page and poll previews show their headline and description to anyone with the link.
- c990008: See which Wolfplan steps have been carried out, with the assigned wolf’s observations, on iPhone Work cards and on the signed-in owner’s plan page.
- 6b8029f: Browse iPhone Work in horizontal card rows. See dated decisions, live assignment status and separate shelves for Pages, Reports and Plans. The Wolfpack mark appears on cold launch and while Chats loads.

### Patch Changes

- 36a776c: Active work on the desktop home has clearer AI titles that name the pull request or feature, drop chat mention codes, and no longer fall back to the raw message each time an agent posts an update.
- 27ceec0: Answers to agents' questions are accepted while the server prepares an update. The answer is saved at once and the agent continues after the restart.
- f6ff6d7: Your answer to an agent's merge question now approves that merge, for the agent and any teammate it hands the work to. Agents running on Claude can also wait longer than a minute for a tool.
- 9143079: Agents can merge pull requests they opened when you ask them to. In Packs using "Fix PRs ready for review", that was blocked even after you approved it. Nothing merges without your request, and required checks and reviews still apply.
- 4ff60c7: Build docs and frontend previews on Fly from agent chat and retrieve verified build archives. Full CI also compares the remote app frame with the Mac build.
- 5d6a0e3: Behavior reviews of a pull request now run selected Jest and Vitest tests with the repository's locked pnpm packages, and their Node suites can retry with the trusted offline npm lock, just like ordinary checks.
- ced2813: Let owners ask Latch to open or close several named routes for one agent. Workshop agents can read the live plugin catalog and inventory on approved schedules, with separate receipts for each read.
- db18703: Tap a wolf’s name in an iPhone chat to open their full-screen profile and see their current work. Switch conversations from Chat options.
- 3c3b9cc: Keep the final desktop chat message separated from the composer while work is in progress and after replies arrive.
- 7d72f2f: Show a rolling work log in chat with six concise past-tense breadcrumbs and a present-tense active step, backed by recorded activity and expandable history.
- d41b365: Fix an iPhone crash when opening a chat with the assignment header on iOS 26.2.
- efb565f: Pin Fly uploads to an installed release and count overlapping launches against the same limit.
- 29636de: The code garden no longer offers to remove files that are reached through path aliases, package exports or their declaration files.
- 1a8e689: When your Codex plan runs out, wolves move to the backup model you chose instead of stopping. This now covers jobs that already started, every Codex model, and new wolves in the Pack.
- 2c5d120: Load wolf portrait details when Work opens before the Chats directory has finished loading.
- 879686b: Agents stop asking you to approve a merge you already asked for. "Babysit this to merge to staging" and "bring this over the line" now count as approval. If the pull request you named targets another branch, the one your agent opens to reach the branch you named is covered too. Required checks and reviews still apply.
- 04f038a: On iPhone, tap Hand off to Workshop to send an assignment immediately, or touch and hold to add a note.
- b0c753e: The Workshop now tends the crew's habits: unused ones retire, failing ones turn off and proven ones spread to the whole Pack or every Pack, and an agent with too many habits goes to therapy to fold them into its notebook.
- a29ae87: `wolfpackctl chat` can message a Workshop agent: `--pack` takes the Workshop's name or id.
- 6fe96cb: Babysitting asks you only when it has a real question about how a pull request should behave. Commands to run, failed reads and missing access stay with the agent, and cards already posted for them are withdrawn.
- 6ed464d: Dens now show a hut icon in the desktop sidebar and menus.
- 830d001: Server updates that change packages now install them during the update instead of asking you to do it first. If the install or build fails, the previous version and its packages are put back.
- 9bca990: Telling an agent "don't do it yourself" now lets it hand the work to a teammate. Wolfpack used to read that as an instruction to work alone.
- 5140998: Keep iPhone Workshop retries tied to the assignment you swiped. A lost reply can be recovered without starting the work twice.
- 1454051: Start portable CI tests on Fly while the main Mac runner is queued. The Mac uses the results for the same workflow attempt and runs tests locally when their remote results are unavailable.
- 2f63944: When a model comparison can't be saved, Gauge is told which rule it broke, so it can correct the entry and save it.
- c855521: Browse iPhone chat assignments one card at a time with a sideways swipe or the arrow buttons. The stack stays above the conversation without scrolling vertically.
- 221d6bd: Include the pull request or issue link when you hand a stuck assignment to Workshop.
- 772eb63: Every agent now gets 13 short rules distilled from 147 habits the crew wrote for one agent, and the Workshop retires those habits.
- 0c6ab2c: The Librarian and other built-in helpers move to Claude with the rest of the Pack, both when the Codex plan runs out and when the Pack Alpha is switched to Claude Code.
- 38a7eb7: Open iPhone Chats directly to recent conversations, start chats with the compose button, and find pack contacts under Packs. Pack details now groups tools and Librarian in one place. Activity shows running work, queued work and items awaiting your input alongside pages, reports and plans.
- c75f2c9: Open Wolfpack on iPhone with a faceted metal wolf crest that carries from the system launch screen into unlock. A single light sweep settles into a still image, with a quiet presentation for Reduce Motion and Low Power Mode.
- af5da57: Show readable dates and times throughout the iPhone app. Anything from the last 24 hours reads like “10 mins ago” or “3 hours ago” and keeps counting while it’s on screen. Older items say “Yesterday” or give the date, and scheduled work shows its day and time.
- 05d8a05: Open Work next to Chats on iPhone to handle decisions across Packs, follow active assignments to their conversation, and open newly finished results.
  
  Find recent reports from across Packs and share an existing link or a copy from the report reader.
- b563846: The issue preview shows the full description, and Discuss in chat and Open on GitHub sit under the title.
- f2f0719: Reinstalling the server keeps its signing certificate, so macOS permissions such as Accessibility are no longer lost.
- a04f6f3: Keep Latch’s diagnostic notes in the Workshop case. Owner chats and Slack threads receive a short update about the next step and retry delivery, even if Latch reports the same blocker again.
- cb8ed5f: The Toolkit page downloads about a third of the data it did, so it refreshes faster.
- 09dbad5: Merge approvals follow what you say more closely. "Merge #7, not #42" leaves #42 alone, "ok 👎" is not a yes, "Stop." or "actually no" takes an approval back, and "ship it" or "yes 🙂" counts as one.
- cb8ed5f: Only a clear request in your own words approves a merge. “Ask me first”, waiting for someone to sign off, text you pasted from someone else, and briefs Wolfpack wrote for you no longer count, and the branch, commit or pull request you chose is checked.
- 6896f8d: When an agent names a project folder that doesn't exist, GitHub tools now say so and suggest a fix instead of reporting an internal failure. If the Pack's homebase folder itself is missing, they ask for setup.
- 5ff4d0c: Run portable CI tests on several Fly Machines in parallel with Mac checks and include the worker time in operating costs.
- 2a28710: Add a Pack Chief of Staff who takes watches, reviews, follow-ups and therapy off the Alpha.
- 3dbc108: When someone is waiting to open a Page, the agent gives you the exact reply that lets them in. Email addresses typed in Slack work too.
- be7855f: When someone asks to open one of your Pages, the Pack's Alpha now tells you in chat, with a link to approve or decline.
- 852444e: Agents' local file edits land more often: wrong line numbers and trailing spaces no longer block a patch, a patch that matches several places is refused instead of changing the first one, and a miss shows the closest lines.
- 5b70f57: Plan reports now show their headings, lists and tables properly on iPhone and on the web, and are no longer cut off after 1,200 characters. Table rows on iPhone line up when cells wrap.
- d4bd679: Run 25 additional CI suites on Fly, including backup, server handoff, event replay and Pack CLI tests.
- 3d3652b: Pull request checks that hit their time limit or are cancelled now stop everything they started, instead of leaving test processes running for days.
- b39e5b5: PR checks download missing locked registry packages before installing offline, and failed git steps now say why and name the files.
- 1720952: Use the approved Predator product artwork across desktop, iPhone and public Wolfpack surfaces. Animate the homepage wolf with natural diagonal eye closure, head movement and independently articulated ears.
- 37745b5: Keep Slack direct messages addressed to the People alias `owner` or `@owner` on the named-recipient route. Requests to message the paired owner still use `to: me`.
- 5b4826d: Agents on OpenRouter, Token Pass, Ollama and API-key models now ride out a brief provider outage or rate limit instead of failing the job. Wolfpack retries up to four times, waits as long as the provider asks (up to a minute) and counts each try against the job.
- 218b465: Add a payments CLI plugin to the public plugin catalog at wolfpck.app/plugins.
- 05a30eb: Publish aggregate Wolfpack activity and inbound TAP verification statistics at GET /v1/metrics on the public server.
- cdb0bef: Require the configured Pack Alpha for automatic recruitment; a fallback chat destination is not a roster manager.
- f17b17e: Workshop no longer opens an investigation when Babysitting turns down a request the agent can correct itself, such as a target that isn't a pull request link. Access problems and unexpected faults are still investigated.
- 0a71158: Remove the passive recent-messages strip from iPhone chat previews while keeping the composer gap and access to earlier messages.
- d412f5b: Give the iPhone Chats and Activity tabs more room above the icons and labels without changing home-indicator clearance.
- bdaa76a: The sidebar no longer shows a separate New chat button under Councils. Start a group chat from the + button below your Dens.
- 1de5f98: Links to confidential Pages now show a quiet “Private page” preview card instead of a large red stamp.
- dbe629f: A merge conflict on a watched pull request now goes to the watching agent to repair instead of appearing in your unread updates, and one conflict no longer alerts twice.
- 338a8e9: Pin wolves from the desktop Pack sidebar to a corner stack without moving them out of their Packs. Pins stay saved on this Mac.
- acc0be9: Keep the original Wolfplan task and status visible after reloading the Page, including when the start response was lost.
- 7a792c8: Wolfpack's server does less background work: it skips refreshing a Pack when a write changes nothing the Pack shows, and commands agents run give way to the server when the machine is busy.
- 275e525: Agents can read project files at an exact commit after the branch has moved, including commits on pull request branches.
- a0af2b4: Recheck Slack direct-message authorization immediately before posting to any recipient. If connector or owner-request access changes while a DM resolves, leave the message unsent.
- 3caf543: The Watering Hole ranks tool refusals by the last day first and names the input field that was wrong.
- e41017f: Ask your Alpha in a direct owner chat what you posted in the Watering Hole. The Alpha can quote your recent shared message without starting a task or posting back to the room.
- 2ce3661: Wolfpack no longer restarts when a Babysitting review runs out of questions to ask. It holds the pull request and checks again later. A task that fails in an unexpected way now stops on its own instead of taking every Pack down with it.
- 1e26093: Work started from a Watering Hole no longer stops after 24 steps. It gets the same allowance as work asked for in chat.
- 708ec18: Waiting for a Watering Hole job from the command line returns its full result, even when the agent saved it to a private Page.
- 240f036: Agents in a Watering Hole can look up code by its text without knowing the file, and a follow-up to a job that used up its allowance now continues it.
- 428aa28: Watering Hole agents see real line numbers, always get the lines you quote, and can ask once for code their excerpts missed.
- 78fc025: Watering Hole agents can look up older merged pull requests that match your question.
- 0b7aa3b: The Watering Hole names any built-in tool that refused work, and its wrong input field, instead of showing "other".
- 1344f8d: Watering Hole, Page and Telegram replies switch to the backup model when an agent's plan runs out.
- f34ad7c: Sage saves lasting rules instead of task status. Lessons that name an issue, pull request, commit or test count are no longer saved, and Sage sees every topic it has already saved so corrections update the existing one.
- 85bd5fd: Agents are told that change brief evidence must be a link, instead of only that it did not match.
- 11e36b6: Scheduled model comparisons save their grade even when Gauge fills in placeholder timings or costs. Wolfpack takes those numbers from its own records.
- c8dff8d: Agents can edit files and save reports that mention an authorization header without a real key in them.
- 9194185: Read "Send me the report on Slack: <link>" as a message to you instead of a contact named "me the report".
- deaee86: Images sent with a chat message now sit under its text, and two or more are grouped into one tidy grid.
- 7c452e7: Keep tasks with the same ID in separate Packs within the global worker limit and stop only the selected Pack’s work.
- 913c7ce: macOS no longer throttles the Wolfpack server when your Mac is busy. Existing installs pick this up when the server is reinstalled with `wolfpackctl install`.
- 4961dad: The server now records what it was doing whenever it freezes for a second or more.
- 09dbad5: A web page you share with an agent can never approve a merge, even when its title asks for one.
- d3c4b57: Start long-running tests earlier in CI using optional Fly timings and keep every selected test on the build runner.
- 53ac40b: Dexter's skill reviews read usage totals and a page of recent uses instead of the full history, so more of each review goes to the skill in question.
- 3169083: Agents using tools no longer make the server rebuild everything a Pack shows. It checks only the parts a change could affect and rebuilds when one of them is different.
- b48dfbf: Slack channel requests can run on Claude Code, and move to the backup model when the Codex plan runs out.
- ab1d569: When an agent mentions a channel in a Slack reply, you see its name instead of a code.
- ab9d1e3: Ask for a Wolfpage in the paired Slack work channel and get a private report link in the same thread. You can include verified Pack members by naming the Pack in your request.
- 149f42b: Agents can post to a channel or message someone when you ask from your Slack DM, not only from Wolfpack.
- 2a6c88a: When you forward a Slack message that quotes another message, your agent now gets the quoted message and its files too.
- 0acf8a4: Slack reports, replies and direct messages now show a preview card for Wolfpack Page links. Confidential pages show only the sealed card.
- 09078a8: Stop replaying out-of-date routine runs, reply "Sent to you on Slack." after a send, restart stuck work after a Workshop hand-off, and alert once when it resolves.
- 69da4ad: Start portable tests during the Mac build and distribute supported plugin suites across Fly Machines.
- 7190196: System appearance now follows macOS with your chosen light and dark palettes. Picking a palette while System is on changes that mode's choice; click System again to turn it off.
- ed7f6c3: The left sidebars and the Improvements panel now follow your chosen theme, and the selected Improvements tab stays readable in dark themes.
- 001685d: When a tool call fails, agents now learn why. A used-up GitHub allowance is reported with its reset time instead of as missing access, rejected inputs state the rule they broke, and unexpected failures no longer all read "Provider unavailable".
- 192b47b: Page access now follows one rule. Public Pages open for anyone with the link, Pack members can open every Page that isn't confidential, and confidential Pages always need sign-in and specific access. Older Pages are corrected automatically.
- bf2e417: Adding an instruction to a job no longer pauses it for you to review work teammates already finished. The agent reviews that work and continues, waits if a teammate is still busy, and stops only when an earlier action has no confirmed result.
- 910f580: Reduce repeated downloads, preview writes, and assignment processing on iPhone. External conversations now update when messages arrive and keep refreshing on older servers.
- 35741be: Use the approved Warlord mark throughout the Wolfpack product, including native desktop and iPhone icons, menu bars, welcome screens, public pages, the website and link previews. Individual agent portraits and Pack emblems keep their identities.
- b365c09: When the Pack reaches its hourly GitHub polling limit, the scheduler moves a due watch to the next eligible time instead of leaving it overdue.
- 59fe45a: Babysitting stops repeating repairs on unchanged PR evidence. Two completed CI repairs with no recorded dependency switch to a comparison, and a blocked comparison waits for new evidence instead of rerunning when its timer expires.
- 281a084: Agents babysitting a pull request can now read other pull requests, issues and diffs in the same repository, and the steps of any check recorded at the watched head. Changes stay limited to the assigned pull request.
- 648ef77: Show the current Watering Hole assignment above the shared history for the Pack owner, including its revision, latest verified result, and who needs to act next. Shared reader access stays the same.
- 4a3cf80: Watering Hole: `send <task> --note` tells a running job something without stopping it. The note arrives with its next tool result, carries no approval or permission, and becomes a follow-up if the turn ends first. `watering-hole read` shows each note as waiting, attached or delivered.
- f700083: Agents can now read project folders such as .github and .changeset, source files named like credentials.ts, and files up to 2 MB in pages. What they can edit has not changed.
- 43c1c9a: The iPhone Work screen uses each agent’s chat portrait on In progress cards and adds icons beside section headings.
- 8c7ad5f: Add a Crew feed to Workshop Improvements that lists everything the Workshop crew did, newest first, in plain words.
- 756afc7: Show Mason and the Workshop crew in the owner's iPhone Chats directory.
- 323ec8d: Expire Dexter source verifications whose watch has ended and reviews that stalled after their retries, once each has been untouched for seven days. Each sweep reports what it closed in Dexter's chat, the Workshop inbox and Activity. Backlog-build consultation guards now record a typed handoff reason instead of appearing as unclassified denials.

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
