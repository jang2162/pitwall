## M6 measurement: idle-procs

- commit: `bfe4a7174714817df067887552352c3bed1409bb` (dirty false)
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPU
- app: `target/release/perf-m6/Pitwall.app`
- definition: per run a fresh app on an empty untrusted project (no run configuration, no debug); from first frame + 10s for 30s: `pitwall` (the app process — the Host is in it) idle and interrupt wakeups and CPU time (rusage deltas), its threads by name, and the app's descendant processes every 1 s; 1 runs

- verdict: **nothing spawned** (descendant processes 0, `run-ports` thread seen false, remote host configured false, internet sockets of `pitwall` 0)
- `pitwall` idle wakeups/s **0.13** (0.13 – 0.13, n=1), interrupt wakeups/s **8.51** (8.51 – 8.51, n=1), CPU ms/s **0.98** (0.98 – 0.98, n=1), threads **28.0** (28.0 – 28.0, n=1)
- app instance footprint **279.3** (279.3 – 279.3, n=1) MB, `pitwall` **61.0** (61.0 – 61.0, n=1) MB

| Run | cold ms | idle wk/s | intr wk/s | CPU ms/s | threads | descendants | excluded |
|---|---|---|---|---|---|---|---|
| 0 | 521.4 | 0.13 | 8.51 | 0.98 | 28 | 0 |  |

Threads of `pitwall` (run 0, end of window): `(unnamed)` × 3, `JavaScriptCore libpas scavenger` × 1, `Log work queue` × 1, `WebCore: Scrolling` × 1, `com.apple.NSEventThread` × 1, `main` × 1, `notify-rs fsevents loop` × 2, `pw-fs-watch` × 1, `pw-index-events` × 1, `tokio-rt-worker` × 16
