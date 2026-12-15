## Pitwall performance baseline

> **Not a baseline:** measured a `unknown` build. Baselines are release bundles.

- build: unknown (`/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf-probe/target/perf-old/now/Pitwall.app`)
- commit: `f8830d62aa88a759ba880d5ea27368435a1349e2` (uncommitted changes)
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPUs · 48 GiB
- runs: 5 measured (5 valid, 0 excluded) + 1 warm-up · idle = least sum of the samples at 10 · 20 · 30 s after the first frame · MB = 10^6 bytes
- label: now-ext bundle, empty project

| metric | median | min – max | target |
| --- | --- | --- | --- |
| cold start → project window first frame | 578 ms | 560 – 607 ms | < 1500 ms (within target) |
| idle memory (phys_footprint, app + WebKit) | 209.1 MB | 201.7 – 222.1 MB | < 300 MB (within target) |
| idle memory (RSS, same processes; reference) | 496.0 MB | 468.9 – 527.3 MB | |
| start → detached app process enters `main` | 112 ms | 99 – 141 ms | |

| run | cold start (ms) | app main (ms) | footprint (MB) | RSS (MB) | processes |
| --- | --- | --- | --- | --- | --- |
| 0 (warm-up) | 2139 | 1592 | 212.2 (10s 237.7 · 20s 214.5 · 30s 212.2) | 515.6 | com.apple.WebKit.WebContent 119.2 · pitwall 67.0 · com.apple.WebKit.GPU 13.3 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.7 · SetStoreUpdateService 2.3 |
| 1 | 560 | 99 | 205.3 (10s 264.5 · 20s 213.9 · 30s 205.3) | 468.9 | com.apple.WebKit.WebContent 114.7 · pitwall 64.1 · com.apple.WebKit.GPU 13.8 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 2 | 593 | 128 | 222.1 (10s 235.9 · 20s 222.3 · 30s 222.1) | 472.7 | com.apple.WebKit.WebContent 128.6 · pitwall 67.5 · com.apple.WebKit.GPU 13.2 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 3 | 578 | 112 | 201.7 (10s 293.7 · 20s 280.2 · 30s 201.7) | 496.0 | com.apple.WebKit.WebContent 111.3 · pitwall 64.6 · com.apple.WebKit.GPU 13.1 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 4 | 607 | 141 | 209.1 (10s 322.8 · 20s 309.0 · 30s 209.1) | 527.3 | com.apple.WebKit.WebContent 117.9 · pitwall 64.6 · com.apple.WebKit.GPU 13.9 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 5 | 560 | 99 | 212.1 (10s 237.0 · 20s 214.5 · 30s 212.1) | 513.3 | com.apple.WebKit.WebContent 118.9 · pitwall 66.7 · com.apple.WebKit.GPU 13.8 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.4 |

Start: wall clock just before the harness spawns `<bundle>/Contents/MacOS/pitwall <project>` (CLI cold start of a registered project). End: the project window's `perf_first_frame` mark: second requestAnimationFrame after the first React commit, timestamped by the app on receipt. Memory: sum of phys_footprint (Activity Monitor's Memory column) over the processes whose responsible pid is the app instance (the app and the WebKit WebContent/GPU/Networking it requested); the launch is spawned with responsibility disclaimed so that this group is the instance alone; memory sampled at each of idle_samples_secs after the first-frame mark (every sample is recorded per process); the run's value is the sample with the least sum; a run whose window was hidden at any time before the last sample, or whose screen was locked, is excluded. Cache: warm disk cache, new processes: no purge between runs; warm-up runs and excluded runs (window hidden before its first frame, screen locked) are recorded but left out of the medians.
