### MCP — status bar item and connection count in the new tab page (16-m5-plan M5-10), Agent Activity tool window (M5-13).
### Keys are wired to the screen by apps/desktop/src/mcp/strings.ts.

## Status bar item

# $count: MCP sessions whose session project is this project (no item at 0)
mcp-status-label = MCP { $count }
# $count: same as above
mcp-status-hint =
    { $count ->
        [one] 1 agent connected. Open Agent Activity
       *[other] { $count } agents connected. Open Agent Activity
    }

## Connected agents in the Agent Activity tool window (M5-13 — moved from the M5-10 session list popup)

mcp-sessions-title = Connected agents
mcp-sessions-empty = No agents are connected to this project
mcp-sessions-unknown-client = Unknown client
# $time: start time (local)
mcp-sessions-started = Started { $time }
# $count: tool calls the session received
mcp-sessions-calls =
    { $count ->
        [one] 1 call
       *[other] { $count } calls
    }

## New tab page status bar

# $count: all MCP sessions open in this app
mcp-welcome-connections = { $count ->
    [one] 1 MCP connection
   *[other] { $count } MCP connections
}

## Agent Activity tool window (16-m5-plan M5-13)

mcp-activity-approvals-title = Pending approvals
mcp-activity-approvals-empty = No approval requests are waiting
# $count: pending requests not drawn in the list (only the first rows are drawn)
mcp-activity-approvals-more =
    { $count ->
        [one] and 1 more
       *[other] and { $count } more
    }
# $agent: requesting agent, $tool: tool name — clicking the row reopens the approval dialog
mcp-activity-approvals-open = Open the approval dialog for { $tool } from { $agent }
mcp-activity-log-title = Call log
# Picks whose call log the panel reads: this Desktop or another machine of the window's bundle (read over that machine's link)
mcp-activity-machine = Machine
# The picked machine's link is not up; the panel does not open it
mcp-activity-machine-offline = Not connected. Connect to this machine to read its agent activity.
mcp-activity-column-time = Time
mcp-activity-column-client = Client
mcp-activity-column-tool = Tool
mcp-activity-column-args = Arguments
mcp-activity-column-outcome = Result
mcp-activity-column-duration = Took
mcp-activity-column-approval = Approval
mcp-activity-outcome-ok = ok
mcp-activity-outcome-error = error
mcp-activity-outcome-denied = denied
# The row was written before the call ran and has no end yet — still running, or the process died before writing it
mcp-activity-outcome-started = end unknown
mcp-activity-approval-auto = auto
mcp-activity-approval-once = once
mcp-activity-approval-session = session
mcp-activity-approval-window = while tab open
# The tool skipped the question by its own rule (a run configuration the person has seen, a read-only sql configuration)
mcp-activity-approval-policy = by rule
# The call that targeted another machine passed by that machine's allowance (this session, or the CLI while the window is open)
mcp-activity-approval-machine = machine allowed
# Calls that did not pass approval (read, refused)
mcp-activity-approval-none = none
# Marks a call without a project
mcp-activity-no-project = no project
# $ms: time taken (milliseconds)
mcp-activity-duration = { $ms } ms
mcp-activity-filter-outcome = Filter by result
mcp-activity-filter-tool = Filter by tool
mcp-activity-filter-client = Filter by client
mcp-activity-filter-all-outcomes = All results
mcp-activity-filter-all-tools = All tools
mcp-activity-filter-all-clients = All clients
mcp-activity-loading = Loading…
mcp-activity-empty = No calls recorded
mcp-activity-empty-filtered = No calls match the filters
# $message: error message
mcp-activity-load-failed = Cannot read the audit log: { $message }
mcp-activity-clear = Clear log
mcp-activity-clear-title = Clear this project's call log?
mcp-activity-clear-body = Deletes every audit log row of this project. Rows of calls without a project stay. The copies of the call log kept before updates are also deleted, for all projects. This cannot be undone.
mcp-activity-clear-confirm = Clear
mcp-activity-clear-cancel = Cancel
mcp-activity-clear-failed = Cannot clear the call log

## Approval dialog and OS notification (16-m5-plan M5-14)

# Requests waiting for approval in any project (docs/design/23-overview-plan.md)
mcp-waiting-count = { $count } waiting
mcp-waiting-elsewhere = A request in another project is waiting for approval
mcp-waiting-open = Open overview
mcp-waiting-notify-body = Review it in the overview

mcp-approval-title = An agent is waiting for approval
mcp-approval-not-this-project = This request is not for this project. It is a write without a project, so it opened in the most recently focused tab.
mcp-approval-project = Project
mcp-approval-agent = Agent
mcp-approval-unknown-agent = An agent that did not give its name
mcp-approval-cli = Called from the CLI (pitwall tool)
mcp-approval-tool = Tool
mcp-approval-machine = Machine
mcp-approval-machine-note = Runs on another machine. Auto approve does not apply there.
mcp-approval-agent-on = The agent on { $machine }
mcp-approval-agent-on-note = An agent running on that machine asks its Pitwall relay; that machine's own auto approve applies
mcp-approval-tier = Tier
mcp-approval-tier-read = Read
mcp-approval-tier-write = Write
mcp-approval-tier-exec = Exec
mcp-approval-tier-dangerous = Dangerous
mcp-approval-summary = Summary
mcp-approval-agent-text = The text in the boxes below was sent by the agent. Invisible characters are shown as ⟨U+…⟩
# $count: number of changes
mcp-approval-changes =
    { $count ->
        [one] 1 change
       *[other] { $count } changes
    }
mcp-approval-no-changes = There is no list of changes. Check the summary.
mcp-approval-file-added = New file
mcp-approval-file-deleted = File to delete
mcp-approval-file-modified = File to change
mcp-approval-unchanged-lines = $ unchanged lines
# $count: number of characters shown
mcp-approval-text-cut = The text is long; only the first { $count } characters are shown. The approval covers all of it.
mcp-approval-invisible = Contains invisible characters
mcp-approval-sql-connection = Connection
mcp-approval-sql-file = File
mcp-approval-sql-irreversible = Cannot be undone. Some statements commit outside the transaction.
# $count: number of statements
mcp-approval-sql-statements =
    { $count ->
        [one] 1 statement
       *[other] { $count } statements
    }
# $n: statement number (from 1), $line: first line
mcp-approval-sql-statement = Statement { $n } · line { $line }
# $n: statement number within its file (from 1), $file: the file (relative to the project root), $line: first line
mcp-approval-sql-statement-in = Statement { $n } · { $file }:{ $line }
mcp-approval-sql-transaction-all = All files run in one transaction. If any statement fails, nothing is kept.
mcp-approval-sql-transaction-per-file = One transaction per file
mcp-approval-sql-transaction-none = No transaction. Every statement commits on its own.
mcp-approval-sql-keeps-files = Even if it fails, the files before the failing one stay committed
mcp-approval-sql-keeps-statements = Even if it fails, the statements before the failing one stay committed
# $count: read statements folded away (statements that are not reads are always all shown)
mcp-approval-sql-folded-reads =
    { $count ->
        [one] 1 read statement is folded. Every other statement is shown.
       *[other] { $count } read statements are folded. Every other statement is shown.
    }
# $time: time left (minutes:seconds)
mcp-approval-remaining = { $time } left
# $index: this request's place, $total: requests waiting in this window
mcp-approval-position = { $index } / { $total }
mcp-approval-locked = Locked for a moment to prevent accidental approval
mcp-approval-deny = Deny
mcp-approval-once = Allow once
mcp-approval-session = Allow for this session
mcp-approval-session-server = “Allow for this session” applies to “{ $host }”. Other commands this agent sends to “{ $host }” during the session also run without asking.
mcp-approval-window = Allow the CLI while this project tab is open
mcp-approval-allow-machine = Allow { $machine } for this session
mcp-approval-allow-machine-cli = Allow the CLI on { $machine } while this project tab is open
mcp-approval-notify-title = Pitwall approval request
# $agent: requesting agent ("An agent" if it gave no name), $tool: tool name
mcp-approval-notify-body = { $agent } is waiting for approval of { $tool }
mcp-approval-notify-agent = An agent

## Settings > MCP (16-m5-plan M5-15)

mcp-settings-loading = Loading…
# $error: the host's error text
mcp-settings-failed = Could not load the MCP settings: { $error }
mcp-settings-open-file = Open as file
# $path: the settings file
mcp-settings-open-failed = Could not open { $path }
# $warning: the host's own text about a value it did not use
mcp-settings-warning = Not used from the settings file: { $warning }
mcp-settings-preset = Preset
mcp-settings-preset-read-only = read-only (read)
mcp-settings-preset-standard = standard (read, write)
mcp-settings-preset-full = full (every tool, including run and DB writes)
mcp-settings-auto-approve = Approve without asking
mcp-settings-auto-approve-note = Dangerous tools always ask. Calls from another machine are never auto-approved.
mcp-settings-retention = Keep the agent activity log
mcp-settings-retention-unit = days
# $max: most days, $days: default days
mcp-settings-retention-hint = 0 to { $max } days · 0 keeps everything · default { $days } days
mcp-settings-apply = Apply
mcp-settings-reset = Default
mcp-settings-groups = Tool groups
mcp-settings-group-default = Follow the preset
mcp-settings-group-on = On
mcp-settings-group-off = Off
mcp-settings-tools = Tools
mcp-settings-search = Search tools
# $count: tools shown
mcp-settings-tools-count = { $count } tools
mcp-settings-no-tools = No tool matches.
mcp-settings-column-on = On
mcp-settings-column-name = Name
mcp-settings-column-tier = Tier
mcp-settings-column-group = Group
mcp-settings-column-calls = Calls (30 days)
mcp-settings-column-why = Why
mcp-settings-schema-show = Input schema
mcp-settings-schema-hide = Hide schema
# $key: preset name
mcp-settings-rule-preset = Preset { $key }
mcp-settings-rule-tool = Set for this tool
# $key: the glob
mcp-settings-rule-glob = Pattern { $key }
# $key: group name
mcp-settings-rule-group = Group { $key }
mcp-settings-rule-shared = Turned off by the shared project settings
mcp-settings-project = Show a project's overrides
mcp-settings-connect-project = Register in a project
mcp-settings-project-none = None
mcp-settings-project-files = Project settings files
mcp-settings-file-shared = .pitwall/project.toml (shared, can only narrow)
mcp-settings-file-local = .pitwall/project.local.toml (personal)
mcp-settings-file-personal = project.toml (personal project)
mcp-settings-file-missing = not created
mcp-settings-project-overrides = Values this project sets under [mcp]
mcp-settings-project-no-overrides = This project sets nothing under [mcp].
# $file: which project file
mcp-settings-override-from = ({ $file })
mcp-settings-project-auto-approve = Approved without asking in this project
mcp-settings-project-auto-approve-none = none
mcp-settings-project-note = The switches below change the global settings. If the project has its own settings, the result in this project can differ.
mcp-settings-project-sets = This project sets
# $state: on or off, $why: the rule in that project
mcp-settings-in-project = In this project: { $state } ({ $why })
mcp-settings-differs-badge = Differs from global
mcp-settings-state-on = on
mcp-settings-state-off = off
mcp-settings-register = Register with an agent
mcp-settings-register-intro = To do it yourself, run or add one of these in the agent's settings. The pitwall command must be on the PATH (Install Shell Command).
mcp-settings-register-claude-code = Claude Code (all projects)
mcp-settings-register-codex = Codex
mcp-settings-register-cursor = Cursor (~/.cursor/mcp.json)
mcp-settings-copy = Copy
mcp-settings-copied = Copied
# $error: why copying failed
mcp-settings-copy-failed = Could not copy: { $error }
mcp-settings-refused-unknown-preset = Not a preset.
mcp-settings-refused-dangerous = Dangerous tools always ask; they cannot be approved without asking.
mcp-settings-refused-unknown-tier = Not a tier.
mcp-settings-refused-unknown-group = Not a tool group.
mcp-settings-refused-unknown-tool = Not a tool of this app.
mcp-settings-refused-retention = Enter a whole number of days, 0 or more.
mcp-settings-refused-port = Enter a port number from 1 to 65535.
mcp-settings-http-title = HTTP connections
mcp-settings-http-intro = For agents that do not support stdio, connecting from this computer (127.0.0.1, ::1). Other users of this computer can connect too if they know the token.
mcp-settings-http-enabled = Accept over HTTP
mcp-settings-http-port = Port
mcp-settings-http-address = Address
mcp-settings-http-off = Off
mcp-settings-http-listening = Listening
mcp-settings-http-port-in-use = Another program on this computer uses that port, so nothing listens. Pick another port, or if the app just restarted, wait a moment (it retries on its own).
mcp-settings-http-bind-failed = Could not listen on that port.
mcp-settings-http-invalid-port = The port in the settings is not valid, so nothing listens.
mcp-settings-http-token-unavailable = The token file could not be read or written, so nothing listens.
mcp-settings-http-token = Token
mcp-settings-http-token-none = No token. One is created when you turn this on.
mcp-settings-http-token-note = It stays the same when the app restarts. It is kept in { $file }, readable only by you.
mcp-settings-http-show = Show
mcp-settings-http-hide = Hide
mcp-settings-http-regenerate = Regenerate token
mcp-settings-http-regenerate-confirm = The old token is refused at once and every session connected over HTTP ends. Update the token in your agent's settings.
mcp-settings-http-regenerate-yes = Regenerate
mcp-settings-http-cancel = Cancel
mcp-settings-http-regenerated = A new token was made.
mcp-settings-http-token-failed = Could not handle the token: { $error }
mcp-settings-http-clients = Client settings
mcp-settings-http-clients-note = Put the token above in place of <token>.
mcp-settings-refused-edit-on-that-machine = This machine's HTTP endpoint is not turned on from a settings window. Edit settings.toml ([mcp.http]) on that machine.
mcp-settings-refused-bad-value = The host did not take this value.

## Password request for a DB connection (16-m5-plan M5-17 ②)
# $name: connection name
mcp-db-secret-request-title = Enter the password for connection “{ $name }”
mcp-db-secret-request-body = An agent needs this connection's password. Enter it here only. It is not passed to the agent.
mcp-db-secret-request-action = Enter password
mcp-clients-title = Register automatically
mcp-clients-intro = Pitwall adds or removes its entry in the agent's settings. Nothing is written until you approve the change shown.
mcp-clients-loading = Looking for agents…
# $error: why
mcp-clients-failed = Could not look for agents: { $error }
# $program: the absolute path of the pitwall command
mcp-clients-command = Registers { $program } mcp
# $why: why the command was not found
mcp-clients-command-problem = Cannot locate the pitwall command, so nothing can be registered: { $why }
mcp-clients-scope-global = all projects
mcp-clients-scope-project = this project
mcp-clients-project-hint = Choose a project above to register in that project only.
mcp-clients-not-installed = Not found on this computer
mcp-clients-entry-absent = Not registered
mcp-clients-entry-same = Registered
mcp-clients-entry-different = Another pitwall entry is there
# $reason: why the file could not be read
mcp-clients-entry-unreadable = Cannot read the settings file, so it is left alone: { $reason }
# $version: the client CLI's version
mcp-clients-writer-cli = through its CLI ({ $version })
mcp-clients-writer-file = by editing the file
# $link: the path that is a link
mcp-clients-entry-linked = { $link } is a link, so Pitwall does not write through it. A link in a project could make Pitwall write a file outside it.
# $link: the link as configured, $path: the file it points to
mcp-clients-approval-via = { $link } is a link; the file it points to is written: { $path }
mcp-clients-register = Register…
mcp-clients-unregister = Unregister…
mcp-clients-replace = Replace…
mcp-clients-approval-title = Approve this change
mcp-clients-approval-cli = These commands will run (no shell):
# $cwd: the folder the command runs in
mcp-clients-approval-cwd = in { $cwd }
mcp-clients-approval-file = This change will be written:
mcp-clients-approval-created = The file is created.
mcp-clients-approval-codex-trust = Codex reads a project's settings only after you trust that project in Codex.
mcp-clients-approval-committable = This file is in the project folder and may be committed to the repository.
# $dir: the backup folder
mcp-clients-approval-backup = The original is copied to { $dir } first.
mcp-clients-approve = Approve and write
mcp-clients-cancel = Cancel
mcp-clients-conflict = Another pitwall entry is already there. It is not replaced unless you choose so:
mcp-clients-conflict-replace = Show the replacement
mcp-clients-unchanged-already-registered = Already registered. Nothing to change.
mcp-clients-unchanged-not-registered = Not registered. Nothing to remove.
mcp-clients-stale = The settings changed while you were looking. Here is the new change.
# $error: why writing failed
mcp-clients-apply-failed = Could not write: { $error }
mcp-clients-done = Done.

## 승인 창의 SSH 명령(docs/design/24-ssh-commands-plan.md)
mcp-approval-ssh-host = Remote host
mcp-approval-ssh-address = Address
mcp-approval-ssh-timeout = Time limit
mcp-approval-ssh-seconds = { $count } s
mcp-approval-ssh-script = Script
mcp-approval-ssh-args = Arguments
mcp-approval-ssh-env = Environment variables
