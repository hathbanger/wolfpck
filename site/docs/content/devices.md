---
title: Phone, Slack and remote access
description: Reach your Packs from an iPhone, another Mac, a browser, Slack or Telegram.
nav: Phone, Slack, remote
group: Connect
sources: docs/Server.md, docs/Chrome.md, ios/README.md
ask:
  - Set up a Cloudflare Tunnel so I can reach Wolfpack from my phone.
  - Walk me through connecting Slack, step by step.
---
Your Packs stay on your Mac. Other devices connect to it, so the Mac needs to be awake.

## Pair a device

```sh
wolfpack pair
```

You get a one-time code that lasts 10 minutes. Add `--role viewer` for a device that should only look. [What each role can do](/permissions#who-can-do-what-from-a-device).

## Reach it from outside

Remote access is off until you turn it on.

1. Point an HTTPS address at the server. [Cloudflare Tunnel example](https://github.com/hathbanger/wolfpck/blob/main/docs/Server.md#example-cloudflare-tunnel).
2. Run `wolfpack remote on`.
3. Pair the device using that address.

## iPhone

A native app with passkeys, notifications and a share sheet. For now you build it yourself with Xcode: [iPhone setup](https://github.com/hathbanger/wolfpck/blob/main/ios/README.md).

## Chrome

A side panel for asking your agents about the page you are on. In the Mac app, open **App Settings → General → Chrome**. [More about Chrome](https://github.com/hathbanger/wolfpck/blob/main/docs/Chrome.md).

## Slack and Telegram

Both connect a bot to one agent, and neither needs a public address.

- **Slack:** an internal app using Socket Mode. [Slack setup](https://github.com/hathbanger/wolfpck/blob/main/docs/Server.md#slack-owner-dms-and-channel-operators).
- **Telegram:** a bot from BotFather. It runs only while remote access is on. [Telegram setup](https://github.com/hathbanger/wolfpck/blob/main/docs/Server.md#telegram-pack-dms).

These have a few fiddly steps. They're good ones to hand to your agent.
