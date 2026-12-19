# Command reference

Every form of the `pitwall` command. This page is for people who call Pitwall from a terminal or a script.

## `pitwall [<path>[:<line>[:<column>]]]...`

Opens folders and files in the app. Relative paths start at the current folder.

```bash
pitwall ~/code/shop
pitwall src/main.rs:42:7
```

## `pitwall mcp [--project <path>]`

Runs an MCP server on standard input and output. Agents start this command. It connects to the running app. Without the app, only the tools that read projects and settings work.

## `pitwall tool`

Calls the same tools as an agent, with the same checks.

| Command | Result |
| --- | --- |
| `pitwall tool list` | The tools that are exposed, with tier and description |
| `pitwall tool <tool> --help` | The description, tier and input of one tool |
| `pitwall tool <tool> [--<flag> <value>]... [--input <json>\|-]` | Calls the tool and prints one JSON document |

Options for every form:

| Option | Meaning |
| --- | --- |
| `--project <path>` | The project to use. The default is the current folder |
| `--checkout <machine>:<path>` | The checkout on another machine, for tools that work on a worktree. The app must be running |
| `--input <json>` | The whole input as one JSON object. `-` reads it from standard input |

A field such as `maxCount` becomes the flag `--max-count`. Flags override the fields of `--input`.

```bash
pitwall tool git_log --limit 5
```

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | The call succeeded |
| `1` | The tool failed, or the connection to the app was lost |
| `2` | The command line was wrong |
| `3` | The call was denied: not exposed, refused, or needs the app |
| `130` | You interrupted the call with `Ctrl+C` |

## Next

- [Connect an agent](how-to/connect-an-agent.md)
- [Configuration](configuration.md)
