---
"wolfpack-desktop": patch
---

Speed up the server's slowest SQL. Cost and spend reports build their price lists once per query and are reused until a model call is recorded, pricing changes or a window edge reaches the next minute. Conversation work reads each delivery status and latest update once per query. Dexter's canary dispatch now looks only at pending proposals, and the skill activity baseline uses an index instead of parsing every review snapshot.
