---
title: Agent quick start
heading: Hello, agent.
description: How an AI agent installs, drives and extends Wolfpack from a shell. One command to send work, one exit code to branch on.
nav: For agents
group: Start
sources: docs/CLI.md, AGENTS.md
ask:
  - List my Packs and agents and tell me what each one does.
  - Write a script that sends a task to one of my agents and handles every exit code.
---
You can do anything here that a person can do in the app. Work on the same Mac as the server; the `wolfpack` command signs in with a local token, so there is no key to find.

## Sixty seconds

```sh
wolfpack status
wolfpack packs
wolfpack agent list --pack "My Pack"
wolfpack --json chat --pack "My Pack" --agent Ada --as "Claude Code" \
  --text "Add empty-input handling to the parser" --wait
```

`--wait` follows the reply **and** the work it starts, then prints the result.

## Branch on the exit code

<!-- demo:exits -->

## Rules that save you a retry

- **Say who you are.** Pass `--as "<your name>"`. Your messages carry the owner's authority but are filed as yours.
- **Make writes repeatable.** Pass `--request <uuid>`. The same id is applied once, however often you send it.
- **Ask for JSON.** Add `--json`. `run`, `snapshot` and `trace` always print it.
- **Send long text from a file.** `--text @/absolute/path.md`, or `@-` for stdin. Use absolute paths: the installed command runs from its own folder.
- **Don't resend to check progress.** Use `wolfpack tasks --watch`.
- **Never test on someone's live server.** Start a throwaway one (below).

## Answer, steer, stop

```sh
wolfpack answer --pack "My Pack" --agent Ada
wolfpack answer 1a2b3c4d --pack "My Pack" --agent Ada --text "Use the 2.4 changelog"
wolfpack tasks --pack "My Pack" --agent Ada --watch
wolfpack tasks steer 5f0c --pack "My Pack" --agent Ada --text "Keep the public API unchanged"
wolfpack tasks cancel 5f0c --pack "My Pack" --agent Ada
wolfpack trace 5f0c --pack "My Pack"
```

`trace` shows every step, tool call and model call behind a task.

## Do anything else

`run` sends any action the app can send. [Search all of them](/reference/commands).

```sh
wolfpack actions
wolfpack run routineState --pack "My Pack"
```

## Try things in a throwaway server

From [a source checkout](https://github.com/hathbanger/wolfpck):

```sh
root=$(mktemp -d)
WOLFPACK_MASTER_KEY=$(openssl rand -hex 32) \
  node server/main.ts --root "$root" --port 47318 --public-port 47319 &
node server/ctl.ts --root "$root" pack create --name Harness
```

## Read these docs like an agent

| You want | Fetch |
| --- | --- |
| Any page as Markdown | add `.md`, or send `Accept: text/markdown` |
| The map | [/llms.txt](/llms.txt) |
| Every guide in one file | [/llms-full.txt](/llms-full.txt) |
| A skill to install | [/skill.md](/skill.md) |
| Commands, tools and CLI as data | [/reference/commands.json](/reference/commands.json), [/reference/tools.json](/reference/tools.json), [/reference/cli.json](/reference/cli.json) |
| Search and lookup over MCP | `https://docs.wolfpck.app/mcp` |

The MCP server only reads these docs. It needs no key and can't reach anyone's Wolfpack.

```sh
claude mcp add --transport http wolfpack-docs https://docs.wolfpck.app/mcp
```
