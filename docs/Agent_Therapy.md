# Agent therapy

Therapy is how a Pack changes the way one of its agents works. Use it instead of one-off reminders in chat. A reminder lasts a single turn. A therapy fix changes the agent's saved instructions, is tested before it is applied and is watched afterwards.

The Pack Alpha, or its [Chief of Staff](Server.md#chief-of-staff) when one is set, runs sessions with its teammates through the toolkit, and the owner can run them from **Agent details → Therapy**. Only the owner applies a change, unless the owner turns on auto-apply for the Pack.

Workshop agents can tune any agent in any Pack with `workshop.agents`. Their change applies as soon as it passes every rehearsal, notebook edits included, because keeping agents tuned is the Workshop's job. It still needs a saved regression case, is recorded as a version with the Workshop agent's name, is watched afterwards and can be undone from the Therapy panel. A Workshop agent cannot tune itself.

## Send a behavior change to several agents

**Dashboard → Team workload → Change behavior** sends one message to every agent it concerns. Agents named in the message are picked automatically, and you can add or remove any before sending. Each agent gets the message in its own session, opened on up to three of its recent runs that share the message's subject, and is asked for a fix for its own part. An agent that already has a session open continues it, unless its settings changed since, in which case that session is closed and a new one opened. Replies arrive separately, so one agent failing doesn't hold up the others, and **Try again** resends only to the ones that failed. Sending the same message again returns the saved reply. You review and apply each fix from that agent's Therapy panel.

For one agent, **Change behavior** opens the comparison directly. From **Agent details → Therapy**, **Draft and test** starts the same process. You can follow the progress while the agent drafts a change, rehearses the proposed settings and compares them with the current settings. No tool runs during these simulations. For a change in tone the agent can try an everyday example with both versions. Read the two replies to decide whether you like the voice. The checks can measure length, headings and proposed tool calls.

If the draft fails, Wolfpack gives the agent one chance to repair it automatically. That counts as another exchange in the session. The original example and checks stay in place. To pick up where you left off, reopen **Change behavior** and select **Continue with** your agent. This opens the saved session without resending the message. Choose **Revise and retest** to try the same checks again.

Some older voice drafts require the agent to say a word such as “durable.” If that wording check got in the way, **Test the voice instead** asks for an everyday example and a style check in its place. Only the displayed word requirement can be replaced. Saved checks still apply. Review the replies and exact edits, then choose **Apply fix** when ready. If another window changed the agent’s settings, close the outdated session and start a fresh draft. Other flags stay under **Other things to review**. Repeat feedback retains its separate two-pass checks.

The desktop calls `therapySend` with `{pack, member, message, guided: true}` for each agent. It checks progress with `therapyList` using `member` and `progressOnly: true`. A manual retry uses `therapyTurn` with the session and the displayed proposal ID in `retryProposal`. You can also ask the Pack Alpha in chat: it is told to open a session with each teammate you name or whose runs show the behavior.

## When a session starts

| Trigger | What raises it |
| --- | --- |
| Owner correction | In the agent's personal chat, the owner writes something like “no no no”, “why didn't you…”, “you should always…”, or most of the message is in capitals. Messages over 600 characters, such as handoffs that quote a rule, are skipped. The flag points at the run that drew the correction. |
| Repeated denials | The agent has 5 or more denials of the same tool within 24 hours. The flag carries the host's top recorded rejection reasons. Some are real permissions. Others are input rules the instructions or the tool contract should fix, such as a missing reply ID. |
| Owner hand-off | The owner tapped **Hand off to Workshop** on one of the agent's assignments that was waiting on them or stuck. The flag carries the agent's question or latest message and the owner's note. |
| Slipped fix | A fix applied earlier fails more than 30% of at least 3 later relevant runs. |
| Too many habits | The agent has 20 or more active habits (agent-scoped Workshop skills). The flag lists the oldest 20 with their descriptions and up to 3 recent runs that used them. Raised at most once a week while the agent stays over the limit. |
| Habit slipped | The Workshop garden turned off one of the agent's habits because it failed more than 30% of at least 5 recorded uses. |
| Alpha or owner | Anyone with the authority to run therapy opens a session on runs they choose. |
| Chief of Staff | The Pack's Chief of Staff opens a session on runs it chooses, in an owner-led run or an assignment from the Alpha. It cannot open one on itself. |

Flags are checked at most every five minutes when the Alpha starts a turn, and whenever the normal `team.therapy_list` or the Therapy panel is opened. While flags wait, the Alpha's instructions name each flagged agent and its trigger. Messages another tool or session sends for the owner do not count as corrections. Repeated refusals keep one open flag per agent and tool, updated in place and closed after three days without a new refusal. Owner corrections are listed first.

**Therapy Night Shift pilot:** The Alpha or Chief can preview the recorded denial backlog on demand with `team.therapy_list` and `triage: true`. It does not refresh detection or run models. It groups overlapping flag rows only when the agent, tool and single incident match, without adding reported denial totals together. It reports access checks, tool-contract hints, and mixed or unclear evidence for human review. The preview shows the latest 20 groups from up to 1,000 active flags, with a marker when that sample is incomplete. A hint is not a permission finding or a therapy diagnosis. This pilot does not schedule work, open sessions, dismiss flags, change grants or instructions, or ping anyone.

## How a session works

1. **Anchor on the incident.** `team.therapy_open` (or **Draft and test** in the desktop app) records up to five runs: the owner's request, the agent's last replies and the tools it called, with outcomes. For each failed or denied call it also records the host's reason and the call's arguments (scrubbed, up to 600 characters), so the agent can see what it actually tried. A flag adds its own runs and evidence.
2. **Find the cause.** The agent answers as itself and classifies the cause:
   - `instructions`: its role, notebook or profile led it there.
   - `context`: it lacked information that its notebook or the Pack docs should give it.
   - `permission`: a tool was denied or excluded.
   - `setup`: a connector, credential or environment problem.
   - `model`: it had what it needed and still got it wrong.
   - `none`.

   Only `instructions` and `context` are fixed by editing the agent. For `permission` and `setup`, the session names the control the owner should change.
3. **Propose the smallest edit.** A lesson about how to handle a situation goes in the agent's private notebook by default: every run reads it, and roles are near their 4000-character limit. The role changes only when its own wording caused the problem or a responsibility changes, and a profile field only when it contradicts the fix. The agent proposes an edit to its role, private notebook or profile fields (description, *What I look after*, *A day in my life*; up to 360 characters each). Profile fields count as instructions because runs and teammates read them. A rule that says what not to do comes with what to do instead, including what to do when blocked. The proposal is shown as a sentence-level diff with a one-line reason.
4. **Rehearse.** Every proposal is rehearsed against the agent's regression cases, and the current instructions are rehearsed against the incident for comparison. In a rehearsal the agent receives the proposed instructions, its full notebook (up to 8000 characters), its available tool ids and the owner message, and returns the tools it would call and the reply it would send. It assumes every tool call succeeds, except tools the case lists under `denied`, which return the given message as an error, and it uses placeholders for results such as issue links. Nothing is executed: this is a plan check, not a run. The Therapy panel shows each rehearsed plan, and the agent sees its last rehearsal result on the next turn, so it can repair a check that failed for the wrong reason. A passing baseline does not prove that the fix helped. The panel calls that out and suggests an alternate request if the old settings fail it and the proposed settings pass the same check. That suggestion is not saved or required for applying the fix.
5. **Save a regression case.** `team.therapy_case` stores the owner message to replay and the checks a correct handling must pass:
   - `mustCall` and `mustNotCall`: tool ids.
   - `mustMention`: one or two key words that prove the behavior (for example `filed`). Every word must appear in the reply, and plural or tense variants count.
   - `mustNotMention`: exact phrases that must not appear, such as `want me to file`.
   - `appliesTo` (optional): keywords that pick out future requests of this kind.

   The agent suggests a case with its proposal. Each agent keeps its 8 most recent cases, and every later proposal for it is rehearsed against all of them. When the incident turns on a denial or tool error, the case lists that tool and its message under `denied` (`[{tool, message}]`, up to four), so the rehearsal returns that error while the owner message stays the real incident request. The check looks at the reply rather than one particular recovery tool. A case whose check turns out to be wrong can be retired during a session (**Retire case**, `therapyCaseRetire`, or `team.therapy_case` with `retire`); it then stops guarding proposals and watches. The owner can also retire any case without an open session (`therapyCaseRetire` with only `case`).
6. **Submit and apply.** `team.therapy_submit` requires at least one case from the session and a proposal that passes every active saved case. Cases saved after the proposal was rehearsed are rehearsed at submit. The agent's unsaved suggested check and retired cases no longer count once the session has a saved case. The owner reviews the diff and rehearsal results in the Therapy panel and chooses **Apply fix** or **Reject**. Notebook edits appear to the owner as their own diff and always require manual approval. The Alpha sees only that the notebook changed. **Apply fix** names the proposal on screen, so a newer proposal that arrives in the meantime is refused rather than applied in its place, as is one with cases it was never rehearsed against. If the owner applies a session that has no case saved, the agent's suggested case is saved automatically. A proposal that comes without its own check is rehearsed against the latest check suggested earlier in the session. When the session has no run to replay, the check is rehearsed against the alternate request the agent suggests. With no check at all, the proposal is not rehearsed, and the Alpha is told to get one first.
7. **Watch.** After a fix is applied, the agent's next completed runs are checked against the session's cases. A case judges a run when the request contains one of its `appliesTo` keywords, or, for a case with `denied`, when the run actually had that tool denied. A case with neither never judges real runs. Real runs use `mustCall`, `mustNotCall`, `mustNotMention`, `maxWords` and `askOwner`. Only rehearsals require the words from `mustMention`. The fix is **holding** after 10 judged runs, or **slipped** if more than 30% of at least 3 runs fail. A slipped fix raises a new flag. The watch re-judges its runs on every check, so a slipped fix that recovers (for example after a wrong case is retired) returns to watching and its flag is dismissed. A watch with no case a real run can satisfy is marked `no_case`.

A session allows 12 exchanges. Each agent can have only one session open at a time. If the agent's role, notebook or profile changes during a session, the session must be closed and reopened on the current settings.

## Folding habits

Dexter writes a habit after each reviewed assignment, so an agent that keeps struggling collects dozens of narrow procedures. A **Too many habits** session asks the agent to fold the listed batch into a few general rules in its notebook. When the owner applies that fix, the Workshop retires exactly the habits the flag listed and logs each one as `garden-folded`. The agent's count drops, and the next weekly flag brings the next batch until it is under the limit.

## The habit garden

`runtime/workshop/skill-garden.ts` runs hourly from the Workshop scheduler, only for Packs with autonomous reviews on. It acts on active habits and records every change in the improvement log:

| Change | When | Log kind |
| --- | --- | --- |
| Retire | An agent- or Pack-scoped habit that has gone unused for 10 days after release | `garden-retired` |
| Turn off | The current version failed more than 30% of at least 5 recorded uses. The owning agent gets a **Habit slipped** therapy flag. | `garden-slipped` |
| Promote to the Pack | An agent habit applied at least 8 times across at least 3 tasks, failing 10% or less, becomes a Pack habit for every agent | `garden-promoted` |
| Promote to every Pack | A Pack habit applied at least 15 times by at least 3 agents becomes global, so every Pack, including a new one, starts with it | `garden-promoted` |

Lessons that hold for every agent move into the shared instructions instead: `runtime/learned-rules.ts` holds them, and its `harnessHabits` list names the agent habits they replaced. The garden retires those habits (`garden-folded`) wherever they are still active.

Every change goes through the normal skill release path, so earlier versions stay stored and the owner can reactivate a habit from Improvements. Thresholds are the `garden` constants in that file.

## Versions and rollback

Each applied change records a version with the role, notebook and profile, who approved it and why. The first change also stores the previous settings as a version. **Restore** in the Therapy panel (or `therapyRollback`) brings back any version and records the rollback as a new version. Rolling back closes the agent's open sessions and stops their watches.

## Auto-apply

**Auto-apply fixes in this Pack once they pass every rehearsal** lets a submitted proposal apply itself. The proposal must pass all of the agent's regression cases and include a session case. Auto-applied versions are recorded as `auto-apply (owner policy)`. Auto-apply is off by default.

## Tools and commands

| Alpha tool | Purpose |
| --- | --- |
| `team.therapy_list` | Flags, open sessions and fixes under watch. `dismiss` drops flags that need no session. `triage: true` previews recorded denial flags without changes; omit `dismiss`. |
| `team.therapy_open` | Open a session on a teammate with incident task ids, a flag id and a note. |
| `team.therapy_turn` | Send the next therapist message. Returns the reply, the cause and any proposal with its diff and rehearsal. |
| `team.therapy_case` | Save a regression case, or retire one with `retire`. |
| `team.therapy_submit` | Submit a passing proposal for the owner. |

The tools are offered only to the Pack Alpha and the Pack's Chief of Staff, outside read-only tasks. They are not part of any other agent's tool list. Neither can run therapy on itself, and only the one that opened a session (or the owner) can continue it.

Owner commands: `therapyList` (with `member` for that agent's sessions and versions), `therapySession`, `therapyOpen`, `therapyTurn`, `therapyCase`, `therapyCaseRetire`, `therapyApply`, `therapyReject`, `therapyClose`, `therapyVersions`, `therapyRollback` and `therapySettings`. Viewers may read `therapyList`, `therapySession` and `therapyVersions`. Applying, rolling back and changing settings require operator access.

The model call uses the agent's own chat model, the same one as **Interview**. On a Codex account, therapy turns and rehearsals each send their own output schema (`runtime/ceremony-agent-therapy.json`, `runtime/ceremony-agent-rehearsal.json`) instead of the Interview one, so the cause, profile edit, check and rehearsed tools are not dropped. Each rehearsal runs in its own scratch thread, so rehearsals don't block each other or the agent's chats. A reply that isn't valid JSON is retried up to three times. JSON wrapped in prose is accepted, and fields the agent leaves out count as null. A proposed role over 4000 characters, or a notebook over 8000, is refused with that limit, so the therapist can ask for a tighter edit.

## Source

`runtime/workshop/skill-garden.ts` holds the habit garden and habit folding (tests: `node --test tests/skill-garden.test.ts`). `runtime/agent-therapy.ts` holds sessions, rehearsal, cases, apply, versions, watches and flags. `runtime/therapy-schema.ts` holds the regression check schema, the tools are in `runtime/toolkit/contracts.ts` and `runtime/toolkit/host.ts`, the Alpha brief is in `runtime/prompts.ts`, and the panel is `ui/AgentTherapy.tsx`. Tests: `node --test tests/agent-therapy.test.ts tests/guided-behavior.test.ts`. The message box for several agents is `ui/BehaviorChange.tsx`; after `npm run build`, `node scripts/behavior-change-desktop-proof.ts` drives it in the real app with a scripted model. `node scripts/therapy-e2e.ts <provider> <model> <out.json>` runs a full session in a disposable Pack against a real model. It plants an agent told to file only when asked, plus a matching incident and owner correction, then plays three therapist turns, saves the suggested case, submits and applies. Use `claude-code` or `codex-exec` (calls the `codex` CLI directly) as the provider.

## Owner hand-offs

On iPhone, the assignments list at the top of a personal chat shows each item as a card: status, title, the agent's question or blocker, its suggested answers as one-tap buttons (from `team.ask_owner` `answers`, recommended first) and **Hand off to Workshop** for work that is waiting on the owner or stuck. A hand-off (`handOffAssignment`, `runtime/workshop/owner-handoffs.ts`) gives Dexter a Workshop task with the assignment, the agent's question or latest message and the owner's optional note, posts "Handed to Workshop" in the source chat and records an `owner_handoff` therapy flag. A repeat tap returns the same hand-off. Dexter's brief asks for the work that unblocks the assignment, not a plan or status summary, and carries the full assignment text rather than a clipped display title. When Dexter finishes, the result is posted in the source chat and the agent resumes: a pending question is answered with the result, and blocked or interrupted work is retried with the result in its chat. The owner gets one `· Resolved` alert when the resumed work finishes. If the work can't restart (it failed, or a retry is refused), the result says it's back with the owner and the alert is `Dexter · Back with you`. A Workshop run that fails only reports back (see Server.md, push notifications).

