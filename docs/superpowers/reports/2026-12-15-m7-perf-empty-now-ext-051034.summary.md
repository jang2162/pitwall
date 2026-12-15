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
| cold start → project window first frame | 604 ms | 581 – 632 ms | < 1500 ms (within target) |
| idle memory (phys_footprint, app + WebKit) | 211.1 MB | 203.9 – 214.4 MB | < 300 MB (within target) |
| idle memory (RSS, same processes; reference) | 482.1 MB | 470.2 – 547.7 MB | |
| start → detached app process enters `main` | 130 ms | 107 – 143 ms | |

| run | cold start (ms) | app main (ms) | footprint (MB) | RSS (MB) | processes |
| --- | --- | --- | --- | --- | --- |
| 0 (warm-up) | 609 | 109 | 210.9 (10s 235.9 · 20s 213.3 · 30s 210.9) | 522.8 | com.apple.WebKit.WebContent 119.5 · pitwall 65.9 · com.apple.WebKit.GPU 12.8 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 1 | 632 | 143 | 208.3 (10s 267.3 · 20s 210.6 · 30s 208.3) | 470.2 | com.apple.WebKit.WebContent 116.2 · pitwall 66.1 · com.apple.WebKit.GPU 13.3 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 2 | 598 | 119 | 212.6 (10s 310.2 · 20s 215.2 · 30s 212.6) | 514.7 | com.apple.WebKit.WebContent 118.8 · pitwall 67.4 · com.apple.WebKit.GPU 13.7 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 3 | 581 | 107 | 211.1 (10s 269.3 · 20s 213.7 · 30s 211.1) | 475.9 | com.apple.WebKit.WebContent 116.6 · pitwall 68.7 · com.apple.WebKit.GPU 13.2 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 4 | 604 | 140 | 214.4 (10s 342.6 · 20s 215.2 · 30s 214.4) | 547.7 | com.apple.WebKit.WebContent 120.5 · pitwall 67.2 · com.apple.WebKit.GPU 13.9 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 5 | 611 | 130 | 203.9 (10s 279.3 · 20s 265.3 · 30s 203.9) | 482.1 | com.apple.WebKit.WebContent 112.8 · pitwall 65.5 · com.apple.WebKit.GPU 13.1 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.2 |

Start: wall clock just before the harness spawns `<bundle>/Contents/MacOS/pitwall <project>` (CLI cold start of a registered project). End: the project window's `perf_first_frame` mark: second requestAnimationFrame after the first React commit, timestamped by the app on receipt. Memory: sum of phys_footprint (Activity Monitor's Memory column) over the processes whose responsible pid is the app instance (the app and the WebKit WebContent/GPU/Networking it requested); the launch is spawned with responsibility disclaimed so that this group is the instance alone; memory sampled at each of idle_samples_secs after the first-frame mark (every sample is recorded per process); the run's value is the sample with the least sum; a run whose window was hidden at any time before the last sample, or whose screen was locked, is excluded. Cache: warm disk cache, new processes: no purge between runs; warm-up runs and excluded runs (window hidden before its first frame, screen locked) are recorded but left out of the medians.
