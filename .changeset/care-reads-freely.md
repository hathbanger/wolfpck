---
'wolfpack-desktop': patch
---

Agents that look after a pull request can read any file, commit, check, full job log, issue or pull request in its repository. Long reads stay on the commit they began with instead of failing when the branch moves. They are only offered actions they may take, and still change nothing but their own pull request.
