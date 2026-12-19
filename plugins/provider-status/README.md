# provider-status

Is it us or them? Reads the public status pages of the services agents depend on (OpenAI, Anthropic, GitHub, Cloudflare, npm and Fly.io) and reports, for each one, the overall status, degraded components, active incidents with their latest update, and maintenance in progress or starting within 24 hours.

## Tools

| Tool | Does |
| --- | --- |
| `provider-status.check` | Reads up to 6 status pages in parallel. Read-only. |

### Input

| Field | Default | Use |
| --- | --- | --- |
| `providers` | the `providers` setting, or all | Any of `openai`, `anthropic`, `github`, `cloudflare`, `npm`, `fly`. |
| `component` | none | Case-insensitive substring. Lists every matching component whatever its status, and keeps only the incidents and maintenance that name a matching component (or name none). |

### Output per provider

`indicator` (`none`, `minor`, `major`, `critical` or `maintenance`) and `description` (for example "All Systems Operational"), `updatedAt`, `page`, `components` (name and status: every component not `operational`, or every match for `component`; component groups are left out), `incidentFeed`, `incidents` (unresolved only: `name`, `impact`, `status`, `update` (the latest update, whitespace collapsed and clipped to 280 characters), `updatedAt`, `shortlink`, `started`), `maintenances` (`in_progress` and `verifying`, plus `scheduled` ones starting within 24 hours: `name`, `impact`, `status`, `scheduledFor`, `scheduledUntil`, `shortlink`) and `error`.

`incidentFeed` is `false` when the page's summary carries no incident list. OpenAI and Fly.io host their status pages on incident.io, whose Statuspage-compatible `summary.json` has the overall status and components but no incidents or maintenance, so an empty `incidents` there does not mean there are none. Open `page` for the details.

The summary has one line per provider:

```
✓ OpenAI: All Systems Operational
⚠ GitHub: Partial System Outage — Actions degraded; incident: Disruption with some GitHub services (minor, investigating)
✗ npm: unavailable (HTTP 503)
```

`provenance` lists the status page of every provider with an issue: a non-`none` indicator, a degraded component, an incident, maintenance or an error.

## Sources

| Provider | Endpoint |
| --- | --- |
| OpenAI | `GET status.openai.com/api/v2/summary.json` |
| Anthropic | `GET status.claude.com/api/v2/summary.json` |
| GitHub | `GET www.githubstatus.com/api/v2/summary.json` |
| Cloudflare | `GET www.cloudflarestatus.com/api/v2/summary.json` (about 200 KB) |
| npm | `GET status.npmjs.org/api/v2/summary.json` |
| Fly.io | `GET status.flyio.net/api/v2/summary.json` |

All public, no authentication. Each request has a 15-second limit.

## Settings

| Setting | Type | Default | Use |
| --- | --- | --- | --- |
| `providers` | string | empty (all) | Comma- or space-separated provider keys to read when an agent names none. |

## Permissions

- Network: `status.openai.com`, `status.claude.com`, `www.githubstatus.com`, `www.cloudflarestatus.com`, `status.npmjs.org`, `status.flyio.net`.
- No secrets, commands or files.

## Errors

- `failed` for an unknown provider key in the setting, or when no status page could be read. A single unreachable, non-200 or malformed page is reported in that provider's `error` and shown as `✗` in the summary, so one provider being down never hides the rest.

## Example prompts

- "CI just failed on npm install. Check provider-status for npm and GitHub before you retry."
- "Our Claude calls are timing out. Is Anthropic having an incident, and what does the latest update say?"
- "Before the deploy, check Fly.io and Cloudflare and tell me about any maintenance in the next 24 hours."
