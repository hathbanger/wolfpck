---
'wolfpack-desktop': patch
---

Agents can run a pull request's formatter on files that mention an API key or password. Formatting is refused only when it would reveal hidden text, and the refusal says to make the edit directly instead of asking for a maintainer.
