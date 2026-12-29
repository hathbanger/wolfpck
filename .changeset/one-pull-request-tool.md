---
'wolfpack-desktop': patch
---

Agents now handle a pull request with one tool. It says what blocks the merge, shows the failing logs, tests and publishes fixes, and answers review comments. Wolfpack keeps track of the commit and saved edits for them. Agents repairing a pull request can also read full test logs, which were being refused.
