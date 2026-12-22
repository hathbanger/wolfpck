---
"wolfpack-desktop": patch
---

Wolfpack's server does less background work: it skips refreshing a Pack when a write changes nothing the Pack shows, and commands agents run give way to the server when the machine is busy.
