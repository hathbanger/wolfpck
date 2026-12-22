# docs.wolfpck.app

Short public docs for people and agents. `docs.wolfpck.app` is canonical; `docs.wolfpck.dev` serves the same pages.

They are deliberately brief. Detail belongs in the repository's `docs/`, which each page links to, and readers are given a prompt to hand the page to their own agent.

## Files

| Path | Owns |
| --- | --- |
| `content/*.md` | The guides. Front matter sets the title, description, menu group, sources and the questions offered under **Ask your agent**. |
| `skill.md` | The installable agent skill, served at `/skill.md`. |
| `demos.mjs` | Data behind the interactive parts: the example Pack, group formats, exit codes, the architecture map and device roles. |
| `reference.mjs` | Reads the CLI help, `runtime/command-surface.ts`, `runtime/toolkit/contracts.ts` and the API tables in `docs/Server.md`. |
| `build.mjs` | Builds `dist/`: HTML, Markdown, JSON, `llms.txt`, `llms-full.txt`, sitemap, structured data and share images. |
| `assets/` | Styles, behaviour, and the search used by both the page and the MCP server. |
| `worker.js` | Serves Markdown to clients that prefer it, the security headers, 404s and the read-only MCP server at `/mcp`. |

Brand styles, the Theme selector and the wolf come from `site/public/` and `runtime/product-mark.ts`.

## Change a page

```sh
npm run docs:build
cd site/docs && wrangler dev --local
node --test tests/site-docs.test.ts   # from the repository root
```

Put `<!-- demo:exits -->` (or `trail`, `formats`, `map`, `roles`, `contents`) on its own line to place an interactive part. Each one has a Markdown version for agents and works without JavaScript.

The build stops when a guide names a `wolfpack` command, server action or agent tool that no longer exists, links to a missing page or source file, or when a group format is added without a description. The reference pages need no edits: they follow the code at the next build. The tests hold each guide under 900 words.

## Deploy

```sh
wrangler whoami   # must be the owner's Cloudflare account
npm run docs:deploy
```

Both hostnames are Workers custom domains, so the Worker owns their DNS records. This Worker has no route on `wolfpck.dev` itself and doesn't affect that host's pass-through to wolfpackd.

Afterwards, check both hosts and the pass-through:

```sh
curl -sI https://docs.wolfpck.app/ | head -1
curl -s -H 'Accept: text/markdown' https://docs.wolfpck.dev/agents | head -1
curl -s -o /dev/null -w '%{http_code}\n' https://wolfpck.dev/.well-known/apple-app-site-association
```

There is no CI deploy. Deploy after changing a command, action or tool that the reference should show.
