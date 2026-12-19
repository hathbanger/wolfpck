# hn-radar

"What is the internet saying about X?" Searches Hacker News through the public Algolia API and gives an agent team the top stories, recent comments and the most-replied threads for a topic, with links, points, ages and a one-line why-it-matters.

## Tools

| Tool | Does |
| --- | --- |
| `hn-radar.search` | For each topic (up to 8, or the default topics), the top stories with at least `minPoints` points from the last `days` days, plus recent comments that mention the topic. `sort: "top"` ranks by points, `"recent"` by date. |
| `hn-radar.thread` | One story's discussion: title, link, points, total comments and the most-replied top-level comments. Takes an item id or a `news.ycombinator.com/item?id=` link. |

Both are read-only. Every story has `url`, `discussion`, `domain`, `points`, `comments`, `author`, `postedAt`, `age` and `whyItMatters`, a line built from the title and its traction, for example `Security, climbing fast: 240 points and 88 comments in 6h.`

### `hn-radar.search` input

| Field | Default | Range |
| --- | --- | --- |
| `topics` | the `topics` setting | up to 8 strings |
| `days` | 7 | 1 to 365 |
| `minPoints` | 20 | 0 to 5000 |
| `limit` | 5 stories per topic | 1 to 20 |
| `comments` | 3 per topic | 0 to 20 |
| `sort` | `top` | `top`, `recent` |

## Settings

| Setting | Type | Use |
| --- | --- | --- |
| `topics` | string | Comma-separated default topics, for example `sqlite, rust, local-first`. |

## Permissions

- Network: `hn.algolia.com` only. No secrets, commands or files.

## Errors

- `setup_required` when no topics are given and the setting is empty.
- `failed` with the reason when Algolia is unreachable, rate limiting (HTTP 429), returns another error status or an item does not exist.

## Example prompts

- "What is Hacker News saying about SQLite this week? Give me the three stories that matter and why."
- "Check the radar for our default topics and flag anything with more than 300 points."
- "Read the top HN thread on the new Rust release and summarize the main objections."
