---
runbook: true
title: Code garden round
summary: Find one proven weed, tilling fix or seed and land it as a pull request.
status: active
inputs:
  - name: focus
    type: choice
    description: Which bed to work this round.
    required: true
    default: any
    options: [any, weeds, tilling, seeds, prunings]
---

# Code garden round

The Librarian's garden report proves each finding. This round turns one finding into a merged change.

1. Run `npm run garden` in the homebase and read the `<focus>` section.
2. Choose the strongest proven finding. Prefer a weed with the oldest last commit, then a tilling fix, then the top seed.
3. Make the change on a new branch. For a weed, delete the file. For tilling, fix the words or restore what they name. For a seed, write one helper, rewrite both callers and add a test that covers both.
4. Run `npm run check` and `npm test`, then run `npm run garden` again and confirm the finding is gone.
5. Open a pull request with the proof line, the check output, the net line count and, for a removal, the revert command. Follow [Ship a pull request](ship-a-pull-request.md).
6. Reply with the pull request link and a short herbarium note: what you pulled, planted or composted, and why.
