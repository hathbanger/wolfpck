---
title: How it works
description: One server owns every Pack. Apps and scripts are thin clients. Each Pack is one SQLite database on your Mac.
nav: How it works
group: Understand
sources: docs/Architecture.md, docs/Server.md
ask:
  - Trace what happens inside Wolfpack when I send a message that needs two agents.
  - Which data leaves my Mac when I use Wolfpack, and when?
---
Wolfpack is one server, `wolfpackd`, and many ways to reach it. The server is the only thing that writes. Everything else shows its state and sends it commands.

<!-- demo:map -->

## The words

| Word | Meaning |
| --- | --- |
| **Pack** | A team with its own members, chats, work and memory |
| **Homebase** | The folder or repository a Pack works on |
| **Alpha** | The Pack's lead. Coordinates and hands work out |
| **Workshop** | The built-in Pack that improves your other Packs |
| **Chief** | Your single point of contact across every Pack |
| **Task** | One piece of work. Survives a restart |
| **Receipt** | The record a tool call leaves behind |

## One message, start to finish

1. You send a message. The server saves it before anything else happens.
2. It picks up the agent's role, memory, tools and model, and starts a turn.
3. The agent calls tools. The server checks each call against that agent's permissions, runs it and keeps a receipt.
4. If a teammate is better placed, the agent hands over a piece and waits for the answer.
5. The reply lands in your chat. If the server restarts midway, the task is still there.

## Where things live

Each Pack is a SQLite database in Wolfpack's data folder. Secrets are encrypted separately, with the key in your Mac's Keychain. Nothing leaves your Mac except calls to the providers and services you connect, and pages you choose to share.
