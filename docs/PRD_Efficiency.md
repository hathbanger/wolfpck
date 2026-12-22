# PRD: Halve wolfpackd and iOS resource use

Status: proposed · Owner: unassigned · Measured 2026-12-19 on a long-running owner profile (5 Packs, ~12 h uptime)

## Baseline

| Metric | Value |
| --- | --- |
| wolfpackd RSS | 0.75–1.1 GB, 40–98% CPU at rest |
| Child processes | 7 Codex app-servers × ~110 MB, 10 `wolfpack-peer` × ~25 MB |
| Snapshot rebuilds | 2,642 built, 1,830 identical (69% wasted) |
| `<profile>.codex-work` | 184 GB (172 GB Codex state indexes) |
| Largest Pack DB | 662 MB, 71% free pages; WAL files up to 68 MB |
| Roots that are GitHub poll checks | 95% (23,746 / 25,015) in one Pack |

Target: −50% server RSS + CPU at rest, −90% disk growth, −80% iOS foreground network/CPU.

## Shipped

1. **Shared Codex state index** (#981). `sqlite_home` was per thread, so each new thread re-indexed every rollout in `CODEX_HOME/sessions` (~190 MB, quadratic growth). Now one index per Codex home.
2. **WAL cap** (#983). `journal_size_limit=16MB`.

## Server, ranked

| # | Change | Where | Expected win |
| --- | --- | --- | --- |
| 1 | Sectioned snapshot: rebuild only sections whose tables changed (`recordReads` already tracks reads); cap events per thread and page older ones | `runtime/service.ts` `buildPackSnapshot`, `runtime/pack-revisions.ts` | 70–90% of snapshot CPU, most RSS churn |
| 2 | Cache the serialized gzipped body per `(pack, rev)`; ship reactions as their own section; `ETag: rev` | `server/api.ts` snapshot route, `messageReactionSnapshot` | One stringify+gzip per rev instead of per device per event |
| 3 | GitHub watch polls stop creating roots/tasks/segments. Run them as in-memory jobs that write only `github_watches` state, or prune finished polls after 24 h | `runtime/github-watches.ts` (`'Check GitHub #'` label) | ~95% fewer poll rows; fewer revision bumps feeding #1 |
| 4 | Store each embedding once: drop `kit_chunks.vector` and join `kit_vectors` by `content_hash`; optional f16/int8 | `runtime/toolkit/sources.ts` (insert `kit_vectors`, update `kit_chunks set vector`) | ~180 MB per indexed Pack, 2–4× more with quantization |
| 5 | `knowledge.search`: FTS5 for lexical part, normalize vectors at write, in-memory matrix per source | `runtime/toolkit/sources.ts` search | Full-table scan of ~260 MB per query removed |
| 6 | `auto_vacuum=INCREMENTAL` + one `VACUUM` in the drain window; periodic `incremental_vacuum`; exclude `kit_*` from `VACUUM INTO` backups | `runtime/store.ts`, `server/backup.ts` | ~450 MB on the largest Pack; backups −60% |
| 7 | Keep one warm Codex app-server per account with ~5 min idle TTL, multiplexing threads | `runtime/codex-account.ts` `accountAppServerTurn` | ~110 MB + spawn/resume per turn |
| 8 | Release build of `wolfpack-peer`; one peer per Pack | the peer extension | ~150–200 MB |
| 9 | Event-driven ticks: engine 450 ms, conversation 150 ms, revision poll 250 ms, ~15 dispatchers/Pack every 1.5 s; drop unconditional UPDATE + count in `dispatchWatch` | `runtime/service.ts`, `runtime/pack-revisions.ts`, `runtime/github-watches.ts` | Idle CPU and laptop battery |

## iOS, ranked

| # | Change | Where | Expected win |
| --- | --- | --- | --- |
| 10 | Apply sectioned deltas (needs server #1–2); debounce refresh to ≤1 per 2 s | `WolfpackRootView.swift` `changed` handler, `WolfpackClient.swift` | >80% foreground network + CPU |
| 11 | Decode typed models straight from `Data` off the main actor; drop the retained `raw` `JSONValue` tree (currently decoded twice) | `WolfpackClient.swift` `decode(from: JSONValue)` | Halves decode work, frees the duplicate tree |
| 12 | Move snapshot into an `@Observable` store with per-thread slices; stop rescanning all events per render | `WolfpackRootView.swift` (`@State snapshot`), `RecentChatMessages.swift` | Fewer full-tree re-renders |
| 13 | Replace per-screen poll loops (Routines 8–10 s, Librarian 4 s, Chat 3 s) with SSE-driven refresh | `PackRoutinesView.swift`, `LibrarianRecommendationsView.swift`, `WolfpackChat.swift` | Removes background request load |

SSE itself is fine: it pauses in background (`SessionGate.swift`) and backs off 1 → 8 s.

## Order

#3 and #4 are small and independent; start there. #1 → #2 → #10/#11 is the critical path for both CPU and iOS. #7 and #8 cut most of the child-process RSS.

## Verification

- Snapshot counters (`built` vs `same`) in `wolfpackd.log` before/after.
- `ps` RSS of wolfpackd + children after 1 h and 12 h on the same profile.
- `dbstat` table sizes and `freelist_count` per Pack DB.
- iOS: Instruments Network + Time Profiler over a 10 min active conversation.

Unverified: snapshot byte size per request and heap share held by cached snapshots (no auth token / heap profile taken).
