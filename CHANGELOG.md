# wolfpack-desktop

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
