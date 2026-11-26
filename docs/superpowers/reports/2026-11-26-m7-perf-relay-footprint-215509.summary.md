## M7 measurement: relay-footprint

- target: jang2162@byeonghyeon-ui-Macmini.local:22 (Darwin arm64), remote load { 1.88 1.93 1.88 }
- local 1-minute load at start { 8.01 13.92 18.15 }
- relay binary: `/Users/jang2162/orca/workspaces/pitwall/m7-26b/target/relay-dist/pitwall-relay-0.0.0-macos-aarch64`

| item | value | M7-P13 | |
|---|---|---|---|
| idle RSS, no project | 28.8 MiB | < 30 MiB | within |
| RSS, one project (no LSP) | 36.1 MiB | < 80 MiB | within |
| daemon start → first status | 56.3 ms | < 300 ms | within |
| binary, one version | 44.7 MiB | < 56 MiB | within |
| state without logs | 0.2 MiB | < 10 MiB | within |

Two versions on disk: 89.3 MiB (2 × one binary); logs 4 KiB (not counted).
