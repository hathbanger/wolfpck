---
runbook: true
title: Run a development copy
summary: Start a watched development instance of Wolfpack in its own profile.
status: active
inputs:
  - name: profile
    type: text
    description: Profile folder to reuse. Leave it empty for a fresh temporary profile.
    required: false
---

# Run a development copy

Use Node 24.15 or later. The build needs Apple's C compiler.

1. Run `npm ci`.
2. Choose the profile: use `<profile>` if given, otherwise create one with `mktemp -d`.
3. Start the instance with `WOLFPACK_PROFILE=<profile> npm run dev:watch`. It reloads the window when a UI file changes and restarts for runtime and desktop changes.
4. Keep the profile path to reopen the same test Pack later.
