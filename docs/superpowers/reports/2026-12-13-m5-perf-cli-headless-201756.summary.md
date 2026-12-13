## M5 record-only measurement: cli-headless

- commit: `47af31eb6599ecb30248698999cbdeea172d09eb` (dirty false)
- os: macOS 27.2.1 (26B131)
- hardware: Mac17,9 · Apple M5 Pro · 15 CPU
- app: `target/release/perf-m5/Pitwall.app`
- definition: `<bundle>/Contents/MacOS/pitwall tool project_list` wall clock from just before spawn to process exit, 1 warm-up + 20 calls back to back, no app (headless host in the CLI process)

- wall clock (spawn → exit): **9.9** (9.5 – 10.3, n=20) ms, warm-up 14.1 ms
- CLI log: `connected to the running app` × 0, `serving headless` × 21

| Call | ms | exit | stdout bytes | load 1-min |
|---|---|---|---|---|
| 0 (warm-up) | 14.1 | 0 | 344 | 2.5 |
| 1 | 10.3 | 0 | 344 | 2.5 |
| 2 | 10.0 | 0 | 344 | 2.5 |
| 3 | 9.8 | 0 | 344 | 2.5 |
| 4 | 9.5 | 0 | 344 | 2.5 |
| 5 | 9.8 | 0 | 344 | 2.5 |
| 6 | 10.2 | 0 | 344 | 2.5 |
| 7 | 9.8 | 0 | 344 | 2.5 |
| 8 | 9.7 | 0 | 344 | 2.5 |
| 9 | 10.0 | 0 | 344 | 2.5 |
| 10 | 10.1 | 0 | 344 | 2.5 |
| 11 | 9.7 | 0 | 344 | 2.5 |
| 12 | 9.5 | 0 | 344 | 2.5 |
| 13 | 9.8 | 0 | 344 | 2.5 |
| 14 | 9.9 | 0 | 344 | 2.5 |
| 15 | 9.8 | 0 | 344 | 2.5 |
| 16 | 10.2 | 0 | 344 | 2.5 |
| 17 | 10.0 | 0 | 344 | 2.5 |
| 18 | 9.8 | 0 | 344 | 2.5 |
| 19 | 9.9 | 0 | 344 | 2.5 |
| 20 | 9.9 | 0 | 344 | 2.5 |
