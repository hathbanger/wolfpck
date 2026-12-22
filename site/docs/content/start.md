---
title: Get started
description: Install Wolfpack on a Mac, sign in, and have a crew working on your first project.
nav: Get started
group: Start
sources: README.md, docs/FirstRun.md
ask:
  - Walk me through installing Wolfpack and check each step worked.
  - Help me write a one-paragraph brief for Mason about my project.
---
You need a Mac with Apple silicon, macOS 13 or later, and a ChatGPT account for the first sign-in.

## 1. Install

```sh
curl -fsSL https://wolfpck.app/install | sh
```

This checks the download's SHA-256, puts `Wolfpack.app` in Applications, adds the `wolfpack` command and opens the app. Prefer a disk image? [Download it](https://wolfpck.app/download/).

## 2. Sign in

Choose **Sign in to Codex** and finish in the Terminal window that opens. Wolfpack notices by itself and opens a chat with **Mason**.

You can use [other models](/models) later. Codex is what gets you through the first run.

## 3. Tell Mason what you want

One message is enough:

```text
Build me a reading list app that tells me what to read next.
```

Got a project already? Choose **Attach → Project folder…** and Mason reads it without changing anything.

Mason asks a few questions, writes a short plan and proposes a crew. You approve both. Then your first Pack opens with the crew already building.

![Mason greets a new owner and receives a product idea](/img/mason.webp)

## 4. Watch, or don't

The line under the message box says who is doing what. The crew plans, builds in up to three rounds, and checks the result against the plan.

![A Build chat with three agents and a live progress line](/img/build.webp)

## Check it from a terminal

```sh
wolfpack
```

This opens your last chat in the terminal. Type to talk, `ctrl+t` to see the team, `/inbox` to answer questions and `/help` for the rest. Leaving never stops an agent.

For scripts, use commands such as `wolfpack status` and `wolfpack packs`.

Something off? See [Troubleshooting](/troubleshooting).
