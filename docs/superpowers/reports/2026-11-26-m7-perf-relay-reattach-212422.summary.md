## M7 measurement: relay-reattach

- target: relay-live container (Linux aarch64), remote load 0.38 1.95 1.74 1/230 399
- local 1-minute load at start { 11.26 15.85 22.23 }
- relay binary: `/Users/jang2162/orca/workspaces/pitwall/m7-26/target/relay-dist/pitwall-relay-0.0.0-linux-aarch64-thinlto`

- restore → next run output: median 81 ms (71 – 107), 3 runs, same link every time true

| run | cut | restore → output ms | restore → Connected ms (upper) | same link |
|---|---|---|---|---|
| 0 | docker pause | 107 | 107 | true |
| 1 | docker pause | 81 | 81 | true |
| 2 | docker pause | 71 | 71 | true |
