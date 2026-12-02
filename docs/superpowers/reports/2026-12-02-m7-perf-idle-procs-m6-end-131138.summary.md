## M6 measurement: idle-procs

- commit: `1341ecff191f77d98d28e8e089919d3e1ff86009` (dirty true)
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPU
- app: `target/perf-old/m6-end/Pitwall.app`
- definition: per run a fresh app on an empty untrusted project (no run configuration, no debug); from first frame + 10s for 30s: `pitwall` (the app process — the Host is in it) idle and interrupt wakeups and CPU time (rusage deltas), its threads by name, the app's descendant processes and internet sockets (`lsof -i`) every 1 s; idle memory (phys_footprint, app + WebKit) sampled at first frame + 10s and every 10 s after it (three samples at most, all kept per process), the run's value is the sample with the least sum; 3 runs

- verdict: **internet sockets open** (descendant processes 0, `run-ports` thread seen false, remote host configured false, internet sockets of `pitwall` 6)
- `pitwall` idle wakeups/s **0.07** (0.03 – 0.37, n=3), interrupt wakeups/s **6.52** (6.52 – 25.25, n=3), CPU ms/s **0.55** (0.52 – 3.86, n=3), threads **27.0** (26.0 – 27.0, n=3)
- app instance footprint **210.8** (210.5 – 211.0, n=2) MB, `pitwall` **61.7** (61.6 – 61.9, n=2) MB

| Run | cold ms | idle wk/s | intr wk/s | CPU ms/s | threads | descendants | excluded |
|---|---|---|---|---|---|---|---|
| 0 | 473.9 | 0.37 | 25.25 | 3.86 | 26 | 0 | window hidden |
| 1 | 462.7 | 0.07 | 6.52 | 0.52 | 27 | 0 |  |
| 2 | 467.0 | 0.03 | 6.52 | 0.55 | 27 | 0 |  |

Threads of `pitwall` (run 0, end of window): `(unnamed)` × 2, `JavaScriptCore libpas scavenger` × 1, `Log work queue` × 1, `WebCore: Scrolling` × 1, `com.apple.NSEventThread` × 1, `main` × 1, `notify-rs fsevents loop` × 2, `pw-fs-watch` × 1, `pw-index-events` × 1, `tokio-rt-worker` × 15
