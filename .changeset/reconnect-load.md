---
"wolfpack-desktop": patch
---

Stop the task activity panel from re-reading the Pack snapshot in a loop, share identical in-flight snapshot reads, and back off with jitter when reconnecting to wolfpackd or polling during a deployment drain.
