# Runbooks

Each file here is a procedure a Pack can run from **Runbooks**. A runbook is Markdown with YAML front matter:

```yaml
---
runbook: true
title: Ship a pull request
summary: One sentence on what running it achieves.
status: active        # or retired
owner: Dibs           # optional
verified: 2026-12-13  # set when the schema is saved from Runbooks
inputs:
  - name: branch      # lowercase, letters, digits and underscores
    type: text        # text, number, boolean, choice, url, path or version
    description: Branch to ship.
    required: true
    default: main     # optional
    options: [a, b]   # choice only
    example: feat/runbooks
---
```

The body is the procedure. Write the steps as a numbered list that starts with verbs. Refer to inputs by name, for example `<branch>`. Wolfpack checks each input before a run starts and passes the values to the agent with the steps.

Mark a runbook `status: retired` when nobody should run it any more. Runbooks lists retired and broken runbooks separately, and **Clean up the shelf** sends them to the Library garden with proof.
