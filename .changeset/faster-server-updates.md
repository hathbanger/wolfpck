---
"wolfpack-desktop": minor
---

Server updates no longer wait for every running task to finish. After two minutes Wolfpack pauses work between steps, updates, and continues that work by itself. It never cuts off a push, a message or a file change that is in progress.
