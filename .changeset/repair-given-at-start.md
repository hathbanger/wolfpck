---
'wolfpack-desktop': patch
---

A pull request repair that waited in the queue now remembers what it really worked with: the target commit it merged and the failed checks it was shown. A held repair no longer starts again over news it had already seen.
