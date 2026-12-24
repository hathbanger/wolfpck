# Verify Desktop first run without touching your normal profile

A fresh local Desktop has no menus. It shows the Wolfpack connect screen until Codex is signed in, then opens straight into a chat with Mason, the Workshop's Alpha. Mason drafts the PRD, proposes a crew, and builds the first Pack in front of the owner. The Pack and chat lists stay hidden until that first Pack exists, then Desktop opens it. The server decides the stage (`firstRun`: `connect`, `alpha` or `done`). An install that already has a Pack other than the Workshop is `done` and never sees onboarding. After that, every **New Pack** button opens a full-window screen with two choices: **Build it with an agent** or **Set it up manually**. The manual choice opens the form.

For an existing project, **Attach → Project folder…** in Mason's chat opens the folder picker and puts the chosen path into the message. Mason reads the folder with `workshop.onboard existing` without changing it, gets an approved brief, and builds the Pack on that folder.

**Build it with an agent** opens a setup room that fills the window (`packSetup`, `packSetupView`). The owner can plan the Pack with Mason there, copy an invitation for their own agent, or both. An invited agent knocks, the owner admits it by its TAP key, and it works the plan out with Mason. It can name the project's folder, which the server doesn't read until the owner approves the plan that shows it. Every request to `POST /setup/<room>` must carry a TAP signature that the TAP extension accepts as a registered production agent; there is no other sign-in, including for agents on the same computer, and sandbox keys are refused. Invitations need a public HTTPS address and the TAP extension; planning with Mason needs neither. Mason has no tools there, so nothing said in the room can create anything: the server builds only the exact plan and folder the owner approved. `node scripts/pack-setup-desktop-proof.ts [folder]` walks through it in a disposable profile.

While a Build chat runs, the line under its composer shows the step (`Planning`, `Cycle 2 of 3 · Rowan is building`, `Checkpoint 2 of 3`, `Build complete`); the server computes it (`groupSettings[].progress`).

On an Apple Silicon Mac with Node 24 and this checkout's dependencies installed, build with `npm run build`. Quit any other development instance if it would block a second Electron instance. Do not copy any account files into the new root.

- `node scripts/first-run-desktop-proof.ts` checks the signed-out connect screen: the **Wolfpack** heading, **Sign in to Codex**, **Not signed in**, and no Packs navigation.
- `WOLFPACK_CODEX_ACCOUNT_HOME=<signed-in Codex home> node scripts/first-run-desktop-proof.ts --signed-in` reads an existing sign-in in place, without copying it. It uses a disposable `HOME`, so the Workshop and product folders land in the test root. It checks that Mason's greeting opens with the Packs navigation hidden, then sends a first message and waits for Mason to answer. Add `--build` to approve Mason's cards until the first Pack's Build chat opens, and `--new-pack` to then select **New Pack** and build a second Pack the same way. Use `--folder` instead to stop before sending: it stubs the native folder dialog, chooses **Attach → Project folder…** in Mason's chat and checks that the folder path lands in the message.

Set `PROOF_OUT=<folder>` to keep the screenshots. The script removes the test root on exit.

For a manual run:

```sh
proof_root=$(mktemp -d "${TMPDIR:-/tmp}/wolfpack-first-run.XXXXXX")
mkdir "$proof_root/profile"
WOLFPACK_PROFILE="$proof_root/profile" \
  CODEX_HOME="$proof_root/profile/server/codex-account" \
  WOLFPACK_NODE="$(command -v node)" \
  ./node_modules/.bin/electron .
```

1. Confirm the connect screen shows **Not signed in** and no menus.
2. Select **Sign in to Codex**. Confirm that Terminal (not the Pack or renderer) displays the provider's instructions, and complete the device login. If the provider requires device-code authorization, enable it in the test ChatGPT account's security settings. Do not screenshot or copy the device code, account details, or credential files.
3. Return to Wolfpack. Within a few seconds it should open Mason's chat full-window. Answer Mason's questions and approve the PRD and the crew.
4. When Mason reports the Pack is ready, Desktop shows the Pack and chat lists and opens the new Pack. Its Build group chat shows the crew working.
5. Quit the test instance. Keep only sanitized screenshots and build/revision details. Remove the disposable root when finished; it contains the test account's native Codex credentials.

For an existing local Pack, use **Settings → First-run checklist** to check host setup again. Device login is run locally; a paired client cannot enroll the host account.

For a LaunchAgent with an explicitly configured account directory, the owner can run `node server/codex-device-login.ts <server-root> <configured-account-home>` in Terminal on that Mac. Both arguments are absolute paths. The login must target the same account directory as the running server.
