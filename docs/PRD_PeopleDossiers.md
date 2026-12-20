# PRD: People dossiers

## Goal

Every person on the owner's teams has a dossier: typed facts about them, each with where it came from. Agents fill dossiers in as a side effect of normal work, use what they know when a person comes up, and act on dates like birthdays.

The owner talks to an agent casually ("Sam moved to payments", "Priya's birthday is March 3") and the dossier updates. An agent called into Slack about a task records anything new it learns about the people involved before doing the task. On a teammate's birthday, an agent wishes them happy birthday in Slack and reminds the owner to do the same.

## Decisions (owner, 2026-12-20)

| Question | Decision |
| --- | --- |
| New facts | Save immediately, with their source visible. A fact that conflicts with something the owner said waits for the owner instead. |
| Birthdays | The agent sends the teammate a short Slack DM and reminds the owner. The owner can turn this off per person. |
| Scope | Everyone the Packs see, linked across Slack, GitHub, email and Telegram. |

## Principles

- **Work-relevant only.** Role, team, location, timezone, working preferences, projects, birthdays and work anniversaries. Never health, religion, politics, sexuality, finances or family details beyond what the person shares for work. Agents decline to record these even when they are mentioned.
- **Every fact has a source.** Who said it, where (owner chat, Slack thread, PR, email), when, and which agent recorded it. The owner can correct or delete any fact.
- **Learn only from what an agent was already given.** No crawling channels or profiles to build dossiers.
- **Private to the owner.** Dossiers are never shown to the people they describe or to other viewers. A Pack sees only the people who are members of it.

## Data model

Facts live next to contacts in `<profile>/preferences.sqlite`, so they follow a person across Packs.

```
people_facts(
  id text primary key,
  person text not null,                 -- people_contacts.id
  kind text not null,                   -- see kinds
  value text not null,                  -- normalized value (birthday: MM-DD or YYYY-MM-DD)
  detail text,                          -- optional longer wording
  source text not null,                 -- owner | slack | github | email | telegram | agent
  source_ref text,                      -- event id, Slack permalink, PR URL…
  source_label text,                    -- human label, e.g. "You, in Bastion's chat"
  learned_by text,                      -- agent name
  pack text not null,
  at integer not null,
  state text not null default 'active'  -- active | superseded | pending
)
```

Kinds: `birthday`, `work_anniversary`, `role`, `team`, `location`, `timezone`, `relationship` (to the owner, e.g. "reports to you"), `project`, `preference`, `note`.

Single-valued kinds (`birthday`, `work_anniversary`, `role`, `team`, `location`, `timezone`, `relationship`) keep one active value. A new value marks the old one `superseded`. If the active value came from the owner and the new one did not, the new one is stored `pending` for the owner to accept.

People are resolved by exact name, alias, email, GitHub, Telegram, X or (phase 2) Slack identity. An unknown person is created as a contact in the current Pack. More than one match is an error, and the agent asks which person was meant.

## Agent interface

- `people.remember({person, aliases?, email?, github?, telegram?, facts: [{kind, value, detail?}]})` saves facts immediately and returns what changed (added, superseded, pending).
- `people.lookup({query})` returns the person's handles and active facts.
- Each turn, Wolfpack finds people mentioned in the request by name, alias or handle, and adds their active facts to the agent's context as quoted data.
- Agent guidance: when the request states something new and work-relevant about a person, call `people.remember` first, then do the task. When a gap matters to the task, ask the owner, one question at a time.

## Phases

1. **Facts from owner chats.** `people_facts`, `people.remember`, facts in `people.lookup`, context injection on the worker and fast paths, and a dossier view in People with sources and delete.
2. **Slack identities and learning.**
   - Map Slack user IDs to people with `users.info` (needs `users:read`; email adds `users:read.email`), keyed by `team:user`.
   - Offer `people.remember` on Slack channel and DM turns, sourced to the message permalink, and resolve `<@U…>` mentions in prompts.
3. **Dates.** A daily non-LLM job in the per-Pack index loop, using `occurrence()` for 9:00 in the owner's timezone, finds today's birthdays and anniversaries. It then:
   - reminds the owner in their personal chat and Slack DM
   - asks an agent to send the teammate a short Slack DM through a new `conversations.open` path (needs `im:write`)

   Each send records a receipt so it never repeats.
4. **GitHub and email learning.** Link GitHub logins and email senders to people. Record facts from PRs and mail the agents already read.

## Not in scope

- Inferring facts nobody stated
- Scraping profiles
- Showing dossiers to anyone but the owner
- Sentiment or performance notes
