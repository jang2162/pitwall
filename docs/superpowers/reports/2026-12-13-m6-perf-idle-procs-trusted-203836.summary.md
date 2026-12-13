## M6 measurement: idle-procs

- commit: `74b30f612229ce5582ca00791bb663a636aae7fa` (dirty false)
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPU
- app: `target/release/perf-m6/Pitwall.app`
- definition: per run a fresh app on an empty trusted project (no run configuration, no debug); from first frame + 10s for 30s: `pitwall` (the app process — the Host is in it) idle and interrupt wakeups and CPU time (rusage deltas), its threads by name, the app's descendant processes and internet sockets (`lsof -i`) every 1 s; idle memory (phys_footprint, app + WebKit) sampled at first frame + 10s and every 10 s after it (three samples at most, all kept per process), the run's value is the sample with the least sum; 3 runs

- verdict: **nothing spawned** (descendant processes 0, `run-ports` thread seen false, remote host configured false, internet sockets of `pitwall` 0)
- `pitwall` idle wakeups/s **0.03** (0.00 – 0.10, n=3), interrupt wakeups/s **8.78** (8.64 – 8.78, n=3), CPU ms/s **0.99** (0.98 – 1.04, n=3), threads **28.0** (28.0 – 28.0, n=3)
- app instance footprint **219.5** (210.5 – 221.2, n=3) MB, `pitwall` **62.1** (59.4 – 62.8, n=3) MB

| Run | cold ms | idle wk/s | intr wk/s | CPU ms/s | threads | descendants | excluded |
|---|---|---|---|---|---|---|---|
| 0 | 559.8 | 0.10 | 8.78 | 0.98 | 28 | 0 |  |
| 1 | 521.0 | 0.03 | 8.78 | 0.99 | 28 | 0 |  |
| 2 | 526.5 | 0.00 | 8.64 | 1.04 | 28 | 0 |  |

Threads of `pitwall` (run 0, end of window): `(unnamed)` × 3, `JavaScriptCore libpas scavenger` × 1, `Log work queue` × 1, `WebCore: Scrolling` × 1, `com.apple.NSEventThread` × 1, `main` × 1, `notify-rs fsevents loop` × 2, `pw-fs-watch` × 1, `pw-index-events` × 1, `tokio-rt-worker` × 16
