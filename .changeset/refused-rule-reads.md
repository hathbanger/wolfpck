---
'wolfpack-desktop': patch
---

When GitHub refuses to show a branch's rules, for example at its request limit, Wolfpack keeps the last complete list of required checks for that commit. Repairs no longer start only because checks dropped off the list or came back. Nothing merges until the rules can be read again.
