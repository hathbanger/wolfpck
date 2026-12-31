---
'wolfpack-desktop': patch
---

When a check's log can't be read, agents now learn the real reason: GitHub's request limit and when it resets, a skipped check, or a log that is gone. They no longer retry logs that will never come.
