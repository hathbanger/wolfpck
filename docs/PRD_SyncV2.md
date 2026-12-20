# PRD: Sync v2 — chat that feels like Telegram

## Goal

Opening a chat, switching Packs, sending a message and seeing an agent's reply should feel instant on desktop and iPhone, even while agents are busy.

| Interaction | Target | Today (Dec 19, live Wolfpack Pack) |
| --- | --- | --- |
| Open a chat | < 50 ms, no network wait | waits on a snapshot: window 70–360 ms server time, plus transfer and decode (iPhone full snapshot: 4–89 s server time, 2.6 s decode) |
| Own message visible after Send | < 16 ms (optimistic) | after the server round trip |
| Agent reply on screen after the server writes it | < 300 ms | next snapshot refetch: about 1.1 MB gzip (window) or 4.5 MB (full) per change |
| Server event-loop p99 | < 50 ms | 564 ms–3.1 s under agent load |

## Why snapshots can't get there

Every write moves the Pack revision, and every client then downloads a snapshot. Windowing made each snapshot about 4× smaller and caching made repeats cheap, but each change still costs a whole snapshot: a build on the server's main thread, megabytes on the wire, and a full decode on the client. Telegram sends only the change, tagged with a sequence number, and clients render from a local database.

## Design

### 1. Change feed (server)

- `sync_log(seq integer primary key autoincrement, kind text, key text)` in every Pack, written by persistent triggers, so every connection's writes are captured:

  | kind | written when | key |
  | --- | --- | --- |
  | `event` | `events` insert, update or delete; `hidden_messages` insert or delete | event id |
  | `task` | `tasks` insert or update | task id |
  | `card` | `cards` insert or update | card id |
  | `work` | `conversation_work` insert or update; `conversation_work_events` insert; `task_thoughts` insert | task id |
  | `live` | `live_messages` insert or update | live message id |

- `sync {pack, since}` returns `{ seq, events, removedEvents, tasks, cards, work, liveMessages }` for keys logged after `since`, deduplicated, using the same projections as snapshots. When `since` is older than the oldest retained row, it returns `{ reset: true, seq }` and the client bootstraps from a snapshot.
- Window and list snapshots carry `syncSeq`: the log position the snapshot reflects. A client starts syncing from there.
- Retention: `Pack.maintain()` keeps the newest 100,000 rows.
- Viewer roles may call `sync`; it returns nothing a window snapshot would not.

### 2. Local store (clients)

- iPhone: a SQLite database per Pack, with complete file protection. Desktop: IndexedDB. Screens read only from the local store.
- On launch or Pack open: render locally, then `sync` from the stored `seq`. On `reset` or first use, bootstrap from `snapshot {history:'list'}`, then `window`.
- On a live-stream `changed` push: `sync` from the stored `seq` and apply the rows. Tables outside the feed (Pack settings, agents, groups and other panels) converge through a debounced window refetch, at most every 10 s.

### 3. Optimistic sends

The composer inserts the message locally with a pending state and its send key, and replaces it when the server's `event` row arrives over `sync`. Retries reuse the same key.

### 4. Server off the hot path

Snapshot builds become rare (bootstrap and recovery only). Any build that remains moves to a worker thread. CI budget: event-loop p99 under 50 ms in `scripts/perf-bench.ts` churn.

## Rollout

1. Server change feed and `syncSeq` (this PR). Snapshots keep working, so old clients are unaffected.
2. iPhone local store, then desktop local store, each behind the existing snapshot path until verified.
3. Optimistic sends.
4. Worker builds and the CI budget.

## Verification

- Server: `tests/sync-feed.test.ts` covers each kind, deduplication, deletes, `reset` after pruning, and replaying from `syncSeq` to reach the same state as a fresh window snapshot.
- Clients: drive a real chat in an isolated profile: open, send, receive an agent reply, kill the network, and reopen. Measure the four targets above.
