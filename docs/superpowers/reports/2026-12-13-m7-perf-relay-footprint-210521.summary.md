## M7 measurement: relay-footprint

- target: jang2162@mac-mini.vpn.develma.com:22 (Darwin arm64), remote load { 1.79 1.63 1.53 }
- local 1-minute load at start { 3.53 3.63 3.90 }
- relay binary: `/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf/target/relay-dist/pitwall-relay-0.0.0-macos-aarch64`

| item | value | M7-P13 | |
|---|---|---|---|
| idle RSS, no project | 30.5 MiB | < 30 MiB | **over** |
| RSS, one project (no LSP) | 37.8 MiB | < 80 MiB | within |
| daemon start → first status | 62.4 ms | < 300 ms | within |
| binary, one version | 41.5 MiB | < 56 MiB | within |
| state without logs | 0.2 MiB | < 10 MiB | within |

Two versions on disk: 83.0 MiB (2 × one binary); logs 4 KiB (not counted).
