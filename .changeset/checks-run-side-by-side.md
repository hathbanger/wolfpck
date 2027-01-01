---
'wolfpack-desktop': patch
---

An agent that watches many pull requests now checks up to three of them at once, so it catches up quickly after an update or a break instead of running close to an hour behind. When many checks are late for the same reason, the Workshop opens one incident and one repair job instead of one per pull request.
