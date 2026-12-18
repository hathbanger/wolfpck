# wolfpck.app / wolfpck.dev landing page

The public teaser for Wolfpack. It deliberately says nothing about the product: a wordmark, one line ("Hold still."), and a pack of wolves you only ever see as tracks and eyes. Keep it that way unless the owner asks for a reveal.

## What is served where

| Hostname | Attached as | Non-asset paths |
| --- | --- | --- |
| `wolfpck.app`, `www.wolfpck.app` | Worker route on zone `wolfpck.app` | 404 from the Worker |
| `wolfpck.dev` | Worker route on zone `wolfpck.dev` | Passed through to the origin: the `wolfpack` Cloudflare Tunnel, which sends it to wolfpackd's public port (4319) |
| `www.wolfpck.dev` | Workers custom domain (owns its DNS record) | 404 from the Worker |

The server's own `wolfpck.dev` subdomains (pages, API and council) are not matched by any route here and keep going to the tunnel.

**Do not break the `wolfpck.dev` pass-through.** The iPhone app's passkeys use the relying party `wolfpck.dev`, so iOS must be able to fetch `https://wolfpck.dev/.well-known/apple-app-site-association` from wolfpackd (see [docs/Server.md](../docs/Server.md), "Native iOS app"). Static assets win first; anything else on that host reaches the tunnel through `worker.js`.

The apex and `www.wolfpck.app` routes sit on DNS records that existed before this site. Deleting those records in the dashboard takes those hostnames offline.

## Files

| Path | Purpose |
| --- | --- |
| `public/index.html` | The whole page: inline CSS and a canvas script. No build step, no dependencies except the Spectral font from Google Fonts (falls back to Georgia). |
| `public/og.jpg` | 1200×630 share card, a real frame of the page with every pack circling a still cursor. Referenced as `og.jpg?v=2`; bump the query when you replace it so Slack and X refetch. |
| `public/favicon.svg`, `public/apple-touch-icon.png`, `public/manifest.webmanifest`, `public/robots.txt` | Icons, home-screen install, crawlers. |
| `public/download/index.html` | The download page: the install command, the disk image button (filled in from `/releases/latest.json`) and first-launch steps. |
| `public/install.sh` | The installer served at `/install`. |
| `worker.js` | Serves `/install`, `/releases/latest.json`, `/download/mac` and `/releases/<version>/<file>` from the latest GitHub release of `RELEASE_REPO`. Otherwise runs only when no static asset matches: pass-through for `wolfpck.dev`, 404 elsewhere. |
| `wrangler.jsonc` | Worker `wolfpck-site`, assets binding and the four routes. |

## Install and downloads

The teaser at `/` stays as it is. Distribution lives beside it:

| Path | Serves |
| --- | --- |
| `/install` | `public/install.sh` as text, for `curl -fsSL https://wolfpck.app/install \| sh` |
| `/download/` | The download page |
| `/download/mac` | 302 to the latest release's disk image |
| `/releases/latest.json` | The latest release manifest, cached for 60 seconds |
| `/releases/<version>/<file>` | 302 to that GitHub release asset |

Release files are hosted on GitHub Releases of `RELEASE_REPO` (`wrangler.jsonc`), because the app is larger than a Worker upload allows. [docs/Releasing.md](../docs/Releasing.md) covers publishing them.

## Deploy

```sh
cd site
wrangler whoami   # must be the owner's Cloudflare account
wrangler deploy
```

Then verify the receiving side, not just the deploy output:

```sh
for d in wolfpck.app www.wolfpck.app wolfpck.dev www.wolfpck.dev; do
  curl -s -o /dev/null -w "$d %{http_code}\n" https://$d/
done
curl -s -o /dev/null -w 'aasa %{http_code}\n' https://wolfpck.dev/.well-known/apple-app-site-association   # must be 200
```

There is no CI deploy yet; `wrangler deploy` from a checkout is the only path. The Worker is static assets plus a trivial script, so there is no process to keep alive.

## How the page behaves

Tune these in the constants at the top of the script in `index.html`.

- **Opening.** Black screen, one large pair of eyes opens near the center, blinks, closes. The field fades up with ~25 s of tracks already laid down (`prewarm`). Wordmark at 3.4 s, line at 5 s. Wolf behavior stays asleep until `AWAKE` (5 s).
- **Packs.** `PACKS = [6, 4, 3]`. Each leader wanders and steers off the edges; followers walk in the leader's prints with a lag and sometimes split off (`spreadTarget`).
- **Watching.** Cursor still 0.9–2.5 s: nearby followers stop, turn and open their eyes.
- **Circling.** Still for 2.5 s: the nearest pack orbits the cursor at its `radius`. Still for 8 s: every pack orbits. Moving breaks it.
- **The line.** "Hold still." becomes "Good." 1.5 s after every pack is circling, and "Soon." 12 s after that. Any movement resets it.
- **Lurkers.** Every 5–11 s a pair of eyes opens in empty dark near the edges; they shut if the cursor comes within ~150 px.
- **Chorus.** Once per visit, 35–55 s in, every wolf's eyes and seven lurker pairs open together for ~3 s.
- **Return message.** `localStorage["wolfpck:last"]` stores the last visit, saved on load, every 15 s and on tab hide. Coming back after more than a minute, or to a tab hidden for more than 8 s, shows "You were gone X. They went another Y." at 0.26 m/s (about 22 km a day).
- **Small touches.** The tab title becomes "they're still out there" while hidden, and the console prints two amber dots and "we see you."
- **Reduced motion.** One still frame of tracks and two pairs of eyes; no animation.

## Analytics

Cloudflare Web Analytics, site tag `eda26ac9ed0943908071ed11ad1f4c06`, host `wolfpck.app`, automatic setup **off**. The beacon is a deferred script at the end of `public/index.html`, so it never blocks the opening sequence. It reports every hostname this page is served on. Automatic setup stays off so the beacon is never injected into other pages on these zones, such as `pages.wolfpck.dev`, whose paths carry tokens.

No cookies, so no consent banner. Read the numbers with `cf` (logged in as the owner) or through the GraphQL Analytics API (`rumPageloadEventsAdaptiveGroups`, filtered by `siteTag`).
