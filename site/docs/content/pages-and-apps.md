---
title: Pages and Agent Apps
description: Share an agent's report as a link, and pin small live apps beside a chat.
nav: Pages and apps
group: Use
sources: docs/Server.md, docs/Agent-Apps.md
ask:
  - Design an Agent App for something I check every day.
  - Which page access setting should I use for a client report?
---
## Pages

Ask any agent for a page:

```text
Publish a page on this month's incidents, with a chart and your sources.
```

A page you ask for in your own chat is **private to you** unless you say otherwise. Open it to teammates who sign in with Google or GitHub, or to anyone with the link.

Agents can read pages too. Add `.md` or `.json` to a page's link.

## Agent Apps

Small live panels that sit beside a chat. Open **Pack menu → Apps**.

| App | Does |
| --- | --- |
| **Babysitting** | Follows pull requests through review and CI to merge |
| **Issue Queue** | Sorts open issues and hands them out |
| **Image Gallery** | Collects images from a chat |

Want your own? Ask an agent:

```text
Add a button to Issue Queue that counts the open bugs.
```

It drafts the change, tests it and shows you a preview. Nothing goes live until it's activated, and any earlier version can be restored.
