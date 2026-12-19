# release-radar

What upstream projects shipped recently. Give it GitHub repositories, or set a default list, and it reports for each one the releases published in the last N days with the first few lines of their notes, the latest release overall, and a flag when the notes mention breaking changes.

## Tools

| Tool | Does |
| --- | --- |
| `release-radar.check` | Checks up to 15 repositories, 4 at a time. Read-only. |

### Input

| Field | Default | Range |
| --- | --- | --- |
| `repos` | the `repos` setting | up to 15, as `owner/repo`; `https://github.com/owner/repo` is accepted too |
| `days` | 14 | 1 to 90 |
| `includePrereleases` | `false` | Also count prereleases. |

### Output per repository

`releases` (in the window, newest first), `latest` (the newest release regardless of the window, or null when the repository has none), `breaking` (any release in the window is flagged), `truncated` (more releases in the window may exist than were fetched), `rateLimited` and `error`. Each release has `tag`, `name`, `published`, `prerelease`, `url`, `highlights` and `breaking`.

- `highlights` are the first 5 heading or bullet lines of the release notes, with Markdown, HTML, links and commit-hash prefixes removed and each line cut to 160 characters. Notes with no headings or bullets give their first plain lines instead. Code blocks, tables, "Full Changelog" and "Release Notes for …" lines are skipped. Only the first 20,000 characters of a body are read.
- `breaking` is set when the title or notes mention "breaking", migration, "removed" or deprecation. It is a prompt to read the notes, not a semver judgement.
- A release counts as a prerelease when GitHub marks it so or its tag has an `-alpha`, `-beta`, `-rc`, `-canary`, `-nightly`, `-next`, `-preview`, `-pre` or `-dev` suffix (Node.js publishes its alphas unmarked). Drafts are never shown.

The summary has one line per repository, for example:

```
openai/codex: 3 releases in 14 days, latest rust-v0.130.0 (2d ago) ⚠ breaking
nodejs/node: nothing new in 14 days (latest v25.2.0, 20d ago)
✗ some/repo: not found on GitHub (unknown or private repository)
```

A count such as `7+` means the window holds more releases than the tool fetched.

## Sources

| Data | Endpoint |
| --- | --- |
| Releases | `GET api.github.com/repos/<owner>/<repo>/releases?per_page=10`. With prereleases excluded, up to 3 pages while the window is not exhausted. |
| Latest stable release | `GET api.github.com/repos/<owner>/<repo>/releases/latest`, only when the fetched pages hold no stable release. |

Unauthenticated, GitHub allows 60 requests an hour per IP. A repository costs 1 request in most cases and at most 4.

## Settings

| Setting | Type | Default | Use |
| --- | --- | --- | --- |
| `repos` | string | `openai/codex, electron/electron, nodejs/node` | Comma- or space-separated default repositories. |

## GitHub token

Optional. Set `GITHUB_TOKEN` in wolfpackd's environment and the tool sends it as a bearer token, which raises the limit to 5,000 requests an hour and lets it read private repositories the token can see. A token with no scopes, or a fine-grained token with read-only access to public repositories, is enough for public projects. The token is never included in results; `data.authenticated` says whether one was used.

## Permissions

- Network: `api.github.com`.
- Secrets: `GITHUB_TOKEN`, optional.
- No commands or files.

## Errors

- `setup_required` when no repositories are given and the setting is empty.
- `failed` for malformed repository names, more than 15 repositories, or when the call times out.
- Per-repository problems are reported in that repository's `error`, not thrown, so one bad repository never hides the rest: unknown or private repositories (HTTP 404), rate limits (HTTP 403 with no requests remaining, or 429), with the reset time from `x-ratelimit-reset` or `retry-after`, a rejected token, other HTTP errors and network failures. The call's outcome is `failed` only when every repository failed.

## Example prompts

- "What did our upstreams ship this week? Flag anything that looks breaking."
- "Check electron/electron and nodejs/node for the last 30 days and summarise what changed that affects our desktop app."
- "Has vercel/next.js released anything new since our last upgrade, including canaries?"
