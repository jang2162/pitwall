## Pitwall performance baseline

- build: release (`/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf/target/release/bundle/macos/Pitwall.app`)
- commit: `147ac48240ec4cdb4d31ed081b8176c654d2c48a` (uncommitted changes)
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPUs · 48 GiB
- runs: 5 measured (5 valid, 0 excluded) + 1 warm-up · idle = least sum of the samples at 10 · 20 · 30 s after the first frame · MB = 10^6 bytes
- project: `/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf/target/perf-git/graph`

| metric | median | min – max | target |
| --- | --- | --- | --- |
| cold start → project window first frame | 582 ms | 551 – 601 ms | < 1500 ms (within target) |
| idle memory (phys_footprint, app + WebKit) | 282.0 MB | 233.2 – 326.9 MB | < 300 MB (within target) |
| idle memory (RSS, same processes; reference) | 521.4 MB | 502.5 – 568.7 MB | |
| start → detached app process enters `main` | 129 ms | 118 – 132 ms | |

| run | cold start (ms) | app main (ms) | footprint (MB) | RSS (MB) | processes |
| --- | --- | --- | --- | --- | --- |
| 0 (warm-up) | 1967 | 1498 | 232.5 (10s 313.9 · 20s 232.7 · 30s 232.5) | 515.4 | com.apple.WebKit.WebContent 126.0 · pitwall 77.1 · com.apple.WebKit.GPU 16.7 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 1 | 578 | 124 | 282.0 (10s 307.6 · 20s 282.0 · 30s 282.0) | 519.0 | com.apple.WebKit.WebContent 177.2 · pitwall 77.2 · com.apple.WebKit.GPU 14.7 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 2 | 601 | 131 | 263.8 (10s 288.9 · 20s 263.8 · 30s 263.8) | 502.5 | com.apple.WebKit.WebContent 160.9 · pitwall 75.4 · com.apple.WebKit.GPU 14.5 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 5.0 · SetStoreUpdateService 2.3 |
| 3 | 551 | 118 | 326.9 (10s 352.0 · 20s 326.9 · 30s 326.9) | 568.7 | com.apple.WebKit.WebContent 223.0 · pitwall 76.6 · com.apple.WebKit.GPU 14.6 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 4 | 582 | 129 | 233.2 (10s 309.8 · 20s 233.3 · 30s 233.2) | 521.4 | com.apple.WebKit.WebContent 129.1 · pitwall 76.7 · com.apple.WebKit.GPU 14.6 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 5 | 585 | 132 | 311.4 (10s 338.4 · 20s 311.4 · 30s 311.4) | 550.5 | com.apple.WebKit.WebContent 205.7 · pitwall 76.5 · com.apple.WebKit.GPU 16.6 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |

Start: wall clock just before the harness spawns `<bundle>/Contents/MacOS/pitwall <project>` (CLI cold start of a registered project). End: the project window's `perf_first_frame` mark: second requestAnimationFrame after the first React commit, timestamped by the app on receipt. Memory: sum of phys_footprint (Activity Monitor's Memory column) over the processes whose responsible pid is the app instance (the app and the WebKit WebContent/GPU/Networking it requested); the launch is spawned with responsibility disclaimed so that this group is the instance alone; memory sampled at each of idle_samples_secs after the first-frame mark (every sample is recorded per process); the run's value is the sample with the least sum; a run whose window was hidden at any time before the last sample, or whose screen was locked, is excluded. Cache: warm disk cache, new processes: no purge between runs; warm-up runs and excluded runs (window hidden before its first frame, screen locked) are recorded but left out of the medians.
