---
'wolfpack-desktop': patch
---

When an agent reads a check, job or log in any chat and the pull request has a newer commit, the result now says so and names both commits. Before, only an agent assigned to that pull request was told, so another could report an old failure as the current one.
