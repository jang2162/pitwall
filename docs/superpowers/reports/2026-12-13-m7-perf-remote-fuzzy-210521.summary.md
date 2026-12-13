## M7 measurement: remote-fuzzy

- remote: jang2162@mac-mini.vpn.develma.com:22
- runs completed: 2 of 3
- error: "{\"message\":\"timed out waiting for the go-to-file popup\",\"step\":\"remote_fuzzy\"}"

| item | local (per run) | remote (per run) |
|---|---|---|
| first query → first result frame, ms | 33.0 / 35.0 | 67.0 / 600.0 |
| warm query → first result frame p50, ms | 34.0 / 34.0 | 50.0 / 50.0 |
| warm query → first result frame max, ms | 34.0 / 35.0 | 82.0 / 117.0 |

connect (install + pair + link) ms per run: 2751.0 / 3478.0
