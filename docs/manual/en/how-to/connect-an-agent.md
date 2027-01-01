# Connect an agent

Let a coding agent use Pitwall's tools over MCP (Model Context Protocol). This page is for people who use Claude Code, Codex, Cursor or another MCP client.

## Register Pitwall from the settings window

1. Open **Settings…** and select **Connection** under **Agents**.
2. Find your agent under **Register automatically** and select **Register…**.
3. Read the change that Pitwall shows, then select **Approve and write**.

Pitwall writes nothing before you approve. If the settings file exists, Pitwall copies it to a backup folder first.

## Register Pitwall yourself

Install the `pitwall` command first (see [Getting started](../getting-started.md#5-install-the-pitwall-command)).

Claude Code, for all projects:

```bash
claude mcp add --transport stdio --scope user pitwall -- pitwall mcp
```

Codex:

```bash
codex mcp add pitwall -- pitwall mcp
```

Cursor, in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pitwall": { "command": "pitwall", "args": ["mcp"] }
  }
}
```

`pitwall mcp` uses the project of the folder that the agent runs in. Add `--project <path>` to choose another one.

## Choose what the agent can do

Every tool has a tier, and the tier decides when Pitwall asks you.

| Tier | Examples | Asks you |
| --- | --- | --- |
| `read` | `git_status`, `db_query`, `run_logs`, `run_history` | No. Opening a database connection can still ask |
| `write` | `run_config_upsert`, `settings_set` | Yes |
| `exec` | `run_stop` | Yes, unless the project is trusted and you have seen that run configuration |
| `dangerous` | `db_execute` | Every time |

In the approval dialog, select **Deny**, **Allow once** or **Allow for this session**.

The preset decides which tools the agent sees at all:

| Preset | Exposed tools |
| --- | --- |
| `read-only` | Read tools |
| `standard` (default) | Read and write tools |
| `full` | Every tool, including runs and database writes |

You can also turn single tools and groups on or off in **Settings…** under **Permissions and tools**.

> [!WARNING]
> Databases marked as production are blocked for agents by default. Set `mcp.policy.production = "ask"` only if you want to answer each call.

## Commands on remote hosts

Agents can send commands only to the remote hosts that you open to them. They see the name of the host, not its address.

1. Save the host in your `settings.toml`. See [Send a command to a remote host](../configuration.md#send-a-command-to-a-remote-host).
2. Open a new tab, select **Remote Hosts**, and select **Command access…** on the host.
3. Turn on **Allow commands from agents** and choose the approval.
4. If your preset hides `ssh_host_list` and `ssh_run`, turn them on in **Settings…** under **Permissions and tools**.

| Approval | Saved command that you have seen | New command |
| --- | --- | --- |
| **Approve every command** (default) | Asks | Asks |
| **No approval for reviewed configurations** | Does not ask | Asks |
| **Allow for a session** | Asks until you allow the session | Asks until you allow the session |
| **Run everything without approval** | Does not ask | Does not ask |

A saved command counts as seen only while its script, arguments, time limit and the host's address stay the same. A session is one connection of one agent to one host. You allow a session in the project's tab. The overview allows one command at a time.

**Production server** blocks agents in every mode, also when you saved the same address under another name.

> [!WARNING]
> With **Run everything without approval**, text in a log or a query result can trick an agent into running any command on that host. The overview names these hosts. Commands that ran without a question stay in **Request history**.

Pitwall cannot stop these:

- An agent with its own shell can run `ssh` directly, or edit your `settings.toml`. Repositories and Pitwall's tools cannot change command access.
- Pitwall cannot tell that a host name and an IP address are the same server. Mark both entries as production.

## Secrets in run output

When an agent reads the output of a run or the variables of a debug session, Pitwall replaces these values with `••••••`:

- Environment variables whose name points to a secret, such as `API_TOKEN`, from the configuration, its profile, `.env` files or your shell.
- Passwords in URLs and values such as `--token=…` on the command line.
- The database password that an `sql` configuration uses.

Other values stay visible, so the agent still sees `HOST=localhost`. Your own console always shows everything.

> [!WARNING]
> Masking is not complete. It misses secrets shorter than 6 characters, secrets printed in another form such as a hash, secrets in variables with ordinary names, and secrets that the program creates or reads itself. Pitwall 0.2.0 and earlier do not mask this output, also when a remote machine runs that version.

## Answer requests from other projects

A request waits even if its project has no open tab. The status bar shows how many requests wait. Select that number, or press `⌘⇧T`, to open the **Overview**.

- To allow a request, select **View** and read it first. You can only deny from the list.
- **Request history** lists past requests and how they ended, without the SQL or the command. You cannot allow a past request again.

If you close every tab, Pitwall denies the requests that wait. The overview also lists requests from agents on remote machines that are connected, with the name of the machine. You cannot answer them while the machine is disconnected. In the overview you can allow a request only once. To allow it for a session, answer in the project's tab.

## See what the agent did

Open the **Agent Activity** tool window. It lists pending approvals and the call log. Pitwall keeps the log for 90 days by default.

## When Pitwall is not running

`pitwall mcp` still starts, but only the tools that read projects and settings work: `project_list`, `project_info` and `settings_get`. Start Pitwall to use the other tools.

## Next

- [Command reference](../reference.md) for the same tools in a terminal
- [Configuration](../configuration.md#agents) for the `[mcp]` settings
