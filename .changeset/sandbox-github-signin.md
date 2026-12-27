---
'wolfpack-desktop': patch
---

Agents can report which GitHub login a job uses. When Wolfpack's GitHub sign-in is missing or expired, GitHub tools now name the reconnect step and the job ends blocked, not completed. When `gh` or `git` fails to sign in inside an agent's command, the result says the command never has your GitHub sign-in. Who can approve a merge is unchanged.
