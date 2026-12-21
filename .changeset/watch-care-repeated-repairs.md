---
"wolfpack-desktop": patch
---

Babysitting stops repeating repairs on unchanged PR evidence. Two completed CI repairs with no recorded dependency switch to a comparison, and a blocked comparison waits for new evidence instead of rerunning when its timer expires.
