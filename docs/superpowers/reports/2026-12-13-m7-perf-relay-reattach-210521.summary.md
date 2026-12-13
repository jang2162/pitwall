## M7 measurement: relay-reattach

- target: jang2162@mac-mini.vpn.develma.com:22 (Darwin arm64), remote load { 1.64 1.61 1.52 }
- local 1-minute load at start { 9.45 7.01 5.27 }
- relay binary: `/Users/jang2162/Projects/Personal/.worktrees/pitwall/v1-perf/target/relay-dist/pitwall-relay-0.0.0-macos-aarch64`

- restore → next run output: median 201 ms (197 – 281), 3 runs, same link every time true

| run | cut | restore → output ms | restore → Connected ms (upper) | same link |
|---|---|---|---|---|
| 0 | kill ssh | 201 | 201 | true |
| 1 | kill ssh | 281 | 281 | true |
| 2 | kill ssh | 197 | 197 | true |
