## M7 measurement: relay-reattach

- target: jang2162@byeonghyeon-ui-Macmini.local:22 (Darwin arm64), remote load { 1.99 1.95 1.89 }
- local 1-minute load at start { 12.44 14.70 18.02 }
- relay binary: `/Users/jang2162/orca/workspaces/pitwall/m7-26b/target/relay-dist/pitwall-relay-0.0.0-macos-aarch64`

- restore → next run output: median 167 ms (164 – 170), 3 runs, same link every time true

| run | cut | restore → output ms | restore → Connected ms (upper) | same link |
|---|---|---|---|---|
| 0 | kill ssh | 164 | 164 | true |
| 1 | kill ssh | 167 | 167 | true |
| 2 | kill ssh | 170 | 170 | true |
