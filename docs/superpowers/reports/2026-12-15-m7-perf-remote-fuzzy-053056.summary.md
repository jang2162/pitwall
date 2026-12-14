## M7 measurement: remote-fuzzy

- remote: jang2162@mac-mini.vpn.develma.com:22
- runs completed: 2 of 3
- error: "{\"message\":\"timed out waiting for the go-to-file popup (at the key: trust dialog in the DOM (first button disabled), dialogs 1 [\\\"trust-dialog\\\"], focus body, key handled false; at the timeout: trust dialog absent, dialogs 0, focus body; a second key handled true, popup opened)\",\"step\":\"remote_fuzzy\"}"

| item | local (per run) | remote (per run) |
|---|---|---|
| first query → first result frame, ms | 28.0 / 28.0 | 28.0 / 26.0 |
| warm query → first result frame p50, ms | 28.0 / 28.0 | 28.0 / 34.0 |
| warm query → first result frame max, ms | 30.0 / 29.0 | 42.0 / 81.0 |

connect (install + pair + link) ms per run: 2288.0 / 2346.0
