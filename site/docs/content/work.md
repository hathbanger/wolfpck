---
title: Work that keeps going
description: Goals, schedules, pull request watches and runbooks. What to say, and what happens next.
nav: Work that keeps going
group: Use
sources: docs/Guide.md, docs/Agent-Apps.md
ask:
  - Set up a weekly routine that suits my repository.
  - What should I check before letting an agent merge pull requests?
---
Agents don't need you watching. Say what you want in plain words and they keep at it while your Mac is awake.

| Say | You get |
| --- | --- |
| "Fix the flaky login test" | A task that survives restarts and ends in a result |
| "Babysit #42" | The PR watched about once a minute through review and CI |
| "Every Monday, list stale branches" | A routine, run fresh each time |
| "Review #42 and merge it" | A review, then a merge once checks pass |

## Goals

Type `/goal` and your brief, or choose **+ → Assign a goal**. The lead can ask up to three specialists at once and brings back one answer.

## Questions don't stop the work

An agent that needs a decision from you keeps going with everything else. Answer whenever you like: it picks up your answer mid-task, or resumes when you reply.

If you'd always give the same answer, choose **Teach this** on the question you answered. That agent uses your answer next time and tells you when it does. **That's it** confirms it, and **Not quite** lets you correct it. Every lesson is in the agent's details, under **Library**.

If you already said the answer, or it's a small choice that's easy to change, the agent doesn't ask. You'll see **Settled without you** in the chat with your own words or the choice it made. Choose **Change this** to overrule it.

## Asking is approving

If you ask for a merge, that's the approval. It passes to every teammate the work is handed to. They can narrow it but never widen it.

"Don't merge", "after I approve" or cancelling the work ends it for everyone. Required checks and reviews still apply. Deploys and releases aren't included.

## Routines

**Routines → New routine** runs anything on a schedule. Stop one from its row.

## Runbooks

A runbook is a Markdown procedure with typed inputs. Fill in the form, choose an agent and select **Run with**. Each step reports what it saw.

## Keep up without reading everything

- **Pack inbox** (⌘K, then "morning") collects decisions and updates.
- **Command Center** covers every Pack. Tell **Chief** what you need and it goes to the right team. Beside that chat, a live feed shows what every agent is doing. Select a row to ask Chief about it.
