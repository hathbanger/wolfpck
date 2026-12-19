# npm-watch

Dependency intelligence for npm packages. For each package it returns the latest version and when it was published, deprecation notices, weekly downloads and known security advisories, and it highlights packages that are behind the version you are on.

## Tools

| Tool | Does |
| --- | --- |
| `npm-watch.check` | Checks up to 50 packages, 6 at a time. Read-only. |

### Input

| Field | Default | Use |
| --- | --- | --- |
| `packages` | the homebase `package.json` | `name` or `name@version`, for example `react@18.2.0`, `@types/node@^20.0.0` or `zod`. A range is read as its lowest version. |
| `includeDev` | `true` | With the homebase `package.json`, also check `devDependencies`. |

Without `packages`, the tool reads `package.json` at the root of the Pack's homebase through `storedWorkspace(ctx.p)` from `wolfpack/extension`, and checks `dependencies`, `devDependencies` and `optionalDependencies`. `npm:` aliases are checked under the real package name. `file:`, `link:`, `workspace:`, git and URL dependencies are listed as `skipped`. If the Pack has no homebase or it has no `package.json`, the tool asks for package names.

### Output per package

`latest`, `publishedAt` and `daysSincePublish` (for the latest version), `deprecated` (the latest version's notice), `currentDeprecated` (the notice on the version you are on), `weeklyDownloads`, `behind` (`major`, `minor`, `patch`, `prerelease` or null), `outdated`, `advisories` (id, title, severity, GitHub advisory URL and vulnerable range, worst first) with `advisoriesFor` (the version checked: yours when given, otherwise the latest), `attention` (readable reasons to look at it) and `error`.

A package needs attention when it has advisories, is deprecated, is behind, has had no release in two years, is not on the registry or its version is not published.

## Sources

| Data | Endpoint |
| --- | --- |
| Latest version, deprecation | `GET registry.npmjs.org/<name>/latest` and `/<name>/<version>` |
| Publish date | `GET registry.npmjs.org/-/v1/search`, matched on exact name and version |
| Weekly downloads | `GET api.npmjs.org/downloads/point/last-week/<name>` |
| Advisories | `POST registry.npmjs.org/-/npm/v1/security/advisories/bulk`, one request for all packages |

## Settings

None.

## Permissions

- Network: `registry.npmjs.org`, `api.npmjs.org`.
- Files: `<homebase>/package.json`, read only, when no packages are named.
- No secrets or commands.

## Errors

- `setup_required` when no packages are named and the homebase has no `package.json`.
- `failed` for malformed names or versions, an invalid `package.json`, or when the registry cannot be reached for any package. When only the advisory request fails, the rest is returned with `advisoriesError` set.

## Example prompts

- "Run npm-watch on our homebase and list anything with a high or critical advisory."
- "Is lodash@4.17.15 safe to keep? What would upgrading get us?"
- "Which of our dev dependencies are a major version behind or deprecated?"
