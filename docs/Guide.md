# Wolfpack

Persistent AI agent teams that keep working while you are away. A **Pack** owns its agents, conversations, work and SQLite database. Its **homebase** is the project checkout the team works on.

The runtime is **wolfpackd**, a headless Node server that runs at login under launchd and keeps agents working when every window is closed. Clients connect to it:

| Client | Where | Docs |
| --- | --- | --- |
| macOS desktop app (Electron) and menu bar icon | This Mac, over loopback | [Run on this Mac](#run-on-this-mac) |
| iPhone app (SwiftUI, Face ID and passkeys) | Anywhere, through your server's public address | [ios/README.md](../ios/README.md) |
| Server console with the admin assistant | This Mac, `/console/` | [Server console](Server.md#console) |
| Slack owner DMs | Slack | [Slack](Server.md#slack-owner-dms-and-channel-operators) |
| `wolfpackctl` and the HTTP API | Scripts and other agents | [docs/Server.md](Server.md) |

Shared pages, Council watch links and guest invites are served on the public port, at the public address you configure ([public address](Server.md#public-address)). Pages can be limited to people who sign in with Google or GitHub ([signed-in pages](Server.md#signed-in-pages)). Remote sign-in uses passkeys and per-device credentials ([devices and access](Server.md#devices-and-access)).

## Find your way around

| To learn about | Read |
| --- | --- |
| The server: process, API, auth, public address, backups, operations | [docs/Server.md](Server.md) |
| How the pieces fit and why | [docs/Architecture.md](Architecture.md) |
| Changing Wolfpack: setup, tests, desktop proofs | [CONTRIBUTING.md](../CONTRIBUTING.md) and [AGENTS.md](../AGENTS.md) |
| Agent tools and grants | [docs/Toolkit.md](Toolkit.md), [docs/CodingToolkit.md](CodingToolkit.md) |
| Agent Apps (Issue Queue, Image Gallery) | [docs/Agent-Apps.md](Agent-Apps.md) |
| Extensions: install, enable per Pack, write and share your own tools | [docs/Extensions.md](Extensions.md) |
| Council seats and hearings | [docs/Council_Seat_Interview.md](Council_Seat_Interview.md) |
| Agent prompt templates | [docs/Wolfpack_Agent_Prompts.md](Wolfpack_Agent_Prompts.md) |
| Building and publishing a release | [docs/Releasing.md](Releasing.md) |

To have a Pack work on Wolfpack itself, select this checkout as its homebase and link the root [agent instructions](../AGENTS.md). The shared Pack Toolkit is in **Workspace tools → Toolkit**. Use **Pack menu → Apps** to open or pin Agent Apps. The **Library** holds the project's documents and the Librarian, which answers from them and keeps them current ([Project library](#project-library)).

## Import a local macOS desktop profile into the server

Open the profile with an import-aware Wolfpack desktop, then quit normally. Stop
`wolfpackd` for the destination root before importing, including any LaunchAgent
that would restart it. Run `node server/ctl.ts --root <server-root> import <profile>`
with explicit, separate paths. Do not start a standalone daemon on the desktop
profile itself. The import refuses if it cannot establish ownership, including
when the desktop is still open or the profile format is unsupported.

The importer copies missing Packs and preferences only. It does not replace
existing server data or import Secure Vault files. SQLite recovery runs on private
copies and does not change the desktop profile. Rerunning the command skips data
that is already present.

## Run the headless server at macOS login

From a stable checkout with dependencies installed, run `npm run ctl -- install` as the signed-in user (not with `sudo`). Pass `--root <dir>` before `install` to choose a server data folder. Stop any manually started daemon first. The LaunchAgent runs at login, and launchd restarts it after exit. It uses the current Node executable, checkout and default loopback ports, so keep both paths in place. Use `npm run ctl -- status` with the same root to check readiness.

One job is installed per user at `~/Library/LaunchAgents/com.wolfpack.wolfpackd.plist`. Logs are under `<root>/server/` in `wolfpackd.stdout.log` and `wolfpackd.stderr.log`. To restart the supervised daemon, run `launchctl kickstart -k gui/$(id -u)/com.wolfpack.wolfpackd`; `wolfpackctl stop` alone does not disable `KeepAlive`. To stop it persistently or change the root or checkout, run `launchctl bootout gui/$(id -u)/com.wolfpack.wolfpackd`, then remove the plist before reinstalling. Booting out the service does not delete server data.

## Run on this Mac

To install a released build, run:

```sh
curl -fsSL https://wolfpck.app/install | sh
```

or download the disk image from https://wolfpck.app/download/. See [Releasing](Releasing.md) for what a release contains.

To run from source on an Apple Silicon Mac, install the Xcode Command Line Tools, Node 24.15 or later and the GitHub CLI.

```sh
git clone https://github.com/hathbanger/wolfpck.git
cd wolfpck
npm ci
npm run dev
```

The install includes Codex 0.179.0 for account chat and the agent builder. Sign in with your own ChatGPT account using `npx --no-install codex login`. Choose the Wolfpack checkout in **Workshop** to set up Dexter. In **Create Pack**, choose your project as the homebase. GitHub operations use your own repository permissions.

Each Mac starts with its own profile. Pack databases hold conversations, team setup answers, drafts, reactions and pending model choices. Wolfpack migrates existing drafts and reactions when you open their Pack. Theme and desktop notification preferences live in the profile's `preferences.sqlite` and migrate on launch. Accounts and private Pack history stay on the Mac.

Run `npm run package:mac` to build and install Wolfpack in `/Applications/Wolfpack.app`. Each successful build replaces the installed app and prints the path to the retained build artifact. If Wolfpack is already running, quit and reopen it to use the new build. The bundle includes Electron, Node and the locked production dependencies. The build uses local ad hoc signing. For a signed, notarized build you can distribute, use `npm run release:mac` ([Releasing](Releasing.md)).

## Personal secrets

Open **Workspace tools → Secrets** and choose **Open global secrets** or the current Pack’s vault. Global entries are available from every Pack in this Wolfpack profile. Project Packs and Workshop each have a separate vault. In Chief’s Command Center, only the global vault is available. Use **Add secret** for a credit card with a billing address and optional separate shipping address, a phone number, an address, or a custom value. Select a saved entry to view, edit or delete it.

Wolfpack opens a native Mac window and asks for an enrolled biometric such as Touch ID. The Secure Enclave protects the encryption key, and the local SQLite database contains encrypted entries. The vault locks when you switch apps, after five minutes of inactivity, when the Mac locks or sleeps, or when you choose **Lock now**. Save edits before leaving the window. A vault requires its original Mac and biometric enrollment to reopen.

These entries are for the owner. Provider keys that an agent uses in the background still use the separate **Agent credentials** grants on the Secrets page.

## Try the workflow

1. Create a Pack with the starter agents. Choose a face in the left rail to open its conversation. Click the selected agent again, or double-click another agent, to open **Agent details**. Click the same icon to close the sidebar. Drag the sidebar’s left edge to resize it, or focus the divider and press the left or right arrow. Wolfpack remembers one width across agents, Packs, and restarts. Edit the name, role, avatar, icon color or private memory there. Use the new name for future requests. Membership, ongoing conversations and grants keep the same ID. Right-click an agent for quick actions, or right-click empty sidebar space to add an agent or create a Pack. Each conversation has its own binding.
2. New starter agents use local Ollama with `llama3.2:3b` so a fresh Pack works without an account. Start Ollama and make the model available. Click the current model at the top right to search the models on this Mac or browse a provider’s catalog. If Ollama is missing the selected model, use `ollama pull llama3.2:3b` or choose a different binding.
3. Give DATBOI a concrete task. Send **chat with Vox on it** in the same chat. You can also start with a specific question, such as **ask Vox “which sketch should we use?”**. Open **Contacting Vox about it** to inspect the delivered question. When Vox answers, DATBOI reads the delivered reply and responds to you in DATBOI’s chat. **Heard back from Vox** opens their actual conversation. A casual question needs no sign-off. An older delivered question can be resumed from **Workspace tools → Tasks**. To leave a message for later, tell Tim to give Jim a message to hold. Supply the line or say **your choice, surprise me**. After **Jim saved your message** appears, open Jim’s chat and ask **What was the message Tim left for me?** If you coach Vox in private with “If someone asks for a product name, suggest a lobster-themed name,” Vox can apply that rule to relevant agent questions. The bookmark beside **You** on your original message opens the remembered instruction. **Forget instruction** removes it from future teammate replies. **+ → Ask a teammate** lets you choose the recipient and edit the question directly. An ordinary request such as **lets message Jim again for a new blender name** goes directly to Jim. Ask explicitly for a draft if you want to edit the question first. Personal chats you start track model calls and native turns without a fixed call count. Teammates share the job’s active compute time, and your Pack’s configured Toolkit allowance still applies. Background and group jobs default to 24 model calls or native turns. **Workspace tools → Tasks** shows the accountable owner and root request counter. Stop job cancels that root and descendants. A self-contained teammate question starts its own job once earlier work has finished. A question that depends on the previous task’s topic keeps that budget. During an active job, **+ → Start a new task** starts separate work.
4. Open the **+** in the composer and choose **Review variants** to inspect four bundled studio designs. A managed agent can present the same gallery with a recommendation. Submit a choice or custom answer. Reopen the card or type **show them again** to see the same versions.
5. Use **+ → Propose note** to review the exact title and Markdown before creation. The Knowledge view reads files from the Pack’s knowledge directory. The Pi search tool reads only that shared directory.
6. To change providers, click the model in the chat header. Choose **OpenAI**, **Anthropic** or **OpenRouter**, search by name or ID and select a model. **Connect** opens the trusted inline credential card. Save securely and approve the scoped grant. The picker reopens with your choice selected. **Use model** applies it to this conversation. OpenRouter was exercised with openai/gpt-4.1-mini. The runtime checks model IDs and credentials. Revoke ongoing model access from Secrets. **connector.verify** performs one local challenge without returning credential content.
7. To use your existing ChatGPT sign-in, click the model in the conversation header, choose **Codex account**, select an account model and click **Use model**. On Apple Silicon this requires native Codex 0.179.0. If signed out, run `codex login`, select ChatGPT and refresh the picker. Codex sends this conversation’s bounded context to OpenAI and manages its own authentication and native sessions. Account chat supports text and images on models that advertise vision. Each native step uses one model call and shares the job’s remaining runtime. If a teammate stops before replying, open the original chat to retry their reply or continue without them. The separate **Codex** option runs native chat against local Ollama. Other installed assistants currently expose discovery or registration.
8. For an API provider, the inline **Secrets** card looks for supported keys in this Pack’s own `.env`. **Choose .env…** selects another project file for this request. Review the names, click **Check keys**, then explicitly save the matching accepted key and approve the requested grant. Wolfpack recognizes `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY`. Checks use each provider’s authenticated metadata endpoint. A project can pass this check and still lack inference credits. Pasted keys and authorized keys under **Workspace tools → Secrets** also have **Check with provider**.


To leave a message with an agent, write `Share the message with Joey when asked: "Meet at noon."` in that agent’s personal chat. A label under the message shows who can ask for it. **Stop sharing** withdraws it. Joey can then be asked to contact that agent from his own chat.

An agent carries its Pack profile into personal and teammate conversations. An owner can set several details in one personal message, for example “Your preferred review method is a paper walkthrough. Your specialty is typography.” Each field keeps its source and can be updated independently. A teammate asking about the agent receives an answer from that agent’s current Pack profile. You can name your own fields with “For your Pack profile: handoff cadence: every Thursday”. A bookmark on the original message and **Agent details → Remembered in chat** let you inspect or remove the detail. Direct assignments update the same field. The private notebook has its own sharing controls.

To change how one or more agents work, choose **Dashboard → Change behavior**, say what should change and send it to the agents it concerns. To work with a single agent, open **Agent details → Therapy for <name>**. Describe what went wrong. The agent reviews its recent runs, names the cause and proposes the smallest change to its instructions, notebook or profile. The panel shows the change as a diff, with a rehearsal of the current and proposed instructions against the incident. **Apply fix** saves it as a new version, and **Restore** brings back an earlier one. After a fix is applied, the agent's next relevant runs are checked against it. The Pack Alpha runs the same sessions with its teammates when you correct one in chat or a teammate keeps hitting the same denial, and sends each fix to you for approval. See [Agent therapy](Agent_Therapy.md).

Right-click a chat message to copy it or delete it from your transcript. From an empty composer, ↑ highlights the latest message. ↑ and ↓ move between messages, Delete or Backspace removes the highlighted message, and Escape returns to writing. Undo restores the message. Removing a bubble from the transcript keeps the underlying task and agent history.

Right-click an agent in the sidebar and choose **Delete…** to remove them from the active roster. The confirmation explains what is retained. **Settings → Removed agents → Restore** brings back the same history, files and identity.

The default data directory is Electron’s userData directory for wolfpack-desktop. Set WOLFPACK_PROFILE to an absolute directory to isolate a development profile. Pack stores are under packs/&lt;uuid&gt;. Encrypted credential records are under sealed/&lt;uuid&gt;, sealed by the local wolfpackd server under a master key kept in the login Keychain on macOS. See [docs/Server.md](Server.md). Local teamwork needs no public service, account or relay.

On macOS, point the installed app at an existing local profile with `defaults write local.wolfpack.desktop WolfpackProfilePath -string "/absolute/path/to/profile"` and reopen Wolfpack. This setting stays in place across installs. `WOLFPACK_PROFILE` takes precedence for an explicitly launched session. Run `defaults delete local.wolfpack.desktop WolfpackProfilePath` to return to the default folder.

## Pack drawer

While Wolfpack is running, new agent messages and Dexter’s published improvements can appear as native macOS notifications. Click a banner to open its Pack and conversation, including after closing the window. The chat you’re actively reading stays quiet. **Pack settings → General → Desktop notifications** controls banners across all Packs and includes **Send test**. macOS controls banner style, previews and Focus in **System Settings → Notifications**. Development uses a signed Wolfpack launcher with the same notification identity as the packaged app.

Open **Workshop** in the sidebar to work on Wolfpack with Dexter. Dexter checks in the background that pull request watches keep working while its daemon is running. Repeated watch failures go to Dexter automatically, and confirmed recoveries appear in chat and the Workshop inbox. Enable autonomous reviews for a Pack to have Dexter turn evidence from completed assignments into reusable skills. Releases appear in the Workshop inbox. [Set up Workshop and submit a review](../CONTRIBUTING.md#workshop-and-execution-reviews).

Choose **7 days**, **14 days** or **28 days** to compare Workshop lessons with the preceding period. **Helpful uses** and **Wolves helped** show running totals. **Success rate** shows daily results from wolves who reported a success or failure. Skipped and unrated uses appear separately. A gap means there were no reports. Switch **Crew activity** to **Packs** to see where lessons helped and expand a row for details.

**Run rate** is the average number of tokens all your Packs use a day over the last seven days, or since the first use when that is more recent. Beside it you see the last 24 hours, how much of the total was cached, how much went to looking after pull requests, and which Packs use the most. It shows money only for models you pay for by use, never for a subscription. The graph below shows tokens over time, stacked by Pack. Choose **Day**, **Week** or **Month**, point at a bar to read it, and click a Pack to see it alone. Only the owner sees it.

When a wolf asks something you would always answer the same way, answer it and choose **Teach this**. Wolfpack writes your answer down as one line, such as “I can share synthetic tests with Anvil without asking.” Edit it if it says too much or too little, then save. The next time that wolf has a question or an approval the line covers, it gets your answer without asking you. A lesson can cover anything you can answer on a card, including merging, spending, publishing and deleting, so word it as narrowly as you mean it. A lesson never gives standing access: turning on a tool, letting in a guest and connecting a service always come to you, whether you switched the tool off or a new Pack started without it. Where your answer was **Always allow**, the lesson allows that one time.

The wolf tells you in its chat each time. **That’s it** confirms it, and after three the notes stop. **Not quite** lets you reword the line. The wolf then asks you again with its new answer marked, until you pick that answer. Anything you write that limits or stops that kind of work counts from then on, in any chat and however long ago, until you lift it. A hold on one item stands even if you wrote it before the lesson. Editing a lesson lifts nothing. What you press counts as well. A pull request whose watch, repair or merge you turned off is yours to merge. The wolf also asks again, with its answer marked, after you dismiss such a card, choose something else, turn off automatic merging, take back **Always allow** or change what the wolf is told. Removing or correcting a lesson, or hiding the answer it gave, also takes back that answer if nothing was done with it yet. If Wolfpack is unsure, the wolf asks. **Agent details → Library → What you taught me** lists every lesson, with edit and remove. You can teach from an answer you gave in the Mac app on the computer that runs Wolfpack, or on a paired device with the administrator role. Answers from a command line or another session don’t count, and neither do answers from before this version. It needs a wolf that runs on Claude Code or a ChatGPT account.

Use **Approvals & questions** to inspect evidence, request changes, approve a lesson or answer a wolf. **What’s new** shows lesson highlights and the latest news. Routine updates stay here quietly. Decisions and confirmed recoveries can still get your attention.

Workshop agents can read and work with every agent in every Pack: its role, notebook, chats, jobs and token use. They can send an agent a job (the reply returns to the Workshop agent's chat), and tune how it works. Work that outside people or agents started or can read, such as a group chat with a guest, a Watering Hole, a shared page or Slack, does not get this access. Credentials stay hidden, a Pack that turned off `pack.query` keeps it off, and agents in other Packs still see only their own Pack. See [Agent therapy](Agent_Therapy.md).

Click the Pack icon to open its dashboard and drawer. Click the Pack name to switch workspaces or the pencil to change its icon. The dashboard shows recorded activity, team workload and indexed files. Escape returns from a teammate conversation to the screen that opened it. Pause or resume work in Settings. Toolkit, sources, memory, activity, and permissions are accessible from this drawer. Search or scroll the Game Icons picker and click an icon to save it for this Pack. Game Icons artwork is by the [Game-icons.net contributors](https://game-icons.net/about.html) under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).

Issue and pull-request links have distinct icons. For repositories recognized from the homebase or its audit, visible links share batched GitHub status checks, cached for ten minutes. Other repositories use a limited public lookup. The original link remains usable when status is unavailable.

## Configure a Pack’s workspace

Open **Pack menu → Edit Pack** for the workspace, team, project connections, and tool permissions. Changes to the name and workspace are saved together. Unsaved edits stay available while navigating in the app. Choose a homebase here or in **Create Pack**. Paste a folder path or use **Choose folder**. Select **Write instructions** for an inline brief or **Link Markdown file** to read the current file at each run. The Pack keeps its own storage under the Wolfpack profile. Agent details show the inherited homebase.

Open **Add agent** and describe the teammate you need. The signed-in Codex builder updates a profile preview with a short description, responsibilities, and day-to-day work. Keep chatting to refine it, or use **Edit profile** to change it yourself. **Browse profiles** shows reusable agents from your other Packs. Choose **Agent toolkit → Customize** to search the Pack’s tools and add or remove them for this agent. Builder drafts list the tools their role needs and show gaps for unsupported operations, missing setup or tools removed from the kit. You can adjust the kit again in **Agent details**. **Settings** holds the model and instruction files. Click **Add agent** to save the profile and open its chat. The form starts with the most recently added agent’s model in the Pack. In the Pack builder, **Start over** starts a fresh interview and index. You can also archive members recruited in that recommendation.

In **Add agent → Settings → Agent instruction files**, preview and select personal or project Markdown instructions. Wolfpack checks your home directory and the configured project root for AGENT, AGENTS and CLAUDE files, including Claude agent definitions. You can change the selection in agent details. Selected files belong to that membership. A missing file has a repair action.

Managed Pi and both supported Codex chat adapters use the selected working directory and effective brief. Existing filesystem and tool permissions apply. A settings or file change takes effect on the next run, with a new backend session when necessary. Claude and Gemini currently support discovery only. Run `npm run proof:homebase` for live Pi and local Codex verification, add `-- --account` to verify the signed-in adapter, or run `npm run proof:homebase:desktop` to exercise the desktop flow in a disposable Pack.

## Build a Pack from a homebase

Choose a project in **Create Pack** or **Edit Pack**, then open **Pack menu → Pack builder**. Wolfpack inventories the working tree, builds a searchable full-text index, extracts import relationships and reads existing Graphify graphs. The index lives in the Pack profile. Indexing runs in the background and checkpoints completed batches. Reopening Wolfpack resumes an interrupted index when the source fingerprint matches. Reindex after changing the project.

The builder uses **GPT-6.2 Astra** through the installed, signed-in Codex account on Apple Silicon. Opening the builder enables this cloud planner to request relevant file excerpts, full-text searches, graph relationships, existing homebase Toolkit indexes, Git and GitHub evidence, and deployment metadata. The host brokers these reads. GitHub uses the project's remotes and existing gh sign-in. Railway uses a locally linked project and environment. If the linked Railway environment has been deleted, the builder can still inspect the linked project’s services and accessible environments. Fly uses app names found in project Fly TOML files and the local flyctl sign-in. **Refresh connections** updates deployment access without rebuilding the index. The audit shows connectivity and coverage. A missing planner sign-in can be retried after setup.

The planner interviews you about the project. Describe your goal, answer the follow-ups that matter to you, then choose **Recommend my team**. Each proposed agent has a remit, a first assignment, and project citations. You can rename agents, choose their runtime, and add any subset. Your brief, interview and recommendation survive restart.

The index includes eligible text files up to 32 MiB each. Binary files, ignored paths, dependency/build directories, symlinks and common credential files are excluded. So are nested Git clones and worktrees, and any nested folder whose `package.json` has the same name as the project's, such as a copied checkout, and mktemp-style scratch folders such as `wolfpack-pr81.hqqU3L` that proof runs leave behind. Submodules stay in. The audit shows the number of files indexed, skipped paths, graph coverage and traversal limits. GitHub and deployment metadata are scoped to the selected project. Run `npm run proof:team-audit -- --github` to exercise the signed-in planner, GitHub reads, interview, team creation and restart in an isolated desktop profile.

After adding a recommended agent, choose **Start first assignment** on its card or in agent details. The agent gets your goal, interview answers, and evidence references in its own chat. **Open assignment chat** returns to that work after restart. For project and open-issue questions, agents can resolve the homebase Git remote and read the live GitHub tracker using the local gh sign-in.

## Assign a goal

Ask a question or give an agent a goal in its personal chat, such as “Prepare a crew handover for the Aurora pilot. Include the confirmed dispatch station.” If another Pack member has relevant expertise, the agent can choose that member, ask a question and use the answer in its own reply to you. Give each agent a descriptive role so the others can find the right person. Click the activity in chat to read the pair conversation.

Each agent uses the voice in its profile. You can ask for a different tone, format or level of detail in any message. Ordinary answers stay in chat even when they’re long. Ask for a report, a write-up or a Page, in any wording, when you want a separate document. To read a full report in the conversation, ask for it “in chat only.”

For a status update, the agent tells you where the work stands and flags any decision you need to make. Open the work record for checks and supporting evidence. If you want to know which checks are still open, ask the agent directly.

**+ → Assign a goal** marks any wording as an assignment. You can also type `/goal` followed by the brief. For ordinary questions the lead can consult up to three specialists in parallel within the original job budget, even when you leave the choice of teammates to it. Click a specialist’s name in the chat to see their exchange. The lead brings the findings back in one reply. Ask it to work alone for an independent answer. Manage **Consult a teammate** for the Pack or individual members in the Toolkit.

Click a selected agent in the rail to edit **Ask me about** and **Areas I own**. Pack builder fills these in for new recommendations. Agents can use both fields and up to three recent examples of completed shared work to choose whom to ask. Click an example in agent details to open the task that produced it. Examples come from published Knowledge notes and shared Pack memory that the viewer can access. Each Pack maintains its own directory.

Open **Handoff details** in a specialist conversation to see the requested result and evidence already checked. The lead resumes when the reply arrives. **Knowledge graph → Task outcome** opens the lead’s answer. A decision saved to shared Pack memory links to its contributors and the evidence reviewed during the handoff.


## Leave a message for a teammate who asks

You can put the wording first. For example, tell Jilly `Hold onto this message: "hello from the otherside". Pass it to Hilly but only when they ask for "the message".` Jilly keeps the line until a matching question arrives from Hilly. On an older unrecorded instruction, **Hold for Hilly** saves that original line.

For the other direction, tell Jilly `Will you tell Hilly a secret that they'll tell me if I ask? The secret contents is up to you.` Jilly invents a line and sends it to Hilly. Once **Hilly saved your message** appears, ask **What’s the secret?** in Hilly’s personal chat. This stores an invented chat message for the owner. API keys and credentials belong in the separate **Secrets** form.

In Alice’s personal chat, try `If Charlie asks for the message, tell him “potato chips”.` Alice confirms the save. In Charlie’s chat, send `Hey, ask Alice for "the message".` Alice’s exact words appear in the pair conversation. Charlie reads them and answers in your personal chat using his own role and model. You can also ask for his interpretation in the same message. On an older forwarded reply, **Get Charlie’s take** uses the answer already received. Use **Stop sharing** on Alice’s original instruction to end future lookups. A recognized instruction missed by an older build offers **Hold for Charlie** on its original bubble. That action saves it for a future question.

## Private notebooks

Open **Agent details → Interview** to talk through an agent’s behavior using its personal chat model. You can include a recent reply, discuss what happened, then review and edit its proposed operating instructions or private notebook. **Apply changes** saves them for subsequent runs. Its role guides personal and team assignments. The notebook supplies private context in personal chats.

Click the selected agent’s wolf to open **Agent details → Private notebook**. Save a note there to use it in future one-on-one chats. Team questions and group turns use their own context. The history button lets you inspect and export an earlier revision as Markdown.

**Clear note** stops supplying the note to future turns. A turn already in progress can finish. Wolfpack retains the transcript and earlier versions for the owner. **Share a copy…** previews the saved text and destination Pack before creating a separate Markdown file in Knowledge. Later edits to either copy are independent.

**Working note** is where the agent keeps its own next steps between tasks. In a personal chat try `/note Remember to check the prototype's hinge before the next review.` The **+ → Update working note** action starts the same command. Both managed Pi and native Codex can use it. Pi can also save a note while doing ordinary work. Open the agent’s details to see who wrote each version, edit the note, export a revision as Markdown, or share the current version with the Pack. If a source behind an agent’s note changes, Wolfpack marks the note for review and withholds it from future runs.

## Pack inbox

Open **Pack inbox** in the left rail, or press **⌘K** and type “morning.” Pending decisions open the exact chat card where you can respond. Agent updates include new Sentry findings and changes to watched GitHub items. Mark updates reviewed as you work through them. The Reviewed view lets you bring an item back after a restart.

In a Sentry digest, use the send icon beside an issue to choose an investigator and prepare a message with its issue ID and link. Wolfpack appends it to that agent’s draft. You can edit and send it in chat.

## Chat from Rex

With Wolfpack running on the Mac, start its terminal client in a Rex session. Pass the desktop profile directory and the IDs of the Pack and personal agent thread. For example, from the checkout:

```sh
rex new Wolfpack --window Dispatch --shell=none -- "$(command -v node)" "$PWD/scripts/terminal-chat.ts" "$WOLFPACK_PROFILE" "$PACK_ID" "$THREAD_ID"
```

`PACK` and `THREAD` also accept the Pack's name and the agent's name. If the agent has several personal chats, the client lists them; pass the thread ID or `--latest`. Names never widen access: the client still opens a ticket for that one conversation.

To script a request, pipe it in with `--wait`. The client sends it once, follows the exact request it was accepted as, prints its result and exits: 0 with the result, 3 when it waits for your answer, 4 when the send was not confirmed, 5 when it fails, 6 when its delivery is blocked or unverified, 124 on timeout. Each piped line is its own message; to send a multi-line message, pass `--message-file PATH` (or `-` for stdin), which sends the whole text once, exactly as written. Pass `--key UUID` to resend the same message after exit 4 or 124; Wolfpack accepts a key once, so the rerun follows the original request instead of starting another.

```sh
echo "Summarize this week's merged PRs" | node scripts/terminal-chat.ts --wait "$WOLFPACK_PROFILE" "My Pack" Juno --latest
```

Piped input waits for the first successful read (up to a minute) so `/steer`, `/cancel` and `/answer` can match the chat's tasks; if Wolfpack never answers, nothing is processed. Piped runs exit 1 when any command failed and 4 when a message was left unconfirmed. A write that times out may still have been applied; the client says so and leaves `/retry` or `--key` for the same request. `/tasks` marks the list with the time of the last read while Wolfpack is not responding.

Open the session on any Rex client paired with this Mac. A message goes to the same conversation as the desktop composer. Pending teammate questions display a short ID. Type `/answer ID your answer` to resume that assignment. The session reconnects when the desktop service restarts. Type `/quit` to close its local, conversation-specific connection.

## GitHub issue triage

In **Routines → New routine**, choose **Scheduled task** to have an agent do anything on a schedule: pick the agent, write what it should do each time, and set every N hours, days or weeks plus the first run. Each occurrence runs the instruction as a fresh turn in the agent's personal chat with your authority, the same way a schedule the agent created from your message does. The **Code garden round** preset fills a weekly round: the agent runs `npm run garden`, picks the strongest proven finding, opens a pull request with the proof, the check output, the net line count and the revert, and replies with the link and a herbarium note. Stop it from the routine's row. `npm run proof:routines` schedules the preset in an isolated desktop profile.

In **Routines → New routine**, choose **GitHub issue triage**, assign an agent and save the schedule. Open its row and select **Run now** to check the homebase repository. Triage reads GitHub and posts new or changed findings in its chat and the Pack inbox. Priority labels come first, followed by requests for human input or triage, then unassigned work with no linked open PR. Larger digests show three recommendations first and let you filter by next action. Each issue has a reason, a GitHub link, and a handoff that prepares a watch request for a teammate.

Each run checks recent activity and up to 800 open issues within the Pack’s tool budget. Larger backlogs continue on later runs with a budget of at least two calls. The check history records coverage even on quiet days. The Sentry routine and individual GitHub watches have separate schedules. Scheduled checks run on wolfpackd while the host is awake. A standalone daemon keeps running after the connected app quits.

## GitHub watches

In an agent’s personal chat, send “Babysit #42” or “Keep an eye on this PR” with its GitHub link. Wolfpack uses the Pack homebase’s Git remote and the GitHub CLI sign-in available to the daemon on its host. Open **Pull requests** in the workspace menu to see them grouped by who has the next move: **Needs you**, **Being fixed**, **Not fixed yet**, **Waiting on checks or reviewers**, **Ready to merge** and **Recently landed**. Each row says what is holding it and has at most one button that does the next step, such as **Merge**, **Answer** or **Fix now**. When three or more rows wait on the same problem, **Fix all** starts them together and each agent works through its share one at a time. A pull request someone has put on hold says who or what holds it. **Fix all** leaves it alone, and **Fix anyway** on its own row goes past the hold. Open a row for its checks, review comments and earlier attempts, and to turn **Keep fixing problems** or **Merge when ready** on or off, check now, pause, resume or stop. Issue watches stay in **Routines**. To add a pull request by link, choose **Add** and pick the agent. You can also ask the agent “What are you watching?” or “Stop watching #42.”

Babysitting checks managed PRs about once a minute while wolfpackd is running and its host is awake. The interval selector at the bottom of **Pull requests** changes the default for this Pack. Notification watches default to 15 minutes. They resume after restart. The agent reports changes to comments, assignees, linked closing PRs, reviews, checks and merge conflicts in its chat. A merge or closure finishes the watch. Monitoring only reads GitHub. Ask separately for a fix or PR.

## Project library

Open **Project library** above **Pack inbox** to browse the homebase’s document cards. The Librarian’s card features a question drawn from the project. Some are **Hunches**: lateral questions that pair two distant parts of the project which seem to share a pattern. Click its headline to ask it, shuffle for another, or open the conversation to explore more questions. Answers cite project documents and indexed graph connections. You can also ask from an open document and keep browsing with the conversation saved in this Pack. Each card gives a title and short bullet points. Search by topic or path, or filter by folder. Open a card to read the original Markdown, follow links to related documents, or cite it in an agent conversation.

The Librarian answers in a sentence or three, sometimes with a twist worth thinking about. Supporting detail, steps and how to verify sit under **From the stacks**, with the cited sources. The latest answer can offer four follow-ups. Go **Deeper**, look **Sideways** at a neighbouring part of the project, find something to **Tidy up**, or explore **A hunch** about how two things connect. Tapping a follow-up brings its source documents into the next question. You can also type your own. Click a card’s question to ask the Librarian about that document and follow its sources. **Since your last visit** appears after the Library has a baseline and a document changes. Select a change to jump to the passage in the Markdown reader.

**Send the Librarian to another Pack.** Name the Pack in your question, such as “Go to the Design watering hole and see what we could bring back here,” or ask about “the other Packs.” The Librarian reads that Pack’s open Watering Hole, shared memories, project documents and current work, then says what is worth bringing home and where it came from. If the room is closed, it says so and reads the rest. It never reads agents’ private notes or personal chats, posts nothing in the other Pack, and treats what guests wrote as their claims. Only the owner can send it, from a signed-in admin device. The answer is saved in the Library you asked from, so anyone who can open that Library can read it.


In the Librarian drawer, **Review docs for overlap** recommends which passages to consolidate and which exceptions to preserve, with citations to the originals. A folder that repeats the root's documents under the same relative paths is reported once, as a copy to remove or exclude, instead of file by file. The review also gets a list of links and code paths that point to files that no longer exist, plus documents nothing links to, so stale guides surface alongside duplicates. When Workshop is configured, the drawer offers to enable the `review-document-overlap` skill for this Pack. Its agents can then load the same procedure for cleanup assignments.

Open **Library garden** from the Library, or choose **Send to Pack** on a saved Librarian answer. The top row tallies findings **Planted** (with an agent now), **Sprouted** (finished), **Composted** (kept as is) and the code rounds served. **On the buffet** walks the homebase and shows four plates, each expandable to its proofs:

- **Weeds**: code modules nothing imports and no other file names, with the last commit that touched them and the `git checkout` line that restores them.
- **Tilling**: docs that promise an `npm run` script, an environment variable or a tool name the code no longer has.
- **Seeds**: the same logic solved twice, with both locations.
- **Prunings**: exports that appear only at their declaration.

**Serve this round** turns the buffet into a saved review: up to eight weeds, five prunings, eight tilling fixes and one seed, each with its proof, the check that proves the change and, for weeds, the revert. The **Docs** plate starts a documentation cleanup review instead. Under **On your plate**, filter findings by kind, choose a **Helper** and use **Hand to** or **Leave it** on a single card, or select several and assign them together with instructions. The assignment includes the full review and its source paths. Follow the work in the agent’s chat. A completed assignment queues a fresh scan of the connected homebase. Use **Reindex now** after your own edits, or start another cleanup review for a specific folder. `npm run garden` prints the same report in the homebase (`--json` for the structured form), and `npm run proof:garden` drives the garden in an isolated desktop profile.

Cards cover Markdown and text documents throughout the homebase, including nested procedures. Discovery follows the project index’s ignore rules. Source previews appear immediately. The signed-in Codex account summarizes documents in batches, and the Pack caches each summary in SQLite until that file changes.

### Keep the docs current

Each cited document in a Librarian answer shows the date it was last committed. The Librarian trusts the newer source when two disagree, says so when an answer rests on a document untouched for more than 30 days, and never presents a document under an `archive/` folder as current behavior.

Once a week, each Pack with a Git homebase runs a **Library sweep**, and **Library garden → Sweep the shelves** runs one on demand. It reads Git history and files only, with no model call, and saves a review with three kinds of finding:

- **Refresh**: a document at least a week old whose referenced code files have had three or more commits since its last edit, with the changed files and their commit counts.
- **Fix the dead references**: links and backticked paths that no longer resolve.
- **Shelve or link**: documents nothing links to.

Assign findings to an agent from the garden like any other review. To retire a document, move it to an `archive/` folder with an **Archived** note naming what replaces it.

## Runbooks

Open **Runbooks** from the rail, the Library or the command palette. A runbook is a Markdown procedure with a YAML front matter schema for its inputs; this repository keeps its own under [`runbooks/`](../runbooks/README.md). The page counts runbooks that are **Ready**, **Need inputs**, are **Broken** or **Retired**, and sorts them onto four shelves:

- **Runbooks**: files under `runbooks/` or with `runbook: true` front matter.
- **Candidates**: other documents with steps. Wolfpack infers inputs from placeholders in their commands (`<name>`, `{{name}}`, `$NAME`). Open one, adjust the inferred schema and choose **Save schema to the file** to shelve it.
- **Retired and broken**: runbooks marked `status: retired` or opening with “Deprecated”, and runbooks that point at missing files or run `npm run` scripts the nearest `package.json` lacks. Each shows its proof.
- **Not runbooks**: specs, prompts, dated QA records, references, templates and entry guides, with the reason each is left out.

Open a runbook to see its steps, fill in the generated input form, choose an agent and select **Run with**. Inputs are checked against the schema before the run starts and go to the agent with the steps. A retired runbook can't run. **Recent runs** link to the agent's chat and show the step results. **Retire** and **Restore** update the file's front matter. **Clean up the shelf** sends every retired and broken runbook to the Library garden as a review with proofs, ready to hand to an agent. `npm run proof:runbooks` exercises the page in an isolated desktop profile.

## Shared Knowledge

Open **Workspace tools → Knowledge** and use **+** to create a note. Write ordinary Markdown and link another note with `[[Direction]]` or `[design direction](../Direction.md)`. Click a link or a backlink to navigate. The clock next to **Edit note** opens earlier versions.

The active Pack’s files live in `packs/<pack-id>/knowledge/` inside the data directory. An external editor can update them. If you save from an older version, **Review draft** keeps your proposed text alongside the current file. Edit the resolution and save it, or keep the file as it is. Pending conflicts survive an app restart.

Search reads this Pack’s current shared notes. Managed Pi agents can call `knowledge_search` on eligible turns. Each returned excerpt carries a file name, document ID and revision. Browsing the library runs locally without a provider credential. Each Pack starts in keyword mode. To find shared notes by meaning, open **Search settings** beside the search box and choose an installed local embedding model.

Open **Notes consulted** beneath a lookup reply to check its sources. The reply stays in chat if a note changes. On your next turn Wolfpack checks the saved session and its quoted replies against the current files. When needed, it rebuilds the conversation and supplies current excerpts. A removed source is marked **No longer available**.

### Review a document edit in chat

Create a note titled **Launch brief** in **Knowledge**. In Kiki’s personal chat, try “Kiki, ask Greg for a name and update the launch brief.” Substitute the names of your own Pack members and note. Open the teammate activity to read their conversation. Kiki brings back her recommendation and shows the lines she wants to change. **Accept edit** saves the displayed change. **Edit proposal** lets you revise it first. **Dismiss** keeps the current file.

If the document changes, **Review changes** shows the current Markdown beside the proposal. Independent edits are carried into the review draft when their line ranges can be matched safely. For overlapping edits the draft starts from the current text. A pending proposal survives relaunch. Each accepted change has a revision in Knowledge history that another member can retrieve and cite.

Each proposal covers one contiguous change to an existing note. For a long note, name the section or give a line number to guide the agent to the right passage.

The live desktop check uses a disposable Pack and the signed-in Codex account. Run `WOLFPACK_APP=/absolute/path/to/Wolfpack.app npm run proof:document-edit`. To exercise managed Pi instead, set `WOLFPACK_EDIT_MODEL` to an installed Ollama model with tool support.

## Verify

```sh
npm run check
npm test
npm run proof:codex
npm run proof:codex-account
npm run proof:codex-controls
npm run proof:codex-desktop
npm run proof:team-chat
npm run proof:team-chat -- --account-report
npm run proof:team-chat -- --conditional-relay
npm run proof:relay
npm run proof:wolf-motion
npm run proof:interactions
npm run proof:inbox
npm run proof:native
npm run proof:pi
npm run proof:desktop
npm run proof:knowledge
npm run proof:memory
npm run proof:semantic
npm run proof:sources
npm run proof:working
```

`proof:desktop` answers model requests with a scripted local stand-in (`scripts/fixtures/scripted-ollama.ts`), so it needs no model and finishes in under a minute. Set `WOLFPACK_PROOF_OLLAMA_MODEL` to a local model, for example `qwen3:8b`, to run the same proof against real Ollama; that run takes several minutes and can vary with the model's choices. Other native text generation and local desktop checks need Ollama with llama3.2:3b. The Pi two-provider check uses local Ollama and a real OpenRouter request. Supply OPENROUTER_API_KEY to that proof from your credential manager. It uses a synthetic marker. For the integrated cloud gate, set WOLFPACK_PROOF_CLOUD=1 and OPENROUTER_API_KEY when running proof:desktop. That test enters the key through the trusted form in a disposable profile and sends only its synthetic project context. The regular application does not import provider keys from shell variables. WOLFPACK_APP can select a built .app for the desktop proof.

See [architecture decisions](Architecture.md) for integration boundaries.

Press **⌘K** to jump to an agent, find a visible message in the current Pack, open workspace tools, or run a chat action. Use the arrow keys and Return to choose. Escape dismisses the active menu, palette, or agent inspector. Click a different agent to begin typing. Click the selected agent to edit their color and coat pattern.

Set the size of the whole desktop app in **App Settings → General → Zoom**: Small (90%), Default, Large (115%) or Extra large (130%). **⌘+**, **⌘−** and **⌘0** use the same sizes. Each Mac remembers its own choice.

Desktop chat automatically previews up to three distinct public HTTPS links in each visible message, including wolf replies. The server requests the page and its preview image without browser cookies. Click the card or a web link in the message to open it. GitHub and Sentry items can open inline, and clicking their cards opens the browser. Choose **×** on the draft preview to send that message without cards. **Undo** brings the preview back.

Drop files in an open chat to stage them in its composer. Review or remove the attachments, add a message if desired, and press Send. Dropping from a workspace page lets you choose the destination conversation. Attach up to eight images, PDFs, UTF-8 documents, or common source files (5 MiB per file, 12 MiB total). Two to four PNGs can also open a design review. Send starts a turn in the selected conversation, including when the message contains only an image. Vision-capable models receive the images. Text attachments include a bounded preview, and PDFs are available to open or save. Use **Send to agent** on a previously stored attachment to request a reply. A text preview can be added to your draft. Dropping onto a pending Secrets card selects a file for its secure form.

The Pack switcher uses [Circle forest by Delapouite](https://game-icons.net/1x1/delapouite/circle-forest.html) and Command Center uses [Wolf howl by Lorc](https://game-icons.net/1x1/lorc/wolf-howl.html), both from Game-icons.net, licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), via react-icons 5.7.0.

For the live Knowledge retrieval check, run `WOLFPACK_PROOF_KNOWLEDGE_MODEL=qwen2.5:14b npm run proof:knowledge` with that model installed in local Ollama. The proof creates its own disposable Pack.

The notebook desktop proof uses a disposable profile. Set `WOLFPACK_MEMORY_PROVIDER=ollama` or `WOLFPACK_MEMORY_PROVIDER=codex-local` to exercise three local model turns. Set `WOLFPACK_MEMORY_MODEL` to an installed Ollama model. The default is `llama3.2:3b`. Add `--team` to the proof script with a local provider to check the signed teammate conversation as well.

The working-note desktop proof uses local Ollama with `qwen2.5:14b`. Run `npm run proof:working -- --account` to exercise the signed-in Codex account. Both use a disposable Pack. Set `WOLFPACK_APP` to an absolute bundle path to exercise that build.

The live semantic proof uses Ollama with `nomic-embed-text:latest` for search and `qwen2.5:14b` for Vox. Run `npm run proof:semantic` with both models installed, or set `WOLFPACK_PROOF_KNOWLEDGE_MODEL` to select another local tool-capable chat model. The proof creates a disposable Pack and checks the actual passage cited by Vox.

The source-continuation proof extends that workflow through an edit, a binding switch to local Codex and an external deletion. It also requires Codex CLI 0.179.0 and local `llama3.2:3b`.

### Pack knowledge

Open **Workspace → Knowledge** for the Pack guide. It reads the completed homebase index to assemble an overview, development scripts, workspace layout and documentation reading list. The code map uses imports from the matching graph revision. The guide also includes the latest 24 active shared memories, with their authors. Agents can read these entries through the inherited `knowledge.guide` tool.

Expand an entry to inspect its indexed source or draft a shared Markdown note with revision references. The guide refreshes as indexing or team memory changes. Saving a note keeps an editable snapshot in the Pack’s Knowledge Vault. When its sources change, the note shows that and links back to the current guide entry.
