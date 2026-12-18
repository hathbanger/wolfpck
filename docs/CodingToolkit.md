# Coding tools for Packs

Open **Pack menu → Edit Pack → Coding tools**. Enable the tools you want, save, and choose **Check connection**. Eligible members inherit the setting. Per-member restrictions are available in **Workspace tools → Toolkit → Settings**. Expand a tool event in chat to read the actual result. Use **Toolkit → Activity** for host tests, timing, evidence and past calls.

## One-time setup on macOS

Choose a homebase and let **Toolkit → Sources** index it. Serena, ast-grep, Semgrep and Context7 use that mounted source. For Playwright, start your local preview and set its exact `http://127.0.0.1:PORT` in Toolkit settings. Enable preview interaction if the task requires clicks or text entry. Install the following once in a user-owned tools directory outside the repository.

```sh
uv tool install --python 3.12 serena-agent==2.1.0
uv tool install --python 3.12 semgrep==1.187.0
npm install --prefix "$HOME/.local/share/wolfpack/coding-tools" --save-exact \
  @ast-grep/cli@0.51.3 typescript@5.9.3 typescript-language-server@5.1.3
```

The desktop app includes Playwright Test and the host MCP client. Install Chromium with the checked-out application's `npx --no-install playwright install chromium` command or select a compatible Chrome executable. No external executable is needed for Context7. Anonymous requests work with network access. For an authenticated connection, request a `toolkit.context7` credential from an agent's Secrets menu, save it securely, approve its use, and select its reference in Edit Pack. Revoking the grant disconnects authenticated requests, including cache hits.

### Tested inventory

| Tool | Version and discovery on the development Mac | Host interface and upstream license |
| --- | --- | --- |
| Serena | 2.1.0, `~/.local/share/uv/tools/serena-agent/bin/serena`. TypeScript 5.9.3 and typescript-language-server 5.1.3 under the managed npm prefix. | Structured stdio MCP. Serena GPL-3.0-or-later, SolidLSP MIT. [Serena](https://github.com/oraios/serena) |
| Context7 | MCP server reported 4.9.2 at `https://mcp.context7.com/mcp`. Local MCP SDK 1.32.2. The provider controls its server version. | Streamable HTTP. Context7's open-source MCP connector is MIT. Remote service terms apply to the hosted endpoint. [Context7](https://github.com/upstash/context7) |
| Playwright | 1.65.1. Found Google Chrome 158.0.8127.37 at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. A matching Playwright Chromium install is also discovered. | Playwright Core and Playwright Test, Apache-2.0. [Playwright](https://github.com/microsoft/playwright) |
| ast-grep | 0.51.3, `~/.local/share/wolfpack/coding-tools/node_modules/@ast-grep/cli/ast-grep` | Local structured JSON CLI, MIT. [ast-grep](https://github.com/ast-grep/ast-grep) |
| Semgrep | OSS 1.187.0, `~/.local/share/uv/tools/semgrep/bin/semgrep` | Local structured JSON CLI, LGPL-2.1-or-later. Wolfpack supplies its own reviewed rule. [Semgrep](https://github.com/semgrep/semgrep) |

Each local tool accepts an absolute executable path in Edit Pack. Discovery checks the real executable, pinned version and relevant help flags. Health checks perform a synthetic symbol lookup, structural search, local scan, isolated Chromium page check, or remote MCP handshake. Repair instructions appear in the same panel. Set a timeout of 3–120 seconds, a per-tool concurrency limit of 1–4, and optional relative path exclusions. Up to 16 coding calls can wait for capacity in a Pack. Cancelling a queued call prevents it from starting. The existing global Pack concurrency and job budgets still apply.

## Choose the operation

| Operation | Example and evidence |
| --- | --- |
| `coding.serena` | Find a TypeScript symbol by name and file, list its references, or preview a replacement body. The adapter launches `serena start-mcp-server --transport stdio --project <mirror> --agent-interface tools` with its dashboard and GUI disabled. It discovers `get_symbols_overview`, `find_symbol`, `find_referencing_symbols`, and `replace_symbol_body`. Results refer to paths in the scoped snapshot. |
| `coding.ast_grep` | Search TSX for `greeting($NAME)`. Results include capture text, byte/line ranges, and pattern/config hashes. Without `path`, files containing the pattern's literal identifiers (metavariables and keywords removed) are staged first, so an unscoped search reaches `server/` or `runtime/` before alphabetically earlier files. Add a replacement and one indexed file to preview a rewrite. Uses `ast-grep run --custom-languages ignore --config sgconfig.yml --lang … --pattern … --json=compact [--rewrite …] -- src`. No-match exit 1 is normal. Syntax matches convey no type information. |
| `coding.context7` | Ask “How do I parse a string with Zod?” The host selects the installed version or a resolution from package-lock.json, the root pnpm importer or the matching Yarn selector, resolves a public library ID, then queries docs and returns excerpts, source URLs, version evidence and cache status. MCP tools are `resolve-library-id(libraryName, query)` and `query-docs(libraryId, query, version?)`. Verified means an explicit returned version or matching source tags. Fallback and unknown remain visible. |
| `browser.verify` | Visit a path, inspect the accessibility outline, interact with a named button or text field, or capture a masked screenshot. An existing task's context can span multiple calls. Set `close: true` to retire it after inspection. A maintained spec uses `{ "spec": "tests/preview.spec.ts" }` and returns assertions, test/config hashes, indexed worktree revision and the runner result. The indexed revision describes the checkout. The server serving the configured preview determines what the browser actually sees. |
| `coding.semgrep` | Scan an indexed JS/JSX/TS/TSX file or directory. The bundled `wolfpack-debugger` rule reports leftover debugger statements. Each finding carries its rule, severity, range and snippet. Results include missed files, parse errors, rule hash, scanner version and coverage. Zero findings applies only to successfully scanned scope. The CLI uses `scan --oss-only --json --metrics=off --disable-version-check --jobs=1` with the pinned local rules and network denied. |

Select the tool that answers the engineering question. Check current source before using documentation examples and run the project typechecker and relevant tests after a change. Tool output is evidence and cannot change a Pack grant.

### Scope, edits and recovery

- The host binds operations to the current membership, audience, task/run, homebase and allowed source mounts. Local tools stage indexed paths from current disk contents, up to 300 files and approximately 8 MiB per call, with a 256 KiB file limit. `coverage` reports `eligible`, `inspected` and `skipped`. When files were skipped it lists the top `unsearched` directories, and an ast-grep result adds `terms`, `candidates` (indexed files containing every term) and `candidatesSkipped`. The summary states the gap, for example “searched 300 of 567 files; 267 not searched (ui/, server/). Pass path…”, or that every candidate file was searched. Treat zero matches with skipped candidates as inconclusive. Denied nested mounts, symlinks, hard links, vendor directories, ignored files and configured exclusions cannot enter an authorized snapshot. The default tool exclusions skip generated and __generated__ folders. To include one indexed file inside an excluded directory, add a later rule such as `!generated/schema.ts`. Source permissions still apply. Narrow a path or refresh the source when coverage is incomplete. Newly created files become eligible after indexing. The index follows the homebase checkout, not its remote. When the indexed branch has an upstream, `coverage.freshness` and the summary report how many commits the indexed commit is behind it, as of the last fetch. Wolfpack never fetches, pulls or changes the checkout. Update it yourself, then let the source reindex.
- Serena supports TS and TSX in an isolated macOS language-service workspace. A fresh snapshot invalidates its warm process. Managed TypeScript dependencies and configuration give predictable local symbol resolution. Project-specific plugins, third-party dependency types, shell/REPL access and Rust semantic operations are outside this profile. The development Mac's Rust toolchain lacked a working rust-analyzer. ast-grep separately supports Rust **syntax** searches.
- Both edit tools propose a single existing file. Review the actual diff in chat and choose **Apply this patch**. The host rechecks the grant, the mounted directory's identity and the original file hash, then applies the exact approved replacement using the macOS file helper. Changing an unrelated tool preserves the preview. Revoking its tool or source grant invalidates the preview even if access is later restored. A stale preview needs a fresh diff. After an interrupted exchange, inspect the file and any sibling `.wolfpack-recovery-<id>`, then select **Check applied file**. The stored receipt prevents automatic reapplication. Successful edits enqueue the existing source indexer.
- The browser uses fresh task-owned Chromium contexts and a dedicated loopback origin. Read-only inspection allows GET and HEAD. An approved interaction can issue writes during the action. The profile blocks cross-origin requests, redirects, sockets, file transfer and personal browser profiles. Use a synthetic local preview that you control. This profile provides neither a hostile-browser sandbox nor proof that a remote deployment matches an indexed tree.
- The maintained-test route supports one literal TypeScript/JavaScript test using navigation, reload, role-based clicks/fills and text assertions. It reads the project's matching Playwright dependency and static config, then runs the supported journey under the real Playwright Test CLI with one worker and zero retries. Projects requiring hooks, arbitrary fixtures, executable configs, additional browsers or different Playwright versions use their existing project test runner. Exploratory results and maintained-test results are identified separately.
- Context7 sends public package/version identifiers and a short public question. The trusted desktop broker opens the optional Vault credential only for the approved destination. Keep private identifiers out of the question. Responses are scoped to the Pack, source, member/audience, grant and version, and cache for one hour. Check the connection after an authentication, quota or network error. A live provider key is optional.
- Semgrep reports the current scoped scan. Change-baseline comparison, autofix and hosted Semgrep services are outside this implementation. Broader rules need their own review and positive/negative tests.

## Runtime and storage inventory

| Runtime | Actual access |
| --- | --- |
| Pi | Typed SDK tools bound to the running Wolfpack segment. |
| Codex with ChatGPT sign-in | Existing structured action bridge resumes the authenticated native thread with the host result. |
| Codex with local Ollama | Existing native app-server dynamic functions dispatch in the active native turn. |
| Claude Code, Gemini CLI, custom terminal executables | Discovery only. Choose a managed Pi or Codex binding for Pack toolkit execution. |

Registry and agent-facing operation descriptions live in `runtime/toolkit/contracts.ts`. Runtime bridges are in `runtime/toolkit/adapters.ts`; the shared dispatcher, evidence and policy checks are in `runtime/toolkit/host.ts`. Tool clients and preview/edit handling are in `runtime/toolkit/coding/`, `runtime/toolkit/browser.ts` and `native/coding-edit.c`. The trusted credential boundary is in `desktop/main.cjs`. Pack settings and chat evidence are rendered by `ui/CodingTools.tsx`.

The coding tools were added in schema 44 of the Pack's existing SQLite database. The four new grants start disabled. An existing browser grant keeps its setting. Pack identity, provider bindings, assistant configurations, repository metadata and prior history retain their established locations. Evidence follows Pack retention and revocation. The operation ledger records approvals and uncertain outcomes independently of model turns. The broker's scope governs these toolkit calls. A separately authorized general-purpose computer/shell tool has its own authority.

## Reproduce the checks

From the Wolfpack checkout, using Node 24.15 or later and the pinned tools above:

```sh
npm ci
npm run check
npm test
node --test tests/index-coverage.test.ts
npm run test:coding-browser
npm run proof:coding
node scripts/toolkit-proof.ts pi --coding
node scripts/toolkit-proof.ts codex --coding
node scripts/toolkit-proof.ts codex-local --coding
npm run package:mac
WOLFPACK_APP="/absolute/path/to/Wolfpack.app" node scripts/coding-toolkit-proof.ts --desktop
```

The three model proofs need the existing signed-in Codex account or a local tool-capable Ollama model (`qwen2.5:14b` in the fixture). Each asks for a randomized value available only through real tool use. The desktop proof creates disposable Packs and a synthetic loopback app. It does not use an owner's Pack.

Run the standalone structural rule example and offline Semgrep rule test:

```sh
"$HOME/.local/share/wolfpack/coding-tools/node_modules/.bin/ast-grep" scan \
  --custom-languages ignore --rule tests/fixtures/coding/boolean-comparison.yml \
  --json=compact tests/fixtures/coding/boolean-comparison.ts

/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  "$HOME/.local/bin/semgrep" --test --metrics=off --disable-version-check \
  --config runtime/toolkit/coding/typescript.yml tests/fixtures/coding/typescript.ts
```

### Acceptance coverage

| Checks | Evidence |
| --- | --- |
| T01–T03 | Five real connections, explicit executable path and wrong-binary checks, database reopen and desktop settings readback. Separate end-to-end Pi, Codex account and local Codex model runs. |
| T04–T07 | Disposable Packs, forged arguments, traversal/symlink and cross-Pack evidence checks, concurrent symbol queries, imported references, semantic patch, source refresh and stale-file rejection. |
| T08–T09 | Live anonymous Zod docs with source/version attribution. Deterministic transport tests for version fallback/unknown, auth failures, quota, unavailable docs, offline/timeout and outgoing credential-shaped input. |
| T10–T12 | Real Chromium contexts, scoped screenshots, held control lease, cancelled actions, independent cookies, denied file upload and off-origin access, plus a real Playwright Test persistence assertion after reload. |
| T13–T16 | Real structural captures, identifier-ranked unscoped coverage and upstream lag (`tests/index-coverage.test.ts`), single-file preview/application, invalid/stale input and wrong executable. Live Semgrep positive, safe negative, partial syntax coverage, and offline local rule tests. A failing executable checks the missing-report path. |
| T17–T20 | Durable edit and browser receipts, replay rejection, generation fencing and evidence access. Disposable Electron Pack exercises setup instructions, a structural search from Toolkit, findings, screenshot, reviewed patch and Vault reference. A newer generation takes over a task while an earlier browser call is in flight. A simulated interruption exercises database recovery and refuses to repeat an uncertain edit. Authentication failure/redaction uses a controlled transport. Live Context7 retrieval uses anonymous access. |
