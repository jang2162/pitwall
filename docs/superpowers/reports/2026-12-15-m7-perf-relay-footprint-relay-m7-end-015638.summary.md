## M7 measurement: relay-footprint

- target: jang2162@mac-mini.vpn.develma.com:22 (Darwin arm64), remote load { 1.41 1.40 1.41 }
- local 1-minute load at start { 7.98 7.71 6.77 }
- relay binary: `/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf-probe/target/perf-old/relay-m7-end/pitwall-relay-0.0.0-macos-aarch64`

| item | value | M7-P13 | |
|---|---|---|---|
| idle RSS, no project | 29.1 MiB | < 30 MiB | within |
| RSS, one project (no LSP) | 36.1 MiB | < 80 MiB | within |
| daemon start → first status | 51.1 ms | < 300 ms | within |
| binary, one version | 40.4 MiB | < 56 MiB | within |
| state without logs | 0.2 MiB | < 10 MiB | within |

Two versions on disk: 80.8 MiB (2 × one binary); logs 4 KiB (not counted).
