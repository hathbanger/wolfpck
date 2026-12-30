---
'wolfpack-desktop': patch
---

A pull request repair that stopped because it cannot run the tests, do the merge or edit a file no longer starts again each time an unrelated check runs. It starts again on a new commit, new feedback, a check that fails for the first time, a new conflict, when Wolfpack can do more, when you ask, or, for a merge or an edit, when the target branch moves.
