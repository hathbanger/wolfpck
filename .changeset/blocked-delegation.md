---
'wolfpack-desktop': patch
---

When an agent is refused permission to assign work and assigns nothing, the request now ends blocked, not completed, and says which action was refused. `wolfpackctl chat --wait` exits with an error for blocked requests.
