# Working on Wolfpack

Wolfpack is a server (wolfpackd) for persistent agent teams, with desktop, iPhone, console, Slack and API clients. A **Pack** owns its members, conversations, work and SQLite database. Its **homebase** is the checkout the team works on. When building Wolfpack itself, reproduce the owner's workflow in a disposable Pack so you can restart it, retry the same action and inspect the result.

## Start a change

- Check `git status --short --branch` and the diff for the files you plan to touch. Agents and the owner can share a checkout. Build on their edits and keep unrelated work out of your patch.
- Keep the checkout root clean. Put disposable checkouts, snapshots, patches, bundles, logs and proof output under `.build/scratch/` or outside the checkout. `.gitignore` ignores every root entry it does not list, so scratch left at the root is never committed; add a `!/name` line there when you add a real top-level file or folder.
- Start with the visible symptom and an observable result. For “the watcher is stuck,” capture the PR head, last successful poll, active repair and outstanding merge condition. A fresh “checked” timestamp only establishes that polling ran.
- If `private/AGENTS.md` exists, it holds this installation's own rules: read it too.
- When the same kind of bug turns up a second time, stop patching single cases. List every path that can cause it, fix them together and test each one.
- Use the [contributor guide](CONTRIBUTING.md) to pick the source, regression test and desktop proof for your task. In a Pack, use `knowledge.guide` for the reading list, `knowledge.search` to find code and `source.read` for the cited lines. If a local Graphify graph exists, start a codebase question with `graphify query "<question>"` and verify the result against the working tree.

## Follow the action

| If you are changing | Start here |
| --- | --- |
| What the owner sees or clicks | `ui/` for React, `desktop/preload.cjs` for the renderer bridge, `runtime/command-surface.ts` to register the command and `runtime/commands/` for its handler |
| How clients reach the runtime | `server/` (wolfpackd) for the API and process, `desktop/wolfpackd.cjs` for the desktop connection, [docs/Server.md](docs/Server.md) |
| The Chrome extension | `chrome/`, then `node scripts/chrome-extension-proof.ts`. [docs/Chrome.md](docs/Chrome.md) |
| Who runs a task and what survives restart | `runtime/engine.ts` for scheduling, `runtime/turn/` for the stages of one turn (provider selection, context, execution, settling), `runtime/store.ts` for durable state, `runtime/migrations.ts` for a schema change |
| What a tool can do | `runtime/toolkit/tools/` for the agent-facing interface, `runtime/toolkit/handlers/` for behaviour, `runtime/toolkit/session-policy.ts` for who may use it, `runtime/toolkit/adapters.ts` for provider exposure |
| What a teammate receives | `runtime/goal-consultation.ts`, `runtime/work-handoffs.ts` and `tests/toolkit.test.ts` |
| Agent Apps | `runtime/apps/runtime.ts` for app behavior, `ui/agent-apps/` for the drawer |
| Pull request watches | `runtime/github-watches.ts` for polling, `runtime/apps/watch-*.ts` for care and merging, `ui/Routines.tsx` and `ui/WatchDetails.tsx` for the controls |
| What a pull request repair can merge, edit or test | `runtime/toolkit/pull-request.ts`, `runtime/toolkit/pr-*.ts` and `editablePath` in `runtime/toolkit/github-repository.ts`. When repairs can now do something they couldn't, raise that ability's number in `runtime/apps/repair-restarts.ts`, or the ones already held won't try again |
| The public docs at docs.wolfpck.app and docs.wolfpck.dev | `site/docs/content/` for the pages, and [site/docs/README.md](site/docs/README.md) for the build, checks and deploys |
| The public landing page at wolfpck.app and wolfpck.dev | `site/`, and [site/README.md](site/README.md) for routes, the `wolfpck.dev` tunnel pass-through and deploys |

## Finish the work

- Prove behaviour, not spelling. Do not add a test that reads a source file and matches text in it; `tests/source-guards.test.ts` rejects new ones. Call the code or drive the control instead.
- See a new regression test fail without the fix before you trust it.
- When a test measures how an agent behaves, write the cases and what counts as a pass before the first run. Keep the original result if you change either later, and count a missing answer as missing, not as a pass.
- Run `npm run check` and `npm run format:check:changed` before you push. CI runs both first and stops there if either fails.
- Exercise the original entry point. Use `node --test tests/homebase.test.ts` for a workspace change, for example. For a desktop change, build current sources and drive the affected control in an isolated profile. The contributor guide lists the corresponding commands.
- When work crosses a process or service, check the receiving side. A delivered teammate message, a completed task and a published GitHub review each have different evidence. After an interruption, check the receipt and the destination before repeating a write.
- A teammate's report is a claim. Before you pass it on, check the result of anything that deleted, sent, merged or changed something outside the task.
- Hand a teammate the actual artifact, the owner's criteria, the revision and what you already verified. For “review these,” select the earlier reply containing the list and its links. For a published PR review, include the PR URL and commit and return the review permalink.
- When the owner asked for the change, turn on auto-merge as you open its pull request: `gh pr merge --auto --squash <number>`. It lands once the required `test` check passes. Leave it off for sign-in, permissions, the command sandbox, merge approvals, database changes and CI workflows until someone who didn't build the change has reviewed the commit, and whenever the owner wants to look first. Test those changes with made-up accounts, and only on processes the test starts. Before opening one, look for an open pull request on the same problem and add to it.
- When pull requests stack up, combine them on one branch with one pull request into `main`. Land that one with a merge commit, because a squash makes every branch built on it conflict. Before you push it, run `npm run check` and the shared limit tests on the combined code: `node --test tests/model-context.test.ts tests/hub-budget.test.ts tests/source-guards.test.ts`. Name the branch `train/<month>-<day>-<letter>`. It takes new branches until its pull request opens. That is its cutoff, and its description says so. Later work goes on the next letter, built on the open one. Open it into `main` too: a pull request based on another combined update can be merged into that branch after it has landed, which leaves the work off `main`. Leave auto-merge off on the pull requests it carries, so they don't each take a CI run as well.
- If you run Wolfpack from a checkout as a live server for others, deploy with `wolfpackctl deploy`: it gives running work two minutes, pauses the rest between steps, builds the latest `main` and restarts. Never replace a live checkout with a commit that doesn't contain its current HEAD.
- If the change alters what people get in Wolfpack, add a changeset with `npx changeset` (see `.changeset/README.md`). Docs-only and test-only changes don't need one.
- Report the owner-visible result, the checks you ran and anything still waiting on a provider, approval or live verification. Say whether the change is built, merged or live. Do what you would recommend unless it is risky or can't be undone, and keep the questions only the owner can answer in one short list, most urgent first. Keep the workspace setup, commands and source map current when a change moves an entry point.
