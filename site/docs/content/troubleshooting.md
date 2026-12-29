---
title: Troubleshooting
description: The common snags, what each one means and the first thing to try.
nav: Troubleshooting
group: Connect
sources: docs/Server.md, docs/CLI.md, docs/Guide.md
ask:
  - Diagnose my Wolfpack. Run the checks on this page and explain what you find.
---
Start here. It answers most questions:

```sh
wolfpack status
```

| You see | Try |
| --- | --- |
| **macOS can't verify the developer** | System Settings → Privacy & Security → **Open Anyway** |
| **`wolfpack: command not found`** | Add the folder the installer printed to your `PATH` |
| **Still "Not signed in"** | Finish the sign-in in Terminal, then return to the app |
| **An agent says a tool is blocked** | Choose **Turn it on** on its card, or check **Agent details → Agent toolkit** |
| **Exit code 3 from `chat --wait`** | The agent has a question. Run `wolfpack answer` |
| **`remote_disabled`** | Run `wolfpack remote on` on the Mac |
| **`token_expired`** | Refresh once and retry. Any other 401 means pair again |
| **`lockdown`** | Run `wolfpack lockdown off` on the Mac |
| **`rate_limited`** | Wait for the time in `Retry-After` |
| **Routines didn't run overnight** | The Mac slept, or the app was closed. [Run the server at login](/server) |

## Ask for help well

Find the task, then attach its trace. It holds every step and tool call.

```sh
wolfpack tasks --pack "My Pack" --agent Ada
wolfpack trace 5f0c --pack "My Pack"
```

Traces can include your project's text, so read one before you share it. [Open an issue](https://github.com/hathbanger/wolfpck/issues).
