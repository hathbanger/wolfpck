---
'wolfpack-desktop': patch
---

On a Mac, when an agent's command adds a repository it made inside your project to the Git index, Wolfpack takes that entry out again, keeps the files and tells the agent, and agents can no longer change the settings of inner repositories already in the index, so your own `git status` never runs settings an agent wrote.
