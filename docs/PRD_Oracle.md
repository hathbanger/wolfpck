# Oracle

Each Pack can have one Oracle: a wolf to think with, a map of ideas, and a session for each idea. It is off until the owner switches it on.

Status, 2026-12-30: the store, map, tools, owner commands and the Mind Room in the desktop app are built. Collide, synergies and Make it real come after the owner has used the room. The weekly review is not built.

## Main decision: the Oracle gets its own store

It lives in `<data>/oracles/<id>/state.sqlite`, next to `packs/`, not in the Pack's database. The id follows from the Pack's, so no link between them can be lost.

- `pack.query` lets any wolf run SQL on the Pack's database. It hides columns by name, not rows, so Oracle messages in `events` would be readable.
- 297 runtime and server files read chats or jobs from the raw tables. Hiding rows would leave each one open until somebody patches it.
- In its own store nothing sees it unless code opens it on purpose.

The store uses the normal Pack schema plus the map's tables, so chats, jobs and idea sessions work as they are. It is not in `rt.packs`. The engine has it in a second set, `engine.oracles`, that only claims and runs jobs.

- **Updates and restarts:** its jobs are waited for, paused and resumed like a Pack's. Migrations run each time it opens. If one fails, that is logged, the Oracle stays closed and the Pack starts.
- **Backups:** each store is included and comes back with its Pack. A backup from before Oracles restores without one.
- **A Pack that is gone:** Wolfpack has no command that removes or archives a Pack. If its folder is moved or deleted, its Oracle stops at the next start with it. The store is kept, and the server log and `wolfpackctl status` give its Pack's name and folder. It works again when the Pack is back. A command that removes Packs must ask about the Oracle.
- **Own Pack only:** an Oracle reads no other Pack, also when its Pack is the Workshop or Command Center. Those two hold some work and reports from other Packs in their own databases, and their Oracle can read that.
- **ChatGPT:** Oracle turns run without a saved session. Each turn starts from the Oracle's own chat.

## Tables (in the Oracle store)

| Table | Holds |
|---|---|
| `oracle` | wolf, strategist chat, switched on, weekly review (reserved) |
| `oracle_goals` | name, meaning, done when, state: draft, confirmed, retired |
| `oracle_ideas` | name, summary, state: open, parked, killed, merged, made_real; reason, side session, merged into, revision |
| `oracle_needs` | per idea and goal: none, nice, helps, essential; why; set by |
| `oracle_facts` | per idea: benefit, pitfall, unlock, cost, assumption, test, today; text; checked or guess; source; when |
| `oracle_links` | from, to, kind: unlocks, needs, clashes, together; why |
| `oracle_changes` | append-only: item, who, what, before, why, when |
| `oracle_opened` | per chat: the calls, files and links it really opened |

- A checked fact needs a source that chat opened. Without one it is saved as a guess.
- Killing needs a reason. Parking, killing and merging delete nothing, and the owner undoes each in one step.
- A necessity the owner set can't be changed by a wolf; it can record that it disagrees.
- Edits carry the revision they were based on, so two sessions can't overwrite each other.
- `made_real` has no writer until step 4.

## Session kind

`side_sessions.kind`: `work` (default, unchanged) or `idea`.

An idea answers, saves to the map and rests. A resting idea has no wait, goal check, "stuck" or question to the owner, and starts nothing. An answer that is cut off continues once for each message, then rests with the error and Retry. A message, or a question from the strategist, starts it again with its record. After the owner's Stop only the owner's own message does.

In the app these are called ideas, never side sessions or side quests.

## Tools

| Tool | Strategist | Idea session |
|---|---|---|
| `oracle.map` read, search, history | whole map | whole map |
| `oracle.change` | add, edit, link, unlink, merge, park, kill, bring back | edit and link its own idea; propose a new one |
| `oracle.ask` | ask an idea, at most 3 per turn | no |
| Pack reads: `pack.schema`, `pack.query`, `memory.search`, `knowledge.search`, `source.read`, `code.inspect`, `github.issues`, `github.repository`, `github.pull_request` (inspect) | yes | yes |

- `runtime/oracle/policy.ts` lists every tool and action an Oracle may use. It is checked first, from a typed `oracle` role on the caller, for what the model is offered and for each call. Everything else is refused, including new actions of a listed tool, extensions, connected apps, terminal and browser.
- A chat in the store that is neither the strategist nor an idea gets no tools.
- Reads run against the Pack as the Oracle, so another wolf's private memories and sources stay closed. The receipts stay in the Oracle's store.
- It can read the apps its Pack has connected, with the tools each app marks as read-only. Any other tool of theirs is refused, in the list and on each call. The call uses the Pack's connection, so the sign-in never reaches the Oracle's store, and the Pack's database keeps no trace of it. A tool the owner switched off for the Pack is off here too.
- A web address anywhere in what the Oracle gives such a tool must lead to the app's own site (`runtime/oracle/site.ts`). Otherwise the call is refused and nothing is sent, since a tool that only reads may still open an address.
- Those tools are found with `tools.find` and run with `tools.call`. Only the apps' names are in each turn, however many tools they have.
- A fact can name an item in such an app by its link. It counts as checked only if this chat got that item back from the app and the link leads to the app's own site. The room then shows it as a link.
- There is no web search.
- No tool confirms a goal. Only the owner's command does.

Owner commands, for the control token and admin devices only: `oracleSetting` (also returns which admin devices can open it), `oracleMap`, `oracleIdea`, `oracleHistory`, `oracleChange`, `oracleMessage`, `oracleChat`, `oracleStop`.

## Who can see what

| Reader | Map and chats |
|---|---|
| Owner: control token or a device with the admin role | yes |
| Other device roles, guests, Slack, Telegram, Watering Hole | no command reaches it |
| The Pack's wolves, Workshop, Chief, Librarian, Daily Howl | hidden from their tools, search and lists |
| Cost | the amount for the last week, shown with the Oracle's setting; the Pack's own totals leave it out |
| The owner's own backups | included |

**This is not a wall against a wolf with a terminal.** `computer.terminal`, and `computer.run` with full computer access, run as the owner's own macOS user and can open any file the owner can, this store included. They could read the server's control token too. A sandbox rule breaks tools that use a sandbox themselves, such as Xcode and Codex. A real boundary needs a separate macOS user for those commands. Until then the app must say: "Hidden from other wolves' tools, search and lists. A wolf that can use your Mac's terminal runs as you and could still open the file."

## Running places

- Oracle jobs count toward the Pack's 8 and the overall 12. They run at most 2 at once and leave the owner's 2 places free.
- Idle costs nothing: ideas on the map start nothing, and a test counts zero model calls over 200 simulated hours.

## Where it is tested

- `tests/oracle-store.test.ts`: running, restart, shared places, a store that will not open
- `tests/oracle-access.test.ts`: every tool in the catalog, every action of the listed ones, what the model is offered, private memories
- `tests/oracle-connected.test.ts`: apps the Pack has connected, a tool that starts to write, planted orders, sources
- `tests/oracle-hidden.test.ts`: a marker word never reaches the Pack's files, snapshot or reading tools
- `tests/oracle-map.test.ts`, `tests/oracle-commands.test.ts`: the map's rules and the owner's commands

## Risks

- "Owner" means an admin device. Anyone given that role would see the Oracle.
- Text the Oracle reads can come from outsiders. It has no tool that writes outside the map, so the likely worst case is a wrong entry there, with its history.
- What it looks up in a connected app goes to that app, so the service and its administrators may see those words. Planted text could try to make it put ideas into a search. The rule on web addresses does not cover that, nor an address split over several fields or written in code.
- Wolfpack believes an app that marks a tool as read-only, for the Oracle as for wolves. A tool that writes in spite of its mark would run. The list of tools is renewed when it is over an hour old, just before a call, and a tool that has become a writing one is then refused.
- "Checked" means the chat opened the source. It does not prove that the source says what the fact says.

## The Mind Room

A page of each Pack in the desktop app (`ui/mind-room/`), shown only to the computer that runs the server and to admin devices. Before it is switched on, it says who can open it and that a wolf with that Mac's terminal could open its file.

- Goals are in the middle. An idea's band is the strongest need any goal has of it, and its direction follows those goals. The place is worked out from the map each time (`layout.ts`), so nothing stores coordinates.
- Dropping an idea in another band changes what its goals need, and Undo restores the old levels with their reasons.
- An idea opens beside the map with its talk and its case. "What if we …" goes to the strategist in the owner's words.
- The page reads the map every 10 seconds, or every 3 while anyone is thinking. The store's changes are not pushed to clients, so they cannot show up in another view.

Check it with `npm run build && node scripts/mind-room-desktop-proof.ts [folder for screenshots]`. `node scripts/harness-eval/oracle.ts` has a real talk on a throwaway server, then restarts it twice while an answer is being written.

**Backgrounds:** the owner picks one per Oracle with the palette button: Plain, Paper, Chalkboard, Drafting table, Night sky, Mind sphere or Ink in water. The choice is kept in the Oracle's store, so it is the same on each admin device. Chalkboard, Night sky and Mind sphere are dark in a light window too. The last three move, on a canvas drawn 8 to 14 times a second (`ui/mind-room/scenes.ts`). They stop while the window is hidden and stand still under reduced motion. The pictures and their licence are in `ui/mind-room/textures/README.md`.
