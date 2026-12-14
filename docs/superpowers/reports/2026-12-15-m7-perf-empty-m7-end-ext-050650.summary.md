## Pitwall performance baseline

> **Not a baseline:** measured a `unknown` build. Baselines are release bundles.

- build: unknown (`/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf-probe/target/perf-old/m7-end/Pitwall.app`)
- commit: `f8830d62aa88a759ba880d5ea27368435a1349e2` (uncommitted changes)
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPUs · 48 GiB
- runs: 5 measured (5 valid, 0 excluded) + 1 warm-up · idle = least sum of the samples at 10 · 20 · 30 s after the first frame · MB = 10^6 bytes
- label: m7-end-ext bundle, empty project

| metric | median | min – max | target |
| --- | --- | --- | --- |
| cold start → project window first frame | 595 ms | 553 – 612 ms | < 1500 ms (within target) |
| idle memory (phys_footprint, app + WebKit) | 204.5 MB | 197.3 – 205.6 MB | < 300 MB (within target) |
| idle memory (RSS, same processes; reference) | 478.9 MB | 462.9 – 500.0 MB | |
| start → detached app process enters `main` | 127 ms | 96 – 135 ms | |

| run | cold start (ms) | app main (ms) | footprint (MB) | RSS (MB) | processes |
| --- | --- | --- | --- | --- | --- |
| 0 (warm-up) | 711 | 165 | 207.9 (10s 232.4 · 20s 218.6 · 30s 207.9) | 537.7 | com.apple.WebKit.WebContent 116.6 · pitwall 65.9 · com.apple.WebKit.GPU 12.7 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 1 | 553 | 96 | 197.3 (10s 273.6 · 20s 250.7 · 30s 197.3) | 471.9 | com.apple.WebKit.WebContent 107.9 · pitwall 62.9 · com.apple.WebKit.GPU 13.7 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.2 |
| 2 | 595 | 128 | 205.6 (10s 279.2 · 20s 217.2 · 30s 205.6) | 478.9 | com.apple.WebKit.WebContent 114.5 · pitwall 65.2 · com.apple.WebKit.GPU 13.2 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 3 | 596 | 127 | 205.4 (10s 297.7 · 20s 214.6 · 30s 205.4) | 500.0 | com.apple.WebKit.WebContent 114.7 · pitwall 64.1 · com.apple.WebKit.GPU 13.8 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 4 | 612 | 135 | 204.5 (10s 263.7 · 20s 204.8 · 30s 204.5) | 462.9 | com.apple.WebKit.WebContent 114.0 · pitwall 64.1 · com.apple.WebKit.GPU 13.7 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 5 | 575 | 110 | 204.2 (10s 229.3 · 20s 215.6 · 30s 204.2) | 497.6 | com.apple.WebKit.WebContent 114.0 · pitwall 64.2 · com.apple.WebKit.GPU 13.2 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 5.0 · SetStoreUpdateService 2.3 |

Start: wall clock just before the harness spawns `<bundle>/Contents/MacOS/pitwall <project>` (CLI cold start of a registered project). End: the project window's `perf_first_frame` mark: second requestAnimationFrame after the first React commit, timestamped by the app on receipt. Memory: sum of phys_footprint (Activity Monitor's Memory column) over the processes whose responsible pid is the app instance (the app and the WebKit WebContent/GPU/Networking it requested); the launch is spawned with responsibility disclaimed so that this group is the instance alone; memory sampled at each of idle_samples_secs after the first-frame mark (every sample is recorded per process); the run's value is the sample with the least sum; a run whose window was hidden at any time before the last sample, or whose screen was locked, is excluded. Cache: warm disk cache, new processes: no purge between runs; warm-up runs and excluded runs (window hidden before its first frame, screen locked) are recorded but left out of the medians.
