# Configuration

Where Pitwall keeps its settings, and what the common keys do. This page is for people who want to change the defaults.

## Change a setting

Open **Settings…** in the **Pitwall** menu. Choose a group in the menu on the left, or type what you look for in the search field above it. The search covers every group and also finds a key by its name, such as `editor.font_size`.

To change a value for one project only, choose the project under **Project settings**. You can also edit the files yourself. **Open Settings File** at the bottom left opens your `settings.toml`.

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
| `ui.density` | choice | `"default"` | Size of the side buttons, tab strip, top bar and status bar: `default` or `compact` (small). Not synced between machines |
| `update.channel` | choice | `"stable"` | Update channel: `stable` or `preview` (test versions) |
| `update.check_on_startup` | boolean | `true` | Checks for a new version on GitHub when the app starts. Checking from the menu or the settings window works even when this is off |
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

### Run history

These keys work only in the global `settings.toml`.

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `run.history.enabled` | boolean | `true` | Keeps a record of each run for 90 days. When off, later runs leave no record and no log |
| `run.history.logs` | boolean | `true` | Saves the log of finished runs with secret values masked |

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

To run a program without a shell, use `command`. Each item of `args` is passed as one argument:

```toml
schema = 1
name = "Tests"
type = "command"
program = "uv"
args = ["run", "pytest", "-q"]
```

Pitwall 0.2.0 and earlier cannot use `command` configurations, or configurations that name one in `before`.

### Wait for a server

In the configuration editor, set **Ready when** on a server that other configurations need, or add `[ready]` to its file:

```toml
schema = 1
name = "Database"
type = "docker-compose"
services = ["db"]

[ready]
port = 5432
timeout = "60s"
```

A configuration with `before = ["database"]` then starts when the port accepts connections. Instead of `port` you can set `log` to a regular expression that matches a line of the output. `timeout` goes from `1s` to `1h`.

If the server ends first or the time runs out, the rest does not start. Pitwall uses a server that already runs, and never restarts one by itself. When a server ends without being stopped, you get a notification with a **Rerun** button.

### Send a command to a remote host

Save the host in your own `settings.toml`. A `[[remote_hosts]]` entry in a project file has no effect.

```toml
[[remote_hosts]]
nickname = "staging"
host = "staging"          # a name from ~/.ssh/config, or an address
```

Then add a run configuration of type `ssh` in **Edit configurations…**, or write it yourself:

```toml
schema = 1
name = "Staging disk"
type = "ssh"
host = "staging"
script = 'df -h "$1"'
args = ["/var/lib"]
timeout = "30s"
```

The host's `sh` runs the script once, whatever the login shell is. Put values in `args` or `env`: they arrive unchanged. `timeout` goes from `1s` to `1h` and is `60s` by default. Stopping the run ends the command on the host. If Pitwall cannot confirm that, the run says that it may still be running.

While it waits for the connection, the run says **Connecting**. If you stop it then, or it cannot connect within 60 seconds, the command does not run. Raise `connect_timeout` for a host that takes longer, such as one where you approve the sign-in on a phone or in a browser. `timeout` counts from when it is connected. Time you spend entering a password in Pitwall counts toward neither.

Pitwall shows the address, the script and the arguments before the first run, and again when any of them changes. For a production server it asks every time.

To mark a production server or open a host to agents, open a new tab, select **Remote Hosts**, and select **Command access…** on the host. See [Commands on remote hosts](how-to/connect-an-agent.md#commands-on-remote-hosts). Pitwall saves your choices in `settings.toml`:

| Key of `[[remote_hosts]]` | Default | In **Command access…** |
| --- | --- | --- |
| `production` | `false` | **Production server** |
| `agent` | `false` | **Allow commands from agents** |
| `agent_approval` | `"ask"` | **Approval**: `ask`, `saved`, `session` or `never` |
| `connect_timeout` | `"60s"` | **Connection time limit**: from `5s` to `1h`. When empty, 60 seconds, or `ConnectTimeout` from `~/.ssh/config` if that is longer |

An `ssh` configuration cannot be a step of `before` or of a compound configuration. Pitwall 0.2.0 and earlier cannot use `ssh` configurations.

An SSH tunnel of a database connection can also use the name of a saved host.

### Compare values between machines

A personal file (`*.local.toml`) can change a run configuration or a database connection on one machine only. To see these values side by side, open **Edit configurations…** and select **Compare values by machine…**. The table has this computer and the machines of the project that are connected. It shows that a secret value exists, but not the value.

## Run history

The list on the left of the **Run** tool window shows running and past runs together. Select one under **Past Runs** to see its log on the right. Its duration and exit code are above the log. In a project on a remote machine, it shows the history of that machine.

Pitwall keeps who started a run, where, when, how long it took and its exit code for 90 days. It saves the last 1 MiB of the log for 7 days, for the latest 20 finished runs of each project and up to 200 MiB in total. Logs of `sql` configurations are not saved, because they hold query results.

Before it saves a log, Pitwall masks:

- Every value from `env`, `env_file` and the profile of the configuration.
- Values of other environment variables whose name points to a secret, such as `GITHUB_TOKEN`.
- Passwords in URLs and values such as `--token=…` on the command line.

> [!WARNING]
> Masking is not complete. It misses values shorter than 6 characters, values printed in another form such as a hash, and secrets that the program creates or reads itself. If your logs can hold such secrets, set `run.history.logs = false`.

To stop saving, turn off **Save run history** or **Save logs of finished runs** in the **Run** section of Settings. To delete what is already saved, use the trash button next to **Past Runs**.

The files are in `~/.local/state/pitwall/runs/`. Only your user account can read them.

## Next

- [Connect an agent](how-to/connect-an-agent.md)
- [Troubleshooting](troubleshooting.md)
