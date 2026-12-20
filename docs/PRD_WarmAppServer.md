# PRD: Reuse Codex app-servers across turns

Status: **shelved** after measuring `thread/resume` (see Resume cost). Revisit if turn start latency becomes a complaint · Measured 2026-12-19

## Today

`accountAppServerTurn` (`runtime/codex-account.ts`) runs every signed-in Codex turn like this:

1. **Home:** writes a per-thread `CODEX_HOME` (`<profile>.codex-work/<pack>/<agent>/<thread>/app-server`) with an `auth.json` link and a model catalog.
2. **Start:** spawns `codex app-server` under `codex-guard run <agent run.lock> <turn ms remaining> sandbox-exec …`.
3. **Run:** sends `initialize`, `account/read`, `thread/start` or `thread/resume`, then `turn/start`.
4. **Stop:** closes the supervisor pipe, and the guard SIGKILLs the process.

`native/codex-guard.c` enforces three things for the life of the process:

| Boundary | Mechanism | Purpose |
| --- | --- | --- |
| One Codex run per agent | `flock(run.lock)`, held until the child exits | `assertAccountIdle` and a concurrent turn get exit 75 instead of a second process on the same account state |
| Turn deadline | SIGKILL once `remaining_ms` passes (exit 124) | A hung model or tool cannot outlive its turn |
| Supervisor liveness | SIGKILL when fd 3 closes (exit 70) | No orphan Codex process if wolfpackd dies, even after SIGKILL |

## Cost measured on the owner's profile

- **Churn:** `runtime.child.exit` fires about 3,400 times a day (2.4 per minute). Nearly all are Codex processes: code `null` (signalled) and 70 (the guard reporting a signalled child).
- **Cold start:** 95–190 ms to the `initialize` reply, 54 MB RSS with an empty home. Live processes run ~110 MB once a thread is loaded, plus the `thread/resume` rollout replay (not measured).
- **Steady state:** about 7 Codex app-servers live at once (~770 MB).
- **Reuse opportunity:** over 7 days in the three largest Packs, 35% of agent replies (1,295 of 3,744) followed the same agent's previous reply on the same thread within 2 minutes, and 49% within 5 minutes. This counts replies, not turns, so it is an upper bound.

## Resume cost

`initialize` plus `thread/resume`, timed on copies of three real thread homes (no `auth.json`, three runs each):

| Thread history | `initialize` | `thread/resume` | RSS after resume |
| --- | --- | --- | --- |
| 311 KB (median) | 360–410 ms | 175–280 ms | 110 MB |
| 1.8 MB (p90) | 270–310 ms | 235–325 ms | 115 MB |
| 6.9 MB (largest) | 215–240 ms | 205–260 ms | 155 MB |

Resume does not grow with history size. A warm process saves about 0.4–0.7 s per reused turn. At most ~1,200 turns a day could reuse a process, so that is under 15 minutes of start-up a day across all agents, against turns that take seconds to minutes. Neither option reduces memory without weakening a boundary (option B). That does not justify changing the guard now.

## Options

### A. Warm per (agent, thread), 2-minute idle TTL

Keep the process after `turn/completed`. The next turn on the same thread reuses it, skipping spawn, `initialize`, `account/read` and the resume replay.

Required changes:
- **Guard deadline:** a deadline that resets per turn. Add `codex-guard serve <lock> <idle ms>`, where the supervisor writes a heartbeat byte on fd 3 at each turn start with the new remaining ms, and the guard kills on idle expiry or turn deadline.
- **Lock:** the process holds the agent's `run.lock` while idle. `assertAccountIdle` and other Codex entry points must ask the warm-server registry to release (stop) the idle process before taking the lock. Otherwise a warm thread blocks the agent's other work for up to 2 minutes.
- **Home:** unchanged (per thread).
- **Turn state:** `toolkit.tools` and the model can change between turns. Reuse only when the dynamic tool set, model, effort and sandbox policy are identical; otherwise stop and respawn.

Expected effect: up to ~35% fewer spawns (~1,200 a day), saving ~0.1–0.2 s of start plus the resume replay per reused turn. **Memory does not go down**: idle processes linger for 2 minutes, so peak live processes can rise slightly. This is a latency and CPU win.

### B. One app-server per account, multiplexing threads

One long-lived process per Codex account, with threads as JSON-RPC sessions.

Required changes:
- **Home:** a shared `CODEX_HOME` per account. Existing threads' rollouts live in per-thread homes, so `thread/resume` needs a migration or a fallback to a one-off process.
- **Guard:** no per-process turn deadline. Deadlines become per request (`turn/interrupt` on expiry), with the guard keeping only supervisor liveness and an idle TTL. That removes the kernel-enforced kill of a hung turn, the property the guard exists for.
- **Lock:** per thread, or per account with request-level queuing.
- **Sandbox:** one `sandbox-exec` policy for all threads, so per-turn `codexSandbox(cwd, toolkit)` differences cannot be expressed.

Expected effect: ~7 processes become 1 (~650 MB less) and almost all spawns disappear. **It weakens three security boundaries** (per-thread home isolation, the kernel turn deadline, per-turn sandbox policy).

## Recommendation

**Shelve both.** The measured saving is small (see Resume cost). The plan below applies only if turn start latency becomes a problem:

1. Ship **A** first, behind a flag, with `codex-guard serve` and the registry-aware idle check. It keeps all three boundaries: the per-thread home, a kernel-enforced deadline per turn (reset via fd 3), and an identical sandbox per process.
2. Measure spawns per day, turn start latency (p50/p95) and peak live Codex RSS through `/v1/perf`.
3. Revisit **B** only if memory remains the constraint after the snapshot and worker work lands.

## Decisions for the owner

- Approve changing `native/codex-guard.c` to add a `serve` mode whose deadline resets via fd 3 (option A)?
- Accept an idle Codex process holding an agent's run lock for up to 2 minutes, released on demand?
- Option B's boundary trade-offs: not now, or never?
