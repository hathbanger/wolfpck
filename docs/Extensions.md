# Extensions

An extension adds tools and behavior to Wolfpack without changing core. It is a folder with a manifest (`wolfpack-extension.json`) and an ES module. An owner installs it into a server, enables it for the Packs that should use it, and can update, share or remove it without rebuilding Wolfpack.

This guide covers both sides: [using extensions](#for-owners) and [writing them](#for-authors).

## Trust model

Extensions run inside wolfpackd with the same authority as Wolfpack itself. Wolfpack does not sandbox them. An extension can read files, start processes and reach the network like core can.

What Wolfpack does guarantee:

- **Nothing installs silently.** Install and update show the id, version, source, SHA-256 and declared permissions, and wait for confirmation (`--yes` confirms in scripts).
- **Pinned contents.** The SHA-256 of the extension's file tree is recorded at install. Reinstalling the same version with different contents, or updating from a source that changed without a new version, is refused.
- **Declared permissions.** `permissions` lists the hosts, secrets, commands and files the extension says it uses. Wolfpack shows them and highlights new ones on update. They are a statement by the author, not a sandbox.
- **Scoped tools.** An extension's tools are visible only to agents in Packs where it is enabled, go through the same permission rules and host dispatch as core tools, and get the same receipts in `kit_activity`.
- **Namespaced IDs.** Tool IDs must start with `<id>.`. An extension cannot use a core tool namespace or a tool ID another extension already provides.

Install only code you trust, the same way you would treat an editor plugin.

## For owners

### CLI

`node server/ctl.ts ext …` (or `wolfpack ext …` where the CLI is installed). It works on the server root directly, so the daemon does not need to be running; a running daemon picks up changes within a couple of seconds.

| Command | Does |
| --- | --- |
| `ext catalog [--json]` | Plugins in your catalogs, with installed and update-available state. See [Catalogs](#catalogs). |
| `ext registry [list \| add <url\|file> \| remove <url\|file>]` | Manage the catalogs `ext catalog` and `ext install <id>` read. |
| `ext install <id\|source> [--yes] [--sha256 <hex>] [--force]` | An id installs from your catalogs with its hash pinned. Otherwise install from a folder, a `.tgz`, an `https://` tarball or `git+https://…#ref`. Installing the same version and contents again does nothing. `--sha256` pins the expected tree hash. `--force` replaces the same version with different contents. |
| `ext list [--json]` | Installed extensions, versions, hashes, enabled state and the Packs using them. |
| `ext enable <id> [--pack <uuid> \| --all]` | No flag: enable server-wide. `--pack`: enable for one Pack; an extension that is off server-wide stays off until you enable it there. `--all`: enable for every Pack that has not turned it off. |
| `ext disable <id> [--pack <uuid> \| --all]` | The reverse. Disabling server-wide unloads it everywhere. |
| `ext settings <id> key=value …` | Save settings. Settings are server-wide. |
| `ext update <id> [--yes]` | Fetch from the recorded source. Shows permission changes and asks again. |
| `ext remove <id> [--purge]` | Remove the files. Pack tables stay unless `--purge` runs the extension's `down` migrations. |
| `ext pack <folder> [--out <dir>]` | Validate and write `<id>-<version>.tgz` with a `.sha256` file next to it. |
| `ext new <id> [--dir <parent>]` | Scaffold a working extension with one tool and a test. |
| `ext test <folder>` | Run the extension's tests with `wolfpack/extension` resolvable. |

### Desktop

**Settings → Extensions** lists installed extensions with a server-wide switch and a switch per Pack, the settings form, update and remove. **Install** takes a folder, file or URL, shows the inspection (id, version, source, SHA-256, permissions and the trust statement) and installs on confirmation.

### Where things live

| Path | Holds |
| --- | --- |
| `<root>/extensions/installed.json` | One record per extension: source, version, SHA-256, accepted permissions, enabled, all-Packs flag, settings (mode 0600). |
| `<root>/extensions/<id>/<version>/` | The installed copy. Wolfpack imports from here, never from the source. |
| `pack_extensions` (per Pack) | Explicit per-Pack enablement. Without a row, the all-Packs flag decides. |
| `ext_migrations` (per Pack) | Which extension migrations ran in that Pack. |

### Catalogs

`wolfpack ext catalog` lists the plugins in your catalogs with their install and update state, and `wolfpack ext install <id>` installs one by id with the catalog's tree SHA-256 pinned. A tampered or swapped archive fails the hash check and nothing changes.

| Catalog | Where |
| --- | --- |
| Public | `https://wolfpck.app/plugins/index.json`, shown as a grid at [wolfpck.app/plugins](https://wolfpck.app/plugins/). Built from `plugins/*` in this repository by `npm run plugins:catalog`. `WOLFPACK_PLUGIN_REGISTRY` overrides it (empty turns it off). |
| Added | `wolfpack ext registry add <https url or file>` saves more catalogs in `<root>/extensions/registries.json`. Earlier catalogs win when two list the same id. A file catalog can list folder sources, which suits plugins you keep private. |

Build a private catalog of your own folders with `node scripts/plugins-catalog.ts --private --from <folder> --out <file>` and add it with `ext registry add <file>`.

A catalog entry carries the manifest's `name`, `version`, `description`, optional `tagline` and `tags`, `permissions`, setting labels, the README, the archive `source` (relative to the catalog) and its tree `sha256`.

### Sharing

Share an extension as the `.tgz` from `ext pack` together with its `.sha256`, as a git repository, or as an `https://` URL. Whoever installs it sees the same hash you published and can pin it with `--sha256`.

## For authors

### Start

```sh
node server/ctl.ts ext new hello --dir ~/src
node server/ctl.ts ext test ~/src/hello
node server/ctl.ts ext install ~/src/hello --yes
node server/ctl.ts ext enable hello --pack <pack uuid>
```

### Manifest

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "0.1.0",
  "description": "Greets people.",
  "wolfpack": ">=0.1.0",
  "main": "index.ts",
  "permissions": { "network": ["api.example.com"], "secrets": ["HELLO_TOKEN"], "commands": ["hello-cli"], "files": [] },
  "settings": {
    "greeting": { "type": "string", "label": "Greeting", "default": "Hello" },
    "apiKey": { "type": "string", "label": "API key", "secret": true }
  },
  "links": ["^https://example\\.com/approve\\?id=[0-9a-f-]{36}$"]
}
```

| Field | Rule |
| --- | --- |
| `id` | 2 to 32 lowercase letters, digits or hyphens, starting with a letter. It may not be a core tool namespace (`github`, `team`, `computer`, …). |
| `version` | Semantic version. A changed tree needs a new version to update. |
| `tagline`, `tags` | Optional. A one-line pitch (120 characters) and up to 8 lowercase tags for catalogs and the plugin grid. For a plugin others will install, put them in a `catalog.json` beside the manifest instead: Wolfpack 0.1.0 rejects manifests with unknown fields, and the catalog build reads `catalog.json` first. |
| `main` | A relative `.ts`, `.mjs` or `.js` file inside the folder. TypeScript runs through Node's type stripping, so use erasable syntax only. |
| `permissions` | `network` hosts (`*.domain` or `*` allowed), `secrets` (environment variable names, upper case), `commands`, `files`. Declarative. |
| `settings` | `string`, `number` or `boolean`, with `label`, optional `description`, `default` and `secret`. Values reach the module as `ctx.settings`. Put owner-specific values here, not in code. |
| `links` | Anchored `^https://…$` patterns for approval pages that chat replies may open as evidence links. |

A `package-lock.json` makes install run `npm ci --omit=dev --ignore-scripts`. `node_modules`, `.git`, `target` and built archives are never copied or hashed.

### Module

`main` default-exports `defineExtension(...)` from `wolfpack/extension`, the only import path an extension should use from core.

```ts
import { defineExtension, KitError, z } from 'wolfpack/extension'

export default defineExtension({
  tools: {
    'hello.greet': {
      group: 'Extensions', label: 'Hello', verb: 'read',
      description: 'Greet someone by name.',
      input: { name: z.string().trim().min(1).max(80) },
      output: z.object({ greeting: z.string() }),
      allowed: (c, { settings, facts }) => c.actor === 'agent',
      run: async (args, ctx) => {
        if (!ctx.settings.greeting) throw new KitError('setup_required', 'Set a greeting first.')
        const greeting = `${ctx.settings.greeting}, ${args.name}.`
        ctx.access()
        return { summary: greeting, data: { greeting } }
      },
    },
  },
})
```

#### Tools

| Field | Meaning |
| --- | --- |
| `group`, `label`, `verb`, `description` | How the tool is listed to agents and in Toolkit settings. `verb` is `read`, `write`, `operate` or similar. |
| `input` | A zod shape. Core wraps it in a strict object, so unknown fields are refused. |
| `output` | A zod schema. Core validates `data` against it before it reaches the agent. |
| `run(args, ctx)` | Returns `{ summary, data, provenance?, outcome? }`. Keep `summary` to 600 characters: put the full result in `data`, and end the summary with a count of what was left out. Wolfpack cuts longer summaries; Wolfpack 0.1.0 fails the call instead. Throw `KitError(kind, message)` for refusals (`denied`, `setup_required`, `failed`, `unknown`). |
| `allowed(c, { settings, facts })` | Principal gate. Without it the tool follows core's default rules for an unlisted tool. |
| `preflight(args, ctx)` | Checks that run before dispatch, for example that the request actually asked for a write. |
| `timeoutMs` | Default 25 seconds. |
| `readOnlyActions` | For tools with an `action` input: which actions are reads, so read-only assignments may use them. |
| `newestRunOnly` | Only the newest run of a task may call it. |
| `direct`, `context` | Expose it as a direct provider tool, or only in scoped contexts. |
| `search` | Extra phrases for tool search. |
| `shared` | Allowed for teammates working on a shared goal. |
| `connectorTool`, `guestTool` | Allowed in a connector owner chat, or for connector guests. |
| `assign` | Lets a lead assign the tool to a teammate: `criteria`, `question` (`{lead}` is replaced), optional `refuse` pattern. |

`ctx` holds `p` (the Pack), `c` (the principal), `settings`, `secret(name)` for declared secrets, `log(event, fields)`, `fetch`, `signal`, `facts` from the principal hook, `connector` when the task came from a connector chat, and `access(input?)`, which rechecks the grant. Call `access()` after slow work and before returning private data.

#### Migrations

```ts
migrations: [{ id: '001-items', sql: 'create table if not exists hello_items(id text primary key)', down: 'drop table if exists hello_items' }]
```

They run once per Pack, when the extension is first used there. Write idempotent SQL. Prefix table names with your id. `down` runs only on `ext remove --purge`.

#### Principal

`principal({ p, task, connector, settings, ownerRequest })` returns `{ facts, operator?, publisher?, guard?, connectorTools? }`. `facts` land in `Principal.ext[<id>]` and reach `allowed`, `prompt` and `ctx.facts`. `operator: true` marks the requester as a connector operator. `guard` runs before each call and should throw when a grant was revoked.

`publisher` lets a connector requester who is not an operator check edits with `github.pull_request` and open one new draft PR against `main` from a separate GitHub account. Wolfpack uses it only in the connector's original task, never in a delegated, grouped or peer task, and only when exactly one enabled extension supplies a publisher. It has these members:

| Member | Wolfpack uses it to |
| --- | --- |
| `admit(input)` | Accept or reject each `check` or `open` request. Throw to deny. `update` is always denied. |
| `profile()` | Return a private GitHub CLI config directory. For `open`, every `gh` and `git` call runs with it as `GH_CONFIG_DIR`. Throw `setup_required` when it is missing. |
| `remote` | Choose the push URL for the new task branch. |
| `authorize(kind, args)` | Approve each push (`kind: 'push'`) and each GitHub API write (`kind: 'api'`) just before it runs. Wolfpack runs the task guard after it. |
| `footer` | Append host-derived text to the PR body. |
| `confirm(pr, { repository, branch, commit })` | Check a fresh read of the created PR. Throw if the author, head, base, draft state or body is wrong. |

`check` runs in an isolated checkout with the regular GitHub CLI profile and never publishes. Review-only Babysitting enrollment and hosted fixture fallback are off for publisher requests.

#### Role aliases

`roleAliases` maps an agent name to a named role in [docs/Wolfpack_Agent_Prompts.md](Wolfpack_Agent_Prompts.md), so an agent with another name gets that role's prompt. For example, `roleAliases: { Nova: 'Juno' }` gives an agent named Nova the coordinator prompt. Names match case-insensitively. A documented role name always wins over an alias.

#### Hooks

| Hook | Called for |
| --- | --- |
| `prompt(c, ctx)` | Extra guidance in the agent's system prompt. |
| `ownerIntents` | Owner messages the extension handles directly (`matches`, `start`, `adminOnly`, `unavailable`). |
| `check(request, { p, signal })` | An agent's test or type check in the homebase (`root`, `command`, `args`). Return the exit code and output to run it on another computer, or `undefined` to run it here. Errors also run it here. |
| `worker({ packs })` | A background loop with `tick()`, `close()` and `inFlight`. |
| `releaseTarget()` | The repository, health URL, smoke URL and evidence tool that release goals verify. |
| `roomVerifier({ publicUrl })` | Verifies outside agents' requests to group chat seats. Without one, seats use a per-seat agent key. |
| `roomAuth` | The authentication text shown in seat invites and help. |
| `roomPeer` | Invite and help text for an extra seat transport, which enables the `bindPeer` action. |
| `peerTransport()` | Carries Pack-to-Pack consultations. Without one, Packs on the same server talk in process. |
| `server({ command, publicUrl })` | A long-running listener that wolfpackd starts and stops. |

#### Commands

`commands: { '<id>.name': (args, ctx) => … }` adds service commands that Desktop or scripts can call through `extensionCall`. Names must start with `<id>.`.

### Test

Tests run with `node --test`. Import `wolfpack/extension` after the resolver is registered, which `ext test` does for you:

```sh
node server/ctl.ts ext test ./hello
```

To test against a real Pack, load the extension with `importExtension(dir)` and `activate()` from `runtime/extensions/registry.ts`, then call `invoke()` from `runtime/toolkit/host.ts`. `tests/extensions.test.ts` is a complete example.
