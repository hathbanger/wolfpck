# Driving a Pack from the shell

`wolfpackctl` (`node server/ctl.ts`, or `npm run ctl --`) can do anything the desktop can do through wolfpackd. It uses the root's control token, so run it on the daemon host. This guide is for agents, test scripts and people who want to script a Pack. For installing and operating the daemon itself, see [wolfpackd](Server.md#running-and-operating-it).

## Terminal app

Run `wolfpack` (or `wolfpackctl`) with no command in a terminal to open it. `--pack <id|name>` picks the Pack; otherwise it reopens the last Pack and chat. Without a terminal, no command still prints the help and exits 1, so scripts are unaffected.

What you type goes to the open chat as your own message, exactly as in the desktop app. Leaving never stops an agent.

| Input | What it does |
| --- | --- |
| `/agent [name]`, `@name`, `ctrl+t` | See who is working or waiting, or switch to an agent or group |
| `/pack [name]` | Switch Pack |
| `/inbox` | Answer questions and decide approvals. Secrets and file changes open in the app |
| `/tasks` | List running work, open its chat or stop it |
| `/steer <instruction>`, `/stop` | Redirect or stop the work in this chat. `esc` twice also stops it |
| `/new-agent <name> <role>` | Add an agent on the model most of the Pack uses |
| `/new-pack <name> [folder]` | Create a Pack, with an optional project folder |
| `/pause`, `/resume` | Pause the Pack and stop its work, or resume it |
| `/help`, `/quit` | List commands, or leave (`ctrl+c` twice, or `ctrl+d`) |

It is a client of wolfpackd (`server/tui/`): it reads `snapshot` and `history`, follows `/v1/events`, and reconnects after a restart. The last Pack and chat are saved in `<root>/server/terminal.json`.

## Conventions

- `--root <dir>` selects the server. Without it, `wolfpackctl` uses the root the loaded LaunchAgent serves, or `~/.wolfpack/server-root`. In tests, always pass a disposable root.
- The `wolfpack` command bundled in `Wolfpack.app` takes `--root`, then `WOLFPACK_ROOT`, then the loaded LaunchAgent's root, then the desktop profile (`~/Library/Application Support/wolfpack-desktop`). `install` and `import` skip the LaunchAgent. If the chosen server is down, the error names any server running on the LaunchAgent, desktop or `~/.wolfpack/server-root` root.
- Only the `curl -fsSL https://wolfpck.app/install | sh` installer puts `wolfpack` on your PATH (in `/usr/local/bin` or `~/.local/bin`). The disk image and `npm run mac:install` do not. Run `/Applications/Wolfpack.app/Contents/Resources/bin/wolfpack`, or link it yourself: `ln -sf /Applications/Wolfpack.app/Contents/Resources/bin/wolfpack /usr/local/bin/wolfpack`.
- `--pack` and `--agent` accept a name (case-insensitive) or an id. An ambiguous name fails and lists the matching ids. The Workshop is not in `pack list`; `chat` and `answer` find it anyway.
- A value of `@path` is read from that file and `@-` from stdin. `@@text` passes text that starts with `@`.
- `--json` prints one JSON value per command, except `tasks --watch --json`, which prints one task per line. `run`, `snapshot` and `trace` always print JSON; `--json` makes it compact.
- Write commands send a request id. If the connection fails, wolfpackctl resends the same id, so the server applies the write once. Pass `--request <uuid>` to make rerunning the whole command idempotent too.
- Errors go to stderr with exit code 1.

## Ergonomic commands

| Command | What it does |
| --- | --- |
| `pack list`, `packs` | Pack ids and names. |
| `pack create --name <n> [--homebase <dir>]` | Create a Pack and print its id. |
| `agent list --pack <p>` | Agents with model, personal chat thread and role. |
| `agent create --pack <p> --name <n> --role <text\|@file> [--provider <p> --model <m>]` | Add an agent and print its personal chat thread. Without a binding, it uses the one most agents in the Pack share. |
| `agent edit --pack <p> --agent <a> [--name] [--role] [--specialties] [--ownership] [--day-to-day] [--description]` | Change the profile. Fails if someone else changed the same field first. |
| `agent archive --pack <p> --agent <a>` | Archive the agent and stop its work. |
| `agent message --pack <p> --agent <a> --text <t> [--as <label>]` | Send as an operator without waiting. |
| `chat --pack <p> --agent <a> --text <t> [--as <label>] [--wait] [--timeout <s>]` | Send to the agent's personal chat as an operator. With `--wait`, follow the reply and any work it starts, then print the result. `--pack` also takes the Workshop's name or id. |
| `answer [<question id>] --pack <p> --agent <a> [--text <t>]` | List the questions waiting in that chat, or answer one. |
| `tasks --pack <p> --agent <a> [--watch] [--timeout <s>]` | List the chat's tasks, or print each change until every task settles (exit 124 if `--timeout`, default 900 s, runs out first). |
| `tasks cancel <id> …`, `tasks steer <id> … --text <t> [--as <label>]` | Cancel a task, or give it a new instruction as an operator. Task ids can be prefixes. |
| `trace <task id> --pack <p>` | The task's steps, tool calls and model usage (`taskTrace`). |
| `group list\|create\|message --pack <p>` | List groups, create one with `--members a,b[,…] [--title t]`, or post to one with `--group <title\|id> --text <t>`. |
| `snapshot --pack <p> [--only agents,tasks,…] [--history window\|list\|full]` | The Pack read model the desktop renders: recent history per chat by default, the latest message per chat with `list`, or every message with `full`. The other Pack commands read the `list` view. |
| `workshop [info\|create [--homebase <dir>]\|state\|feed]` | The Workshop's id and thread, create it, read its Improvements state, or read the crew feed. `feed [<pack name>] [--kind lesson\|fix\|watch\|app\|auto\|skill\|garden\|therapy] [--search <text>] [--limit <n>] [--before <ms>]` prints what the Workshop crew did, newest first, and the `--before` value for the next page. |

`chat --wait` exits with a code a script can branch on:

| Exit | Meaning |
| --- | --- |
| 0 | Done. The reply, or the result of the work it started, is printed. |
| 3 | An agent is waiting for your answer. Use `answer`. |
| 5 | The reply or the work failed, was cancelled or was stopped. |
| 6 | The work finished but its delivery is blocked or unverified. |
| 124 | Still running when `--timeout` (default 900 s) ran out. Nothing is cancelled. |

With `--json`, `chat --wait` prints `{ pack, thread, key, accepted, task, code, reply, messages, questions }`. Each message has `seq`, `id`, `author` (`owner`, `operator`, `system` or the agent's name), `text`, `turn`, `lane` and `operator`. `task` is the task the message started, or `null` for a direct reply. `chat` and `tasks --watch` wake on wolfpackd's `/v1/events` stream and poll every 1.5 s if the stream is unavailable.

## Operator messages

`chat`, `agent message` and `tasks steer` are for agents, scripts and CLI sessions, so they send as an **operator**, not as the owner in person. `--as <label>` names the sender (1–60 characters, default `Operator`), for example `--as "Claude Code"` or `--as "nightly triage"`.

- **Authority.** The message is still stored with author `owner` and follows every owner path: the agent treats it as an instruction from the owner, it can start, steer and cancel work, and owner-only checks such as `connectedOwner` behave as before. Only the record and the reply style change.
- **Record.** The stored event body carries `lane: "operator"` and `operator: "<label>"`. `personalChat` reads, and so `chat --json` messages, report these messages with author `operator` plus the same `lane` and `operator` fields. `chat --wait` never treats them as the agent's reply.
- **Replies.** When an operator message triggers a turn, the agent is told the sender is an automated operator session and to answer with a short receipt (what it did or started, the verified result, any ID to follow up), not an owner-facing summary. The agent's reply to that turn carries the same `lane` and `operator` fields. A direct reply follows the message that triggered it. The result of tracked work follows the message that started the task, so an operator steering the owner's task does not hide its result from the owner.
- **Steering.** `tasks steer` records its added instruction as an operator message. A task in a live recovery turn receives it as a recovery instruction from the named operator acting with the owner's authority.
- **Owner notifications.** Desktop banners, iPhone push alerts, direct-answer alerts, iPhone in-app alerts and unread counts skip operator-lane messages and replies. Questions, approvals, reports and Pack Pages still notify the owner, whoever started the work.
- **Owner learning.** Operator messages never become owner context: no standing teammate instructions, profile facts or report-delivery preference are saved from them, including during the profile backfill. Command Center and iPhone recent-chat previews show the last message outside the operator lane.
- **Clients.** The desktop and iPhone chats fold consecutive operator-lane messages with the same label into one compact row such as `Claude Code · 3 updates`. Click or tap it to expand the messages inline. Opening a link to a message inside a folded row expands that row. A task started by an operator-lane message keeps its Queued or Working status inside that row instead of docking above the composer. Its result still follows the message that started it. The owner's own messages and normal replies look the same as before.
- **Not operator sends.** Messages from the desktop, iPhone, Slack, Telegram and the interactive terminal chat client stay plain owner messages. Raw `run message` and `run conversationSteer` calls are unchanged; pass `--arg operator=<label>` to mark one.

`chat`, `answer` and `tasks` work on personal chats through the `personalChat` command, which runs the same read, send, steer, cancel and answer logic as the terminal chat client (`runtime/terminal-chat.ts`). To post in a group chat, use `group message`. To follow a group conversation, read `snapshot` or use `run conversationState`.

## Any action: `actions` and `run`

`wolfpackctl actions` lists every action wolfpackd accepts, the minimum device role it requires and its route. `command` actions go to `POST /v1/command`. `desktop` actions are the shell commands on `POST /v1/desktop/command`. The source of truth is the `commands` table in `runtime/command-surface.ts`: one entry per command with its surface, least role, read flag and drain flag. `server/roles.ts` derives its lists from that table. The handlers live in `runtime/commands/`, in the order the runtime checks them: `global.ts` (no Pack yet), `pack.ts` (one Pack), `thread.ts` (a named, active thread) and `transaction.ts` (one Pack transaction). Most of them validate their own arguments there. `runtime/service.ts` starts the runtime and passes its shared state to them as the `RuntimeContext` in `runtime/commands/context.ts`.

```sh
wolfpackctl run <action> [--pack <name|id>] [--arg key=value]... [--json-args '<json>'|@file|-] [--timeout <s>]
```

- `--pack` is resolved to an id and sent as `args.pack`.
- `--arg` values parse as JSON when they can (`--arg enabled=true`, `--arg 'members=["…","…"]'`), and otherwise stay strings. `--arg text=@reply.md` reads a file.
- `--json-args` supplies the whole argument object. `--arg` values override its keys.
- The result is printed as JSON. A rejected command prints the server's error and exits 1.

## Recipes

### Publish an owner-only page from a script or session

```sh
wolfpackctl run publishOwnerPage --pack Wolfpack --arg member=<agent id> --arg page=@report.json
```

`report.json` holds the page content (`runtime/page-schema.ts`: `title`, `summary`, optional `stats`, `sections` with optional `chart` and `table`, `sources`, `dataAsOf`). `member` is the agent shown as the author; get ids from `agent list`. The page is always owner-only and signed-in, whatever the Pack default is, and the result carries its link and access. Its title and summary are also kept out of link previews unless the content sets `confidential` to `false`. Change who can open it afterwards with `wolfpackctl auth page`. Use this when a session has a finished report for the owner: an agent asked to relay private material cannot confirm who could open its page and may decline.

### Create a Pack, add an agent, send a task, wait and check the trace

```sh
root=$(mktemp -d)
WOLFPACK_MASTER_KEY=$(openssl rand -hex 32) node server/main.ts --root "$root" --port 47318 --public-port 47319 &
ctl() { node server/ctl.ts --root "$root" "$@"; }

ctl pack create --name Harness
ctl agent create --pack Harness --name Ada --role @roles/builder.md --provider ollama --model llama3.2:3b
out=$(ctl --json chat --pack Harness --agent Ada --text "Add empty-input handling to the parser" --wait --timeout 600)
task=$(jq -r .task <<<"$out")
jq -r .reply <<<"$out"
ctl --json trace "$task" --pack Harness | jq '.stats'
```

### Assert on behaviour in a node test

`tests/ctl-pack.test.ts` starts wolfpackd on a temp root with `WOLFPACK_OLLAMA_URL` pointing at a scripted loopback model, then drives it only through wolfpackctl. Copy it for a new behavioural test: no paid model, no desktop and no live profile.

```ts
const work = await json('chat', '--pack', 'Harness', '--agent', 'Ada', '--text', 'Please build it', '--wait', '--timeout', '90')
assert.equal(work.code, 0)
assert.equal((await json('trace', work.task, '--pack', 'Harness')).state, 'completed')
```

### Answer a question and keep following

```sh
ctl chat --pack Harness --agent Ada --text "Ship the release notes" --wait
if [ $? -eq 3 ]; then
  ctl answer --pack Harness --agent Ada
  ctl answer 1a2b3c4d --pack Harness --agent Ada --text "Use the 2.4 changelog"
  ctl tasks --pack Harness --agent Ada --watch
fi
```

### Redirect or stop work

```sh
ctl tasks --pack Harness --agent Ada
ctl tasks steer 5f0c --pack Harness --agent Ada --text "Keep the public API unchanged"
ctl tasks cancel 5f0c --pack Harness --agent Ada
```

### Use an action that has no verb

```sh
ctl actions | grep -i routine
ctl run routineState --pack Harness
ctl run conversationModel --pack Harness --json-args @model.json
```

Never point a test at the owner's live root. Start a disposable wolfpackd as shown above, or use `tests/fixtures/wolfpackd.ts`.
