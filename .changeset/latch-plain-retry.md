---
'wolfpack-desktop': patch
---

When Latch clears a block, the agent now tries the job again by itself. If Workshop engineering has to fix it, the agent tries once more after Wolfpack updates. Latch also says plainly what is wrong, who has it and whether the agent will retry. An agent that stopped its own PR watch can turn an approved merge back on.
