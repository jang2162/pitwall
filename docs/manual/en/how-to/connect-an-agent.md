# Connect an agent

Let a coding agent use Pitwall's tools over MCP (Model Context Protocol). This page is for people who use Claude Code, Codex, Cursor or another MCP client.

## Register Pitwall from the settings window

1. Open **Settings…** and select **MCP**.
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

You can also turn single tools and groups on or off in **Settings…** under **MCP**.

> [!WARNING]
> Databases marked as production are blocked for agents by default. Set `mcp.policy.production = "ask"` only if you want to answer each call.

## See what the agent did

Open the **Agent Activity** tool window. It lists pending approvals and the call log. Pitwall keeps the log for 90 days by default.

## When Pitwall is not running

`pitwall mcp` still starts, but only the tools that read projects and settings work: `project_list`, `project_info` and `settings_get`. Start Pitwall to use the other tools.

## Next

- [Command reference](../reference.md) for the same tools in a terminal
- [Configuration](../configuration.md#agents) for the `[mcp]` settings
