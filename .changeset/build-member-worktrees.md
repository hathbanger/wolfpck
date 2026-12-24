---
'wolfpack-desktop': minor
---

In a group Build whose homebase is a git repository, each member now builds in their own git worktree under `.worktrees/`, and the checkpoint merges their branches. If a worktree cannot be created, the chat names the command and the reason.
