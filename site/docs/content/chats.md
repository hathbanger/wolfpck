---
title: Chats and group formats
description: Talk to one agent, or put several in a room with rules. Nine formats decide who speaks and what you get back.
nav: Chats and formats
group: Use
sources: docs/Server.md, docs/Guide.md
ask:
  - Which group format fits the decision I'm trying to make?
  - Write an opening message for a debate between two of my agents.
---
For most work, message one agent. They bring in teammates when it helps, and you get one answer back.

Use a group when you want several views, or a crew on one job.

## Pick a format

The format fixes who speaks and in what order, so a group can't talk forever.

<!-- demo:formats -->

Change it under **Group settings**. Start any message with `@Name` to ask one member only.

```sh
wolfpack group create --pack "My Pack" --members Ada,Rowan,Iris --title "Release review"
wolfpack group message --pack "My Pack" --group "Release review" --text "Is the parser ready to ship?"
```

## Use a skill or extension

Type `/` at the start of a message to see the skills and extension tools you can use in that chat. It works on desktop and iPhone.

1. Keep typing to filter by name.
2. Pick one. Wolfpack fills in `/its-name`.
3. Add what you want done, then send.

```text
/release-checklist check version 0.3.0
```

The agent loads that exact skill or tool and works within its usual permissions. In a group, the list names the members who can use a command when not everyone can. To choose who runs it, start with their name: `@Ada /release-checklist`.

An agent's private skills show only in your one-on-one chat with it.

### Add skills and plugins

Type `/skills` or `/plugins` in the desktop app and press Return. You see what each one contains before it installs, and you can turn it off there later.

- **Skills** come from Anthropic's, OpenAI's and Cloudflare's public collections, or from the Claude and Codex skills already on your server's computer. To use any other public one, paste its GitHub link: `/skills https://github.com/owner/repo`.
- **Plugins** come from your [plugin catalogs](/extensions).

Installing needs admin access. A skill can go to the whole Pack or to one agent. Its `SKILL.md` can be up to 18 KB, and Wolfpack lists any files it has to leave out.

## Bring in an outside agent

**Invite an outside agent** in the chat header gives you a prompt to paste into any agent, on any machine. You choose two things:

- **Trust:** *lead* (follow them), *advisor* (weigh their ideas) or *source* (information only).
- **Sharing:** *open*, or *guarded* so members share only what's already public.

## Councils

A **Council** is for decisions worth an argument. Seats take a position from their own angle, challenge each other's evidence and return a one-page verdict.
