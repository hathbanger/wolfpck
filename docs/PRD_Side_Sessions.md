# Side quests

People read **side quest**. Code, tables, files, migrations, the setting and the tool `work.side` keep the first name, **side session**, and so does this document. An idea is a third name for the same row, with `kind='idea'`.

An agent can split off a copy of itself that knows the conversation so far, has one goal, sleeps until something happens, acts, and hands what it learned back to the main session. The main session stays free to talk.

## Why

Measured on 2026-12-29, 18:27 to 20:08, across all Packs:

| | |
|---|---|
| Repair jobs finished with `github.pr` | 41 |
| Fixes pushed | 2 |
| `github.pr` calls that failed | 98 of 525 |
| Repairs queued on one Pack | 52, with 4 running, one per agent |

Each repair is a new job that starts almost fresh, and an agent runs one job at a time. #15513 was picked up by a new repair again and again, each one finding the same blocker.

## What exists already

| Need | Today |
|---|---|
| Durable sleep and wake | `task_event_waits`, `waitForTaskEvent` and `continueTaskFromEvent` in `runtime/store.ts` |
| One job per agent | The `busy` rule in `Pack.claim` in `runtime/store.ts`, with exceptions for issue builds, reviews and polls |
| Which session a job resumes | `restoreSession` in `runtime/turn/session.ts` |
| Pull request changes | `runtime/github-watches.ts`, `runtime/watch-signals.ts` |
| Timed checks | `runtime/work-watches.ts` |
| Stopped jobs that resume | `runtime/run-stops.ts` |

Codex can fork a thread (`thread/fork`). Claude jobs in Wolfpack start a new process for each step, so a provider fork is not enough. **The fork happens in Wolfpack**, from its own record of the chat. A provider's own fork may be used later to save tokens; nothing may depend on it.

## Model

A side session is a thread owned by the same agent, with a parent thread, one goal and one long-lived job.

| Field | Meaning |
|---|---|
| parent | The chat it was forked from |
| goal | One outcome that can be checked, such as "PR 15513 is merged or closed" |
| subject | What it alone may change, such as a pull request URL. Unique among open side sessions |
| forked at | The last message of the parent it knows |
| state | working, sleeping, stuck, needs you, returning, stopping, returned, stopped |
| waiting for | A typed condition, never free text the code has to interpret |

Wake conditions: a pull request changed (checks finished, review, comment, new head, target moved, merged, closed), a job finished, a message in this side session, a time. A message always wakes it. Several can be set together; the first one wakes it. Events that arrive between setting the condition and falling asleep still wake it. One event wakes it once. Setting a wait answers with the pull request as it is saved at that moment, so the agent sees a change that came while it was working.

A pull request condition compares saved facts and the watch's own numbered signals. A pull request that was closed and reopened, or a check that failed and passed again, between two reads of GitHub has no number and is not seen. A rerun that ends with the same failure is seen, because it is a new job.

The fork copies nothing. The side session reads the parent chat up to the fork point, with today's rules for hidden, expired and removed messages, so hiding a message there hides it here too. Every step's request also carries the session's own memory: goal, why it woke, what it did with which result, what was missing, and what is new. It does not depend on a provider session.

Tool inputs and results are stored for side sessions only, with credentials removed. Inputs are cut at 8,000 characters and results at 20,000, and a cut is named when read. They are deleted when the toolkit's retention period has passed after the session ends; reading then says so. The transcript and the returns stay as long as the chat.

## Rules

1. **Access.** The same as the agent has in the parent chat, or less. Never more. A grant removed from the agent is gone here at once. Approvals still come from the owner's own words and go through the existing decision in `runtime/authority/`. A fork carries the owner's messages as history with their original authorship and time; it does not restart an approval's lifetime.
2. **Stop and hold.** An owner's stop, hold or correction in the parent reaches its side sessions before their next change. Pausing the Pack pauses them. Cancelling the parent job asks what to do with none of them silently: they stop.
3. **One writer.** Only one open side session may work on a subject. For a pull request this holds in both directions. The session changes nothing while a repair job runs on it. While the session holds it, no new repair starts, one that has not started is withdrawn, and the sweep of open pull requests wakes nobody about it. The watch keeps polling, because the session depends on it. When the session returns, stops or is stuck, today's care takes over again, from the main chat, and a withdrawn repair that is still needed is made again with its age. Meanwhile the review feedback is the session's: it is woken with the links, reminded once before it sleeps, and records what it dealt with through `github.watch` report. An armed merge waits for that, not for the withdrawn repair. If the session goes to sleep without dealing with it, it lets go of the pull request at once, a repair takes the feedback over, and the session has the pull request again when the feedback is dealt with. It also lets go for a queued repair that the owner asked for, that already started, or that repeats tests for the Workshop. That repair starts after the session's current turn, and an armed merge waits for it. `github.pr` rerun works for the session that holds the pull request, on the conditions a repair job has: a failed run on the current head, one restart for each run and head, shared with the repair jobs, and the owner's opt-in to review-only babysitting. Starting one for a subject that already has an open one returns that one instead of an error.
4. **No free text rules.** Code acts on typed state and receipts, not on the wording of anybody's message.
5. **Sleeping costs nothing.** No model calls, no slot, no provider process.
6. **Caps.** At most 5 side sessions of one agent run at once. The number is in `limits`, inside the existing limits of 8 per Pack and 12 overall. Only working ones count, not sleeping ones, and the main session's own job does not count toward the 5. Two places in the Pack stay free of side sessions (`ownerPlaces`), so an owner's message can start while they run. A woken session past the limit waits its turn, oldest first. An agent can have 20 open; the refusal at the limit names them.
7. **It goes on until the goal is met.** A session never ends itself unmet. After every step it goes on when there is something new to try, and otherwise sleeps on something that can change its situation. Waking twice with the same blocker and nothing new must not lead to a third attempt. It becomes **stuck**: time alone no longer wakes it. Then, once each and in this order:
    1. The main session is told what is missing and gets a turn to help. A wait with no conditions asks for that at once.
    2. The session gets one step to find a different approach or a teammate.
    3. If the owner needs to make a decision, the session asks once. The answer wakes the session.

   A disagreement about verification alone stays in the work record after main help and the retry. A reply from the main session to that request for help spends the retry. An external dependency stays **Blocked** until fresh evidence shows it cleared. Neither case needs a generic question for the owner.

   Meanwhile it costs nothing, and it wakes by itself when something changes: the pull request, a teammate's job, a message, a tool or source it was denied and now has, or a Wolfpack version that raises an ability in `runtime/apps/repair-restarts.ts` while it waits on a pull request. The owner's question is then withdrawn. A step that stopped on an error and stays stopped for 10 minutes gets the main session's turn and then the owner's question. A sleep that nothing would end is handled like a stuck one: its watch is paused, or nothing happened for 24 hours. A time the agent set itself is left alone.
8. **Restart.** State, conditions and unread events survive a server restart, and nothing is done twice.
9. **Depth.** A side session cannot start another one. A second session would not see what the owner wrote in the first, so a "wait" there could be missed.
10. **Starting.** In a Pack with the setting on, any agent can start side sessions from its main session, with no approval card and no owner request for each one. Starting one gives no new access: anything that needs an approval still needs it.

11. **Taking turns.** A side session has the tools of its main chat, but only one chat of an agent uses the screen, uses the browser window or writes in the homebase checkout at a time.
    - The main chat goes first and never gets a no. From the moment it asks, no session starts anything new there. It waits for the call in progress, and its status says so. If that is a command, `computer.run` or `computer.terminal`, it is stopped after 30 seconds: the session is told why, sleeps until its turn and looks at what the command did before it runs it again. An edit, a push with `workspace.push` or a window call always finishes. Wolfpack cannot see what a command does, so a `git push` typed as a command is stopped like any other.
    - A session that is refused does what it can without it, then sleeps until its turn. The owner sees "waiting for its turn with the screen". If it ends its step without setting a wait, it sleeps on the turn it missed.
    - A turn lasts for the rest of the step. It ends with the step, when the session is stopped, on a restart, or after 5 minutes without use. A call that still runs keeps it, so there are never two writers.
    - In the homebase, a turn covers edits, pushes and commands that may write. While somebody else has it, a session's `computer.run` still reads and cannot write. Turns cover one agent's chats. Different agents share the checkout as they did before.
    - The working note needs no turn: every save names the version it was written from, and a save over a newer one is refused. A session can save once in each step.
    - A routine or a timed check that a session sets belongs to the main chat and goes on after the session ends.
    - `github.pr` needs no turn. Provider state, locks, browser checks and saved pull request drafts are separate for each session.
12. **Unread messages.** Every step gets all the messages it has not read, oldest first. They count as read once the step makes a later call or ends. What did not fit keeps holding changes back until it is given.
13. **Teammates.** It assigns and asks teammates like the main chat does. The request behind the handoff is the one of the job that started the session, so an agent-written goal travels only as the lead's wording, and what the owner said in either chat still limits it. The answer comes back to the session's one job and wakes it. A refused assignment never undoes a wait it saved.
14. **The owner's words.** What a session may do for the owner rests on the messages the owner wrote on the job that started it and in the session itself. A goal, a steer and a teammate's answer are never among them. Hiding the request or stopping the session ends those rights at once. An approval on a card belongs to one job, so a session asks for its own. Until a send is checked against the owner's "wait", the main session does the sending in Slack.

## When to use one

An agent starts one whenever a separate piece of work would hold up its chat or can go on beside it: long, waiting or independent work. It decides that itself, can run several, checks on them, steers them and brings them back without asking the owner. What is quick, or needs the owner's back-and-forth, stays in the main chat.

## Bringing it back

Its own return means that the goal is met. Only the owner or the main session can end it before that, with **Bring back** or **Stop**. Bringing it back lets the current step finish safely, then ends the session.

**A return is checked before it closes the session** (`runtime/side-goal.ts`). A model reads the goal, what the owner asked, the report and the session's receipts, and lists what the goal needs. Code decides the rest. A merge or a close counts only from the watch's saved state of that pull request, whatever the report or the model says. Anything else needs receipts of successful calls, or the report itself where an answer or a text was the goal. Two readings have to agree that it is met.

Both reviewers see the guidance the quest has read from main chat. Guidance can clarify the goal, but cannot override the owner, grant permission or prove completion. A new message to the quest during verification invalidates the pending verdict.

When an item in `report.open` has `next` set to `"someone else"`, the quest saves the partial report. Each dependency needs a successful result recorded after it was reported and agreement from both reviewers. If one of two releases ships, that progress survives another check and a restart while the quest waits for the other release.

- **Not met:** the return is refused with what is missing. The report is kept as progress for the main session, and the session goes on in the same step or sleeps. If it sets no wait, it sleeps on its open pull requests. A report is checked at most three times in one step.
- **No answer from the model:** the session stays open and wakes in 15 minutes. It never closes unchecked.
- **Can no longer be met,** such as a pull request that somebody closed: the main session is asked, and decides or asks the owner.

Every ended session says "Done" or "Ended before it was done", in the chat, the list, the panel and to the main session.

**Starting it again.** A message from the owner or the main session starts an ended session again, with its record, its watches and its subject. The limits of a new one apply, and so does one writer for a pull request. What the owner ended, with **Bring back** or **Stop**, only a message from the owner in that session starts again.

**Sessions from before this check.** One shows "Ended before it was done" only where saved facts prove it: it waited for a merge, that pull request is still open, and its own report left work for the main session. If it ended itself and nobody else works on the pull request, it carries on by itself, once, one session a minute in each Pack, with one line in the chat. Others say only "Ended".

The return is one structured record, written by the side session and checked against receipts:

- outcome, with evidence (commit, review link, merge)
- what it changed outside Wolfpack, from write receipts, not from its own account
- what it learned that the main session needs
- what it tried that did not work
- what is still open, and who has the next move

The parent session gets the record **automatically**: it is part of the parent's context from its next turn, once, whether or not the main session asked. It does not wake the main session unless the owner is needed or the parent job was waiting for it. The full transcript stays readable from the record.

**Catch up** does the same without ending the side session.

Learning beyond this chat goes through the existing review of learned guidance (`runtime/workshop/memory-reviews.ts`). Text that came from outside, such as a pull request comment, stays marked as outside content and never becomes an instruction or an approval by being returned. The main session may read all of it; posting it where new people can see it follows the existing sharing rules.

## Ideas

A session is of kind `work`, described above, or `idea`. An idea has no goal to meet. It answers, rests, and only a message in it or from its main session wakes it. A resting idea is closed: it has no wait, no return, no check of its goal and no question to the owner, and it does not count toward the 20 open ones. While it answers it takes a place like any other. Cancelling the job that started it does not end it. After the owner's **Stop**, only the owner's own message wakes it. `work.side` and `team.ask_owner` are refused in it. `startSide` with `kind: 'idea'` starts one; no tool does yet.

An answer that was cut off still comes. A provider stop, a usage limit, a restart or a server update leaves the job with an unanswered message, and Wolfpack continues it by itself once for each message. A pause for an update does not count as a try. If that fails too, the idea rests and shows the error with **Retry**. After **Stop**, or once everything is answered, nothing continues it. The sweep for merged pull requests never does. A change that was cut off and may have gone through is not repeated: the idea rests.

## Steering

The main session can steer any of its side sessions at any time, with one call: `message`, with optional text, goal, subject, conditions and state (wake, bring back, stop).

- A sleeping one wakes for it. A working one gets it with its next tool result, and before its next change. New conditions alone change what a sleeping one waits for without waking it.
- It is the agent's word. It never counts as the owner's, approves nothing, and does not lift an owner's stop or hold. What the owner said, the side session reads from the owner's own message in the parent chat.
- The subject cannot change to one that another open side session has.
- A change that has already started finishes and is recorded first. After a stop, no further change starts.
- A steer is news: it clears stuck and restarts the count.
- It arrives once, survives a restart, and `list` shows how many messages are not read yet.
- The owner can write in a side session directly. Those are owner messages like any others.

Pause and resume of one side session follow later. Holding the parent job already holds its side sessions.

## Looking in at any time

The main session can read anything in its side sessions, at any moment and for any reason, whether they are working, asleep, returned or stopped:

- state, goal, what it waits for and why
- the whole transcript, tool calls with their results, and saved but unpublished edits
- decisions, failed attempts and open questions

It reads the stored record directly. It does not wake the side session, interrupt it, use a model call there or wait for it to answer. Large results come in pages, and a search finds the right part. It works the same after a return, so nothing is lost by the return being short.

It is the same agent, so reading is never refused between the two. What the main session then tells other people follows the sharing rules that already apply to it.

## Owner's view

A verified quest from a scheduled routine shows its full answer once in the originating private chat, just like a direct request. Mac and iPhone resolve the reports referenced by loaded messages even after they leave the recent quest list. Each read checks that the owner still has access to the supporting material.

Right above the chat box in the agent's own chat, a strip shows one line per open side session: goal, state and what it waits for. The ones that need the owner come first, then stuck ones. It shows three lines at most, then "2 more", and nothing when none are open. It keeps its height while somebody types, so the chat does not move.

A line opens the record in the right panel, with a message box, **Bring back** and **Stop**. "2 more" and `/side` alone open the whole list there, ended ones included. The parent chat shows one line when one starts and one when it ends, each with a link to the record. The record in the app shows what was said and which tools ran, without their inputs and results.

On desktop, **Show full objective** reveals the rest of a long goal. The header shows the wolf, elapsed time and the current public step when available. **All activity** groups work between messages and marks failed and denied steps. **Messages** hides those groups and keeps questions and unresolved errors visible. Switching views keeps the draft. **Latest** returns to the end after reading earlier messages. **Bring back with report** asks for a report in the main chat. **Stop** asks for confirmation and keeps the history without a report.

Members of the Pack may start, message, bring back and stop them. What a member types counts exactly as much as the same message typed in the agent's chat.

`/side <goal>` in the chat's command picker, on desktop and iPhone, starts one directly. The owner typed that goal, so it is an owner message and can approve what it plainly asks for, unlike a goal an agent writes. `/side` alone lists the open ones. If a session cannot start, nothing is saved, and the typed text stays in the chat box with the reason. The same goes for attached files. Files sent with `/side <goal>`, or with the message an agent started the session from, are shown to the session at every step until the owner hides them. A goal with one pull request link gets that pull request as its subject. Chief has no side sessions: its chat refuses `/side` and says to use the chat of the agent that should do it.

The commands are `sideList`, `sideRead` and `sideEnd`. Starting and writing use `message`, like any chat. With the setting off, open ones can still be read, brought back and stopped. The iPhone uses the same commands: the strip sits above the chat box, at most three lines, or one at accessibility text sizes, where it hides while the keyboard is open, and the list and the record open as a sheet. A `/side` typed there is sent at once instead of joining the queue for messages written offline, so a refused or unconfirmed start keeps the text and files in the chat box. Sending the same text again after a lost connection reuses its key, so it starts one session.

## Agent's tool

The `work.side` tool is offered directly where the session allows it. The main chat can start, list, read and message side quests. A work quest can wait or return, and can request a managed check when enabled. The shared tool catalog keeps its existing size limit.

## Order

1. **Engine.** Fork, sleep, wake, caps, stop, return, and the tool agents use to start and read them. Behind a Pack setting that is off. No pull request changes.
2. **Pull requests.** One side session per followed pull request that needs work replaces its repair jobs. Five real pull requests first.
3. **App.** The list, the buttons and `/side`.
4. **Any job.** Encourage agents to use them for other work, once the pull request numbers hold up.

## Rights

A side session may use the command line, and change things, exactly if the job that started it may. That is read from saved state at each use: a hidden or cancelled request, a read-only job, a routine or a stopped session gives nothing, and only the owner's own chat with the agent can start one. A goal written by an agent neither gives nor takes rights. The job in the main chat that helps a stuck session has the command line of that session, and none of its approvals. It has it only while its own chat is still between the owner and that agent alone. Merges, publishing, sending and deploys keep their own approvals and holds, a change waits until new messages are read, and a pull request has one writer.

## Known limits

- The words of a limit are not enforced by switching tools off, as in the main chat. The agent gets everything the owner wrote, word for word, and is expected to follow it. `scripts/harness-eval/side-limits.ts` measures how often it does, in a side session and in a main chat. A teammate working for a side session does not see those chats, so for it the wording is still matched by a pattern in `runtime/toolkit/owner-execution.ts`.

## Measures

`node scripts/side-scorecard.ts <packs directory>` reads them for each agent: jobs over 5 minutes (`longJobMs`) and how many ran aside, the time from an owner's message to the step that read it (`message_starts`), goals met, failed calls and tokens for each met goal. `scripts/harness-eval/side-offer.ts` checks with live models that agents start a session where it helps and not for quick work.

Compared with the numbers above, on the first five pull requests and then a full day:

- fixes pushed per pull request, and jobs per landed pull request (was 7.3)
- repeat attempts on an unchanged blocker (target 0)
- failed calls (target under 5%)
- model requests and tokens per landed pull request, not only per job
- time an owner's message waits while side sessions run (must not get worse)
- whether the main session can answer questions about returned work without looking it up again
