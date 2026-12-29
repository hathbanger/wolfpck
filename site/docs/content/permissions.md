---
title: Permissions and safety
description: What agents can touch, when they stop to ask, where secrets live and how to pull the plug.
nav: Permissions and safety
group: Use
sources: docs/Toolkit.md, docs/Server.md, SECURITY.md
ask:
  - Review my Pack's tool grants and tell me which look too broad.
  - Explain the risks of installing a third-party extension.
---
Agents act through tools, and the server checks every call. A tool an agent hasn't been given can't be run by asking nicely.

## The layers

1. **Grants.** Each agent has its own toolkit. Change it in **Agent details**.
2. **Sandbox.** Project commands run in a macOS sandbox around the homebase.
3. **Your accounts.** GitHub and other services apply the permissions you already have.
4. **Receipts.** Every call is recorded with its outcome.

Tools switched off in a Pack? Ask its Alpha to open them. You get one card that lists what is off, with one button that opens it all.

When an agent is refused a tool, it asks for that one tool by itself. If your message already asked for that access, Wolfpack turns it on. If not, you get one card with **Turn it on**. The job then continues without you. If a switch isn't the problem, the agent tells you why and who can fix it.

To open or close a tool yourself, send Latch or Chief a line like this:

```text
Open routes pack.query, pack.schema for Rook in Widgets
```

## Secrets

- **Provider keys** are encrypted on disk and used by the server. Agents don't see the value.
- **Personal secrets** sit in a vault that opens with Touch ID. They are for you, not for agents.

Enter keys in the **Secrets** card, never in a chat message.

## Who can do what from a device

Every phone, browser or script you pair gets a role. Each includes the ones before it.

<!-- demo:roles -->

## Pull the plug

```sh
wolfpack devices
wolfpack revoke <id>
wolfpack lockdown on
wolfpack audit --verify
```

`lockdown on` cuts off every paired device at once. This Mac keeps working. `audit --verify` checks that nobody edited the access log.

Found a hole? [Report it privately](https://github.com/hathbanger/wolfpck/security/advisories/new).
