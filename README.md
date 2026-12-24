<div align="center">

<img src="docs/readme/wolfpack-brand.svg" width="144" alt="Wolfpack wolf mark">

# Wolfpack

**Your agent team, built around your work.**

[Download for Mac](https://wolfpck.app/download/) · [Extensions](docs/Extensions.md) · [Architecture](docs/Architecture.md) · [Contributing](CONTRIBUTING.md)

![MIT license](https://img.shields.io/badge/license-MIT-black) ![macOS 13+](https://img.shields.io/badge/macOS-13%2B-black) ![Apple silicon](https://img.shields.io/badge/Apple%20silicon-arm64-black)

</div>

```sh
curl -fsSL https://wolfpck.app/install | sh
```

---

## Zero to shipped in thirteen minutes

This is a real, unedited run on a fresh install. One message, two approvals, a working app.

<table>
<tr>
<td width="33%" valign="top"><img src="docs/readme/mason.png" alt="Mason, the Workshop lead, greets a new owner and receives a product idea"><br><b>1 · Tell Mason what you want.</b> The Workshop's lead asks whether it's a new product or an existing repo, writes the PRD with you and proposes a crew.</td>
<td width="33%" valign="top"><img src="docs/readme/build.png" alt="A Build group chat with a three-agent crew and a live progress line under the composer"><br><b>2 · Watch the crew build.</b> A Build chat plans, splits the work by name, builds in cycles and checks every acceptance criterion. The line under the composer tells you who's working on what.</td>
<td width="33%" valign="top"><img src="docs/readme/mortimer.png" alt="The finished app: a candlelit todo list run by a ghost butler"><br><b>3 · Get a tested app.</b> Here: a todo list run by a melodramatic ghost butler. Four commits, 10 unit tests and 2 Playwright browser tests, all green.</td>
</tr>
</table>

## Why Wolfpack

- **Teams, not prompts.** A **Pack** is a persistent team with its own members, conversations, memory and SQLite database, pointed at a **homebase**: the folder or repo it works on. Agents keep their roles, history and decisions between sessions.
- **A Workshop that tunes itself.** Every install ships with the Workshop crew. **Mason** onboards you and builds new Packs from a PRD. **Dexter** reviews finished work and turns what worked into skills. **Sage** learns your preferences. **Sweep** audits homebases for cleanup. **Aegis** tracks dependencies and the environment. **Gauge** evaluates models and the agent harness. **Meter** recommends which model each agent should use, based on measured cost and performance. **Latch** is on call for permissions: when an agent is blocked, it finds out why and what would unblock it. When an agent gets something wrong, [agent therapy](docs/Agent_Therapy.md) turns the correction into a rehearsed, versioned fix. The more you use it, the better it fits how you work.
- **Group chats with structure.** Pick a format: open floor, roundtable, work session, review, debate, brainstorm, standup, office hours, or **Build**, where a lead turns a PRD into owned tasks, the crew builds in cycles, and the lead checks every acceptance criterion. **Councils** seat agents and outside guests to deliberate and return a verdict.
- **Real tools, safely.** Agents run commands in a macOS sandbox, edit files atomically, drive Chromium with Playwright, verify UIs with screenshots, and use git and GitHub with your permissions. Every tool call leaves a receipt you can inspect.
- **Context that compounds.** Each Pack indexes its homebase, keeps shared and private memory, and has a Library with a Librarian that answers from your documents and keeps them current. Build crews record how to run and test the project as they go.
- **Command Center.** One place for every Pack. **Chief** routes your requests to the Pack that owns them, and you see decisions, notifications, workload and what your models cost.
- **Share the results.** Agents publish reports as **Wolfpages**. Keep a page private, or share it with teammates who sign in with Google or GitHub. Wolfpack also keeps sourced profiles of the people you work with, and a one-time invite link lets a teammate review and correct their own.
- **Agent Apps.** Small apps agents run for you, like **Babysitting**, which watches a pull request through review and CI to merge, and **Issue Queue**.
- **Reach it anywhere.** The Mac app, an iPhone app with passkeys, Slack, Telegram, a web console, the `wolfpack` CLI and an HTTP API all talk to the same server.
- **Bring your own model.** Sign in with ChatGPT for Codex, or use OpenAI, Anthropic, OpenRouter, Claude Code, Gemini through Antigravity, Vercel Token Pass or a local model through Ollama. Pick per agent. Wolfpack measures models against your own work. If you opt an agent in, its read-only work goes to whichever model passes those checks for cost or speed. When a subscription runs out of quota, work falls back to another model.
- **Yours, locally.** Packs are SQLite files on your Mac. Secrets live in an encrypted vault. Nothing leaves your machine except calls to the providers you choose.
- **Extend it.** Add tools, migrations and hooks with [extensions](docs/Extensions.md). Browse the plugin catalog at [wolfpck.app/plugins](https://wolfpck.app/plugins/) and install by id, or from a folder, a git URL or a shared `.tgz`. Turn them on per Pack.

## Install

**One command** (Apple silicon, macOS 13 or later):

```sh
curl -fsSL https://wolfpck.app/install | sh
```

It installs `Wolfpack.app` and the `wolfpack` command, checks the download's SHA-256, and opens the app. Or grab the disk image from [wolfpck.app/download](https://wolfpck.app/download/).

On first launch, sign in to Codex with your ChatGPT account. Mason takes it from there.

```sh
wolfpack status        # is the server up, and where
wolfpack ext list      # installed extensions
wolfpack ext catalog   # plugins you can install
wolfpack pair          # pair your iPhone
wolfpack --help        # everything else
```

## How it fits together

```
 Mac app ─┐                                   ┌─ Codex · OpenAI · Anthropic
 iPhone ──┤                                   ├─ OpenRouter · Claude Code · Ollama
 Slack ───┤        ┌──────────────────┐       │
 Telegram ┼──────▶ │     wolfpackd     │ ─────┤
 Console ─┤        │  Packs · agents   │       ├─ sandboxed commands · Playwright
 CLI/API ─┘        │  tools · memory   │       └─ git · GitHub · your homebase
                   └────────┬─────────┘
                            │
               one SQLite database per Pack
               + extensions you install
```

**wolfpackd** is a Node server that owns every Pack. Clients are thin: they render state and send commands. Details in [docs/Architecture.md](docs/Architecture.md) and [docs/Server.md](docs/Server.md).

## Build from source

You need an Apple silicon Mac, the Xcode Command Line Tools and Node 24.15 or later.

```sh
git clone https://github.com/hathbanger/wolfpck.git
cd wolfpck
npm ci
npm run dev
```

`npm run dev` builds the native helpers and the renderer, then opens a development copy with its own profile. `npm test` runs the suite. `npm run release:mac` builds the signed app, zip and disk image ([docs/Releasing.md](docs/Releasing.md)).

## Docs

Start at **[docs.wolfpck.app](https://docs.wolfpck.app/)**: short pages for people, Markdown and an MCP server for agents. The long versions live here:

| | |
| --- | --- |
| [Guide](docs/Guide.md) | Using Wolfpack day to day: Packs, goals, watches, the library |
| [Agent therapy](docs/Agent_Therapy.md) | How agents' behavior is corrected: sessions, rehearsal, regression cases, versions and rollback |
| [Architecture](docs/Architecture.md) | How the pieces fit and why. Plans: [efficiency](docs/PRD_Efficiency.md), [sync v2](docs/PRD_SyncV2.md), [people dossiers](docs/PRD_PeopleDossiers.md) |
| [Server](docs/Server.md) | wolfpackd: API, auth, shared pages and sign-in, Slack, remote access, operations |
| [First run](docs/FirstRun.md) | Onboarding with Mason and the Workshop |
| [Chrome](docs/Chrome.md) | Ask agents about the page you are on |
| [CLI](docs/CLI.md) | Drive a whole Pack from the shell: chats, agents, tasks, traces |
| [Toolkit](docs/Toolkit.md) · [Coding toolkit](docs/CodingToolkit.md) | What agents can do, and how access is granted |
| [Agent Apps](docs/Agent-Apps.md) | Babysitting, Issue Queue and friends |
| [Extensions](docs/Extensions.md) | Write, install and share extensions |
| [iPhone](ios/README.md) | The native client |
| [Releasing](docs/Releasing.md) | Building and publishing the Mac app, and [checking its notification banners](docs/NativeMacNotifications.md) |

## Contributing

Pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); [AGENTS.md](AGENTS.md) is the same guide written for the agents that help build Wolfpack, and yes, you can point a Pack at this repo. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
