# Visa CLI

Gives each agent its own Visa CLI profile and adds one read tool, `visa.cli`: version, readiness, merchant quotes, Taskmarket and purchase reads. It does not make payments.

## TAP (Trusted Agent Protocol)

TAP lets an agent prove who it is on the web: it signs an HTTP request with its own key, and the site receiving it can check the signature. Visa CLI does this signing with its `attest_http_request` tool.

This plugin does not add that tool to your Wolfpack agents. `visa.cli` only reads.

## Before you install

The plugin does not include Visa CLI. Install it from npm on the computer that runs Wolfpack:

```sh
npm install -g @visa/cli
```

The plugin looks for `visa-tool` in `~/.local/bin` and the usual system folders. Set `WOLFPACK_VISA_BIN_DIR` to an absolute path if it is somewhere else.

## Install

```sh
wolfpackctl ext install visa
wolfpackctl ext enable visa --all
```

## Connect an agent

In that agent's personal chat, ask it to "connect yourself to Visa". Open the approval link it sends and finish on `app.visacli.sh`. Purchase history and operation lookups work only in the owner's personal chat.

## What it can reach

It runs the `visa-cli` commands on the host, which talk to `auth.visacli.sh` and `app.visacli.sh`. Each agent's profile is stored under `server/visa-profiles/`. Plugins run inside your Wolfpack server with its authority, so install only plugins you trust.
