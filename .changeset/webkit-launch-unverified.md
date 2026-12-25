---
'wolfpack-desktop': patch
---

When a Playwright WebKit launch fails or the browser closes before its first page in an agent command, Wolfpack now names the failed step and marks the check unverified, even if the script exits successfully.
