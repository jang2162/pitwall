## Pitwall performance baseline

> **Not a baseline:** measured a `unknown` build. Baselines are release bundles.

- build: unknown (`/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf-probe/target/perf-old/m7-end/Pitwall.app`)
- commit: `f8830d62aa88a759ba880d5ea27368435a1349e2`
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPUs · 48 GiB
- runs: 5 measured (5 valid, 0 excluded) + 1 warm-up · idle = least sum of the samples at 10 · 20 · 30 s after the first frame · MB = 10^6 bytes
- label: m7-end-ext bundle, empty project

| metric | median | min – max | target |
| --- | --- | --- | --- |
| cold start → project window first frame | 593 ms | 581 – 675 ms | < 1500 ms (within target) |
| idle memory (phys_footprint, app + WebKit) | 205.8 MB | 204.4 – 318.4 MB | < 300 MB (within target) |
| idle memory (RSS, same processes; reference) | 499.9 MB | 464.7 – 540.3 MB | |
| start → detached app process enters `main` | 126 ms | 94 – 137 ms | |

| run | cold start (ms) | app main (ms) | footprint (MB) | RSS (MB) | processes |
| --- | --- | --- | --- | --- | --- |
| 0 (warm-up) | 751 | 183 | 203.5 (10s 317.0 · 20s 294.0 · 30s 203.5) | 515.8 | com.apple.WebKit.WebContent 114.8 · pitwall 63.0 · com.apple.WebKit.GPU 13.2 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 1 | 592 | 106 | 318.4 (10s 341.4 · 20s 318.5 · 30s 318.4) | 540.3 | com.apple.WebKit.WebContent 226.3 · pitwall 66.1 · com.apple.WebKit.GPU 13.2 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 2 | 675 | 137 | 204.4 (10s 227.0 · 20s 205.2 · 30s 204.4) | 474.1 | com.apple.WebKit.WebContent 113.1 · pitwall 64.8 · com.apple.WebKit.GPU 13.7 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 3 | 619 | 132 | 206.0 (10s 230.4 · 20s 216.8 · 30s 206.0) | 499.9 | com.apple.WebKit.WebContent 114.4 · pitwall 65.8 · com.apple.WebKit.GPU 13.1 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 4 | 593 | 126 | 205.8 (10s 229.8 · 20s 208.3 · 30s 205.8) | 520.9 | com.apple.WebKit.WebContent 115.0 · pitwall 64.9 · com.apple.WebKit.GPU 13.1 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 5 | 581 | 94 | 205.2 (10s 263.8 · 20s 207.8 · 30s 205.2) | 464.7 | com.apple.WebKit.WebContent 113.1 · pitwall 66.1 · com.apple.WebKit.GPU 13.3 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |

Start: wall clock just before the harness spawns `<bundle>/Contents/MacOS/pitwall <project>` (CLI cold start of a registered project). End: the project window's `perf_first_frame` mark: second requestAnimationFrame after the first React commit, timestamped by the app on receipt. Memory: sum of phys_footprint (Activity Monitor's Memory column) over the processes whose responsible pid is the app instance (the app and the WebKit WebContent/GPU/Networking it requested); the launch is spawned with responsibility disclaimed so that this group is the instance alone; memory sampled at each of idle_samples_secs after the first-frame mark (every sample is recorded per process); the run's value is the sample with the least sum; a run whose window was hidden at any time before the last sample, or whose screen was locked, is excluded. Cache: warm disk cache, new processes: no purge between runs; warm-up runs and excluded runs (window hidden before its first frame, screen locked) are recorded but left out of the medians.
