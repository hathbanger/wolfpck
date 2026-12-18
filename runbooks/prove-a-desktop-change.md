---
runbook: true
title: Prove a desktop change
summary: Build the current sources and drive the changed control in a disposable desktop profile.
status: active
inputs:
  - name: proof
    type: text
    description: The npm proof script that drives the changed control.
    required: true
    example: proof:garden
  - name: screenshots
    type: path
    description: Folder for the screenshots the proof writes, when it takes one.
    required: false
    example: .proof
---

# Prove a desktop change

Desktop proofs launch Electron with Playwright against a throwaway profile, so they never touch a running Pack.

1. Read the launch block of the script behind `npm run <proof>` in `package.json` and check its fixtures and provider.
2. Run `npm run <proof>`. It builds the current sources first.
3. Open each screenshot the proof writes to `<screenshots>` and check what the owner would see.
4. Record the command, the result line and the screenshot paths in the pull request.
