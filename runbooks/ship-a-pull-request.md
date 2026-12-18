---
runbook: true
title: Ship a pull request
summary: Check a branch, open a pull request to main, wait for CI and squash-merge it.
status: active
inputs:
  - name: branch
    type: text
    description: Branch that holds the change.
    required: true
    example: feat/runbooks
  - name: title
    type: text
    description: Pull request title, written as the change it makes.
    required: true
    example: Make runbooks actionable
---

# Ship a pull request

Wolfpack is main-only. Every change reaches `main` through a pull request with green CI.

1. Check `git status --short --branch` on `<branch>` and keep unrelated work out of the patch.
2. Run `npm run check` and `npm test`. Fix failures caused by the change. Rerun a failure that looks unrelated on its own before you report it.
3. Run the desktop proof for any change the owner sees. Follow [Prove a desktop change](prove-a-desktop-change.md).
4. Push `<branch>` and open the pull request with `gh pr create --base main --title "<title>"`. Describe what the owner sees, how it works and the checks you ran.
5. Wait for CI with `gh pr checks <number> --watch`.
6. Squash-merge with `gh pr merge <number> --squash` once every check passes. If a check fails, fix it, push and wait again.
7. Report the pull request URL and the merge commit.
