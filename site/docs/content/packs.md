---
title: Packs and agents
description: How to shape a team, what each agent remembers, and how a correction becomes a lasting fix.
nav: Packs and agents
group: Understand
sources: docs/Guide.md, docs/Agent_Therapy.md
ask:
  - Suggest a three-agent Pack for my repository, with a role for each.
  - Turn this complaint about an agent into a therapy session.
---
Start with two or three agents. Add another when you keep asking someone to work outside their role.

## Make an agent

Open **Add agent** and describe who you need. Wolfpack drafts the role, the areas they own and the tools they get. Or from a shell:

```sh
wolfpack agent create --pack "My Pack" --name Ada \
  --role "Owns the parser. Writes the failing test first."
```

A good role says what the agent **owns** and what **done** looks like. Teammates read it too: it's how they decide whom to ask.

## What an agent remembers

| Memory | Who sees it |
| --- | --- |
| **Chat history** | You and that agent |
| **Private notebook** | That agent, in your one-to-one chats |
| **Working note** | The agent's own next steps between tasks |
| **Pack memory** | Everyone in the Pack: decisions, constraints, procedures |
| **Library** | Everyone: your project's documents, with a Librarian who cites them |

## Fix behaviour for good

Tell the agent in its own chat: “From now on, answer in one sentence.” Its profile opens beside the conversation and you watch it make the edit. Ask for tweaks until it reads right, then press **Use this**. Your next message already gets the new behaviour, and **Undo** brings the old one back. Nothing changes until you press the button.

A correction in chat lasts one turn. **Therapy** makes it stick: the agent looks at what went wrong, proposes the smallest change to its own instructions, and rehearses it against the original incident. You apply it, and can roll it back.

Open **Agent details → Therapy**.

## The Workshop crew

They come with every install and look after the rest.

| Agent | Looks after |
| --- | --- |
| **Mason** | Onboarding, plans and new Packs |
| **Dexter** | Finished work, turned into reusable skills |
| **Sage** | Your preferences |
| **Sweep** | Cleanup in your repositories |
| **Aegis** | Dependencies and environment |
| **Gauge** | Model and harness tests |
| **Meter** | Which model each agent should use |
| **Steward** | How every agent is doing, and whether fixes worked |
| **Latch** | Blocked permissions |
