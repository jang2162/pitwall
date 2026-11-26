## M7 measurement: relay-footprint

- target: relay-live container (Linux aarch64), remote load 0.54 2.14 1.79 1/225 167
- local 1-minute load at start { 12.66 16.27 22.45 }
- relay binary: `/Users/jang2162/orca/workspaces/pitwall/m7-26/target/relay-dist/pitwall-relay-0.0.0-linux-aarch64-thinlto`

| item | value | M7-P13 | |
|---|---|---|---|
| idle RSS, no project | 27.1 MiB | < 30 MiB | within |
| RSS, one project (no LSP) | 31.6 MiB | < 80 MiB | within |
| daemon start → first status | 32.8 ms | < 300 ms | within |
| binary, one version | 54.6 MiB | < 56 MiB | within |
| state without logs | 0.2 MiB | < 10 MiB | within |

Two versions on disk: 109.2 MiB (2 × one binary); logs 8 KiB (not counted).
