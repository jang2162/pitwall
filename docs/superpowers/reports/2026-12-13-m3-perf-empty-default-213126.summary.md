## Pitwall performance baseline

- build: release (`/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf/target/release/perf-m3/default/Pitwall.app`)
- commit: `c9f41bf9823789bed81421defc2221a9252dce32`
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPUs · 48 GiB
- runs: 5 measured (5 valid, 0 excluded) + 1 warm-up · idle = least sum of the samples at 10 · 20 · 30 s after the first frame · MB = 10^6 bytes
- label: default bundle (release, no perf-fake-db)

| metric | median | min – max | target |
| --- | --- | --- | --- |
| cold start → project window first frame | 593 ms | 580 – 611 ms | < 1500 ms (within target) |
| idle memory (phys_footprint, app + WebKit) | 223.0 MB | 217.2 – 223.6 MB | < 300 MB (within target) |
| idle memory (RSS, same processes; reference) | 483.3 MB | 466.5 – 508.7 MB | |
| start → detached app process enters `main` | 122 ms | 109 – 129 ms | |

| run | cold start (ms) | app main (ms) | footprint (MB) | RSS (MB) | processes |
| --- | --- | --- | --- | --- | --- |
| 0 (warm-up) | 1813 | 1301 | 223.2 (10s 251.1 · 20s 225.6 · 30s 223.2) | 529.3 | com.apple.WebKit.WebContent 134.1 · pitwall 62.4 · com.apple.WebKit.GPU 14.1 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.8 · SetStoreUpdateService 2.3 |
| 1 | 580 | 122 | 223.6 (10s 286.7 · 20s 223.7 · 30s 223.6) | 466.5 | com.apple.WebKit.WebContent 129.1 · pitwall 65.1 · com.apple.WebKit.GPU 16.8 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 2 | 593 | 122 | 223.3 (10s 253.2 · 20s 234.2 · 30s 223.3) | 483.3 | com.apple.WebKit.WebContent 129.2 · pitwall 64.7 · com.apple.WebKit.GPU 16.6 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 3 | 611 | 129 | 217.2 (10s 295.2 · 20s 219.6 · 30s 217.2) | 479.3 | com.apple.WebKit.WebContent 125.9 · pitwall 64.0 · com.apple.WebKit.GPU 14.5 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 4 | 591 | 120 | 223.0 (10s 322.9 · 20s 223.5 · 30s 223.0) | 508.7 | com.apple.WebKit.WebContent 130.8 · pitwall 64.7 · com.apple.WebKit.GPU 14.6 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |
| 5 | 593 | 109 | 220.1 (10s 317.0 · 20s 222.6 · 30s 220.1) | 497.5 | com.apple.WebKit.WebContent 127.1 · pitwall 63.8 · com.apple.WebKit.GPU 16.6 · com.apple.audio.SandboxHelper 5.6 · com.apple.WebKit.Networking 4.9 · SetStoreUpdateService 2.3 |

Start: wall clock just before the harness spawns `<bundle>/Contents/MacOS/pitwall <project>` (CLI cold start of a registered project). End: the project window's `perf_first_frame` mark: second requestAnimationFrame after the first React commit, timestamped by the app on receipt. Memory: sum of phys_footprint (Activity Monitor's Memory column) over the processes whose responsible pid is the app instance (the app and the WebKit WebContent/GPU/Networking it requested); the launch is spawned with responsibility disclaimed so that this group is the instance alone; memory sampled at each of idle_samples_secs after the first-frame mark (every sample is recorded per process); the run's value is the sample with the least sum; a run whose window was hidden at any time before the last sample, or whose screen was locked, is excluded. Cache: warm disk cache, new processes: no purge between runs; warm-up runs and excluded runs (window hidden before its first frame, screen locked) are recorded but left out of the medians.
