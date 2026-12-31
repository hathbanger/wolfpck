---
'wolfpack-desktop': patch
---

When an agent runs out of time while settling a pull request's merge conflicts, its next job now picks that work up even if the target branch has moved. Files neither branch changed since are kept and tested again. The others come back as conflicts, and the agent is told which is which.
