## M7 measurement: remote-fuzzy

- remote: jang2162@mac-mini.vpn.develma.com:22
- runs completed: 2 of 3
- error: "{\"message\":\"timed out waiting for the go-to-file popup\",\"step\":\"remote_fuzzy\"}"

| item | local (per run) | remote (per run) |
|---|---|---|
| first query → first result frame, ms | 36.0 / 33.0 | 50.0 / 82.0 |
| warm query → first result frame p50, ms | 33.0 / 33.0 | 36.0 / 50.0 |
| warm query → first result frame max, ms | 34.0 / 36.0 | 116.0 / 117.0 |

connect (install + pair + link) ms per run: 2537.0 / 2685.0
