---
title: Run the server
description: Keep Wolfpack running when the app is closed, back it up, and see what it's doing.
nav: Run the server
group: Connect
sources: docs/Server.md, docs/Guide.md
ask:
  - Set up daily backups and prove that one restores.
  - My Wolfpack feels slow. Help me find out why.
---
The Mac app starts its own server and stops it when you quit. If routines and watches should carry on without the app, run the server at login instead.

## Run at login

From [a source checkout](https://github.com/hathbanger/wolfpck):

```sh
npm ci
npm run ctl -- install
npm run ctl -- status
```

macOS restarts it if it stops. In a checkout, `npm run ctl --` takes the same commands as `wolfpack`.

## Look inside

```sh
wolfpack status
wolfpack perf
wolfpack logs
wolfpack console --open
```

The console shows live load, errors, each Pack's database, and what your models cost. `logs` and `restart` need the server running at login.

## Back up

Backups are off until you choose a folder. Create one outside Wolfpack's data folder, on a disk you control:

```sh
mkdir -m 700 /absolute/backup-folder
```

Then save this as `server/backup.json` in the data folder, readable only by you:

```json
{ "destination": "/absolute/backup-folder", "keep": 7 }
```

A running server then backs up once a day. `wolfpack backup` does it now.

## Update safely

```sh
wolfpack drain begin
wolfpack drain status
wolfpack restart
```

`drain` lets current work finish before a restart. The hold ends by itself after 45 minutes. Servers that run from a checkout can use `deploy`, which gives current work two minutes, then pauses it between steps and continues it after the restart, and `rollback` to undo it.
