## M7 measurement: remote-fuzzy

- remote: jang2162@mac-mini.vpn.develma.com:22
- runs completed: 2 of 3
- error: "{\"message\":\"timed out waiting for the go-to-file popup (trust dialog absent, dialogs 0, focus body)\",\"step\":\"remote_fuzzy\"}"

| item | local (per run) | remote (per run) |
|---|---|---|
| first query → first result frame, ms | 27.0 / 28.0 | 43.0 / 28.0 |
| warm query → first result frame p50, ms | 28.0 / 28.0 | 29.0 / 30.0 |
| warm query → first result frame max, ms | 30.0 / 28.0 | 43.0 / 55.0 |

connect (install + pair + link) ms per run: 2354.0 / 2304.0
