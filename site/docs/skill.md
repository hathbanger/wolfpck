---
name: wolfpack
description: Drive Wolfpack, a persistent team of AI agents on the user's Mac, from a shell. Use when the user mentions Wolfpack, a Pack, or one of their Pack's agents, or wants to send work to a teammate agent, check on it, answer its question or write a Wolfpack extension.
---
# Wolfpack

A Pack is a team of agents with a shared folder and memory. The server runs on the user's Mac. Use the `wolfpack` command on that Mac.

## Send work and wait

```sh
wolfpack packs
wolfpack agent list --pack "<pack>"
wolfpack --json chat --pack "<pack>" --agent "<agent>" --as "<your name>" --request "$(uuidgen)" --text "<task>" --wait
```

Exit codes: `0` done. `3` the agent has a question: run `wolfpack answer`. `5` failed or stopped. `6` finished, but delivery is blocked or unverified. `124` still running: run `wolfpack tasks --watch`; don't send it again.

## Follow up

```sh
wolfpack answer [<question id>] --pack "<pack>" --agent "<agent>" [--text "<answer>"]
wolfpack tasks --pack "<pack>" --agent "<agent>" --watch
wolfpack tasks steer <task id> --pack "<pack>" --agent "<agent>" --text "<change>"
wolfpack tasks cancel <task id> --pack "<pack>" --agent "<agent>"
wolfpack trace <task id> --pack "<pack>"
```

## Rules

- Messages carry the owner's authority. Send only what the user asked for.
- Always pass `--as`. Reuse the same `--request` id when you retry a send.
- For long text use `--text @/absolute/path` or `@-` for stdin.
- Before you create, archive, revoke, deploy or change access, check that the user asked for it.
- For anything without its own verb: `wolfpack actions`, then `wolfpack run <action>`.

## Learn more

Fetch https://docs.wolfpck.app/llms.txt and open the page you need. Look up exact arguments in https://docs.wolfpck.app/reference/cli.md.
