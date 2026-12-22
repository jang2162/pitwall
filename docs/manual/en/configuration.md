# Configuration

Where Pitwall keeps its settings, and what the common keys do. This page is for people who want to change the defaults.

## Change a setting

Open **Settings…** in the **Pitwall** menu. The settings window lists every key with its description and the file that sets it. You can also edit the files yourself.

## Files

| File | Content |
| --- | --- |
| `~/.config/pitwall/settings.toml` | Your settings for all projects |
| `~/.config/pitwall/settings.local.toml` | Settings for this computer only |
| `~/.config/pitwall/keymap.toml` | Your keyboard shortcuts |
| `<project>/.pitwall/project.toml` | Settings that the team shares |
| `<project>/.pitwall/project.local.toml` | Your settings for this project |
| `<project>/.pitwall/run/<id>.toml` | One run configuration |
| `<project>/.pitwall/db/<id>.toml` | One database connection, without its password |

Passwords go to the system keychain, not to these files. Set `PITWALL_CONFIG_DIR` to an absolute path to use another folder than `~/.config/pitwall`.

A key such as `update.channel` is written like this:

```toml
schema = 1

[update]
channel = "preview"
```

## Keys

### General

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `ui.language` | text | `"system"` | UI language: `system`, `ko`, `en` or another language tag |
| `update.channel` | choice | `"stable"` | Update channel: `stable` or `preview` |
| `update.check_on_startup` | boolean | `true` | Checks for a new version on GitHub when the app starts. The menu item works even when this is off |
| `diagnostics.crash_reports` | boolean | `false` | Consent to send crash reports. Pitwall does not send anything yet |
| `git.path` | text | none | The `git` executable. Without it, `git` on the login shell `PATH` |
| `terminal.shell` | list | none | The shell command of a terminal. Without it, `$SHELL -l` |

### Editor and language servers

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `editor.font_family` | text | none | Code font. Without it, the system monospace font |
| `editor.font_size` | integer, 6 to 72 | `13` | Code font size in pixels |
| `lsp.lightbulb` | boolean | `true` | Shows a light bulb when the line has code actions |
| `lsp.idle_shutdown_minutes` | integer, 0 to 1440 | `10` | Minutes a language server runs after its last file closes |
| `lsp.<id>.enabled` | boolean | `true` | Uses this language server |
| `lsp.<id>.path` | text | none | The server executable. Without it: project, `PATH`, then the installed one |
| `lsp.<id>.settings` | table | none | Settings that Pitwall passes to the server |
| `dap.<id>.enabled` | boolean | `true` | Uses this debug adapter |
| `dap.<id>.path` | text | none | The debug adapter executable |

### Databases

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `db.grid_max_rows` | integer, 1 to 1000000 | `100000` | Most rows in a result grid |
| `db.grid_max_bytes` | integer, 1 MiB to 256 MiB | `67108864` | Most cell bytes in a result grid |
| `db.cell_max_bytes` | integer, 1 KiB to 16 MiB | `1048576` | Largest cell in bytes. Longer values are cut |
| `db.connect_timeout` | integer, 1 to 600 | `10` | Seconds to wait for a connection |
| `db.redis_response_timeout` | integer, 1 to 600 | `30` | Seconds to wait for a Redis reply |
| `db.redis_key_separator` | text | `":"` | Separator of the Redis key tree |
| `db.unattended_transaction_minutes` | integer, 1 to 1440 | `10` | Minutes an open transaction is kept after its project tab closes |

### Agents

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `mcp.preset` | choice | `"standard"` | Exposed tools: `read-only`, `standard` or `full` |
| `mcp.auto_approve` | list | `[]` | Tiers that Pitwall allows without asking: `read`, `write`, `exec` |
| `mcp.tools.<name>` | boolean | none | Turns one tool on or off. The name can be a pattern |
| `mcp.groups.<name>` | boolean | none | Turns a tool group on or off, such as `db` or `git` |
| `mcp.policy.production` | choice | `"block"` | Agent calls on a production database: `block` or `ask` |
| `mcp.policy.approval_timeout_secs` | integer, 1 to 86400 | `300` | Seconds that Pitwall waits for your answer |
| `mcp.audit.retention_days` | integer, 0 to 3650 | `90` | Days to keep the call log. `0` keeps it forever |
| `mcp.http.enabled` | boolean | `false` | Accepts agents over HTTP on this computer, with a token |
| `mcp.http.port` | integer, 1 to 65535 | `7425` | Port of the HTTP endpoint |

### External tools

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `open_with.default` | text | none | Id of the tool that `⌘⌥E` opens |
| `open_with.tools.<id>.label` | text | none | Name of the tool. A new tool needs one |
| `open_with.tools.<id>.command` | list | none | Command that opens a folder. `{project_root}` is replaced |
| `open_with.tools.<id>.file_command` | list | none | Command that opens a file. `{file}` and `{line}` are replaced |

## Keyboard shortcuts

Add bindings to `keymap.toml`. A binding replaces the default keys of that action unless you set `mode = "add"`.

```toml
schema = 1

[[bindings]]
action = "search.gotoFile"
key = "cmd+p"
```

## Run configurations

Create them in the app, or write a file in `.pitwall/run/`:

```toml
schema = 1
name = "Dev Server"
type = "shell"
command = "pnpm dev"
```

## Next

- [Connect an agent](how-to/connect-an-agent.md)
- [Troubleshooting](troubleshooting.md)
