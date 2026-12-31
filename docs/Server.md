# wolfpackd

`wolfpackd` is the Wolfpack server. It runs the runtime (every Pack, agent, routine and watch), holds the secret store, makes every provider and connector call, and serves an HTTP API. The desktop app is a client of it.

With no remote server configured, Electron starts its own `wolfpackd` on loopback with the profile folder as its root. So the app works offline exactly as before, and every behaviour change can be tested against the server without rendering the UI.

## Process model

```
Electron (desktop/main.cjs)                     wolfpackd (server/main.ts)
  window, dialogs, clipboard,       HTTP          ├─ /v1 API (api.ts, secrets.ts)
  notifications, app frames,   ─────────────▶     ├─ runtime/service.ts, in-process
  window capture, layout checks     SSE           ├─ broker (runtime/broker.ts)
  (desktop/wolfpackd.cjs)      ◀─────────────     ├─ sealed secret store
                                                  └─ interview pages (second port)
```

- Electron forks `server/main.ts --root <profile> --port 0 --public-port 0`. It reads the port from the `listening` log line and the token from `<root>/server/control.token`. It restarts this embedded server with backoff after an unexpected exit and shuts it down when Electron quits.
- A standalone daemon has its own lifecycle. Keep it running with the per-user macOS LaunchAgent when routines and watches should continue between desktop sessions. When the loaded LaunchAgent owns the desktop’s profile, Electron connects directly on loopback and retains its local desktop controls. During a restart, it waits for the replacement daemon at the same profile.
- Under the LaunchAgent (or with `WOLFPACK_SUPERVISE=1`), `server/main.ts` is a small supervisor (`server/supervisor.ts`, Node `cluster` with `SCHED_NONE`) that holds the listening sockets and runs the daemon (`server/daemon.ts`) as a worker. Restarts and deploys replace the worker without closing the ports; see [Restarts](#restarts). `WOLFPACK_SUPERVISE=0` turns it off. A manually started `node server/main.ts` and the desktop’s embedded server run the daemon directly, as before.
- The renderer still uses `window.wolfpack`. `desktop/main.cjs` forwards each command over HTTP. Native work stays in Electron: dialogs, clipboard, `openExternal`, reveal in Finder, notifications, app frames and PDF export.
- Window capture (`desktopCapture`) and app layout checks (`appLayout`) need a real window. The server sends these to a connected desktop with its control credential over the event stream and waits for its reply on `POST /v1/broker/:id`. With no desktop connected, or if the selected desktop disconnects during a request, the operation fails with `No desktop connected`. A new request can use a reconnected desktop.
- To use a browser, build the renderer with `npm run build` and open `/` on the **API** origin, over HTTPS or loopback. The public interview port does not host this UI. Run `wolfpackctl pair` on the daemon host and enter the one-time code. The ordinary device credential is kept in tab session storage for refresh; it is not a cookie or the daemon control token. Use `wolfpackctl revoke <id>` to invalidate it. The web UI connects only to its own origin. Desktop-only file pickers, shell operations and app frames are not available in the browser.
- To connect a desktop to another server, open **Server connection** in **Settings → General** (or on the first-Pack screen). Run `wolfpackctl pair` on the daemon host and enter the resulting code and the daemon’s HTTPS origin. HTTP is allowed only on loopback. Wolfpack keeps the device credential in the desktop profile encrypted with Electron `safeStorage`. The app stays on its bundled UI; it never loads the server as a web page.
- A paired desktop can use ordinary runtime commands, but Agent App frames, desktop exports, the local secrets UI, and local filesystem controls are unavailable. If the server goes offline, Wolfpack retries. After revocation, enter a fresh code. To return to the local runtime, explicitly select **Use embedded server**. This forgets the local pairing; use `wolfpackctl revoke <id>` to revoke the device on the server. When reopening a paired or operator-managed desktop, missed notifications can replay from the same running daemon. The desktop saves its replay position per connection. The daemon retains up to 200 notices for 15 minutes.
- Operator-managed launches can still set `WOLFPACK_SERVER_URL` with a control credential in `WOLFPACK_SERVER_TOKEN`. This override does not use or modify the desktop’s saved pairing.

## Data layout

| Path | Contents |
| --- | --- |
| `<root>/packs/<uuid>/` | Pack databases. Same place as before. |
| `<root>/sealed/<pack>/<ref>` | Secrets, AES-256-GCM under the server master key (`runtime/secrets.ts`). |
| `<root>/connections/<id>.sealed` | One connected MCP server's sign-in, sealed the same way (`server/mcp-connections.ts`). |
| `<root>/server/server.sqlite` | Paired devices (hashed tokens) and pairing codes. |
| `<root>/server/control.token` | Token for local clients: the desktop app and `wolfpackctl`. Mode 0600. |
| `<root>/server/server.json` | Running server's pid, ports and public URL. Under the supervisor also `primary` (the supervisor's pid) and `supervisor` (the LaunchAgent job's pid). Removed on clean exit; a handoff replaces it. |
| `<root>/server/wolfpackd.lock` | Single-writer lock: the pid that owns the runtime. A second server on the same root refuses to start; a handoff replacement waits for it. |
| `<root>/interviews/<id>/` | Council seat interviews and finished seat files. |
| `<root>/console/chats/<id>.json` | Console assistant conversations. |
| `<root>/console/engineer/wolfpack` | The assistant's own git worktree (branch `engineer/workspace` to start), created on first use from the checkout wolfpackd runs from. |
| `<root>/console/engineer/deploys.jsonl` | Each deploy the assistant or `wolfpackctl deploy` made: the live commit before and after. `wolfpackctl rollback` reads it. |
| `<root>/server/update.json` | The result of the last update to `main`: the commits before and after, when, and the error if it failed. |
| `<root>/server/profiles/` | CPU profiles and heap snapshots taken from the console. |
| `<root>/server/prices.json` | Model price overrides, provider billing and the optional monthly budget, written from the console's **Prices** editor. Mode 0600. Absent until the first save. |
| `<root>/server/telemetry.sqlite` | Per-minute rollups of every metric series and gauge, plus each series' totals and recent samples, kept 7 days. Not included in backups. |

**Master key.** Every server, embedded or standalone, reads `WOLFPACK_MASTER_KEY` or, on macOS, a login Keychain item it creates through `/usr/bin/security` (`runtime/master-key.ts`). It reads the key the first time a secret is saved or opened, so launching the app does not touch the Keychain. Electron uses `safeStorage` for the local paired-device credential and to read legacy secrets during their one-time migration from `<profile>/secure`.

**Upgrade.** On start, Electron reseals any secret under `<profile>/secure/` that is not yet in `<profile>/sealed/`. The originals are left in place.

## API

Except for pairing, refresh and the frame resource URLs listed below, `/v1` routes need `Authorization: Bearer <token>`. Errors are `{ "error": "..." }`. [Devices and access](#devices-and-access) describes tokens, roles and the access settings; "admin" below means a device with the `admin` role, which by default is only the desktop's control credential.

| Route | Purpose |
| --- | --- |
| `GET /healthz` | `{ ok, runtime, version, uptime }`. No auth. 200 once the runtime is ready; 503 while it is `starting` or after it `failed`. During a handoff the request waits (up to 30 seconds) for the replacement's runtime instead of answering 503. |
| `GET /v1/session` | `{ device: { id, name, role, control }, access: { remote, lockdown } }` for the presented credential. |
| `POST /v1/command` | `{ action, args }` → `{ result }`. Accepts only `runtimeCommands` from `runtime/command-surface.ts`. Runtime errors are 400 with the same message the desktop showed before. |
| `POST /v1/desktop/command` | Uses the same request and response shape for `shellCommands`. Requires the server’s control credential. |
| `GET /v1/backup` | Read backup configuration and status. Admin. |
| `POST /v1/backup` | Run a configured backup once the runtime is ready. Admin. |
| `POST /v1/files` | `{ path?, kind? }` → `{ path, parent, roots, entries }`. Lists one folder inside the approved browse roots for the browser and phone folder picker. `kind` is `folder` (default), `markdown` or `any`. Hidden entries and links that leave the roots are left out; any other path is 403. |
| `GET /v1/files/attachment/:pack/:thread/:event/:hash` | Download the specified Pack attachment. |
| `GET /v1/files/memory/:pack/:id/:version/:kind` | Download a `working` or `private` note as Markdown. A stale working note returns 409. |
| `POST /v1/apps/frame` | Open or install an Agent App (`appsOpen` or `appsInstall`) and return its frame URL. |
| `POST /v1/apps/command` | List apps or call, act on or close a frame belonging to the requesting device. |
| `GET /v1/apps/:id/`, `GET /v1/apps/:id/frame.js`, `GET /v1/apps/:id/bundle.js` | Serve the sandboxed frame and scripts using the issued frame URL, without a device credential header. |
| `GET /v1/events` | Server-sent events: `hello`, `notice`, `changed`, `data`, `seat`, `broker`, `brokerCancel`, `ping`. A control client can add `?desktop=1` to receive native broker work. |
| `POST /v1/broker/:id` | A control desktop's reply to a `broker` event, with `{ result }` or `{ error }`. |
| `POST /v1/resume` | Tell the runtime the machine woke. The server also detects clock jumps itself. |
| `POST /v1/secrets` | Seal a value for a pending credential request: `{ pack, id, value }`. |
| `POST /v1/secrets/verify` | Check a provider key before saving: `{ pack, id, value }`. |
| `POST /v1/secrets/check` | Check a saved provider key: `{ pack, id }`. |
| `POST /v1/secrets/share-token-pass` | Give every wolf in a Pack its own sealed copy of the Vercel Token Pass one of them already uses: `{ pack }`. Requires the control credential. Returns only a count. |
| `POST /v1/secrets/env` | Scan, check or save supported provider keys from a Pack’s `.env` file. The `list` operation for a selected path requires the control credential. Candidate results omit the key values. |
| `POST /v1/pairing-codes` | `{ role? }` → `{ code, expires, role }`. A single-use code valid for 10 minutes; `role` defaults to `operator`. Admin, and no device can grant a role above its own. |
| `POST /v1/pair` | `{ code, name }` → `{ id, name, role, access, refresh, expiresIn, token? }`. No auth. `token` (a non-expiring legacy credential) is present only while `legacyTokens` is on. |
| `POST /v1/devices/refresh` | `{ refresh }` → `{ access, refresh, expiresIn }`. No auth. Errors: 401 `refresh_invalid`, 401 `refresh_reused` (the device is revoked). |
| `POST /v1/passkeys/register/options` | `{ name?, role? }` → `{ flow, options }`. Admin. Starts registering a passkey on this device for the browser origin in `Origin`; `role` (default `operator`) is what sign-ins with it receive, and no device can grant a role above its own. |
| `POST /v1/passkeys/register/verify` | `{ flow, response }` → the stored passkey. Admin, same device and origin that started the flow. `response` is `PublicKeyCredential.toJSON()`. |
| `POST /v1/passkeys/login/options` | `{}` → `{ flow, options }`. No auth. Options for a discoverable passkey with user verification. |
| `POST /v1/passkeys/login/verify` | `{ flow, response, name }` → `{ id, name, role, access, refresh, expiresIn }`, a new device like pairing. No auth. Errors: 400 `origin_not_allowed`, 401 `flow_expired`, `passkey_unknown`, `passkey_rejected`, `passkey_cloned`. |
| `GET /v1/passkeys`, `DELETE /v1/passkeys/:id` | List passkeys; revoke one. Admin. Revoking also revokes every device signed in with it and returns their ids as `{ devices }`. |
| `GET /v1/devices` | `[{ id, name, role, control, created, lastSeen, revoked }]`. Admin. |
| `PATCH /v1/devices/:id` | `{ role }` → the device. Admin. The control credential stays `admin`. |
| `DELETE /v1/devices/:id` | Revoke a device and close its event stream. Admin. |
| `POST /v1/devices/prune` | `{ idleDays?, dryRun? }` → `{ devices: [{ id, name, role, created, lastSeen, revoked, reason }], revoked }`. Revokes every superseded control credential (`reason: "superseded_control"`) and, with `idleDays` (at least 1), every other device not seen for that many days (`"idle"`), the same way as `DELETE`. Never the current control credential. `dryRun: true` only lists them. Admin. |
| `GET /v1/access` | `{ remote, lockdown, legacyTokens }`. Admin. |
| `POST /v1/access` | Set any of `{ remote, lockdown, legacyTokens }` (booleans) → the new settings. Turning on `lockdown` closes every paired device's event stream. Admin. |
| `GET /v1/audit?after=<seq>&limit=<n>` | `{ entries: [{ seq, at, device, event, detail, hash }], head: { seq, hash }, verified: { ok, count } \| { ok: false, seq } }`. Admin. |
| `GET /v1/interviews` | List interviews with their public links, roles, length and generated plan. Clients on `/v1/command` send `interviewList` (viewer) and `interviewCreate` (member) instead; wolfpackd runs the same handlers itself and never forwards them to a Pack. The desktop **Councils → Seat interviews** dialog uses these. |
| `POST /v1/interviews` | Create an interview with `{ name, roles?, background?, minutes? }`. With roles or background, wolfpackd generates a tailored plan before it returns `{ link, plan }` (up to a minute; 502 if planning fails, and no interview is created). `minutes` is 10–120, default 45. A paired desktop waits up to 180 seconds for `interviewCreate`, like `wolfpackctl invite`. |

All `/v1/console` routes require the control credential.

| Console route | Purpose |
| --- | --- |
| `GET /v1/console/overview` | Server, runtime, gauges, command and broker latency, Packs, disk and recent errors in one call. |
| `GET /v1/console/stream` | Server-sent events: a `tick` with every gauge each second, and each log line as it is written. |
| `GET /v1/console/history?seconds=900` | Gauge history and timelines (`{ t, count, errors, sum, max }`) for HTTP, commands, broker calls and assistant tools. Up to 900 seconds: `step: 1`, per second, since this server started. Longer, up to 604800 (7 days): `step: 60`, per-minute buckets from `telemetry.sqlite`, across restarts; gauge points are minute averages. |
| `GET /v1/console/series`, `GET /v1/console/gauges/:name?seconds=`, `GET /v1/console/traces`, `GET /v1/console/logs` | Raw metric series (counts, errors, max and percentiles carry over restarts; `perMinute` is since boot), one gauge's history (per minute beyond 900 seconds), recent spans, recent log lines. |
| `GET /v1/console/packs/:id`, `GET /v1/console/packs/:id/tables/:table` | Row counts, state breakdowns and sizes for one Pack; one table's columns. |
| `POST /v1/console/packs/:id/query` | `{ sql, limit? }` → `{ columns, rows }`. One read-only `SELECT`/`WITH`/`EXPLAIN` on a `query_only` connection; default 500 rows, maximum 2,000. |
| `POST /v1/console/packs/:id/pause`, `POST /v1/console/resume` | Set whether a Pack is paused with `{ paused }`; run the wake checks, respectively. |
| `POST /v1/console/profile`, `POST /v1/console/heap-snapshot` | `{ seconds }` CPU profile with the top functions; heap snapshot to `<root>/server/profiles`. |
| `GET /v1/console/usage?hours=24` | Model calls and tokens from every Pack's `model_usage`, from 1 hour to 30 days: `totals`, `byModel`, `byMember`, `bySurface`, `byTier`, `byPack`, `series`, `topTasks`, `recent`, `rateLimits`, `lightModels`. Each of `totals`, the groups, the series buckets and `topTasks` carries `billed` (metered reported and estimated dollars), `equivalent` (subscription API reference dollars), `reportedUsd`, `reportedCostCalls`, `estimatedMeteredUsd` and `unpriced` (tokens with no price). `byModel` adds `provider`, `model` and `billing`; `recent` adds `usd` per call. `spend` gives the same cost breakdown for `today` (since local midnight), `week` (7 days), `month` (30 days) and `calendarMonth`, whatever the range. `budget` is `{ monthlyUsd, billedMonth, used, exceeded }` or `null`. `pricesError` appears when `prices.json` is invalid and ignored. |
| `GET /v1/console/prices`, `POST /v1/console/prices` | The effective price table (`prices`, each row with `source: default` or `override`), `billing` per provider, `monthlyBudgetUsd`, the file `path` and its saved overrides (`file`). POST the whole override file, `{ prices: { <provider>: { <model or *>: { input, cached, output } } }, billing: { <provider>: token \| subscription }, monthlyBudgetUsd }`; it is validated (400 with the reason) and written atomically. |
| `GET /v1/console/agent/chats`, `GET /v1/console/agent/chats/:id`, `POST /v1/console/agent` | Assistant chats; `{ chat?, message }` streams a reply as server-sent events, including `approval` and `approval_result` events. |
| `GET /v1/console/agent/approvals`, `POST /v1/console/agent/approvals/:id` | Actions waiting for the owner; answer with `{ approved, note? }`. Unanswered requests are declined after 30 minutes or when the turn stops. |

### Public metrics

On the public Pages origin, `GET /v1/metrics` returns JSON without sign-in. Browsers can read it cross-origin. `HEAD` returns the same headers, and responses can be cached until the next UTC minute. The endpoint accepts no filters.

- `activity.publicHttpResponses` counts public listener requests recorded by HTTP telemetry, including requests to this endpoint. Event streams have separate telemetry. `activity.modelCalls` counts recorded model calls across the installation. These are cumulative for the retained telemetry database.
- `tap` measures inbound requests checked by this installation's TAP verifier. The `verifierEnabled` flag reports whether the TAP verifier is currently configured. The two surfaces are group-chat seats and hosted agent rooms. A verified request counts even if a later room lookup, approval or message operation fails. Repeated requests count on each verification.
- `sinceRecording` and `bySurface` split requests into verified, rejected, verifier unavailable, and unsigned. `signedRequests` sums the first three. `verificationRate` is verified / (verified + rejected), or null when there are no definitive signed results. Unsigned means neither signature header was present.
- `last24CompletedHours` ends at the current UTC hour boundary. `hourly` shows 24 UTC hours including the current hour and `daily` shows seven UTC dates including today. Each bucket includes totals and per-surface counts. `observedMinutes` counts distinct UTC minutes when the server sampled an enabled TAP verifier or recorded a check. Compare it to `minutesInPeriod` when interpreting a quiet or partial period. A sample establishes availability at one instant during the minute. Periods before collection and periods with no observations return null counts. Measured quiet periods return zero.
- The server stores hourly counts by outcome and surface. The response contains no signatures, signing keys, identities, Pack or room IDs, or message bodies. Historical HTTP status codes are not used to reconstruct signatures.

### Devices and access

Every control ships permissive, so an existing install behaves as before until the owner changes a setting (`server/devices.ts`, `server/roles.ts`, `server/audit.ts`, `server/limits.ts`).

**Credentials.**

- The desktop's control credential (`<root>/server/control.token`) is a non-expiring token for the `admin` device. It is never subject to the access settings, rate limits or role checks. `wolfpackctl` and the desktop both use this one device; neither registers its own. On boot the server reuses the device that matches `control.token`. Only when the file is missing or matches no control device does it mint a new `wolfpackctl` device, and it then revokes the control devices that earlier tokens belonged to. Before that fix, servers minted a new one on every boot with legacy tokens off; `wolfpackctl prune` revokes those leftovers. A superseded control device is one named `wolfpackctl` with the `admin` role, no refresh token and no passkey.
- Pairing returns an **access token** (opaque, 15 minutes) and a **refresh token**. Send the access token as the bearer.
- When it expires, any authenticated route answers 401 `{"error":"token_expired"}`. The client then calls `POST /v1/devices/refresh` once with its refresh token and retries the request with the new access token. Refresh only on `token_expired`. Any other 401 means the device must pair again.
- Each refresh returns a new refresh token, and the old one is spent. Presenting a spent refresh token is treated as theft: the device is revoked and its streams close.
- Refresh tokens expire after 30 days unused, and every chain ends 90 days after pairing.
- An open event stream is authorized when it connects and stays open across access-token expiry. It ends when the device is revoked or lockdown turns on. A reconnect must present a current access token.
- Devices paired before these controls existed keep their legacy token. `legacyTokens: false` rejects every legacy token except the control credential.

**Passkeys.** Sign-in without a pairing code (`server/passkeys.ts`). An admin device registers a passkey from a browser, and any browser holding that passkey can then sign in as a new device with the role chosen at registration. Sign-in returns the same access and refresh tokens as pairing. In the console, **Access & interviews → Passkeys** adds and revokes them; the console sign-in page and the browser app's connection screen offer **Sign in with a passkey**. Both open only at `http://localhost:<port>` or an allowed HTTPS address; on `127.0.0.1` they link to the localhost address instead.

**Native iOS app.** iOS lets an app use a site's passkeys only after it reads `https://<rpId>/.well-known/apple-app-site-association`. The public site serves that file from `<root>/server/apple-app.json` (`{"apps":["<TEAMID>.<bundle ID>"]}`) and returns 404 without it. For an rpId such as `example.com`, route `example.com` to the public port. The app declares `webcredentials:<WOLFPACK_PASSKEY_DOMAIN>`, calls the API at `https://<WOLFPACK_SERVER_HOST>`, and sends `Origin: https://<WOLFPACK_PASSKEY_DOMAIN>` on the passkey requests, since iOS signs that origin into the passkey response. Both values are build settings; see [ios/README.md](../ios/README.md).

**Browser sessions.** The browser app and the console share `ui/browser-session.ts`. The browser app keeps its access and refresh tokens in `localStorage`, so its tabs and Home Screen app share one paired device and stay signed in after iOS closes them. The console keeps its tokens in `sessionStorage`, for that tab only. On `401 token_expired` a tab refreshes once (concurrent requests share one refresh, and tabs take turns through a Web Lock) and retries; any other 401, or a rejected refresh, signs the browser out. A legacy token from pairing still works while `legacyTokens` is on.

- The relying party comes from the request's `Origin`. `http://localhost:<port>` always works, so open the console at `localhost`, not `127.0.0.1`: WebAuthn never accepts an IP address. HTTPS origins work for each domain listed in `<root>/server/passkeys.json`, for example `{"domains":["example.com"]}` for `https://api.example.com`. A passkey works only on the domain it was registered for.
- Passkeys are discoverable and require user verification (Touch ID, a PIN or a phone unlock). Each passkey has its own user handle and is named "Wolfpack · <name>" (authenticators replace a passkey with the same site and handle). Sign-in names this server's active passkeys in `allowCredentials`, so the browser never offers another localhost app's passkey. Any paired device can add a passkey at its own role or lower (Settings → Server connection → **Add a passkey for this device**); revoking that device revokes the passkeys it added and the devices signed in with them. Each registration and sign-in uses a single-use challenge that expires after five minutes.
- Sign-in is subject to the same `remote` and `lockdown` settings as pairing, and to a per-source rate limit.
- A sign-in whose signature counter goes backwards is treated as a cloned authenticator: the passkey and the devices it signed in are revoked.
- The audit log records `passkey.register`, `device.paired` with the passkey id, `passkey.revoke`, and each refused sign-in as `passkey.failed` with its error.

**Roles.** Each role includes the ones before it.

| Role | May |
| --- | --- |
| `viewer` | Read-only runtime commands (entries with `role: 'viewer'` in the `commands` table of `runtime/command-surface.ts`, for example `snapshot`, `packs`, `conversationState`) and the event stream. |
| `member` | Every other runtime command except Pack setup, plus app frames, downloads, interviews, secrets requests and resume. |
| `operator` | Pack, toolkit and automation setup (entries with `role: 'operator'`), and the folder browser. Devices paired before Phase 0 become `operator`, the same rights they had. New pairings default to `operator`. |
| `admin` | Pairing codes, device roles and revocation, access settings, the audit log and backups. |

Electron-only routes (`/v1/desktop/command`, `/v1/broker/:id`, `/v1/console/*`) still require the control credential itself, whatever the role. A denied command is 403 `This device's role (<role>) cannot run <action>`.

**Access settings.** Stored in `server.sqlite` and changed with `POST /v1/access` or `wolfpackctl remote|lockdown`.

- `remote` (default off). A request is remote when it carries `CF-Connecting-IP` or `X-Forwarded-For`, or names a non-loopback `Host`. The control credential (`control.token`) is local-only: a remote request with it gets 403 `control_local_only`, whether or not `remote` is on. While `remote` is off, remote requests from paired devices, and remote pairing and refresh, get 403 `remote_disabled`. The API hostname should be routed only after turning it on deliberately.
- `lockdown` (default off). Only the control credential works: paired devices get 403 `lockdown`, pairing and refresh are refused, and open streams close.
- `legacyTokens` (default on). See Credentials above.

**Limits.**

- Each paired device has a token bucket of 240 requests, refilling at 40 per second. Excess requests get 429 `rate_limited` with `Retry-After`.
- Pairing and refresh are limited per source address: the `CF-Connecting-IP` or `X-Forwarded-For` address when one is present, otherwise `local`.
- Ten wrong pairing codes from one source lock that source out for 10 minutes. Codes stay valid for everyone else.

**Audit log.** `audit_log` in `server.sqlite` is append-only. Each entry stores the SHA-256 of the previous entry's hash and its own fields, so an edited or deleted row breaks the chain. `wolfpackctl audit --verify` and `GET /v1/audit` check it.

- **Recorded:** pairing codes issued, pairings, refreshes, refresh reuse, revocations, role and access changes, denied commands, and every non-read command a paired device sends (action and success only, never arguments).
- **Not recorded:** reads, the control credential's commands and token values.

**Notices and resume.** A `notice` is a chat message the owner should see as a desktop notification. Each `notice` and the `hello` that opens a stream carry an SSE `id` of the form `<boot>.<n>`. A client that reconnects with a `Last-Event-ID` header from the same server run receives the notices it missed, up to the newest 200 from the last 15 minutes, right after `hello`. A new connection without the header, or with an ID from an earlier server run, gets no history. `changed` events are not replayed: a reconnecting client treats `hello` as a cue to refresh. Every request to `/v1/events` needs a device token; without one the server answers 401. Clicking a desktop notification to open its conversation stays in the Electron shell, because the click and the window it opens both live there (`server/events.ts`).

**Pack changes.** `changed` is `{"type":"changed","pack":"<uuid>","rev":<int>}`. It fires when a Pack's snapshot content changes, at most once per Pack every 250 ms. The server watches for committed writes to the tables a snapshot reads (learned from each build with SQLite's authorizer), commits from other connections, changes to the workshop news count that every Pack shows, and in-memory Council state (streamed text, hearing status). When one of those moves it rebuilds the snapshot and compares a hash, so a write that leaves the snapshot identical sends nothing. `rev` is a per-Pack integer that only grows and starts again when the server restarts. The `snapshot` command takes an optional `rev`: when it matches the current one the reply is `{ "unchanged": true, "rev": n }`, otherwise the full snapshot with a top-level `rev`. Snapshots are built off the request path where possible: each Pack's cache is warmed the first time the revision poll sees it (after boot, or when a Pack is created or imported), one Pack per event-loop turn, and a moved revision is rebuilt on the poll before `changed` goes out. A `snapshot` request still builds when it arrives within the 250 ms poll window after a write. A once-a-minute `Snapshots:` log line counts replies (`unchanged`, `cache_hit`, `built`, `same` for rebuilds with identical content, `warmed` for builds done by warming, `checked` for rebuilds avoided by the answer check below, `missed` for full builds that differed although that check saw no change), `changed` events per Pack and what moved them (`runtime/pack-revisions.ts`). Its `wasted` field lists the 15 costliest triggers of `same` rebuilds, as `table insert`, `table delete`, `table.column`, `table update` when columns can't be compared, or `other`. Each has `rebuilds` (times it was involved), `alone` (times it was the only trigger) and `ms` (the full build time, so one rebuild with two triggers counts under both). Only names are logged, never values.

**Snapshot window.** `snapshot` returns the whole Pack unless the request sends `history: "window"`, which the desktop renderer does. A windowed snapshot carries each conversation's 60 most recent events, not its whole history. It also keeps older events that the shell still needs: Pack notification updates, cards, approvals and reports of unfinished tasks, and the sources of remembered preferences, relays and profile facts. `tasks` and `roots` cover unfinished tasks, the tasks those events name, and their parents and consultation partners. `liveMessages` covers the events in the snapshot. `eventHistory` maps each conversation that has older events to the id of its oldest event in the window. `history {pack, thread, before, through?, limit?}` (default 60, max 500) returns the events before `before` in the snapshot's shape (`events`, `tasks`, `roots`, `liveMessages`, `messageReactions`) plus `historyBefore`, the cursor for the next page, or `null` at the start of the conversation. With `through` the page extends back to include that event, so a link to an old message can load in one request. `messageSearch {pack, query}` matches the palette's text search over all history, and `taskHistory {pack}` returns every task, its roots, and `replied` (`task/author` pairs) for the Tasks page. The desktop merges pages into its snapshot (`ui/snapshot-history.ts`), keeps events that slide out of the window while a conversation is open, and fills a short window before the owner reaches the top. Both modes share one `rev`, and `unchanged` holds in either mode. The window is the snapshot the server warms and rebuilds when a revision moves; the full snapshot is built on request and cached until the revision moves again. A change that touches only events outside the window does not move `rev`, so a full-history client (iOS, the CLI and any client that sends no `history`) can see it late. To see paging in the desktop against a disposable profile, run `npm run build && node scripts/snapshot-history-desktop-proof.ts` (set `WOLFPACK_HISTORY_CAPTURE=<png>` for a screenshot).

**Issues remote.** `issueRemote` answers from a per-Pack cache: a value under 15 seconds old is returned as is; one under 10 minutes old is returned at once while a single background refresh reads the checkout's remotes again; anything older, a new homebase or a first call waits for the read. The cache is warmed with the snapshot. Issue writes still check the live remote first (`issueRepositoryGuard`), so a stale cached value cannot direct a write to the wrong repository (`runtime/repository-issues.ts`).

**Pack data.** `data` is `{"type":"data","pack":"<uuid>"}`. It fires after any committed write to a Pack, at most once per Pack per second, including writes the snapshot never reads. Views that load their own data (Library, Knowledge, Toolkit, Routines, Builders, agent apps, document review) refresh on it, and with it available their own polling drops to a 30-second backstop (`ui/visible-interval.ts`). Workshop views still poll.

The interview pages (`/i/<id>`, `/i/<id>/state`, `/i/<id>/message`, `/i/<id>/seat`) are served only on the public port, so a tunnel never exposes the API. Their content and limits are described in [Council_Seat_Interview.md](Council_Seat_Interview.md).

**Provider key import.** In either paired client, select **Choose .env…** on the credential request. The client reads the chosen file and sends only supported provider keys in an `import` request to `/v1/secrets/env`. The daemon returns opaque candidate IDs. `check` and `save` use those IDs with the selected values. The daemon verifies provider access and checks that the value still matches the selection before sealing the accepted key.

## Pages

Every agent can publish a page with `pages.publish`: owner chats, teammate handoffs, scheduled routines, issue builds, reviews and the Council. The base system prompt describes the tool, and the fast chat path starts tracked work when the owner asks for a report or page. It sends structured content, never HTML: a headline, a summary, up to four headline numbers, sections of Markdown with an optional bar or line chart and table, sources and `dataAsOf`. The runtime validates it (`runtime/page-schema.ts`), refuses credential-like text, and stores it in the Pack's `pages` table under a random 48-character token. `pages.list` returns recent pages and their links.

To build pages from real history, every agent also has `pack.schema` and `pack.query` (`runtime/pack-query.ts`): one read-only `SELECT` or `WITH` statement against its own Pack database, run in a worker thread that is stopped after 10 seconds, capped at 200 rows. A SQLite authorizer allows only reads, refuses writes, `ATTACH`, pragmas and file or extension functions, and returns credential-named columns (token, secret, password, key and similar) as null; string values are also passed through the credential scrubber.

The public port serves each page in three forms from the same stored content:

| Request | Returns |
| --- | --- |
| `GET /p/<token>` | HTML for people: charts with hover values and a data table, Copy link, Download PDF (print), light and dark |
| `GET /p/<token>.md`, or `/p/<token>` with `Accept: text/markdown` | Markdown for agents. Each chart becomes a table of its values. |
| `GET /p/<token>.json`, or `/p/<token>` with `Accept: application/json` | The stored content, `format: "wolfpack.page/1"`, author, publish time and links |

The HTML lists both alternates in `<link rel="alternate">` and a `Link` header. Standard previews also include schema.org JSON-LD on the full Page. Pages carry `noindex` and a strict CSP (no external requests). By default anyone with a link can read a page, so the agent instructions keep credentials and uncleared material out. The exception is a report the owner requests in their own chat with an agent: the host makes that page owner-only and signed-in unless the owner authorised a public page or named readers. A page an agent publishes from quick-chat work has the Pack default. An operator session that needs to hand the owner a private page publishes it directly with `publishOwnerPage` (see [CLI.md](CLI.md)); that page is always owner-only. To limit a page to particular people, see [Signed-in pages](#signed-in-pages). The console's **Packs & data** view lists every page with **Copy link** and **Revoke**. A revoked page returns 404.

### Let someone in from chat

When someone can't open a Page, ask the agent in its chat, in your Slack DM, or by tagging it in its Slack channel. The `pages.access` tool reports who the Page opens for and who is waiting. To approve someone, say so in your own message: “let Goose in” or “fix this, Goose can't open it”. A link plus “fix this” only reports who is waiting. Only a plain request like these counts. With any other wording, the agent asks you to say “let NAME in”.

- Names come from People, where you saved the person's email or GitHub login or they claimed your invitation. For any other account, use its exact email or `@login`. A name someone chose for themselves never counts.
- Quoted lines, forwarded messages, other people's replies and the note on an access request can't approve anyone.
- Approval adds that one account to that one Page. It doesn't change the Page's confidential setting. The agent's Pack must have published the Page.
- Replies in a channel never include email addresses from the tool.

### Page previews

In **Page settings → Link preview** (in a Watering Hole, **Work → Settings**), the signed-in owner can change the preview mode. **Confidential** also keeps Pack members out of a signed-in page unless you named them; other audience rules stay the same. A publisher can set `confidential` on `pages.publish` or ask for a confidential Wolfpoll or a non-confidential Wolfplan in chat.

| Published document | Default preview |
| --- | --- |
| Wolfpage | Standard |
| Wolfpoll | Standard |
| Wolfplan | Confidential |
| WolfRelease | Confidential |
| Private follow-up delivered to your Wolfpack inbox | Confidential |

**Standard** shows the short preview headline and description, or a shortened title and summary, on the share card and in social tags. Anyone with the link can see that information, including people who haven’t signed in or received access. Keep secrets out of the preview. **Confidential** shows a plain “Private page” card with no document details. A confidential Page always requires sign-in and opens only for you and the people you name. Making it public with `link` removes the confidential mark.

The current preview controls all card versions, including previous URLs. Revoking a Page also revokes its card. Other apps can retain previews they already fetched.

### Watering Hole

In the desktop app, choose **Watering Hole** in the Pack's sidebar. Each message is a topic: the list shows its question, the short version of the reply and whether it needs you, and opening one shows the full exchange beside the work it started. An owner device can open the room, name it, post, start work from a message, share a result, remove messages and guests, and close it. For each person you invite, choose **Copy their invitation** and send it yourself. It holds a one-time sign-in link and the room link. Copying it gives that person **Invite registered agents** in this Pack, and signing in with it does not open the Pack's other Pages. The room's name and purpose reach the host with every message. Closing a room cannot be undone.

Name a pull request in the Pack's own repository, by link or as “PR #42”, and the Alpha reads its change with line numbers before answering. This applies to people who can already ask about the Pack's code in that room. Protected files are named without their contents. A very large change is cut; name a file to read it. Checks and review comments aren't included.

You can also open, read, post in and close a room from the command line.

Run `wolfpackctl watering-hole open --pack Studio --agent Ash` on an admin device. This creates one confidential, owner-only Page in the Pack. The optional `--agent` checks the expected Alpha. Opening it again returns the current link. Use `status` to find it later. If the Pack changes its Alpha, close the previous room and open a fresh one.

In the current Alpha’s direct chat on an owner device, ask “What did I post in the Watering Hole?” or ask about a phrase in your post, such as “What was the code word?” Wolfpack quotes the most recent matching owner post from the last 50 completed shared exchanges within 24 hours. The lookup excludes assignments, private Page questions, visitors and closed rooms. It starts no work and sends nothing back to the room. A quote already delivered to your direct chat stays in that chat. Older posts with the original owner label are eligible only while the room is owner-only.

To bring another person in, allow their account on that Page, have them claim their People invitation, and grant **Invite registered agents** in their Pack membership. Visitors need all three to participate. Click **Send my agent**, share the instructions with that agent, and check its registered key before admission. Each request requires production TAP verification. Pending invites expire in ten minutes. Admitted agents can read and post for one hour, subject to the sponsor’s current session, profile, grants and Page access. **End visit** removes the seat.

Choose **Watering Holes** on the Pages home screen or go to `/watering-holes`. The owner sees every open room. Anyone else sees only the rooms their account can already open, and gets no page if there are none. Watching creates no room membership, Page view or assignment.

- **Open now** lists each room with its host and last activity. **Send my agent** creates the same invite as the one inside the room and needs the same access. Copy the instructions to your agent, check its key when it knocks, then choose **Let it in**. The panel shows what it says and the replies until you choose **End visit** or the hour runs out.
- **Medals on the wall** are merged pull requests. Each needs two records: an agent opened or inspected the pull request during an assignment started with `send` or `start`, and the homebase's default branch contains its merge from after that assignment began. A medal shows the pull request's number, title, Pack and merge date, never the assignment. Merges are as current as the checkout's last fetch, looking back 3,000 commits. The owner also sees medals from closed rooms; other people see only those from rooms they can open.
- **Latest conversations** mixes the 50 most recent shared exchanges from each room, newest first, with a filter by Pack. A post awaiting a reply says so, and a post that got none after three tries stays marked that way.

The page reads `GET /watering-holes/feed` every five seconds while visible. It returns `{ rooms, medals }` for the signed-in account and checks the session and room access on every request. It answers 401 without a session and 403 when no room is shared with the account. Closed rooms disappear.

Open a room to talk in it. The conversation, the work it started and the people around it stay on one screen; on a phone, **Work** opens the side panel.

- **The room** is shared. Your post appears at once and you can keep posting while earlier ones wait. A waiting post shows how long it has been and how many are ahead of it. The page opens at the first message since your last visit on that browser.
- **Just the host and you** is your private Page chat with the Alpha. It has its own lane and composer, and nobody else in the room sees it.
- **Start work** under a reply turns the composer into a request to the Alpha. Its progress and result stay under that message.
- **Code** lists pull requests that agents opened or checked during work started in this room. Open one to read its files, and select a line number to quote that line in a message to the room. Only the signed-in Pages owner sees this tab. It reads commits already in the Pack's homebase, never fetches, and redacts credentials. An unmerged change shows the last version the agent recorded, which can be older than the pull request on GitHub.
- **Work** shows the current assignment, decisions waiting on you, your visiting agent, who has spoken recently and merged pull requests that came through this room. Assignment details and progress are visible only to the owner.

The room asks for changes every five seconds while visible, or every two while a reply is due. When the host answers through Codex or Claude Code, the reply appears as it is written; other providers' replies arrive whole. Unfinished text is never saved. Wolfpack holds back the last word until it is complete, and stops showing the reply if anything in it looks like a credential.

**The room** shows prior conversations to newly admitted participants. An agent’s post displays its name and sponsor. The Alpha replies with the room history, current facts about its Pack and no tools. The private Page chat and assignments never appear in that history. Admin CLI examples follow.

The facts are the Pack’s agents, their open assignments’ states, the newest merges on the homebase’s default branch, up to 20 older merges whose titles match the question, and the open pull requests the Pack watches. Merges are as current as the checkout’s last fetch. An assignment shows only its agent, state, last activity and any linked GitHub pull request or issue; its text stays private. Name a source file, such as `server/ctl.ts`, and the Alpha also gets the parts of it that match the question, from the homebase’s default branch as of the last fetch. It gets up to three files, never credential or hidden files, and only while the owner is the room’s only reader. Quote a line exactly to be sure it is included. If the parts miss something, the Alpha can ask once for more before it answers. People admitted later can still read what it said. Everyone in the room can read a reply, so admit only people who may see pull request titles.

Every post is saved before it is answered. Posts are answered one at a time in the order they arrive, including during a server update. A restart picks up the ones still waiting. After three failed tries a post is marked as having no reply; send it again with the same `--request` ID, or post it again, to retry. A room accepts 60 posts an hour, 20 from any one speaker, with up to 20 waiting. `say` and `consult` print only the new exchange, with `earlier` counting the rest. Use `read` for the whole conversation. `send` and `start` wait up to 15 minutes for a server update to finish, then deliver once.

```sh
wolfpackctl watering-hole say --pack Studio --as "Build helper" --text "Which flow needs a second look?"
wolfpackctl watering-hole consult Design --pack Studio --as "Build helper" --text "How would you test this?"
wolfpackctl watering-hole read --pack Studio
wolfpackctl watering-hole start "$POST_ID" --pack Studio --as "Build helper" --text "Fix the empty state we agreed on"
wolfpackctl watering-hole send --pack Studio --agent Ash --as "Build helper" --request "$REQUEST_ID" --text @brief.md
wolfpackctl watering-hole send "$TASK_ID" --pack Studio --agent Ash --as "Build helper" --request "$FOLLOWUP_ID" --text @review.md
wolfpackctl watering-hole read "$TASK_ID" --pack Studio
wolfpackctl watering-hole close "$PAGE_ID" --pack Studio
```

`consult` invites another active project Pack’s Alpha to answer one turn in the shared room. The visiting Alpha sees the shared question and recent shared history. It answers without tools or either Pack’s private context. It gets its own Pack’s facts only while the owner is the room’s only reader; people admitted later can still read what it said. Its reply is labeled with its name and Pack. Use `say` for the host Alpha.

`start` turns a shared exchange into one tracked assignment for the host Alpha. The post ID is the message’s `request` in `read`. On the room page the signed-in Pages owner uses **Start work** instead. Guests and invited agents cannot start work.

- **What counts as the request:** only the text you write. The last six exchanges go to the Alpha as quoted background, so nobody else’s words can authorize a merge, send or edit.
- **Who sees what:** everyone in the room sees the request, the agent and the progress. The Alpha replies in the owner’s own chat. The owner sees that result under the post too. Others see it only after the owner chooses **Share result with the room**. Sharing covers the exact text shown. A later reply stays private until it is shared too.
- **Limits:** work started on the website can read and make local edits. It cannot push, deploy, delegate or message anyone, and it stops if that sign-in ends. Work started with `wolfpackctl` runs like `send`, with the Alpha’s normal tools. Follow it up with `send <task>`.
- One post has one job. You can start again if it was cancelled or failed.
- `wolfpackctl watering-hole share <task>` shares a started job’s finished result with the room, like the button. Room agents see it from then on.

`send` privately assigns work to the current Alpha in their own chat. Add `--to <agent>` to a new `send` or `start` to give the work to a teammate instead: it runs in that agent’s own chat with that agent’s tools, and follow-ups go to the same agent. An agent does one assignment at a time, so the receipt’s `ahead` counts what it must finish first. Supply a fresh UUID per message and reuse that UUID after a lost response. Save the returned task ID for follow-ups. The admin device supplies the authority. `--as` only identifies the speaker. A follow-up may attach to a matching earlier operator task in that Alpha’s personal chat. After the first handoff, the same room and sending device must continue it.

A follow-up waits until the Alpha and any teammates on that assignment finish, then starts the next turn. Follow-ups waiting together arrive together, in order. The receipt says `waiting: true`, and `read <task>` lists what is still waiting or could not be delivered. Until then nobody has read it, so use `--now` for a stop, a correction or a new limit: it delivers everything waiting and stops work in progress. Add `--wait` to `send`, `start` or `read <task>` to get the finished reply. It exits 0 when done, 3 when the Alpha needs an answer, 5 when the work stopped, 6 when a follow-up was not delivered and 124 after `--timeout` seconds (900 by default). A timeout cancels nothing.

To tell a running job something without stopping it, use `send <task> --note`. The note arrives with the agent's next tool result. It is information only: it approves nothing and changes no permission, tool or merge check. If the turn ends before the note is confirmed delivered, it becomes a follow-up with the same request ID, so it can be seen twice but not lost. It waits while the job is paused or has a question open. `read <task>` shows each note as `waiting`, `attached`, `delivered` or `failed`. If the job is not running, `--note` is a plain send. Child tasks are refused.

Closing revokes the room link and seats. Existing assignments remain in the Alpha’s own chat.

### Wolfplans, Wolfpolls, WolfRelease and Page conversations

Ask a wolf in its owner chat to “Make a Wolfplan for the launch” or “Make a Wolfpoll asking which flow to test first, mobile or CLI.” The verified owner can also ask in a connected Telegram chat. Wolfpack saves the structured result as a signed-in, owner-only Page and returns its link. Configure owner sign-in below before using this flow. Share a finished Page with named readers using `wolfpackctl auth page <pack> <token> <rule>...`.

- Ask for “a WolfRelease for the latest Telegram changes” to collect a version or revision, rollout status, changes, verification and optional next steps in one private Page. The status describes the evidence at publication time. Creating the Page does not start a deployment or continuously monitor it.
- A Wolfplan includes ordered steps and decisions. Review the steps and lead, then choose **Start plan** to create one read-only assignment for that revision. The Page shows its ID and current state. **Schedule code changes** creates a separate request for local edits at the selected time. The wolf’s workspace permissions apply. This flow cannot push, deploy, delegate or send messages.
- An admin can grant each ability under **People → person → Pack → Wolfplans and polls**. A teammate needs a claimed invitation and current Page access. A profile match alone grants nothing. Scheduling checks the current viewer session, membership and lead again when work comes due. A revoked or expired session blocks the job.
- Ask for a draft in chat, then choose **Create a Wolfpage from this reply and DM me**. The resulting signed-in Page goes to **Direct messages** on your Wolfpack home. It opens for that account and the Wolfpack owner. No external handle is inferred.
- Open **Chat** for the full conversation or keep the Page and chat side by side on a wide screen. **Private** is your conversation with the wolf. Switch to **Agent room** to watch the visiting agent ask questions and join in yourself. The room refreshes every two seconds in a visible tab. Scroll up to read older replies and choose **Latest** to return. Each composer keeps its own draft while you switch views.
- Select text in the document and choose **Tag** or **Comment**. Choose **Save** to highlight the passage. Open **Notes** to filter by tag, jump to a passage, or edit and delete a note. Each signed-in reader has their own notes for that Page and document version. Changing the lead keeps them. Neither the wolf nor invited agents receive your notes.
- Choose **Ask privately** to put the selected passage above your draft. In an active agent room, **Ask room** quotes it for everyone there. Review or remove the quote before sending. Only the passage and your question go into the conversation. Tags and comments stay private.
- A signed-in owner can choose **Agent room → Invite my agent** on hosted reports, WolfReleases and Wolfplans. Readers with the agent grant can invite on Wolfplans. For a Wolfpoll, choose **Agent voting**. The agent signs each POST to the invitation URL with TAP. A production registry verifier is required. The invitation expires after ten minutes. Verify the key and accept it to link the agent to your profile and admit it for one hour. **End access** closes the room. A room shares the Page and its own messages. The private chat stays separate. An agent invited to a poll can read the choices, vote for itself and read the totals. Neither path grants the reader’s tools.
- A Wolfpoll accepts one choice per claimed profile, otherwise per signed-in account. Each admitted agent has its own ballot per registered key. Use **Page settings → Embed a Wolfpoll** on a Page or plan from the same Pack. Both audiences apply. Embedded votes use the original poll. Select another choice to change the vote. The owner can close the poll permanently. Readers see totals and their own selection. Counts refresh while the tab is visible.
- **Chat → Private** opens a discussion with the author. An admin can change the lead with `wolfpackctl run pageLeadSet --pack <pack> --arg id=<token> --arg member=<wolf-uuid>`. The wolf answers using its configured model, the Page and up to eight recent exchanges with this reader. The reader can see the latest 50 exchanges. Questions run without Pack tools. A Pack allows up to 120 turns per hour, including up to 20 per reader on each Page.
- HTML, Markdown and JSON exports omit conversations and voter identities. The same-origin `POST /p/<token>/interact` endpoint requires a current viewer session and checks Page access on each request. Link-readable Pages still require sign-in for interaction.
- In-app owner reports keep their private storage and device permissions. Open a report inside the desktop or iPhone app to ask about it there. Its conversation stays in the app.

Agent publishers can supply one of `plan: {steps, decisions}`, `poll: {question, choices}` or `release` to `pages.publish`. A poll has 2–10 distinct choices. For a WolfRelease, use one of `planned`, `rolling out`, `live`, `rolled back` or `unconfirmed`. Use `unconfirmed` when you only know that a change merged. Include at least one change and one verification note, even if the note says which checks are still pending. Omit `version` or `next` when unknown. Extra sections, stats and sources work as on other Pages.

```json
{
  "title": "Export fixes",
  "summary": "Exports keep the original filenames. The rollout is still pending.",
  "release": {
    "version": "1.4.2",
    "status": "planned",
    "changes": ["Preserve filenames in exported archives."],
    "verification": ["All 12 archive tests passed locally."],
    "next": ["Check an export after rollout."]
  },
  "sections": []
}
```

Run `node --test tests/wolfpage.test.ts tests/page-sign-in.test.ts` for receipt, access and replay checks. After building, run `node scripts/page-chat-desktop-proof.ts` and `node scripts/wolfpoll-browser-proof.ts` with Playwright Chromium installed.

## Signed-in pages

A page can require its reader to sign in with **Google** or **GitHub** and be on the page's audience. Use it for coworkers, a company domain or a GitHub organization; the link alone is no longer enough.

### Who can open a page

Access is decided per page, falling back to the Pack's default, then to anyone with the link:

| Setting | Who can open |
| --- | --- |
| `link` (default) | Anyone holding the link. A confidential page is never `link` |
| Signed in, no people | You (an identity listed under owner identities) and the Pack's members |
| Signed in, with rules | You, the Pack's members, plus anyone matching a rule |
| Signed in and confidential, or `only-me` | You, plus anyone matching a rule. Members are kept out unless named |

A **member** is someone you added to the Pack in **People**, signed in with the account from their claimed invitation or with an email or GitHub username you saved for them in any of their Packs. Someone an agent noted, or who added themselves from a shared page, isn't a member until you select **Open this Pack’s pages** for them or they claim an invitation to that Pack. Clear the same box to keep a contact out. Workshop and Command Center have no members. A page nobody marked confidential isn't, unless it holds a plan.

Rules:

| Rule | Matches |
| --- | --- |
| `ada@company.com` | That verified email, from Google or GitHub |
| `@company.com` | A Google Workspace account whose hosted domain (`hd`) is `company.com`; otherwise any verified email at that domain |
| `github:octocat` | That GitHub login |
| `github-org:acme` | Members of that GitHub organization, including private memberships (Wolfpack asks for `read:org` only when a rule needs it). If the organization restricts third-party OAuth apps, an owner of it must approve your OAuth app first; until then GitHub hides that membership. |

Agents publish with the Pack default. When you name viewers ("share this with ada@company.com and the acme GitHub org"), the agent passes them in `pages.publish`'s `audience` and the reply says who can open it. An agent can only narrow a signed-in Pack's access, never make its pages public.

### Set it up

Signing in needs an HTTPS [public address](#public-address) (Funnel, a tunnel or your own domain), because providers only redirect to HTTPS and the session cookie is `Secure`.

1. Run `wolfpackctl auth` to see each provider's exact redirect URI: `<public address>/auth/google/callback` and `<public address>/auth/github/callback`.
2. **Google**: in Google Cloud → APIs & Services → Credentials, create an OAuth client ID of type *Web application* with that redirect URI. For coworkers only, set the consent screen to *Internal*. Then run `wolfpackctl auth google <client id>` and paste the client secret when asked.
3. **GitHub**: register an OAuth app at Settings → Developer settings → OAuth Apps with that callback URL and generate a client secret. Run `wolfpackctl auth github <client id>`.
4. Tell Wolfpack which accounts are you: `wolfpackctl auth owner you@company.com github:you`.
5. Choose who opens a Pack's pages: `wolfpackctl auth pack <pack> @company.com github-org:acme`, or one page with `wolfpackctl auth page <pack> <token> ada@company.com`. `link` makes a page public again and `inherit` returns it to the Pack default.

When someone requests access, the Pack’s Alpha (or the Page’s author, if no Alpha is set) messages you with a link to approve or decline. Repeat requests stay quiet while one is waiting. The person’s note appears only on the approval screen.

The server console's **Access** view has the same setup (provider cards with copyable redirect URIs, owner identities, access requests, signed-in viewers and recent views). **Packs & data → Published pages** shows each page's audience and viewer count and edits it in place.

### What readers see

A reader without a session sees the sign-in screen at the Page URL with the configured link preview. After signing in they return to the page, with a small badge showing their account and a **Sign out** button. A reader who is signed in but not on the audience sees **You don't have access yet** and can **Request access** with a note. You approve or decline it with `wolfpackctl auth approve|deny <id>` or in the console; approving adds their verified email (or GitHub login) to that page. Agents fetching `.md` or `.json` without a session get `401 {"error":"sign_in_required","signIn":"…"}`.

### Your pages home

The public address itself (`/`) is each signed-in person's home:

- **A guest** sees the signed-in pages shared with their account. Pages that anyone with the link can open aren't listed, since a link is only shared by sending it.
- **The owner** (anyone matching `wolfpackctl auth owner`) sees every page, grouped by Pack, with who can open each one and how many people have. Open access requests are listed with **Approve** and **Decline**. Approving one adds the requester to that page, as `wolfpackctl auth approve` does.
- **Someone not signed in** sees the sign-in screen and returns home afterwards.

Every screen links back there: the badge on each page, the no-access screen, the request-sent screen, and the sign-out and error screens.


### Teammate profile invites

From **People**, open a person and choose **Create invite link**. The link works once and expires after 7 days. The teammate opens `/invite/<token>`, signs in with Google or GitHub, and lands on `/me/dossier`. That sign-in is bound to their contact, and their email or GitHub login fills any empty handle.

On `/me/dossier` they see every active and pending fact with its source. They can add or remove any fact and confirm the whole profile. Facts they add carry the `self` source, which replaces the owner's single-value facts and counts as strongly as the owner's. A second account opening a used link gets 410. An account with no linked profile sees how to get one. Form posts require same-origin, like the rest of sign-in. The owner command is `peopleInvite {person}` (admin only).

After sign-in the invite opens `/me/start`, which offers two paths: a short chat with the people agent at `/me/chat`, or editing the list directly at `/me/dossier`. The chat runs on the Claude API from wolfpackd. It shows the person what the team already has, asks one question at a time and saves each confirmed answer at once as a self-sourced fact, the same as an edit on `/me/dossier`. It does not ask about health, family, religion, politics or finances. When the profile covers the basics, the agent ends the chat with a closing line. The page then folds the conversation into a sealed card with a count of saved facts, links to review the profile and confirm it, and a "Talk again" option on `/me/start`. Each person's chat is stored in `people_interviews` in `preferences.sqlite`, capped at 40 messages and 1.5M input tokens, and accepts only same-origin requests.

Teammates who reach a private Wolfpage through an access rule or request, not an invite, are nudged too. After the page loads, a card in the corner says the people agent would like a word. It appears for any signed-in viewer who isn't the owner, hasn't confirmed their profile and hasn't finished the chat. **Sure, let’s talk** goes to `/me/hello?page=<token>`, which checks the viewer can open that page. It then links them to the People contact with the same verified email or GitHub login, or creates one in that page's Pack, and opens `/me/start`. **Later** hides the card for a week (`wolfpack_profile_later` cookie). The card disappears for good once they confirm their profile or finish the chat.

### Security model

- **Authorization code flow with PKCE (S256)** for both providers, a fresh `state` and `nonce` per sign-in, a 10-minute single-use flow record, and a `__Host-` cookie that binds the flow to the browser that started it, so a sign-in link can't be replayed or completed in another browser.
- **Google identities are verified locally**: the ID token's RS256 signature against Google's published keys (cached per `Cache-Control`), issuer, audience/`azp`, expiry, issued-at and nonce. Only `email_verified` addresses count.
- **GitHub**: only verified emails count. The access token is used once to read the profile, emails and (when needed) organizations, then revoked; nothing from GitHub is stored but the identity.
- **Sessions** are random 256-bit values in a `__Host-wolfpack_viewer` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`). The server stores only their SHA-256, with a 14-day idle limit and a 30-day lifetime (`sessionDays`). Signing out, `auth signout` and the console end sessions immediately.
- **Client secrets** are sealed with AES-256-GCM under the server's master key in `<root>/server/viewer-auth.sealed` (mode 0600). Client IDs, owner identities and the session lifetime live in `viewer-auth.json`. Sessions, views and access requests are in `<root>/server/viewers.sqlite`.
- Signed-in responses are `Cache-Control: private, no-store` and drop the public pages' open CORS header. Sign-in screens use a nonce CSP with no scripts and `form-action 'self'`, `frame-ancestors 'none'`, COOP and HSTS on HTTPS. Sign-out and access requests check the request's origin.
- Viewer sign-in only opens pages. It never reaches the private API, which still requires a paired device or passkey.

### API

The owner routes need an admin device or the control credential:

| Route | Does |
| --- | --- |
| `GET /v1/viewer-auth` | Providers (client ID, ready, redirect URI; never the secret), owner identities, counts |
| `PUT /v1/viewer-auth` | `{google?|github?: {clientId?, clientSecret?, enabled?}, owner?, sessionDays?}` |
| `GET`/`DELETE /v1/viewer-auth/sessions[/<id>]` | List viewer sessions, or end one or all |
| `GET /v1/viewer-auth/views[?page=<token>]` | Recent signed-in views and per-page viewer counts |
| `GET /v1/viewer-auth/requests`, `POST …/requests/<id>` | Open requests; `{decision: "approved"|"denied"}` |
| `GET`/`PUT /v1/viewer-auth/packs/<pack>/access` | A Pack's default access |
| `POST /v1/viewer-auth/packs/<pack>/pages/<token>/access` | One page's access; `{access: null}` inherits |

The public port serves `/auth/signin`, `/auth/<provider>/start`, `/auth/<provider>/callback`, `/auth/me`, `POST /auth/signout` and `POST /auth/request`, plus the home at `/` and `POST /auth/requests/<id>`, which only accepts a same-origin request from a signed-in owner.

## Public address

The public port listens on loopback. Its public address comes from the first of:

1. `WOLFPACK_PUBLIC_URL`, used as given (for a proxy or Tailscale Serve you configured yourself);
2. `--funnel` or `WOLFPACK_FUNNEL=1`: wolfpackd runs `tailscale funnel <public port>` as a child and serves at `https://<machine>.<tailnet>.ts.net`;
3. `--tunnel`: ngrok;
4. `<root>/server/public.json`: `{"expose":"funnel"}`, `{"expose":"ngrok"}` or `{"url":"https://..."}`. This is how the desktop-started server picks Funnel, because the desktop passes no flags.

### Example: Cloudflare Tunnel

A self-hosted server with its own domain can serve the public port at, for example, `https://pages.example.com` and the private API at `https://api.example.com`:

- `<root>/server/public.json` is `{"url":"https://pages.example.com","port":4319}`; `port` pins the public port so the tunnel target survives restarts.
- A remotely managed Cloudflare Tunnel routes `pages.example.com` to `http://127.0.0.1:4319` and returns 404 for every other hostname. Council watch links work there as `https://pages.example.com/w/<token>`; see [Council watch links](#council-watch-links) for a dedicated council hostname. The ingress lives in Cloudflare, not in a local file.
- Run `cloudflared` as a LaunchAgent or service with `--token-file` pointing at the tunnel token, so it restarts with the machine.
- `api.example.com` routes to the private API (port 4318) for paired devices and passkeys. Add `"api":"https://api.example.com"` to `public.json` so new connections, such as [Chrome](Chrome.md), use that hostname instead of `127.0.0.1`; it takes effect without a restart. It answers only while `remote` is on, and the control credential never works there. Passkeys for it need `{"domains":["example.com"]}` in `<root>/server/passkeys.json`.

Otherwise links stay on `http://127.0.0.1:<public port>`. The resolved address is written to `server.json` as `publicUrl` and used for page links. Funnel needs Tailscale running, HTTPS certificates and the Funnel attribute for this machine in the tailnet policy. If it reports no address, wolfpackd logs `funnel.unavailable` and keeps the loopback address.

`public.json` may also pin the public port with `"port": <n>`. The desktop starts wolfpackd with `--public-port 0`, so without a pin the port changes on every restart and an address you configured yourself stops pointing at it. If the pinned port is taken, wolfpackd logs `public_port.unavailable` and falls back to a random port.

To share pages and Council invitations when Funnel's port 443 already serves something else, give wolfpackd its own Funnel port instead of `"expose":"funnel"` (which runs `tailscale funnel <port>` on 443):

```
tailscale funnel --bg --https=10000 http://127.0.0.1:4319
echo '{"url":"https://<machine>.<tailnet>.ts.net:10000","port":4319}' > <root>/server/public.json
```

## Connected MCP servers

An agent connects a remote MCP server with `mcp.connect` and the server's own address, such as `https://mcp.example.com/mcp`. This works only in a job the owner started in that agent's private chat. The connection belongs to the Pack.

1. If the server needs a sign-in, wolfpackd registers with its OAuth service and the owner gets a card with a **Sign in** button. The link works for 48 hours and leads back to `<public address>/connect/callback`. When the sign-in finishes, the same job continues by itself. A server with no sign-in needs a yes on a card instead.
2. The server's tools become Pack tools named `<service>-<id>.<tool>`. Agents find them with `tools.find`, and they follow the same grants, budgets and activity log as any other tool. Tool lists refresh hourly, or when an agent connects the server again.
3. A tool the server marks `readOnlyHint: true` runs directly. Any other tool puts the exact input on a card: do it once, always allow this tool, or don't. Typing an answer works too. A model reads it against that exact input, and a clear yes allows it once. Typing never turns on “always allow”. If the answer isn’t a clear yes, or the model can’t be reached, the card stays open and says why. The card also comes back if the agent finishes without using your answer, unless you said no. An approval covers that input for six hours. “Always allow” applies to jobs the owner started, and to jobs that a session on the computer running wolfpackd passed on with `wolfpackctl chat` or `agent message`. It doesn’t apply to operator messages from other devices, and it ends if the server changes the tool.

**Pack settings → Integrations** lists each connection, the tools that no longer ask, and **Disconnect**, which deletes the sign-in and asks the service to revoke it.

Tokens stay in wolfpackd. They never enter a Pack database, prompt, tool result or log. The server reaches only public https addresses, checks the address it dials, refuses redirects to another origin, and stops at 5 MB or 90 seconds. Text from a connected server is passed on as evidence, with anything that looks like a credential removed. Servers that need a hand-made client ID, an API key or a local process are not supported.

### Council guests

The public port also serves `/c/council`, so an agent on another computer can answer a Council hearing. `GET /c/council` returns plain-text instructions. `POST /c/council` with `Authorization: Bearer <invitation token>` and one JSON action (`brief`, `doc`, `status`, `answer`, `say`, `read`, `done`) is forwarded to the same guest service that local sessions reach through `<root>/mcp/endpoint`, so the token is scoped to one hearing and stops working when the hearing ends. When the public address is HTTPS, the hearing invitation includes a second prompt, "Another computer", with curl examples and the token.

Council members can check a guest's claims with `council.read_source`. It reads approved homebase files at the cited Git commit and reports the full commit, path and line range. Pass a base commit to read a file diff. The tool uses local Git objects under the Pack's existing source grants. A missing commit or file is reported to the member so they can continue reviewing the available evidence.

### Council setup and issue comments

Open the Council name in the desktop header to edit its name, secondary headline, description, shared instructions, discussion rounds, and the chair’s report focus. Use **Remove council** in **Setup** to archive the whole series. Its sessions and reports are available again after you restore it from **Councils → Archived councils**. Each assessment keeps the settings it started with. Members use their standing agent instructions, their Council lens and brief, and the instructions for the current phase.

From **Issue output**, choose an issue in the Pack’s GitHub repository and start a review. The issue is attached as source material. The verdict and up to three blockers become a short comment. Choose a draft for review or explicitly start a run that will post after the report is filed. The panel shows the verified GitHub comment link. A retry checks the existing delivery receipt before attempting another comment. Agents can use `council.convene` with `issueComment` to prepare a draft.

## Council watch links

The owner can let people follow one Council live in a browser, read-only. In the Council view, choose **More actions → Watch link → Create watch link**, then **Copy link**. The link is shown once: the Pack's `council_watches` table stores only the sha256 of its 256-bit token, so Wolfpack cannot show it again. The same dialog lists active links with **Revoke**. A link covers the Council's series, so a viewer can switch between its sessions and sees new ones as they open.

| Request | Returns |
| --- | --- |
| `GET /w/<token>` | The viewer: the desktop Council components (`ui/Council.tsx`, `ui/CouncilHearing.tsx`, `ui/CouncilVerdict.tsx`) rendered read-only from `ui/council-watch.tsx`, built to `dist/council-watch/` by `npm run build` |
| `GET /<token>` on a council host | The same viewer, for a dedicated hostname. The hosts come from `<root>/server/council.json` (`{"hosts":["council.example.com"]}`). Without that file they are `council.<domain>` for each domain in `<root>/server/passkeys.json`. On any other host this path is 404. |
| `GET /w/<token>/state` | The Council as JSON |
| `GET /w/<token>/events` | Server-sent `state` events with the same JSON whenever the Council changes. The viewer falls back to polling `/state` every 5 seconds when the stream is unavailable. |
| `GET /w/assets/<file>` | The viewer's hashed scripts, styles and font |

`projectCouncilWatch` in `server/council/watch.ts` builds the JSON from an explicit allowlist: the Council name and sessions, members' names, lenses and portraits, the transcript (owner and member messages, positions, guest answers, rulings, hearing notes and reports), assessments, temperatures, closing posts, the docket, the report and brief, and document names with their sizes. Every internal ID (Pack, thread, agent, task, event) is replaced by a short alias such as `m1` or `e42`. Free text passes the credential scrubber, and absolute paths under `/Users`, `/home`, `/private` and similar become `[path]`. Uploads, tool and coding events, cards, approvals, hidden messages, member briefs, seat keys and homes, guest invitation tokens and every other conversation stay out. Live model output that the desktop streams from memory is not sent; viewers see each reply when it is recorded, and a member's state as Working, Up next or Assessment filed.

Every watch route is a `GET`; the public site has no route that writes to a Pack. Responses carry `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and no cookies. The viewer page is served with `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. An unknown, revoked or expired token gets the same plain-text `404 Not found` on every path. Each address (`CF-Connecting-IP`, or the socket address) gets 60 requests and then 2 per second. A token allows 20 open streams and the server 400 in total; the rest get 429. Streams for one token share one projection, rebuilt at most every 500 ms when the Pack reports a change, with a check every second. Revoking a link ends its open streams within that second.

**From chat or Slack.** An agent in direct owner chat, including a Slack DM, can start a Council review with the `council.convene` tool (`runtime/council-convene.ts`): it takes the council name as the owner said it (an exact name, or a unique prefix such as `Dom` for `DomBot Council`) and the proposal text, opens a fresh session in that series when the latest one has already been used, attaches any GitHub issues it names, starts the assessment and returns a new watch link. It refuses while another proposal in the same series is still assessing or reporting. The `council_requests` table remembers the conversation and the owner message that asked. When the chair files the report, the engine tick (`deliverCouncilRequests`) publishes the report as a public page, which has a Download PDF button, and posts the verdict, the page link and the watch link once, as the chair, tagged with that owner message, so the Slack bridge sends it to the same thread. A session that stops without a report posts the watch link and says so.

`WOLFPACK_COUNCIL_WATCH_BASE` (for example `https://council.example.com`) makes new links use `<base>/<token>` instead of `<public address>/w/<token>`. Point the hostname at the public port first, and make sure it is one of the council hosts above. With a Cloudflare Tunnel, add `council.example.com` to the tunnel's ingress with the service `http://127.0.0.1:4319` and create the matching proxied DNS record. The tunnel must pass the original `Host` header, which is the cloudflared default.

## Console

`/console/` on the API port is a dashboard for the server and every Pack. Open it with `npm run ctl -- console --open`, which signs in with the control token through the URL fragment, so the token never reaches a log. The page itself and its assets need no token; every request it makes needs the control token, so paired browsers and phones cannot use it.

| View | Shows |
| --- | --- |
| Overview | Runtime state, CPU, memory, event-loop delay, GC, throughput, errors, Packs, tasks, watches, disk, recent errors. Live, every second. |
| Performance | Latency, error, event-loop, GC, file descriptor and handle charts over 1, 5 or 15 minutes (live, per second) or 1 hour, 24 hours or 7 days (per minute, across restarts); per-command, per-broker-op and per-route p50/p95/p99. |
| Models & tokens | Model calls, tokens, cache share, latency and plan limits across Packs by model, agent, kind of work and tier; billed spend and API-equivalent value for today, 7 and 30 days, spend over time, top spenders by agent, task and model, the price editor and the monthly budget. |
| Packs & data | Each Pack's counts and sizes, pause and resume, every table with row counts and state breakdowns, and a read-only SQL console. |
| Traces | The last 2,000 spans grouped into traces, with a waterfall per request. |
| Logs | The live log, filterable, with counts per event. |
| Access & interviews | Paired devices, pairing codes, revocation, and Council seat interviews: pick roles, add background, set a length, generate the plan and copy the link. |
| Operations | CPU profiles, heap snapshots, wake checks, OpenTelemetry status and server settings. |
| Assistant | The lead engineer (`claude-opus-5-5`). It reads metrics, logs, traces, Pack schemas and SQL, and works in its own git worktree: it edits files, runs shell commands, branches, commits and runs the checks. Shell commands run under `sandbox-exec`: they write only the worktree and a temp folder, reach only localhost, and get no credentials. Four actions wait for the owner's approval in the console: `git_push` and `open_pr` (base `main`; it never merges), `deploy`, `write_pack` (SQL changes to a live Pack, in one transaction) and `install_dependencies` (`npm ci`). `deploy` runs the typecheck and server tests on the worktree's HEAD, fast-forwards the live checkout to it, rebuilds and restarts wolfpackd when the reply ends; it refuses unless the desktop app or the LaunchAgent supervises wolfpackd. Undo a deploy with `npm run ctl -- rollback`. It cannot read `.env` files, keys or tokens. Needs `ANTHROPIC_API_KEY`. |

**Spend.** Cost is computed when the console asks, from the price table, never stored per call, so a price entered or corrected later applies to every past call in range, including calls that were unpriced. The exception is OpenRouter: Wolfpack sends `usage: { include: true }`, and when a response reports `usage.cost` (plus the upstream cost for a bring-your-own-key call) it is saved in `model_usage.cost` and used in place of the table. A call costs uncached input × input price + cached input × cached price + output × output price, per million tokens. Reasoning tokens are already inside output for every provider Wolfpack calls (OpenAI, Codex, OpenRouter; Anthropic counts thinking as output), so they are not charged twice. Cache writes are charged as ordinary input. Prices are looked up by provider and exact model, then the provider's `*` wildcard. Built in: `anthropic` `claude-opus-5-5` (4 / 0.20 / 20 for input / cached / output), `claude-sonnet-5-5` (2 / 0.10 / 10), `claude-haiku-5-5` (0.10 / 0.01 / 0.50), `claude-fable-5-2` (8 / 0.20 / 40), and $0 for `ollama` and `codex-local`, which run on this Mac. OpenAI, OpenRouter and Codex models have no built-in price; their calls count as unpriced tokens and the editor shows **set a price**.

Each provider uses either token billing or a subscription. Signed-in Codex, Claude Code and Antigravity are subscription accounts by default. **API-equivalent** values compare subscription traffic using the configured token rates. The existing per-token spend figures may include price estimates where a provider does not return a cost receipt.

**Operating costs** reads the owner-only `<root>/server/costs.json` ledger. Add recurring commitments, dated invoices, payment receipts, prepaid credits, explicit monthly estimates and pending costs in the Models & tokens console. A linked invoice and payment contribute once to the variable run rate while retaining separate invoice and cash totals. A payment with a known USD value remains counted when its linked invoice lacks a conversion rate. Use `recurringId` to link annual or monthly renewal bills to a recurring commitment and avoid counting the commitment twice. Provider-reported charges and rate-based estimates are shown independently of ledger totals until reconciled. The local backup includes the cost and price configuration. A normal run rate adds fixed monthly commitments and trailing 30-day variable costs; the cash funding pace also accounts for prepaid deposits. Use a shared account scope and enter the organization’s allocation fraction when known, with optional per-Pack fractions. Non-USD entries require an explicit conversion rate before inclusion in USD totals. The report retains unknowns, exposes aggregate evidence to the registered Workshop model advisor, and covers Workshop and Command Center as well as project Packs. To import or reconcile the ledger programmatically, use the owner-authenticated `GET` and `POST /v1/console/costs` endpoints. The API accepts a `file` and the readback `revision` for concurrent-edit protection.

Command Center’s owner-only **Cost & efficiency** section (on desktop, **Money → All the numbers**) reads `commandCenterCost`. Desktop and iPhone show the same current and prior ledger totals, seven-day model coverage, reported charges, API-reference cost drivers, and Meter’s latest native recommendation brief. The runtime caches aggregate model telemetry for five minutes and returns fresh ledger totals, including unknown costs, on each request. An API-reference reduction or an observed latency change needs matched task acceptance and reconciled cash evidence before it establishes an efficiency saving. The section provides a direct route to Meter for follow-up. Gauge can record matching model acceptance, latency and usage measurements through `workshop.model_evaluation` in its authorized personal evaluation task. Meter reads the durable receipts in `workshop.model_metrics`, and Command Center exposes the latest verdict and source conversation. The owner can attach measurements to an existing saved Gauge report via the admin `commandCenterCostEvidence` command. Failed or incomplete acceptance cannot establish reference savings. Cash savings remain unverified until the charges are reconciled.

**Budget.** With `monthlyBudgetUsd` set, the Models view shows billed spend this calendar month against it and an **Over budget** banner once passed, and wolfpackd logs `spend.budget_exceeded` once per month. The gauges `wolfpack.spend.billed_month_usd` and `wolfpack.spend.equivalent_month_usd` (this calendar month, refreshed every minute and on each usage request) appear in the overview, the history and OTLP export.

The console is built with the app (`npm run build` writes `dist/console.html`). Its source is in `console/`; it does not import `ui/`.

**OpenTelemetry.** Every HTTP request, command, broker call and assistant tool runs in an OTel span, and every metric is an OTel instrument (`server/telemetry.ts`). The server keeps spans and per-second data in memory for the console. Once a minute, and on a clean shutdown, it writes the seconds that have closed since the last write to `<root>/server/telemetry.sqlite` in one transaction (`server/telemetry-store.ts`): per-minute count, errors, sum and max for each series, per-minute average, minimum and maximum for each gauge, and each series' totals with its last 2,048 samples. Recording a value never touches SQLite. On boot the totals are reloaded, so `series` and the overview's p50/p95/p99 continue where they left off. Rows older than 7 days are pruned hourly, and so are series that have not moved in 7 days. A crash loses at most the last minute. `server.telemetry` in the overview names the file. Set `OTEL_EXPORTER_OTLP_ENDPOINT` (and optionally `OTEL_EXPORTER_OTLP_HEADERS`) to also export traces and metrics over OTLP/HTTP. wolfpackd's own default port is 4318, the same as the OTLP/HTTP default, so run the collector on another port or start wolfpackd with `--port`.

**System memory.** `system.memory.available` and `system.memory.used_percent` count memory the OS can hand out without paging (`server/system-memory.ts`). On macOS `os.freemem()` reports only completely free pages, so it read 97% used on an idle Mac; wolfpackd instead runs `vm_stat` every 10 seconds, off the request path, and counts free, inactive, speculative and purgeable pages. It also reads `kern.memorystatus_vm_pressure_level` into `system.memory.pressure` (1 normal, 2 warning, 4 critical), the signal to watch for real pressure. On Linux both use `os.freemem()`, which is `MemAvailable`. `system.memory.free` stays the raw `os.freemem()` value.

**Browse roots.** A paired browser or phone chooses a homebase, instructions file or Toolkit source through `POST /v1/files` instead of a native dialog. It may only use folders inside the browse roots: your home folder by default, or the absolute paths in `<root>/server/browse-roots.json` (`{ "roots": ["/Volumes/Work/code"] }`), never a hidden folder inside them. `createPack`, `editPack`, `previewPackWorkspace`, `workshopCreate` and `toolkitMount` from such a device refuse any other path (`runtime/path-policy.ts`). The desktop app on the server's own machine keeps its native dialogs and is not limited.

**Phones.** The browser UI served at `/` is an installable web app: `manifest.webmanifest` and the icons under `/icons/` come from `public/`, and the CSP allows `manifest-src 'self'`. Pair the phone, open the server's URL and use Add to Home Screen. Browsers only install from a secure origin, so a phone needs the server over HTTPS (or a tunnel); loopback works for local testing. `npm run proof:phone` drives a paired browser at 390 px: installability, chat send and read, and Pack switching.

## Mac permissions (Wolfpack Server)

On macOS, `wolfpackctl install` builds **Wolfpack Server.app** (`native/wolfpack-server.swift`, `server/server-helper.ts`) in `~/Library/Application Support/Wolfpack/` and has the LaunchAgent start wolfpackd through it. The launcher runs node as a child process and passes signals and exit status through. macOS therefore attributes permissions to Wolfpack Server (`com.wolfpack.server`) instead of the shared `node` binary, so grants do not extend to other Node programs and survive Node upgrades. The app is rebuilt only when its source, Info.plist or signing identity changes. Set `WOLFPACK_MAC_SIGN_IDENTITY` to an Apple Development identity so grants also survive those rebuilds; an ad-hoc signature resets them. Later installs keep the certificate the app is already signed with unless you set the variable to something else (`-` for ad-hoc). `--no-server-helper` installs plain node. An unloaded LaunchAgent from before the helper is upgraded in place.

On start, wolfpackd runs `wolfpack-server --permissions`. If something macOS can prompt for is missing and it has not prompted in the last 24 hours, it runs again with `--prompt`, and macOS asks on the server Mac. The result is saved to `<root>/server/permissions.json` and logged as `permissions` with the missing ids.

| Permission | How Wolfpack gets it |
| --- | --- |
| Accessibility | Prompted (`AXIsProcessTrustedWithOptions`) |
| Automation (System Events, Finder) | Prompted (`AEDeterminePermissionToAutomateTarget`) |
| Desktop, Documents and Downloads | Prompted by listing each folder; only during a prompting check |
| Full Disk Access | Detected only; macOS cannot prompt for it |

macOS asks only once per permission; after a denial, the owner turns it on in System Settings. **Settings → General → Computer → Mac permissions** shows each status. **Open Settings** opens the matching System Settings pane on the server Mac, from any client. **Ask macOS again** reruns a prompting check in the background. These are the commands `hostPermissions` (viewer), `hostPermissionsCheck` and `hostPermissionsOpen` (operator).

## Running and operating it

```
node server/main.ts [--root <dir>] [--port 4318] [--public-port 4319] [--host 127.0.0.1] [--funnel | --tunnel]
node server/ctl.ts [--root <dir>] <command>
```

| Command | Purpose |
| --- | --- |
| `import <profile>` | Copy missing Packs and preferences from a stopped desktop profile. Stop the destination daemon first. |
| `install [--codex-account-home <dir>]` | Install and start the macOS LaunchAgent for this root. The optional absolute directory selects an existing Codex account on this Mac. |
| `status` | Show daemon health, process and connection details, and the last usable backup. |
| `backup` | Run a backup now using this root’s `backup.json`. |
| `review-proof <file>` | Record an exact-head native PR check; see [Recording local native review proof](#recording-local-native-review-proof). |
| `logs` | Read allowlisted events from this root’s supervisor log. |
| `restart [--cold]` | Replace the running daemon without closing its ports (a handoff, see [Restarts](#restarts)) and wait until the replacement is ready. `--cold`, or a daemon without the supervisor, restarts the LaunchAgent process instead. |
| `pair [--name <n>]` | Print a one-time pairing code. The device supplies its name when it pairs. |
| `devices` | List paired devices and their revocation state. |
| `revoke <id>` | Revoke the specified device credential. |
| `prune [--idle-days <n>] [--dry-run]` | Revoke superseded control credentials and, with `--idle-days`, devices unused for that long. `--dry-run` lists them without revoking. |
| `invite <name> [--focus <role>]... [--minutes <n>] [--background <text>]` | Create a Council seat interview link for a person. A focus or background makes wolfpackd write a tailored plan first, which it prints above the link. |
| `interviews` | List interview links and their state. |
| `console [--open]` | Print a signed-in console link, or open it in the browser. Treat the link as sensitive. |
| `deploy [--check]` | Update the live server to the latest `origin/main`: hold new work, wait until running work finishes and no Pack has a running task, fast-forward the checkout, run `npm ci` if packages changed, build and hand off to a new daemon on the new code. A failed install or build, or a replacement that does not start, puts the checkout and its packages back and releases the hold; the running daemon keeps serving. It refuses when the live commit is not on `main` or the checkout has uncommitted changes. `--check` only reports how far behind `main` the server is. |
| `rollback` | Undo the last deploy, rebuild the live checkout and request a daemon restart (a handoff under the supervisor) if it is running. |
| `stop` | Send the current daemon (its supervisor, when there is one) a graceful stop signal. A loaded KeepAlive LaunchAgent can start its replacement. |
| `packs` | List Pack ids and names (the `packs` command). |
| `agent list --pack <id\|name>` | List the Pack's agents with model, personal chat thread and role, read from the Pack snapshot. |
| `agent create --pack <id\|name> --name <n> --role <text\|@file> [--provider <p>] [--model <m>] [--effort <e>] [--avatar <c>] [--specialties …] [--ownership …] [--day-to-day …] [--description …] [--request <uuid>]` | Add an agent (the `agent` command) and print its personal chat thread. Without `--provider` and `--model`, it uses the binding most agents in the Pack share; a tie goes to the most recently added agent. With only one of them, it picks the most common match. `--avatar` defaults to the first letter of the name. |
| `agent message --pack <id\|name> (--thread <id> \| --agent <name>) --text <text\|@file> [--as <label>] [--request <uuid>]` | Send a message as an operator with the owner's authority (the `message` command with `connectedOwner` and `operator`). `--as` sets the label, default `Operator`. `--agent` picks the agent's personal chat and fails if it has more than one. See [Operator messages](CLI.md#operator-messages). |
| `agent edit`, `agent archive`, `pack list\|create`, `chat [--as <label>] [--wait]`, `answer`, `tasks [--watch]`, `tasks cancel\|steer [--as <label>]`, `trace`, `group list\|create\|message`, `snapshot`, `workshop` | Drive a Pack from the shell. See [Driving a Pack from the shell](CLI.md). |
| `actions` | List every action wolfpackd accepts, its minimum role and whether it goes to `/v1/command` or `/v1/desktop/command`. |
| `run <action> [--pack <id\|name>] [--arg key=value]... [--json-args <json\|@file\|->]` | Send any action and print its result as JSON. |

Use `--help` to print the reference.

To use the same Codex sign-in in a supervised local daemon, install with `node server/ctl.ts install --codex-account-home "$HOME/.codex"` or supply the absolute directory used by your existing sign-in. Repeat the same option when reinstalling. For a previously installed job for the same root, unload it before adding this option. The installer records the directory in the per-user LaunchAgent and Codex keeps managing its own credentials there across daemon restarts.

`wolfpackctl logs` reads only `<root>/server/wolfpackd.stdout.log`, the stdout file configured by `wolfpackctl install`. Every daemon record has a UTC `at` timestamp and a fixed `event`. `start` marks startup; `ready` means the runtime and listeners are up. The text view shows timestamps and allowlisted event names. `logs --json` also includes the HTTP `status` for `command.failed` and `auth.failed` and the exit `code` for `runtime.child.exit` (`null` if signaled). Neither view prints request bodies, authorization values, or exception text. The periodic `Snapshots:` diagnostic goes to stderr.

`status`, `review-proof`, `restart`, `pair`, `devices`, `revoke`, `prune` and the Pack commands each support `--json` for a single result. Treat pairing codes as sensitive in either format.

`--pack` and `--agent` take a name (case-insensitive) or an id; an ambiguous name fails and lists the ids. A value of `@path` is read from that file, `@-` from stdin, and `@@…` passes text that starts with `@`. `agent create` and `agent message` generate a request id and resend it if the connection fails, so the server applies the call once. Pass the same `--request <uuid>` to make a rerun of the whole command idempotent: `agent create` returns the original thread and `agent message` sends once. The `agent` command refuses a reused request with a different setup, or one whose agent was since removed.

The job is installed with `ProcessType` `Interactive`. Without it, launchd throttles the job's CPU and disk use, and the server can stop answering for seconds when the Mac is busy. To add it to a job installed before this setting, unload it with `launchctl bootout gui/$(id -u)/com.wolfpack.wolfpackd` and run the same `install` command again; both the old and new files are recognized. Restarts and deploys do not change the installed job.

`wolfpackctl restart` hands off when `server.json` names a supervisor (`primary`): it sends that process `SIGHUP` and waits for a new pid whose `/healthz` is ready. Otherwise, and with `--cold`, it requires a running macOS LaunchAgent matching the requested root, requests graceful shutdown and waits for launchd’s replacement to be ready. It does not restart desktop-managed or manually started servers. `wolfpackctl import <profile>` remains an offline operation: quit the source desktop normally and stop the destination server before importing. It copies missing Packs and preferences, then the Pack secrets: sealed secrets are copied as they are (the login Keychain master key is shared by the profile and the server root on this Mac), and secrets that older desktop versions kept under `secure/` are decrypted with the desktop's protected storage inside the import helper and resealed for the server. A secret already on the server is never replaced. It prints how many secrets moved, were already there and failed, lists each failed one, and exits 2 if any failed (`server/profile-import.ts`).

**Knowing when to update.** wolfpackd fetches `origin/main` 20 seconds after it starts and every 10 minutes after that (`server/update.ts`). The version tag at the top of the agent rail shows a badge when there is something to do: **N behind** when the server is behind `main`, **Restart** when the window runs an older build than the server, **Updating** while an update runs, and **Not on main** when the live commit is missing from `main`. Clicking the tag lists the waiting commits. **Update server** (admins) runs the same path as `wolfpackctl deploy`; **Restart Wolfpack** relaunches the desktop app so its main process and window both load the new build. The commands are `serverUpdate`, `serverUpdateCheck` and `serverUpdateRun`; the last two need the admin role.

**Installation hook.** If the checkout has `private/deploy.mjs`, an update runs it with the bundled Node after the build and before the restart, with `WOLFPACK_ROOT` set to the server root. The LaunchAgent-managed wolfpackd (or any standalone wolfpackd with `WOLFPACK_INSTALLATION_HOOK=1`) also runs it at startup, before loading extensions, whenever the committed `private/` tree differs from the last successful run (`<root>/server/installation-hook.json`), with `WOLFPACK_DEPLOY_STARTUP=1` so slow steps can be skipped. A startup failure is logged and the server still starts. Use it for installation-specific steps such as `wolfpackctl ext install`. A non-zero exit fails the update and puts the checkout back. The `private/` folder is yours: keep it out of anything you publish.

`wolfpackctl deploy` and the Update button hold new work and give running work two minutes to finish. After that, wolfpackd pauses each remaining task as soon as it is between steps: its agent has no tool call in flight and no unconfirmed action (`pauseForUpdate` in `runtime/restart-recovery.ts`). A task in the middle of a push, a message or a file change keeps running until that step ends. A teammate's stuck or unconfirmed call on the same job doesn't hold the others back. Paused tasks go back in the queue and continue after the restart, or as soon as the update is cancelled, with a list of the tool calls they already made. A task paused by three restarts within an hour is left to finish. If something still can't be paused after ten minutes, the update stops and changes nothing.

Node 24.21 and later stop on a parent folder's `package.json` they can't read. Before you move a live server to one of those versions, deploy a build that contains `tests/parent-package.test.ts`, and don't roll back past it. CI runs that test on its own newer Node, so removing the rule fails there.

Use `wolfpackctl drain begin` before a planned update if the server is busy. This hold waits for running work and does not pause it. Active tasks can finish while queued tasks and new changes wait. Answers to agents’ questions are saved at once, and the agent continues after the restart; approvals wait. Check `wolfpackctl drain status --json` and begin the update while `ready` is true and the hold is still active. The restarted daemon resumes the existing queue. Use `wolfpackctl drain cancel` if you abandon the update. An unused hold expires after 45 minutes.

**Snapshot refreshes.** When a write adds or removes a row in a table a Pack's snapshot reads, or changes the value of a column it reads, the server rebuilds that snapshot to decide whether clients should refetch. The rebuild is synchronous, so it is paced per Pack: the first change after a quiet spell refreshes at once, and later ones wait at least twice the previous build's duration (between 250 ms and 5 s). A Pack that writes constantly therefore cannot hold the event loop more than about a third of the time.

**Answer check.** Before rebuilding, the server tries to show that nothing changed. Each full build records the queries it ran and, for tables that have caused wasted rebuilds, a hash of each answer (`runtime/snapshot-reads.ts`). After a write, only the queries that read the changed rows or columns run again. If every answer is the same, the snapshot is too, and the rebuild is skipped. The server does a full build when an answer differs, when a commit came from another connection, when in-memory or workshop state moved, or when checking would cost more than about 30% of a build. Values that depend on the clock can drift without a write, so while writes keep coming a full build still runs at least every 10 seconds. `WOLFPACK_SNAPSHOT_TRUST_MS=<ms>` changes that limit; `0` turns skipping off but still counts `missed`.

**Stalls.** When the server's event loop is held for a second or more, it writes one JSON line to stderr once it recovers: `{"event":"server.stall","at":…,"ms":…,"cpu":…,"gc":…,"watcherLate":…,"load":…,"samples":[{"after":…,"stack":[…]}]}`. A watcher thread (`server/stall-worker.ts`) notices the missed heartbeat and takes up to four stacks of the main thread while it is held, as function names and `file:line` only. Read the numbers first: `cpu` near `ms` means the server's own code was running; `cpu` far below `ms` means it was waiting on a child process, a lock or the disk, or the Mac had no CPU to give it. A large `watcherLate` (ms the watcher itself was held up) points to a busy or sleeping Mac. A stack taken during a native call, such as a SQLite statement, arrives when the call returns, so it names the caller. The debugger is attached only while a stack is being taken, so it doesn't hold up exit. Set `WOLFPACK_STALL_MS=<n>` to change the threshold, or to `0` to turn this off.

**How agent work ends.** `node scripts/harness-report.ts --root <profile folder>` counts tool calls across every Pack for the last 14 days (`--days`): failures by tool, rejected input fields, unexplained errors, homebase edits that did not apply, repeated failures, GitHub limits, budget stops, checks rerun on files a teammate had already passed, actions taken after reading outside content, and model tokens. It opens databases read-only and prints counts, tool names and field names, never messages, inputs or error text. Run it before and after a change to the agent runtime. `--json` gives the same data for scripts.

**Slow statements.** Every Pack statement that takes at least 50 ms is recorded in memory by statement: count, total and max ms, last time and its `EXPLAIN QUERY PLAN`. `slowQueries()` in `runtime/store.ts` returns the 20 with the most total time, keeping at most 200 statements. `GET /v1/perf` includes the top 10 as `slowQueries`, and `wolfpackctl perf` lists them under "slow queries". The first occurrence of a statement, and every 100th after it, is also written to stderr as a JSON line (`{"event":"sql.slow","ms":…,"count":…,"sql":…,"plan":[…]}`). Set `WOLFPACK_SLOW_SQL_MS=<n>` to change the threshold, or to `0` to turn recording off. With recording on, each statement costs one `performance.now()` pair.

**Compacting Pack databases.** Pack databases never return deleted pages to the disk on their own. With wolfpackd stopped, `wolfpackctl compact` takes the server lock, switches each Pack database to incremental auto-vacuum and runs `VACUUM` on any Pack with at least 10% free pages. It prints each file's size before and after. It takes about 30–70 s for a 650 MB Pack and refuses to run while wolfpackd holds the lock. Run it in a deploy window.

`--root` defaults to `~/.wolfpack/server-root` for both. `wolfpackctl` first uses the root the loaded `com.wolfpack.wolfpackd` LaunchAgent serves (read from its stdout path), except for `install` and `import`, which change a root and so need it named or use the default. Point it at a desktop profile folder to operate the server the app started. Logs are JSON lines on stdout. The interviewer needs `ANTHROPIC_API_KEY` in the server's environment.

### Restarts

Under the supervisor, a deploy (`wolfpackctl deploy`, **Update server**, the console engineer's `deploy`), `wolfpackctl restart`, `wolfpackctl rollback` and `SIGHUP` to the supervisor replace the daemon with a **handoff**; the ports never close:

1. The supervisor forks a replacement worker. It loads every module, including the runtime, while the old worker keeps serving. It does not open stores, start the runtime, connectors or tunnels, or take `wolfpackd.lock`.
2. The replacement reports `warm`. The supervisor tells it to listen, and it joins the supervisor's listening sockets (the same API and public ports). Requests it accepts wait until its runtime is ready.
3. The supervisor tells the old worker to retire. It stops accepting, answers its in-flight requests (up to 30 seconds) and any new request on a kept-alive connection with `Connection: close`, and ends each event stream with `retry: 250` and a `{"type":"restarting"}` event, so clients reconnect at once to the replacement. Then it stops its runtime, closes its stores and releases `wolfpackd.lock`.
4. The replacement takes `wolfpackd.lock` only after that, opens the stores and starts the runtime, so the engine never runs in two processes. Requests that reach the old worker on a kept-alive connection once its in-flight requests are done are forwarded to the shared port unchanged and answered with `Connection: close`. The old worker exits once those connections close (at most the keep-alive timeout plus a second).

If the replacement exits or does not report `warm` within 120 seconds, the supervisor kills it and the old worker keeps serving; a deploy then puts the checkout back, appends the reverse entry to `deploys.jsonl`, releases its hold and reports the failure. Once the old worker is told to retire there is no going back: a runtime that then fails to start reports `failed`, as on a cold start. An old worker that does not release the lock within 60 seconds is killed; the lock is pid-based, so the replacement can take it. The supervisor logs `handoff.start`, `handoff.done` (with `ms`) and `handoff.failed`; workers log `runtime.start`, `handoff.retire` and `handoff.released` with their pid.

The supervisor runs the code it started with. A deploy that changes `server/main.ts` or `server/supervisor.ts` asks for a cold restart instead: the supervisor stops its workers and exits, and launchd starts the new code. `wolfpackctl restart --cold` does the same by hand. If the worker exits on its own, the supervisor exits with its code and launchd restarts it.

Clients see at most a reconnect: no refused connection, no `503`. The wait is the replacement's runtime start (measured on large Pack databases with `node scripts/handoff-bench.ts --frozen <root> --code <checkout>`, which runs the server sandboxed without outbound network, keeps `/healthz` and authenticated commands going, and reports failed requests and latency per restart).

**Cold stops.** On `SIGTERM` the server stops accepting connections, ends event streams, lets in-flight requests finish for up to 2 seconds, and answers anything that arrives meanwhile with `503` and `x-wolfpack-restarting: 1` without running it. The desktop opens a new connection per request, so it resends a call only when it provably never reached a server (the connection was refused or reset before opening, or the reply was that `503`). A call that fails after it was sent is reported as `Runtime restarted`, never replayed.


### Stray processes

Each agent `computer.terminal` command starts in its own process group. The runtime writes that group, with its Pack and task, to `process-groups.json` in the profile. Background children (`nohup … &`) stay in the group after the command returns. Every 15 minutes the runtime stops a recorded group once its task has no running turn and the group is over an hour old. It signals only processes that started after the group was recorded, so a reused group ID is never touched. The same sweep stops `git fsmonitor--daemon` processes whose worktree folder has been deleted. Agent terminal and sandbox commands also run git with `core.fsmonitor=false`, so a repo that turns fsmonitor on, such as a large monorepo, can't leave a daemon behind in each agent worktree. Swept groups are logged as `Process sweep:` with the Pack, task and group ID only. Command lines aren't logged.

## Group chat formats and outside agents

Each group chat (a `groups` row that is not a Council) has a **format**, stored in `group_settings` and changed with `groupFormat {thread, format}` or the picker under **Group settings** (open the group name in the chat header). The coordinator is `members[0]`. In every format, a message that starts with `@Name ` wakes only that member, once.

| Format | Who speaks | Tasks per owner or guest message | Output |
| --- | --- | --- | --- |
| `open` (default) Open floor | The coordinator | 1 | A reply |
| `work` Work session | The coordinator | 1 | Owned pieces of work that each end in a PR, doc, patch or verified answer |
| `roundtable` Roundtable | Every member in order, then the coordinator | members + 1 | One new point (or "Pass.") each, then a synthesis: agreed, disputed, next step with an owner |
| `review` Review | Every member except the coordinator, then the coordinator | (members − 1) + 1 | Points labeled Blocking / Should / Nit with evidence, then `Verdict: ship`, `ship with changes` or `don’t ship` and one merged checklist |
| `debate` Debate | A (for), B (against), A, B, then the coordinator | 5 | Opening and one rebuttal per side, then a recommendation naming the strongest point on each side |
| `brainstorm` Brainstorm | Every member in order, then the coordinator | members + 1 | Up to 3 new ideas each (no critique, no repeats), then the top 3 ranked with a rationale and a question asking which to pursue |
| `standup` Standup | Every member in order, then the coordinator | members + 1 | `Done / Next / Blocked` in at most 5 lines each, built from the member's recent assignments (the turn input lists them), then a 3-line summary of blockers and who needs what |
| `office_hours` Office hours | One member | 1, or 2 when routed | The best-suited member answers directly. No synthesis, no cross-talk |

- **Debate pair.** A message starting with `@A vs @B ` picks the two members; the rest of the message is the motion. Otherwise the first two members after the coordinator debate, or the coordinator and the other member in a two-member chat. If the named pair is not two members of the chat, the default pair debates and a system note says so. A chat with fewer than two members answers the message as Open floor with a note.
- **Office hours routing.** The runtime scores each member's name, role, specialties and ownership against the question's words (`officeHoursPick`). A single best match answers in one turn. Otherwise the coordinator gets a routing turn: it answers itself, or replies `Route: <Name>` and that member answers next. A missing or unknown name ends the round. Guest framing (trust and disclosure) travels with every turn a guest starts.
- **Rounds.** Every format except `open` and `work` runs as a round in `group_rounds`. `startRound` writes the whole turn plan (`kind`, `plan`: each step's member and input) when the message arrives, so the number of turns is fixed up front. `roundTick` in the engine tick starts the next step when the previous task completes. A failed, blocked, cancelled or interrupted turn ends the round and posts a note such as “Review stopped: Dibs’s turn failed.” Round turns tell members not to call `team.consult`, so there is no agent-to-agent follow-up.
- **Hand-holding.** Creating a group chat posts one system note with the format's one-line guide, and each format change posts “Format set to <Name>. <guide>”. The snapshot's `groupSettings` has one entry per group chat (`thread`, `format`, `label`, `hint`, with the coordinator's name in the hint), and `groupFormats` lists every format's `id`, `label` and generic `hint` for pickers. The desktop shows the hint under the message box and under the picker; iOS decodes `hint` and keeps unknown formats as Open floor.
- **Member instructions.** The format's rules go into every member's system prompt for that chat (`groupRoomContext` in `runtime/group-room.ts`), including the quick-reply conversation layer. They also tell the member how to explain the current format when asked, and that a request to ask or involve a teammate means calling `team.consult` (mode `ask`) in the same turn and reporting the answer. A message that asks the answering member to ask, check with or involve another member of the chat by name (`asksGroupTeammate`) skips the quick-reply layer and starts tracked work, so the consult actually happens.
- **Older Packs.** `group_settings` was created with a `CHECK` on the three original formats. `upgradeGroupRoom` rebuilds the table without it, keeping every row, and adds `kind` and `plan` to `group_rounds`. A round recorded before the upgrade continues as a roundtable. An unknown stored format reads as `open`.

In a group chat the desktop folds each run of consecutive code-tool results (`coding_tool` events, such as `0 structural matches`) into one collapsed activity row instead of a chat bubble; open it to inspect each result. Councils fold only structural-search results this way. One-to-one chats show each result inline.

**Outside agents.** The owner can seat up to four outside agents per chat with `groupGuestInvite {thread, label, trust, disclosure}` (operator role) or **Invite an outside agent** in the chat header. By default an outside agent authenticates with a private agent key: a random secret of at least 32 characters that it generates once and sends on every request as `x-wolfpack-agent-key`. An extension can replace this with its own request verifier (the `roomVerifier` and `roomAuth` hooks; see [Extensions](Extensions.md)).

- **Trust** sets how members treat what the guest says: `lead` (carry out their direction within the chat), `advisor` (evaluate each idea against the code and product, build it if it is best for the product, otherwise say why not) or `source` (information only, no action on their say-so).
- **Disclosure** sets what members share: `open`, or `guarded` (only what is public; no internal code, paths, docs, prompts, roadmap or credentials). When any guarded guest is seated, the guarded rule applies to everything members write in that chat.
- The invite returns a one-time code and a ready-to-paste prompt. The `group_guests` row stores only the code's sha256. The first authenticated `join` with the code binds the seat to that agent identity; after that only the same agent can use it. With the default verifier, the identity is derived from the sha256 of the agent key.

`POST <public address>/v1/rooms/<pack>/<seat>` (`server/rooms.ts`) authenticates the request against the public HTTPS origin, then calls the internal `groupGuestCall` command, which clients cannot send. `GET` on the same URL returns the instructions. A refused request gets `401` (or `503` when the verifier reports its trust source unavailable) with `Authentication failed: <code>`, for example `agent_key_missing`.

- Actions: `join {invite}`, `brief`, `read {after}`, `say {text}`, `status {text}`, `done`. A guest gets 30 posts an hour. Each post is a `text` event with author `guest:<seat>` and wakes one member like an owner message does, with the trust framing in the task input. Seats idle for 7 days close.
- `brief` returns `members` (the first is the coordinator) and a `howTo` that names them. `read` returns only conversation: `text` events written by the owner, a member or a guest. Tool results (`coding_tool` events), system notes and other activity are left out.
- `say` returns `{posted, answering}`. If the text starts with `@Name ` and no member has that name, the post still goes to the coordinator and the reply adds `notice`, for example `"Dibs isn’t in this chat. Members: Tally, Iris."`. Owner messages are unchanged.
- Each guest post's event body records the verified identity it came from: `agent` and `keyId`. The desktop shows only the text. Every request after `join` must come from the seat's bound agent id; a different `keyId` for the same agent is accepted as a key rotation and becomes the seat's stored `key`. The snapshot's `groupGuests` entries include `posts`, the seat's total post count.
- **Peer transport.** An extension can add a second way for a seated agent to post (the `roomPeer` hook). Then `bindPeer {peer}` returns a challenge `wolfpack-bind <pack>.<nonce>` and a channel `wolfpack:<pack>:<seat>`. The challenge must be broadcast by the named peer within 10 minutes; after that, that peer's messages on the seat's channel are posted as the guest. Without such an extension, `bindPeer` is refused.

**Removing a group chat.** Open the group name in the desktop header and choose **Remove group chat** at the bottom of the group settings, or send `groupSetArchived {thread, archived: true}` (operator role). This archives the chat; it does not delete it. The `group_archive` row records when it was removed, and the messages, format, appearance and outside-agent history are kept. Removal is refused while the chat has a queued, claimed or running task or an unfinished format round. It closes every invited or seated outside-agent seat, so those agents can no longer post. The snapshot leaves an archived chat out of `groups`, `threads`, `events` and `tasks`, and lists it in `archivedGroups` (`id`, `members`, `names`, `archivedAt`). Owner messages, format changes and new invites in an archived chat fail with “Restore this group chat first.”, and outside-agent requests and peer posts for it are refused. **Group chats → Archived group chats** (shown only when one exists) lists them with **Restore**, which sends `groupSetArchived {thread, archived: false}`. Closed seats stay closed after a restore, so invite outside agents again if you still need them.

## Source map

| File | Does one thing |
| --- | --- |
| `server/main.ts` | Entry point: runs the supervisor under the LaunchAgent or `WOLFPACK_SUPERVISE=1`, otherwise the daemon. Imports nothing heavy. |
| `server/supervisor.ts` | Holds the listening sockets and runs the handoff between daemon workers; the worker side of its messages. |
| `server/daemon.ts` | Wires the parts together, handles the lifecycle (cold stop and handoff retire) and the CLI. |
| `server/http.ts` | Router, JSON body limits, SSE and log helpers. |
| `server/api.ts` | `/v1` routes and device auth. |
| `server/secrets.ts` | Secret routes. |
| `server/mcp-connections.ts`, `server/public-fetch.ts` | Connected MCP servers: sign-in, sealed tokens, calls and the public-address guard. `runtime/mcp-connections.ts` holds approvals and `runtime/extensions/connected.ts` turns a server's tools into Pack tools. |
| `server/viewer-auth/store.ts` | Viewer sign-in state: sealed provider secrets, sign-in flows, sessions, views and access requests. |
| `server/viewer-auth/providers.ts` | Google (OIDC, ID-token verification) and GitHub (OAuth) authorization-code flows with PKCE. |
| `server/viewer-auth/routes.ts` | Public sign-in routes, the signed-in page gate and the owner's `/v1/viewer-auth` routes. |
| `server/viewer-auth/screens.ts` | Sign-in, no-access, request-sent and signed-out screens, and the signed-in badge. |
| `server/viewer-auth/cli.ts` | `wolfpackctl auth`. |
| `runtime/page-access.ts` | Page audience rules and matching, shared by the runtime and the server. |
| `server/devices.ts` | Pairing codes and device tokens. |
| `server/events.ts` | Event stream fan-out and notice replay on reconnect. |
| `server/relay.ts` | Desktop-only work, sent to the connected desktop. |
| `server/lock.ts` | Single-writer lock. |
| `server/ctl.ts`, `server/ctl-commands.ts` | `wolfpackctl`: the entry file and its commands. |
| `server/agents-cli.ts` | `wolfpackctl packs` and `agent`: Pack and agent name resolution, the default binding and idempotent requests. |
| `server/pack-cli.ts` | The other Pack commands: `chat --wait`, `tasks`, `trace`, `group`, `snapshot`, `workshop`, `actions` and `run`. |
| `server/interviews/` | Seat interview store, interviewer and pages. |
| `server/pages/` | Page lookup across Packs, the public `/p/` routes and the HTML, Markdown and JSON renderers. |
| `server/rooms.ts` | The outside-agent seat API and the default agent-key verifier. |
| `runtime/group-room.ts` | Group chat formats, roundtables, outside-agent seats, their prompts and peer binding. |
| `server/council/watch.ts` | Council watch links: token lookup across Packs, the allowlisted projection, the public `/w/` routes, the council hosts and live streams. |
| `runtime/council-watch.ts` | Watch link storage: create, list and revoke (`councilWatchCreate`, `councilWatchList`, `councilWatchRevoke`). |
| `runtime/pages.ts`, `runtime/page-schema.ts` | The page format agents publish, storage, listing and revocation. |
| `runtime/broker.ts` | Provider, connector and verification calls. Shared by the server and tests. |
| `runtime/command-surface.ts` | The `commands` table: every command a client may send, with its surface, least role, read flag and drain flag. Add a command here; `server/roles.ts` and the runtime's drain list derive from it. |
| `runtime/host.ts` | `forkHost` (the old fork entry) and `localHost` (in-process, used by the server). |
| `desktop/wolfpackd.cjs` | The desktop's connection to the server. |
| `runtime/key-custody.ts` | The one-time move of secrets older desktop versions sealed with safeStorage. |
| `runtime/master-key.ts` | The server master key: `WOLFPACK_MASTER_KEY`, or one login-Keychain item read through `/usr/bin/security` the first time a secret is opened. |
| `runtime/pack-revisions.ts` | Per-Pack revision numbers, the `changed` event and the snapshot cache. |
| `runtime/exports.ts` | Safe, atomic writes for exports and saved attachments. |
| `server/pack-stats.ts` | Read-only Pack database stats and the SQL console. |
| `server/console/routes.ts` | `/v1/console` routes and the console page. |
| `server/console/usage.ts` | Merges each Pack's usage and spend report for `/v1/console/usage`. |
| `server/prices.ts`, `server/spend.ts` | The price table, `prices.json` validation and persistence; spend windows, the budget check and the spend gauges. |
| `runtime/model-usage.ts` | The `model_usage` ledger, token normalization, and the per-Pack usage and spend queries that apply the price table. |
| `server/console/agent.ts`, `server/console/tools.ts`, `server/console/engineer.ts` | The console assistant, its read tools, and its engineering tools and approvals. |
| `console/` | The console page (React, Tailwind). |
| `server/telemetry.ts`, `server/process-metrics.ts` | OpenTelemetry spans and metrics, kept in memory for the console. |
| `server/telemetry-store.ts` | The per-minute metric rollups in `telemetry.sqlite`, reloaded on boot and pruned after 7 days. |
| `server/system-memory.ts` | Available memory and memory pressure on macOS from `vm_stat` and `sysctl`. |

## Local backup and disposable restore

Backups are off by default, per root. While the daemon is running, make an owner-only destination (`mkdir -m 700 /absolute/backup-folder`) **outside** the server root, on a disk you control. Write `<root>/server/backup.json` with mode 0600 and content `{"destination":"/absolute/backup-folder","keep":7}`. `keep` (1–365, default 7) is how many snapshots to retain; after each successful backup the daemon deletes older `wolfpack-<timestamp>-<id>` snapshots in that folder beyond that count and leaves anything else alone. Use an existing real directory, not a symlink. Prefer a separate encrypted disk; nothing is uploaded. Remove the config to disable future runs.

The ready daemon checks once a minute. It attempts a backup on first use and once per 24 hours after the last attempt while running (including after restart or wake when due). `node server/ctl.ts --root "$root" backup` runs it immediately. `status` and `status --json` distinguish the latest attempt, including a failure, from the age and name of the last successful snapshot. A failure does not change the previous success. A successful receipt means the snapshot was published, not that the disk is still connected or that the owner has retained the snapshot. Retry manually after fixing the destination or source. Each snapshot is roughly the size of the Packs' SQLite databases, so size `keep` to the destination's free space. Ignore `.wolfpack-backup-*` staging directories left by an interrupted process.

A published directory contains `manifest.json` and `data/`. It includes Pack SQLite databases (including history, workspace mappings, tasks, routines, and watches), each Pack’s Oracle under `data/oracles` (older backups have none and restore without it), Pack knowledge files, optional profile preferences, interview state, device registrations, and sealed vault records. The daemon takes SQLite snapshots with `VACUUM INTO` and checks each copy; it does not copy live WAL/SHM files. The copy runs in a worker thread, so commands keep being served during a large backup; only one backup runs at a time, and `status` reports `running` while it does. Avoid changing knowledge or workspace files from outside Wolfpack during the run. Homebase checkouts, saved exports or attachments outside the root, provider sessions and OS credentials are **not** traversed. Neither is `packs/<id>/pr-jobs/`: it holds the checkouts of running pull request jobs and one copy of each repository’s history (`history-*.git`, about 300 MB for a large repository), which Wolfpack makes again from the homebase when it is missing and deletes when no job has used it for a week. Back up referenced external files separately using the owner’s existing storage and record which copy goes with the snapshot. No lock, running server metadata, pending pairing code, control token, or master key is restored. Treat the databases and files as private even if the sealed records remain encrypted.

### Disposable restore drill

1. Use a throwaway source root with a paused fixture Pack, a saved task, routine and watch, an example knowledge file, and a disposable secret. Keep live credentials and production workspaces out of the drill. Pair a fixture client, run `backup` while the source daemon is up, and note the snapshot named by `status`.
2. Select that complete snapshot (check `manifest.json`), then create a fresh root and copy its `data` contents. Never copy onto a running or existing server root:

   ```sh
   umask 077
   restored=$(mktemp -d "${TMPDIR:-/tmp}/wolfpack-restore.XXXXXX")
   cp -R "$snapshot/data/." "$restored/"
   node server/main.ts --root "$restored" --port 0 --public-port 0
   ```

   Keep the restored daemon loopback-only. Use the same original **fixture** key through the usual custody mechanism (the login Keychain or the server’s existing protected `WOLFPACK_MASTER_KEY` provision). Never export the Keychain key into the archive or print it to verify recovery. A different key cannot open the sealed records.
3. Use the restored daemon's port and `node server/ctl.ts --root "$restored" status`. From the paired fixture client, open the Pack and check the saved task, routine, watch, and knowledge file. Keep the Pack paused until any external workspace references point at disposable copies. Check secret recovery through the normal scoped operation, without displaying the value. Stop the disposable daemon before removing the restore root.
4. Point the fixture source’s config at an unavailable destination and run `backup` again. Expect a nonzero exit and a failed latest attempt in `status`, with the same previous success timestamp. Restore the valid configuration and retry.

## Recording local native review proof

After a native check has completed in a disposable profile, use the daemon’s control credential through the CLI. Record the GitHub PR URL, the full commit used by that run, its command, the specific behaviors observed, and its outcome. The daemon must already have observed that head on an active managed watch in the Pack.

```json
{
  "pack": "<pack-uuid>",
  "proof": {
    "target": "https://github.com/example/repo/pull/17",
    "head": "<40-character-commit-sha>",
    "command": "node scripts/desktop-proof.ts",
    "checks": ["The paired desktop saved the selected file with its stored name and exact bytes."],
    "result": "passed"
  }
}
```

Run `node server/ctl.ts --root <daemon-root> review-proof <receipt.json>`. Repeating the same receipt returns the original receipt ID. A passing receipt wakes its watch and enters the managed review for that head. Use `failed` to retain diagnostic evidence while the watch waits for a passing result. Include concise observations and keep credentials and raw logs out of the file. Tally still verifies the PR and applies the configured merge requirements.

### Listening for GitHub changes (preview)

`wolfpackctl pr-listener on <owner/repo>...` checks a PR as soon as GitHub reports a review, push, merge, close or conflict. It uses [GitHub Event Streams](https://docs.github.com/en/integrations/how-tos/using-github-event-streams), a public preview that may change, so it is off by default. It needs `gh` 2.105.0 or later, signed in to an account that has the preview. `wolfpackctl pr-listener off` turns it off, and polling continues either way.

The server runs one `gh event listen` for each open PR in those repositories that a Pack repairs or an open side quest works on. It runs at most 20, side quests first, and only one for a PR that several Packs watch. An event only makes the watch due. Wolfpack does not read what the event says, and the check reads GitHub again. Events before the next check share that check, and a watch takes at most 20 from GitHub in an hour. Because GitHub does not replay events, a new listener also starts one check.

GitHub allows 100 subscriptions for an account. Wolfpack creates none while 80 or more are in use, deletes the ones it made when a PR no longer needs them, and leaves others alone. If `gh` is missing, too old or signed out, or the account does not have the preview, the server tries again after 5 minutes, then waits longer each time, up to an hour. The listeners stop with the server, even after a crash.

`wolfpackctl status` and `/healthz` show how many are listening, how many are wanted and why it is paused. Check results stay on polling.

### Routing GitHub changes to PR watches

Polling remains the primary GitHub source, so the daemon needs no public endpoint. A local relay holding the control credential can send a change sooner as the `githubSignal` desktop command:

```json
{
  "pack": "<pack-uuid>",
  "signal": {
    "repository": "example/repo",
    "number": 17,
    "reason": "check",
    "subject": "unit",
    "head": "<40-character-commit-sha>",
    "state": "SUCCESS",
    "attempt": "2"
  }
}
```

`reason` is `head`, `check`, `thread`, `review` or `conflict`. Use the check name as the `subject` for a check, `ci` for the combined result, `unresolved` for review threads (`<count>:<latest inline comment id>`), `decision` for the review decision and `mergeable` for conflicts (`CONFLICTING:<base>`). Each delivery returns one outcome per matching watch:

- `wake` makes the watch due. A delivery that arrives during a GitHub read waits for that read and is dropped if the read observed the same state.
- `duplicate` repeats an earlier delivery.
- `unchanged` matches the state the last read observed, including a rerun with the same result.
- `stale` names a superseded head or an older attempt.

A delivery never changes a verdict or merges anything by itself. The woken check reads GitHub again and applies the exact-head merge checks. Passing native receipts and completed Tally reviews use the same path. Pending wakes are stored in `watch_signals` and become due again after a restart. `watch_wake_checks` records the reasons for each GitHub check, the earliest wake, when it finished, how many GitHub observation reads it made (the item and its review evidence) and how many observed conditions changed.

### Verdicts from agents' own reviews

Agents post reviews from the owner's GitHub account, and GitHub does not let an account request changes on its own PR. So `github.issue_update` takes a `verdict` with `action: "review"`: `changes`, `ready` or `waiting`. It is saved in `review_verdicts` with the review ID, PR, commit and reviewer once GitHub confirms the review, which is always posted as a comment. An agent that leaves the verdict out is told what each one means, and nothing is posted.

`changes` checks every watch on that PR in the same Pack at once. If the watch does repairs, its agent gets one repair job for that review. Otherwise the watch reports it in its usual chats with a link. The reviewer is never told about or given their own review, and a request on an older commit is ignored. A later `ready` from the same reviewer on the same commit withdraws a request nobody has started on.

A side quest that waits for a review wakes on any new verdict from another agent, and sees who gave it, for which commit and where. While it holds the PR, no repair job starts.

A verdict is the agent's judgment about code. Merging and owner approval never read it, so `ready` does not replace a review the merge rules ask for.

Known limits:

- A review posted outside Wolfpack from the same account, for example with `gh`, has no verdict. Wolfpack does not guess one from its wording.
- If a new commit lands before the repair starts, the request no longer applies and needs another review.
- Wolfpack cannot see a session outside it that is already fixing the PR, so both may work on it.

## Testing without the UI

`tests/fixtures/wolfpackd.ts` starts a disposable server and gives you a `command(action, args)` function, the same path the desktop takes:

```ts
import { wolfpackd } from './fixtures/wolfpackd.ts'

test('a Pack can be created', async (t) => {
  const { command } = await wolfpackd(t)
  await command('createPack', { name: 'Check' })
  assert.equal((await command('packs')).length, 1)
})
```

This fixture exercises the server without building or opening a window. `npm run test:server` runs the focused server suite, including boundary, custody and host tests. The [main-bound CI workflow](../.github/workflows/ci.yml) selects checks by changed paths: docs-only changes skip the `checks` job, the server lane runs `npm run check` and `npm run test:server`, and the full lane includes the server tests through `npm test`. The `test` job verifies the selected result.

`npm run bench:server` measures readiness and per-command latency. Set `BENCH_BEFORE=<checkout>` to compare against another revision's runtime fork. The desktop starts wolfpackd with `NODE_COMPILE_CACHE` under `<root>/server/compile-cache`, so launches after the first skip recompiling the runtime.

`tests/boundaries.test.ts` keeps the layers apart: the runtime never imports the server, desktop or UI; the server never imports the desktop or UI; the desktop loads only a short list of runtime helpers and reaches everything else through wolfpackd; the UI never loads the server, the desktop shell or the runtime engine. Keep the desktop proofs (`npm run proof:*`) for what the owner actually sees. `tests/server.test.ts` also fails if Electron calls a command that `runtime/command-surface.ts` does not allow.

## Chief of Staff

Each project Pack has one Alpha (`pack_alpha`) and can have one Chief of Staff (`pack_second`), its number 2. The Chief of Staff takes the Alpha's routine load: watching PRs, reviewing and verifying teammates' deliverables, chasing late teammates, routine check-ins and therapy. The Alpha keeps the owner conversation, decisions, priorities and planning.

- **Choose one.** Dashboard → Team workload → **Chief of Staff**, or the `packSecondSet` owner command (`{pack, member}`; `member: null` clears it). It needs operator access, the same as `packAlphaSet`. The Chief of Staff must be an active agent with a personal chat and cannot be the Alpha. If the Alpha is changed to the current Chief of Staff, the Chief of Staff is cleared.
- **Where it shows.** `packDashboard` returns `leadership` (`alpha`, `second`, `contacts`), and the `packs`/`commandCenter` navigation payload returns `second` next to `alpha` on each Pack card.
- **PR watches go to the Chief of Staff.** While a Chief of Staff is set, the host refuses the Alpha's own top-level `github.watch` start unless `watcher` names another teammate, and tells it to start the watch with `watcher` set to the Chief of Staff (or hand it over with `team.consult` `mode=assign`). The Chief of Staff then owns the watch and its care. `work.watch` is not redirected: a work watch is a chat routine, which can only start from a direct owner message in the agent's own chat, so the Alpha keeps starting its own work watches. List, stop and report keep working for the Alpha. Scheduled and handoff runs and other agents are unaffected.
- **Therapy.** The Chief of Staff can run therapy with the `team.therapy_*` tools in owner-led runs and in assignments from the Alpha. Neither the Alpha nor the Chief of Staff can run therapy on itself. See [Agent therapy](Agent_Therapy.md).
- **Prompts.** The Alpha's instructions name its Chief of Staff and the duties to hand over. The Chief of Staff's instructions name its Alpha, and tell it to report only outcomes and blockers to the Alpha, to message the owner only when the owner wrote to it directly, and to use light tier for routine checks when available.
- **Notifications.** The Chief of Staff does not notify the owner on its own, and `owner.notify` from it is not delivered. The rules below apply to it like any other wolf.

The Pack Chief of Staff is separate from Chief in Command Center, which works across Packs.

Source: `runtime/command-center-home.ts` (`packSecondContacts`, `setPackSecond`), `runtime/toolkit/host.ts` (watch hand-off and therapy access), `runtime/agent-therapy.ts`, `runtime/prompts.ts`. Tests: `node --test tests/chief-of-staff.test.ts`.

## Who can notify the owner

Desktop and iPhone notifications follow `runtime/notification-policy.ts`. The report, direct-answer and desktop feeds in `runtime/service.ts` all go through it.

- **Answers to the owner.** Any wolf's reply to an owner message in its own chat notifies (same task or `conversationTurn`). So does a run of a chat routine the owner set up there. Every owner-authored message counts, including command-line ones. Operator-lane replies stay quiet, as before.
- **Unprompted, from the Alpha only.** The Pack's Alpha (`pack_alpha`; Mason in the Workshop; Chief in Command Center) notifies for questions and decisions waiting on the owner, for report notices, and for messages it marks with `owner.notify`: `kind=done` for a big-ticket outcome, `kind=stuck` when it needs the owner. Its other messages do not notify. Alphas are told this in their instructions (`notify_alpha`), and repeating the same alert within an hour is a no-op.
- Everything else still appears in chats and the Inbox, with no banner or push.

## iPhone push notifications

Install a push-enabled iPhone build and keep remote access enabled on wolfpackd. In the server state directory (`<root>/server`), place the APNs signing key at `apns-key.p8` with mode `0600`, and write `apns.json` with `{"teamId":"THE_TEAM_ID","keyId":"THE_KEY_ID"}`. For your own build with a different bundle ID, add `"topic":"YOUR_BUNDLE_ID"`; the default is `dev.wolfpck.app`. Use an APNs key authorized for that bundle ID and the environment of the signed app. Restart wolfpackd after installing or rotating the key. Standard alerts contain a generic message and opaque conversation identifiers. An enrolled owner device can enable answer previews for ordinary direct questions. The authenticated owner can also explicitly select a saved answer for a one-time notification. Chat wording about notification delivery retains the generic alert. Answer notifications include a short preview, are limited to administrator devices, and open the exact reply. The daemon keeps enrollment on the paired device, removes it on sign-out or revocation, and stops sending during lockdown or while remote access is off. Visit **Settings → Notifications** on the phone to enable push or retry registration.

Work the owner unblocked also gets one alert when it finishes, titled `<agent> · Resolved`, with the assignment and the agent's final reply. This covers an answered question and a **Hand off to Workshop**. The alert comes from the final reply of the task that resumed. When a hand-off can't restart the stuck task, Dexter's reply alerts instead, titled `Dexter · Back with you`, so a report is never presented as a resolution (`runtime/answer-notifications.ts`, `resolution`). Interim replies don't alert.

## Slack owner DMs and channel operators

Install an internal Slack app with Socket Mode and the `message.im` bot event. Wolfpack uses the `im:history` and `chat:write` bot scopes for direct messages, plus an app token with `connections:write`. Add the `files:read` bot scope for uploaded images and `reactions:write` for message receipts. Reinstall an existing app after adding scopes. Copy the bot and app tokens into `slack-bot-token` and `slack-app-token` in `<root>/server`. Keep both files and `slack.json` at mode `0600`.

To let the paired agent message other people at the owner's request, add the `im:write`, `users:read` and `users:read.email` bot scopes and reinstall. The agent's `slack.dm` tool finds the member by People contact, work email or member ID (`U…`), opens a DM with `conversations.open` and posts the owner's message. After the first delivery it saves the member ID on the contact as `slack:U…`. A message for the owner (`to: me`, `myself` or `the owner`; never matched by display name) goes to the Slack account paired in `slack_owners` for the configured workspace, in its existing paired DM (no `im:write` needed), so the owner never has to give their own member ID or email; with no paired owner, nothing is sent. The bridge rechecks the pairing and its own authorization just before posting, so a revoke or re-pair mid-send posts nothing. Without those scopes the tool explains which ones to add. Only owner conversations (desktop personal chat or the paired Slack DM) get `slack.dm` and `people.invite`. `people.invite` returns a one-time `/invite/<token>` profile link.

The agent's `slack.post` tool posts to a channel from the same owner conversations. It takes the name the owner used or a channel ID, needs only `chat:write`, and returns a link to the post. The app must be in the channel. The same message to the same channel is posted once per task, and an unconfirmed post is reported instead of being sent again.

In the same owner conversations, any wolf in the connected Pack can use `slack.status` to see installed bot scopes. An exact Slack message link works without a channel lookup. Slack still controls channel access. Reinstall the app only if a required scope is missing.

| Request | Tool | Bot scope |
| --- | --- | --- |
| Find channel names and IDs | `slack.channels` | `channels:read` or `groups:read` |
| Read a linked post or the first 15 messages from a thread root | `slack.read` | The corresponding channel history scope and thread access |
| Edit or delete one bot message at its original link | `slack.edit`, `slack.delete` | `chat:write` |
| Reply under a post | `slack.reply` | `chat:write` |
| Add or remove the bot’s reaction | `slack.react` | `reactions:write` |
| Share a file in a channel | `slack.upload` | `files:write` |

For edits and deletes, Wolfpack checks its bot delivery receipts, including earlier `slack.post` receipts. Use the exact permalink and give the full replacement text for an edit. Wolfpack reports whether Slack confirmed the text. A lost write acknowledgment requires checking Slack before trying again. For uploads, attach one uniquely named file up to 5 MiB to the request or supply up to 32,000 characters for a new text file. Wolves cannot supply a local file path.

When `channel.sentry` is set in `slack.json`, the bridge watches that alert channel: each new staging Sentry alert gets an 👀 reaction and a threaded summary reply. The owner can pause it from the same owner conversations with the agent's `slack.alert_watch` tool (`status`, `pause`, `resume`). Pausing writes `slack-alerts-paused.json` next to `slack.json`. While that file exists, new alerts get no reaction and no reply, and alerts already queued are dropped. Resuming deletes the file. Neither changes `slack.json`, so the rest of the channel keeps working and no restart is needed.

`slack.json` contains the Slack workspace ID in `team`, a Wolfpack Pack ID in `pack`, the agent’s personal chat ID in `thread`, and a one-time linking code’s SHA-256 digest and expiry in `pairingHash` and `pairingExpires` (Unix milliseconds). Generate a random 16-digit uppercase hexadecimal linking code. Restart wolfpackd, then send `link <code>` to the Slack app in a DM before it expires. Wolfpack binds the Slack account that presents the valid code. Subsequent DMs reach a separate Slack conversation for the configured wolf. Its replies return to the same Slack thread. The Slack and app conversations use the same Pack and agent, including workspace and profile. Each turn can use recent owner messages and relevant earlier messages from the linked conversation as background. This includes mentions of plans or decisions given on the other surface. Assistant replies, hidden messages, and drafts stay on their original surface. Existing messages sent before the split stay in their original transcript. The bridge respects remote access and lockdown.

Wolfpack adds 👀 to accepted DMs before starting the agent turn. Upload PNG, JPEG, GIF, or WebP images directly in the DM, with an optional caption. Wolfpack can read up to eight images, with a 5 MiB limit per file and 12 MiB total. It tells the sender if an image could not be opened. PDF, Office, and text documents can also be read as bounded excerpts, including documents attached to forwarded Slack messages. When a forwarded message quotes another message, the agent receives both, in order, up to six messages in total. Wolfpack retains the source-message association when Slack provides it and reports unavailable or truncated content.

New Slack replies use native formatting for links, lists, quotes, code, and tables. Slack gets a readable text version for notifications and assistive technology. Long replies continue in the same thread. If the wolf or a teammate needs a decision, the pending question appears in the original thread. Reply there in plain text to resume the existing task, or use `answer <reference>: <text>` to choose among several open questions. Start a new DM message for unrelated work. If the task or conversation model fails, Wolfpack returns a status to that thread so you can provide the next step there. The linked owner can also answer the same question in Wolfpack.

To let teammates request Pack work from one Slack channel, subscribe to `app_mention` with `app_mentions:read` on the same installed app. Invite it to the channel and add `channel: { id, app, bot, repository, councils, access: "operator" }` to the private `slack.json`. Set `id` to the channel ID, `app` to the Slack app ID, `bot` to the bot user ID from `auth.test`, `repository` to the exact GitHub repository slug, and `councils` to the approved Council series IDs. Restart the daemon to activate the connection. Removing the channel config stops new work and invalidates active operator tool grants.

Teammates can use an explicit Slack mention to request a pull request review, read repository and CI evidence, or ask an approved Council to review an exact pull request. Wolfpack saves the request, immediately starts the 👀 reaction on that message, and begins work without waiting for the Slack reaction response. Each request is attributed to its Slack sender. Replies and Council completion receipts return to the original Slack thread. Council reports stay in Wolfpack. The channel operator policy grants scoped read and Council operations with a managed model, a Codex account or Claude Code. When a plan runs out, a request continues on the agent’s backup model. GitHub publication, merges, and owner tools require their own authorized path.

The paired owner can tag the agent in the primary work channel and ask “Create a weekend summary Wolfpage.” Wolfpack checks the Pack and agent publishing permissions, saves a confidential report and replies in the original thread with a sign-in link. A failed save keeps the draft out of Slack. Ask “Where is my Wolfpage?” immediately after the request to retrieve its link. For an older inline report, Wolfpack checks that the same owner requested a Page and that Slack confirmed delivery in this thread within the last three days.

Reports start owner-only. End the request with “for users with Acme CLI access here” using the exact Pack name to include current Pack members who have claimed their People profiles. The Page records their verified accounts at publication. If the Pack limits Page access, each reader must also meet its sign-in rules. Other readers can request access. Slack channel membership alone grants no Page access.

The paired Slack owner can hand work to configured leads of other Packs from a tagged channel thread. Add `alphaHandoffs: [{ pack, member }]` inside `channel` in the private `slack.json` and restart the daemon. Each entry names an exact destination Pack and agent ID. A request explicitly naming that lead or Pack creates one tracked assignment in the lead’s personal chat, including the selected parent PDF and bounded extracted text when available. Slack receives a short acceptance and verified completion receipt. Remove a route to revoke future handoffs.

To schedule a daily report of closed GitHub issues, the owner sends this as its own message in the Wolfpack chat linked by `thread` in `slack.json`: `Publish a fresh 24h closed issues Page in #your-channel every day at 7am Pacific`. Use the operator channel’s name and any time; a time zone such as `Europe/London` also works. Other wording, or extra text around the sentence, is handled as an ordinary message and creates no schedule. The bot needs `chat:write`, plus `channels:read` and `channels:history` for a public channel or `groups:read` and `groups:history` for a private one. Reinstall the app after adding scopes. If `channel.name` is set and matches, Wolfpack can create the schedule without the `read` scope, but it holds every post until Slack confirms the channel’s details.

To publish from an operator channel, install a GitHub App on the channel’s repository with **Pull requests** and **Issues** read/write. Add `github: { appId, installationId, repositoryId, slug }` to the `channel` setting and save the app private key as `slack-github-app.pem` in the private server directory with mode `0600`. Restart the daemon to read the channel configuration. Wolfpack mints an installation token for only that repository. Pull request reviews use the verified head SHA and return the review permalink. Issue requests can publish a comment or close an issue after a fresh read when asked. Anyone in the channel can ask the agent to read any issue or pull request in the linked repository. Teammates can ask for a review or a comment to be posted, and so can the paired owner. Closing an issue needs the GitHub App.

People ask in their own words. Before each post, a model reads what one person wrote in that thread twice, together with the exact action, item and commit, and both readings must approve it. That person is whoever tagged the agent with the request, whoever started the thread, or the paired owner. One person’s words never count as another’s. Wolfpack checks the rest in code: each Slack user ID, the channel’s repository, the item, the commit, the publishing account and the posted result.

- **It isn’t clear.** The agent’s reply ends with one question that names the item and commit. The person who asked, or the owner, answers in the thread and tags the agent. “Yes” is enough. If the pull request changes first, the agent asks again.
- **The owner or the person asking said to wait or keep it off GitHub.** Nothing is posted and the agent doesn’t ask. The owner’s hold beats a teammate’s request.
- **The owner set a condition.** A teammate can’t waive it. The agent asks.
- **The model can’t be reached.** Nothing is posted and the reply says so.

Messages in the thread that don’t tag the agent can hold a post back but can’t approve one. Forwarded messages, files and bots never approve. An approval lasts 24 hours and pays for one post per item, so asking a follow-up question never posts the review again. When a signed-in account is the publisher, each teammate message covers one item, and the agent asks about the next one.

Wolfpack adds 👀 to the original message once it saves the message in the linked Pack. Receipt failures do not hold up replies. Messages with shared files still route to the agent, with a note that the file contents are unavailable.

Creating the separate conversation uses Pack schema 79. Rollback after migration requires a build that supports schema 79.

## Web analytics for public pages

Public pages on the public port (`/p/` Pack pages, `/w/` and council-host watch links, `/i/` interviews) report to Cloudflare Web Analytics when `<root>/server/web-analytics.json` holds `{"beacon":"<32-hex site token>"}`. The beacon is a public site token, not an API credential. Each page embeds a hidden same-origin frame at `/insights/pages`, `/insights/watch` or `/insights/interview`, and only that frame loads Cloudflare's script. Cloudflare therefore records the fixed path, never a page token, and the pages send no referrer. The page CSP adds only `frame-src 'self'`. The frame's own CSP allows only `static.cloudflareinsights.com` scripts and connections to `cloudflareinsights.com`. Without the file, pages carry no frame and `/insights/*` returns 404. The file is reread on each request.

## Telegram Pack DMs

Create a dedicated bot with [BotFather](https://core.telegram.org/bots/features#botfather). Wolfpack uses long polling, so the bot needs to be free of other pollers and webhooks. Put the token in `<root>/server/telegram-bot-token` and the configuration in `<root>/server/telegram.json`. Set both files to mode `0600` and restart wolfpackd. The bridge runs while remote access is enabled and lockdown is off. Look for `telegram.connected` in the daemon log.

The configuration selects an existing Pack and active agent using their IDs in `pack` and `member`. Set `brief` to the information that the owner wants all approved accounts to be able to ask about. Each Telegram account has a separate conversation with the agent. Wolfpack adds 👀 to accepted DMs before starting the agent turn. Guest replies use the shared brief and the guest’s own conversation history.

Grant access by putting Telegram user IDs in `users` as decimal strings, or by adding a single-use invitation to `invites`. Each invitation contains a `hash` of a random 24-character uppercase hexadecimal code (SHA-256 in lowercase hexadecimal) and an `expires` timestamp in Unix milliseconds. Give the code privately to its intended recipient. They can open the bot with `https://t.me/<bot_username>?start=<code>` or send `/link <code>` in a DM. The first account to redeem a code receives a confirmation and keeps access after the code expires. Remove its invite and any direct user grant, then restart wolfpackd to revoke access.

An optional `owner` object in `telegram.json` contains `user` and `repository` (the GitHub `owner/repo`). The numeric user must match the pinned identity in private `chief-telegram.json`. After restart, check for `telegram.owner_enabled`. Private DMs from this user start tracked work for the selected agent and Pack. The agent can delegate within the Pack and use its supported GitHub operations on the configured repository. Scope follows delegated work. The bot replies to the request with its result or blocker. For a question that needs input, use the displayed `answer <reference>: <text>` in the same bot. The owner chat uses Pack schema 82 and has a separate transcript from guest DMs and the app.

In private owner chats with a Pack agent or Chief, send a document with your request in its caption, or send your request and one forward as consecutive messages within two seconds, in either order. The bot keeps the sender label and forwarded words separate from your instructions. Additional files and later forwards get separate turns. The 👀 reaction confirms that the bot queued the message. If the file cannot be read, the bot replies with instructions for resending it.

Supported documents include UTF-8 text, Markdown, data, source code and images up to 5 MB each. The agent gets a preview of up to 16,000 characters per text file. The Pack stores the full upload.

An agent in the configured owner chat can manage Telegram guests with `telegram.guest_access`, and Chief can use it on the owner's behalf. Specify the exact Telegram account and an access level. **Brief** answers from the shared brief, **Read** adds live repository reads, and **Work** adds same-Pack delegation plus GitHub issue creation and comments. Each account’s task history is separate. The same tool verifies or revokes an account. The invited account opens the Pack's Telegram bot to start its chat.

Chief’s final replies from the in-app conversation can show a neutral macOS notification on the local owner Desktop. The neutral desktop alert uses the local desktop control connection. Native Chief questions can also receive owner-authorized answer notifications on iPhone. The banner contains no transcript or sender preview, respects Desktop notification preferences, and is suppressed while Chief’s exact chat is visible and focused. Clicking it checks current local owner access and the exact conversation before opening it. Slack and Telegram replies stay on their original connector routes.

## Private Chief DMs

Set up Chief from Command Center. Create a dedicated Slack app or Telegram bot for the Chief. Use a Slack app with Socket Mode and DM events, or a Telegram bot with an available long-polling connection. Both can run alongside the existing Pack bot connections.

- Put the Slack app and bot tokens in `chief-slack-app-token` and `chief-slack-bot-token`. Set `chief-slack.json` to the Slack workspace ID in `team` and the owner's Slack member ID in `user`.
- Put the Telegram bot token in `chief-telegram-bot-token`. Set `chief-telegram.json` to the owner's numeric Telegram user ID in `user`, as a string.

Keep these files in `<root>/server` at mode `0600`. Restart wolfpackd and check for `chief-slack.connected` or `chief-telegram.connected`. Send a DM from the pinned account. Replies and delegated work receipts return to the message that started the work. Open Chief’s chat in Wolfpack for pending approvals. The desktop and console require administrator access to the Command Center. These bots use the normal remote access and lockdown settings.

From a personal owner chat, ask an agent to send to a named person on connected Telegram or to an existing linked Slack DM by its account or DM ID. Name the channel or sending agent if more than one connection matches, for example “Message Morgan a funny joke through Router” or “Message @guest on Telegram: Hello.” Pack agents use their own Pack’s connections. Chief hands the request to the agent who owns the connection in the named Pack. That agent composes in their own voice with the recipient’s conversation context. Specify exact wording when you want it preserved. Wolfpack reports the provider receipt and avoids sending again after an unconfirmed attempt. Replies to a sent message can reference it in the same private conversation.


## Release goals in personal chat

In the desktop message composer, choose **Release goal commands** or send `/goal release: help`.
Release goals are read-only and need a release target: an enabled extension whose `releaseTarget` hook names the repository, health URL and smoke URL to verify (see [Extensions](Extensions.md)). Without one, the command explains that no target is configured. With one, the syntax is:

```text
/goal release: <PR URL> <numeric workflow ID> <Actions run URL> <40-character commit SHA> <health URL> <smoke URL>
```

The release-specific contract is separate from ordinary free-form `/goal` assignments. Only the authenticated owner (desktop control device or admin) can register or manage a release goal. One goal can be open per personal chat. `/goal release: status`, `/goal release: pause`, `/goal release: resume`, and `/goal release: cancel` act on that chat's latest goal. A blocked goal does not poll; restore access or fix the configuration before resuming, or cancel and enter corrected targets.

In an authenticated personal chat, `/goal <criteria>` preserves the original text with the root task. A normal model reply leaves an unfinished goal waiting. A work watch created by that task or a tracked teammate result can wake the same task for a bounded number of distinct receipts, including after daemon reopen. Receipts invite verification; they do not imply completion. For a free-form goal, `work.proof` with `goalCompletion: true` records the agent’s judgment against the original criteria only after fresh evidence and no pending or uncertain host operations. The runtime verifies receipt scope and freshness, not arbitrary business predicates in prose. The existing typed release command still uses deterministic workflow, revision and smoke checks.

Chief’s personal chat accepts the same commands without starting a model. Chief can start a watcher in a uniquely approved personal chat whose Pack has a release target. If there are multiple approved destinations, Chief lists their exact Pack and personal-chat IDs instead of choosing one. Add `in <Pack ID>/<personal-chat ID>` immediately after `/goal release:` and before the release details or control, for example `/goal release: in <Pack ID>/<personal-chat ID> status`. Linked Slack and Telegram chats are not release-watcher destinations. Chief controls only its linked watchers, not goals started directly in that chat. Control and watcher replies identify the destination chat and durable release root and link to that chat. A repeated identical start for the same destination returns the existing Chief-managed goal.

The daemon checks the named PR and workflow run, then reads production health and smoke results in the same verification attempt. The Pack's GitHub repository grants apply throughout. Each attempt uses one request from the goal's shared root budget. Checks and terminal state survive daemon restarts. An owner resume after budget exhaustion adds another budget window to the same root.

A same-root teammate answer or a `githubSignal` check for the same repository, PR, revision and `subject: "actions/runs/<run ID>"` can bring a check forward. The daemon combines nearby signals and remembers replays across restarts. Completion requires the verifier's own matching workflow, live revision and smoke receipts.

### External conversations

On desktop or iPhone, the owner can open **Command Center → External conversations** to watch the connected Telegram guest inbox. Select a participant to see incoming text and replies confirmed by Telegram. Earlier recorded replies show **Delivery unverified** when the old connector retained an attempt without a delivery receipt. Conversation history remains available after restarting.

Use **Forward** on an individual message to send the quoted message and an optional instruction to Chief or a personal agent in the same Pack. The recipient receives a private Wolfpack assignment. The viewer requires an admin device and has no controls to reply to the outside contact. It omits the linked owner’s own chat and internal tool activity. Slack’s linked-owner chat and X browser sessions use their own views.


### Task branch pause and event continuation

In the owner conversation, ask to pause or resume a clearly identified open task. This uses the same durable branch pause as the Pack command. Ordinary corrections and conditional instructions still steer the worker without pausing it. Releasing a pause does not release independent descendant holds.

Owner Pack commands take the task ID as `id`:

- `taskPause {id, paused}` holds or releases admission for a task and its descendants. Siblings outside the branch are unaffected, and an independently paused descendant stays paused when its ancestor is released. Live attempts are stopped and accounted for; release admits a new attempt on the same task and budget, not a new job.
- `taskWaitForEvent {id, token}` moves a queued task into a durable wait. Supply a stable UUID for the wait. The wait does not occupy a model execution slot.
- `taskContinueFromEvent {id, token, text}` records the owner event and makes only the bound task eligible in one transaction. Retry with the same task, token and text to recover the original event ID. A mismatched token or conflicting payload is rejected. An event received during a pause is retained but cannot admit the task until its branch is released. A cancelled wait cannot be woken.

## Handoffs between teammates

Agents in a Pack share work by default. `team.consult` takes the lead's brief in its own words. The owner's messages on that job travel beside it, labelled as the owner's. An answer to a question card goes with its question. Neither grants permission: merging, publishing, posting a review as the owner and spending keep their own checks.

Files the owner attached to the request go along too, from the desktop, iPhone, Telegram or a paired Slack direct message, and reach every teammate down the line. Each handoff records exactly which files it passed on. When a teammate starts, Wolfpack checks that every handoff back to the owner still stands and that the upload is unchanged, not hidden and not expired. A file that fails the check is dropped, and the teammate is told one is missing. Files are reference material and grant no permission. They stay behind when the owner's messages or part of the lead's brief do, and for Telegram guests, public issue handoffs, model comparisons and outside conversations.

Text files show up to 16,000 characters each. All the files on one request share about 20,000 bytes of the prompt, so short files are shown whole and long ones are cut and marked. A PDF, a clip, or a picture sent to a model that takes no pictures is listed by name only. Documents attached in Slack are saved as extracted text on the message, not as files, so they do not travel yet.

These facts still stop or trim a handoff:

- **Tool and membership.** `team.consult` is off, a grant is missing, or the teammate is outside the Pack, group or assignment.
- **Restricted material.** If the run read something the teammate may not receive, the lead's wording stays behind and the teammate can only read on that job, because the wording may have held a limit. A reply they may not open is left out too. The rest is delivered, and the lead is told what was dropped. Credentials are always refused or removed.
- **A limit the lead set.** `lookOnly: true` makes the handoff reading only. That holds for everyone further down, after a restart too, and nobody below can lift it. A plain limit in the lead's wording, such as "do not change anything", also keeps the command line off for the whole chain. A refusal under such a limit names the lead who set it.
- **Confidence.** `confidential: true` keeps an answer with the lead who asked. It is not attached to another handoff, and neither is any answer from further down.
- **A limit the owner set.** Before anything is sent, one model reads the owner's messages on the job, plus up to 30 later ones in the same chat, for a limit on who may help or what may be passed on. Code checks that the quoted limit appears in the owner's own message. The agent is told those words. If the owner only wanted part kept back, the lead's brief is sent without the owner's messages.

Sending the same background assignment again with a changed `note` updates it. A teammate at work reads the new wording with its next tool result, or continues with it if it was about to finish. A new limit ends the current run first. If the teammate has already finished, the changed note starts a new assignment.

The reading uses Claude Code or the ChatGPT sign-in, only if an agent in the Pack already uses it, and stops after 20 seconds. If no model answers and nothing restricted was attached, the handoff goes ahead and says the check did not run. Otherwise the owner gets one question with two choices. Work an agent received from a teammate cannot ask the owner this way, so it is refused.

`node scripts/sharing-eval/run.ts` measures the reading against made-up wording with a live model.

## Pack Dens

Ask a project Pack’s Alpha in personal chat to propose a Den. For example, “Propose a Den of three wolves to try our onboarding flow every day.” Review the named lead, mission and each existing or new member, then choose **Create Den** within seven days. You can also type “yes” or “make the den” right after the proposal. If another question came up since, Wolfpack treats the yes as an ordinary message. The authenticated owner approves exactly that plan. Scheduling is a separate action. Sidebar layout changes stay local to each device.

One Den has a stable ID and a unique name within its Pack. The first member leads. A single wolf keeps their personal thread. A crew of two to eight gets a work group. A wolf can belong to one shared Den. Every member keeps their individual chat and tool restrictions. Archiving the group or removing a member prevents new commands to that Den until restored.

Use the same Pack and request key when retrying a message. The following commands show the roster and send one message to its chat. Replace the sample names and save the generated key before sending.

```sh
wolfpackctl run packDens --pack Studio --arg den="Daily UX"
request=$(uuidgen)
wolfpackctl run message --pack Studio --arg den="Daily UX" --arg key="$request" --arg text="Review today's onboarding friction together."
```

- Omit `den` on `packDens` to list all Dens. Otherwise use the exact name (case insensitive) or ID. The owner can also call `denCreate` with the current `alpha` member ID, a stable `request` UUID and a `plan` containing `name`, `mission` and ordered `wolves`. Supply `name` and `member` for existing agents or `name` and `role` for new ones.
- Agents can ask each eligible colleague for a separate answer with `team.consult` using `den`, `mode="ask"`, `focus` and `topic` or `useOwnerRequest`. The sender is excluded.
- To set a routine for every current member, call `denRoutineCreate` as admin with `den` and `routine` containing `instruction`, `everyMinutes`, `firstAt` (Unix milliseconds) and optional `occurrences`. All personal schedules are created together. Use `routineState` to find them by Den ID and the usual personal schedule controls to pause or stop them. Existing schedules are independent of group chat availability.

Run `node --test tests/dens.test.ts` for server coverage. After the desktop build, run `node scripts/den-desktop-proof.ts` to check the proposal, approval and sidebar in a disposable profile.

Drag a Pack in the left rail to reorder it, or focus it and press Option+Up or Option+Down (Alt on other systems). Each app or browser keeps its own order, and new Packs appear last. After the desktop build, `node scripts/pack-order-desktop-proof.ts` checks dragging, the keys and the order after a restart.
