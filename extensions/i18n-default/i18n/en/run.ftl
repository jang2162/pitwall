# The Run tool window, its console, the status bar run count and the close confirmation (17-m6-plan M6-06, src/run).
# M6-07 · M6-08 · M6-09 · M6-18 add their run screens' messages here.

## Run tool window

# The two groups of the Run tool window
run-list-live = Running
run-list-past = Past Runs
run-toolbar-label = Run log tools
run-empty = Nothing has run yet
run-no-host = Cannot show runs: not connected to the Host
# $state: running, stopping or exited
run-state =
    { $state ->
        [running] Running
        [stopping] Stopping
       *[exited] Exited
    }
# $code: exit code
run-exit-code = exit { $code }
# $signal: the signal that ended the run, e.g. “Terminated: 15”
run-exit-signal = { $signal }
# An SSH command that ended without an exit code. $end: remoteEnd in src/run/strings.ts
run-exit-remote =
    { $end ->
        [notConnected] Couldn’t connect
        [connectTimedOut] Couldn’t connect
        [stopped] Stopped
        [notStarted] Stopped
        [timedOut] Time limit reached
       *[unknown] Result unknown
    }
# An SSH command waits for its connection. $kind: connecting, prompt, retryWait
run-phase =
    { $kind ->
        [prompt] Waiting for your answer
       *[connecting] Connecting
    }
run-launched-by-window = Started from this project tab
# $client: the agent's client name (e.g. “claude-code”)
run-launched-by-agent = Started by an agent ({ $client })
run-agent-unknown = unknown client
# $time: start time
run-started-at = Started at { $time }
# $name: run name
run-close-tab = Close “{ $name }”
run-rerun = Rerun
run-stop = Stop
run-scroll-lock = Scroll Lock
run-clear = Clear Console
run-search = Find
run-search-input = Find in console
run-search-next = Next Match
run-search-previous = Previous Match
run-search-close = Close Find
run-stop-failed = Could not stop the run
run-rerun-failed = Could not rerun
# $code: exit code, or none when ended by a signal. $signal: the signal name (when $code is none)
run-exited-line =
    { $code ->
        [none] [Process ended by { $signal }]
       *[other] [Process exited with code { $code }]
    }
run-exited-remote-line =
    { $end ->
        [notConnected] [Couldn’t connect to the remote host. The command did not run]
        [connectTimedOut] [The connection time limit was reached. The command did not run. You can change the limit under “Command access” of the remote host]
        [stopped] [Stopped]
        [notStarted] [Stopped before connecting. The command did not run]
        [timedOut] [Stopped at the time limit]
        [unconfirmed] [Stopped, but Pitwall could not confirm that the command ended. It may still run on the remote host]
        [lost] [The connection was lost and the result is unknown. The command may still run]
       *[unknown] [The connection was lost and the result is unknown]
    }
# $bytes: number of bytes
run-dropped-line = [{ $bytes } bytes of earlier output were dropped]
# A piece of output was over the link limit to the other machine and was left out (19-v1-plan V1-17)
run-too-large-line = [part of the output was too large and was left out]
# $message: the reason the Host reported
run-attach-failed = [Could not show the output: { $message }]

## Port chips (M6-08's ports, drawn by src/run/run-ports.tsx)

# $port: TCP port number
run-port-label = :{ $port }
# $url: the address the chip opens (http://localhost:<port>, or http://[::1]:<port> for an IPv6-only listener)
run-port-open = Open { $url }
# Shown on a port listening on every address (0.0.0.0 or ::), reachable from other machines
run-port-all-addresses = reachable from outside
# A run's port on another machine — it is that machine's port, so this computer's browser does not open it
run-port-remote = Port { $port } on { $machine }. Forward it to open it on this computer.
run-port-forward = Forward to Local
# While the forward is being opened
run-port-forward-opening = Forwarding…
# A forwarded port: the chip opens the loopback address the forward listens on. $url: http://127.0.0.1:<local port> (or http://[::1]:<local port>)
run-port-forwarded = Open { $url } (forwarded)
run-port-forward-stop = Stop forwarding
# The local port is taken on this computer. $port: port number
run-port-forward-in-use = Port { $port } is already in use on this computer. Choose another.
# The port was just released by a forward on this computer and the system still holds it (TIME_WAIT). $port: port number
run-port-forward-just-used = Port { $port } was just used by a forward on this computer and is still held. Try again in a minute or choose another.
# Number field for another local port (empty: let the system pick a free port)
run-port-forward-other = Local port
run-port-forward-other-hint = A free port on this computer (empty: pick one for me)
run-port-forward-retry = Forward
# $message: the error from the host (English)
run-port-forward-failed = Could not forward: { $message }

## Port forward list (status bar and the remote host sheet, src/run/forward-list.tsx)

run-forwards-title = Port forwards
run-forwards-empty = No port forwards
# Under the list (18-m7-plan M7-30): a forward added to the settings is not opened on the link that is already up
run-forwards-from-settings = Forwards added in the settings open right away on a connected host.
# One forward. $local: the address on this computer, $remote: the address on the remote machine, $host: remote host name
run-forwards-row = { $local } → { $remote } on { $host }
run-forwards-origin-settings = settings
run-forwards-origin-run = run
run-forwards-off = Turn off
# Connections and bytes a forward carried. $connections: number, $bytes: formatted size (e.g. 1.2 MiB)
run-forwards-traffic = { $connections ->
    [one] 1 connection
   *[other] { $connections } connections
} · { $bytes }
# A forward from the settings that was not opened. $host: the configured local_host
run-forwards-not-loopback = Not opened: forwards listen only on 127.0.0.1 or ::1 (local_host is { $host })
# $port: the local port
run-forwards-port-in-use = Not opened: local port { $port } is already in use
# A configured forward: the port was just used by a forward that was turned off. $port: the local port
run-forwards-port-just-used = Not opened: local port { $port } was just used by a forward that was turned off and is still held. It opens when you reconnect in a minute or so.
# $message: the error (English)
run-forwards-failed = Not opened: { $message }
# Status bar item. $count: number of forwards
run-forwards-status = { $count } forwarded
run-forwards-status-hint = { $count ->
    [one] Show 1 port forward
   *[other] Show { $count } port forwards
}

## Status bar

# $count: running runs of this project
run-status-label = Running { $count }
# $count: as above
run-status-hint = { $count } running in this project. Open the Run tool window

## Closing the project tab with runs left (M6-06 ⑥)

# $count: runs still running
run-close-title =
    { $count ->
        [one] 1 run is still running
       *[other] { $count } runs are still running
    }
run-close-body = Closing this project tab ends them and their child processes.
run-close-human = Started by you
# $client: the agent's client name
run-close-agent = Started by an agent ({ $client })
run-close-confirm = End and Close
run-close-cancel = Cancel

## Run selector · actions (M6-07, src/run/run-picker.tsx · run-actions.ts)

run-picker-label = Run configuration
run-picker-none = No configurations
# $name: configuration name, $profile: profile name
run-picker-with-profile = { $name } · { $profile }
run-picker-choose = Choose a run configuration
run-target = Checkout to run in
# $checkout: the active checkout now
run-target-active = Follow the active checkout ({ $checkout })
# $machine: machine name, $worktree: worktree name (main for the main checkout)
run-target-checkout =
    { $worktree ->
        [main] { $machine } · main checkout
       *[other] { $machine } · { $worktree }
    }
run-action-choose-in = Run: Choose and Run in That Checkout
run-picker-search = Find configurations and tasks
run-picker-empty = No matching configuration
run-picker-group-configs = Configurations
run-picker-group-detected = Detected
run-picker-group-unusable = Cannot be used
# $count: configuration files in the checkout's .pitwall/run/ that a Personal only project does not read
run-picker-repository-skipped = Personal only. This project keeps its settings outside the repository, so the { $count } configuration file(s) in .pitwall/run/ are not read.
# $machine: that machine's name — its checkout reads the repository's settings while this computer's project is Personal only (decision D87)
run-picker-reads-repository = The checkout on { $machine } reads the repository's settings (.pitwall/); the project on this computer is Personal only.
# $machine: that machine's name — its checkout is Personal only while this computer's project reads the repository's settings (decision D87)
run-picker-personal-there = The checkout on { $machine } is Personal only and does not read the repository's settings; the project on this computer reads them.
run-picker-group-more = More
# $detector: detector (npm · make · gradle …), $source: file the task came from
run-picker-detected-from = { $detector } · { $source }
run-picker-save-detected = Save as configuration
run-picker-edit = Edit configurations…
run-picker-new = New configuration…
# $detector: gradle · maven · mise
run-picker-read-tasks = Read { $detector } tasks
# $detector: as above
run-picker-reread-tasks = Read { $detector } tasks again
# $detector: as above, $message: why
run-picker-read-failed = Could not read the { $detector } tasks: { $message }
run-picker-run = Run
run-picker-run-now = Run “{ $name }”
run-picker-debug = Debug
run-picker-debug-none = This configuration has no [debug] section
run-picker-debug-install-path = If { $machine } cannot download it, install the adapter there yourself and set its path in that machine's settings: [dap.{ $adapter }] path
run-picker-debug-active-only = Debugging opens in the active checkout only. Make that checkout active or follow the active checkout.
# $message: the error text
run-picker-debug-failed = Could not start debugging: { $message }
run-picker-stop = Stop
# $reason: why it cannot be used (the host's text)
run-picker-unusable-reason = Cannot be used: { $reason }
# $message: what the host reported
run-picker-list-failed = Could not read the run configurations: { $message }
# $message: what the host reported
run-start-failed = Could not run: { $message }
run-action-current = Run (current configuration)
run-action-debug = Debug (current configuration)
run-action-choose = Choose and run a configuration
run-action-stop = Stop run
run-action-edit = Edit run configurations

## First run confirmation (M6-07 ⑥, src/run/run-confirm-dialog.tsx)

# $name: configuration name
run-confirm-title = Run { $name } for the first time
run-confirm-body = An agent or someone else may have changed this configuration. Check it before you run it.
run-confirm-kind = Type
run-confirm-command = Command
run-confirm-definition = Definition that runs
run-confirm-cwd = Working folder
run-confirm-profile = Profile
run-confirm-env = Environment variables
run-confirm-env-none = None
run-confirm-env-files = .env files
run-confirm-masked = Looks like a secret, so the value is hidden
run-confirm-secret-warning = The command contains a value that looks like a password or token, shown as is. Check it before you run it.
run-confirm-not-recorded = This configuration's content cannot be recorded, so you are asked every time it runs.
run-confirm-order = Order:
run-confirm-order-then = { $first }, then { $next }
run-confirm-order-together = { $items } together
run-confirm-sql-connections = DB connections whose secrets this run uses:
run-confirm-run = Run
run-confirm-cancel = Cancel

## Configuration editor (M6-07 ③, src/run/config-editor.tsx)

run-editor-title-new = New run configuration
# $name: configuration name
run-editor-title-edit = Edit run configuration: { $name }
run-editor-id = Id (file name)
run-editor-id-hint = Letters, digits, - and _, up to 64
run-editor-name = Name
run-editor-type = Type
run-editor-cwd = Working folder
run-editor-cwd-hint = Relative to the project root. Empty means the root
run-editor-env = Environment variables
run-editor-env-name = Name
run-editor-env-value = Value
run-editor-env-add = Add variable
# $name: variable name
run-editor-env-remove = Remove { $name }
run-editor-env-file = .env files
run-editor-env-file-hint = Relative to the project root, one per line (applied in order)
run-editor-before = Before launch
run-editor-before-hint = Configuration ids, one per line. All must succeed, in order, before this one runs. A server with a ready condition only has to become ready.
run-editor-list-hint = One per line
run-editor-location = Save to
run-editor-location-shared = Shared (.pitwall/run/<id>.toml, committed)
run-editor-location-local = Personal (<id>.local.toml, this machine only)
run-editor-form = Form
run-editor-toml = View TOML
run-editor-toml-hint = Saving writes this content (read-only)
# $path: file to write
run-editor-toml-path = { $path }
# $message: why the preview failed
run-editor-toml-failed = Could not make the preview: { $message }
# $field: field name
run-editor-required = Fill in { $field }
run-editor-save = Save
run-editor-cancel = Cancel
run-editor-delete = Delete
# $message: what the host reported
run-editor-save-failed = Could not save: { $message }
# $message: what the host reported
run-editor-delete-failed = Could not delete: { $message }
run-editor-kept = Values outside the form (profiles, [debug]) are kept as they are.

## Settings window "Run" (M6-07 ③)

run-settings-title = Run
run-settings-body = Run configurations belong to each project. Create and edit them from the project tab's toolbar: the run configuration selector (▾) → "Edit configurations…".

## Debug (M6-18 — the Debug tool window, the breakpoint gutter, the breakpoint editor and list, src/debug/)

debug-source-outside = Outside the project
debug-source-held = Held by the debugger
# $adapter: debug adapter id, $name: the name the adapter gave the source (not a path)
debug-source-adapter = { $adapter } source · { $name }
# $path: the path the program reported, when it differs from the real one
debug-source-reported = reported as { $path }
debug-no-host = Not connected to the Host
debug-no-session = No debug session. Start one with the debug button or Debug (current configuration).
debug-sessions-label = Debug sessions
# $state: running · stopped · ended
debug-state = { $state ->
    [running] Running
    [stopped] Paused
   *[ended] Ended
}
# $reason: the reason the adapter gave (breakpoint, step, exception, pause …) — shown as is
debug-stopped-reason = Paused: { $reason }
debug-resume = Resume
debug-pause = Pause
debug-step-over = Step Over
debug-step-into = Step Into
debug-step-out = Step Out
debug-stop = Stop
debug-debugger = Debugger
debug-frames = Frames
debug-threads = Threads
debug-variables = Variables
debug-watches = Watches
debug-console = Console
debug-no-frames = Frames appear when the program pauses.
debug-no-variables = Variables appear when a frame is selected.
debug-outside-frame = Outside the project (read-only)
debug-add-watch = Add a watch expression…
debug-remove-watch = Remove watch
debug-console-input = Expression to evaluate in the paused program
debug-console-hint = Enter runs the expression inside the program. ↑ ↓ go through the history.
# $count: how many more children the next page loads
debug-more = { $count } more…
debug-value-cut = (partly shown)
debug-too-deep = (too deep to show)
# $message: the error text
debug-read-failed = Could not read: { $message }
debug-start-failed = Could not start debugging
debug-control-failed = The debugger did not do it
# A debug session left on another machine after the active checkout moved away. $machine: that machine's name, $count: sessions
debug-elsewhere-sessions = { $count ->
    [one] 1 debug session on { $machine }
   *[other] { $count } debug sessions on { $machine }
}
debug-elsewhere-disconnected = Debug session on { $machine } (disconnected)
debug-elsewhere-end = End
debug-elsewhere-end-title = End the debug sessions on { $machine }
debug-elsewhere-end-failed = Could not end the debug sessions on { $machine }
# $file: file name, $line: line number
debug-bp-title = Breakpoint · { $file }:{ $line }
debug-bp-enabled = Enabled
debug-bp-condition = Condition (pause only when true)
debug-bp-log-message = Log message (does not pause, { "{" }expr{ "}" } shows its value)
debug-bp-hit-condition = Hit count
debug-bp-remove = Remove
debug-bp-done = Done
debug-bp-plain = Breakpoint
# $text: the expression or message as written
debug-bp-describe-condition = Condition: { $text }
debug-bp-describe-log = Logs: { $text }
debug-bp-describe-hit = Hit count: { $text }
debug-bp-disabled = Disabled
# $message: why the adapter could not verify it (may be empty)
debug-bp-unverified = Not verified by the debugger { $message }
debug-bp-agent = Set by an agent
debug-bp-agent-expression = Set by an agent. Its expression runs inside the program.
debug-bp-list-title = Breakpoints
debug-bp-list-empty = No breakpoints
debug-bp-list-unsaved = Applies after the file is saved
# $message: the Host's reason (English)
debug-bp-list-problem = The stored breakpoints could not be read: { $message }
action-debug-step-over = Step Over
action-debug-step-into = Step Into
action-debug-step-out = Step Out
action-debug-resume = Resume Program
action-debug-pause = Pause Program
action-debug-toggle-breakpoint = Toggle Line Breakpoint
action-debug-view-breakpoints = View Breakpoints
action-debug-evaluate = Evaluate Expression

## 사슬(before · 복합 구성 — run-chain.tsx)
run-chain-failed = { $config } stopped at { $step }; the rest did not start: { $message }
run-chain-stopped = { $config } was stopped at { $step }; the rest did not start
# A chain update was over the link limit to the other machine and was left out (19-v1-plan V1-17)
run-chain-event-dropped = A run chain update was too large and was left out. See the run tab for its state.

## .http requests (19-v1-plan V1-26) — the ▶ gutter and the response panel of a .http file.

http-send = Send this request from { $machine }
http-send-to = Send { $target } from { $machine }
http-request = Sent: { $target }
http-redirect = { $status } → { $url }
http-redirect-cross-origin-body = Stopped: the redirect would send the request body to another host
http-redirect-downgrade = Stopped: the redirect goes from https to http
http-resolve-failed = Cannot tell where this request goes: { $message }. It would be sent from { $machine }.
http-short-secrets = Short private values are not masked in responses: { $names }
http-skipped-links = Not read, because the link points outside the project: { $names }
http-sends-from = Sent from { $machine }
http-environment = Environment
http-no-environment = (none)
http-insecure = Skip TLS certificate verification
http-insecure-warning = TLS certificate verification was off for this request
http-private-hint = Do not commit http-client.private.env.json, which holds secrets (add it to .gitignore)
http-idle = Press ▶ next to a request to send it
http-sending = Sending…
http-failed = Not sent: { $message }
http-elapsed = { $ms } ms
http-truncated = The response was large, so only { $limit } was received
http-binary = Binary body ({ $size }) is not shown
http-handlers-skipped = Response handler scripts (> …) are not run
http-body = Body
http-headers = Headers
# The border above the response pane (drag to change its height — accessible name).
http-panel-resize = Response pane height

## Run history · server readiness (22-run-history-plan)

run-ready-waiting = Starting up
run-ready-timed-out = Not ready in time
run-unexpected-exit = Exited unexpectedly
run-unexpected-title = The server exited unexpectedly: { $name }
run-waiting-for = Waiting for { $server } to be ready. { $config } starts after that.
run-waiting-port = port { $port }
run-waiting-log = checking the log
run-history-all = All configurations
run-history-filter = Filter by configuration
run-history-off = Saving the run history is turned off
run-history-open-settings = Open Settings
run-history-yesterday = Yesterday
run-history-seconds = { $s }s
run-history-minutes = { $m }m { $s }s
run-history-hours = { $h }h { $m }m
run-history-unknown = Result unknown
run-history-stopped = Stopped
run-history-no-log = { $state ->
    [off] Saving logs is turned off
    [notKept] This log is not saved because it holds query results
    [expired] The log was removed after its retention period
    [lost] There is no log because Pitwall quit unexpectedly
    [running] Still running. See its tab for the log.
   *[failed] The log could not be saved
}
run-history-clear = Delete history
run-history-clear-title = Delete the run history of this project?
run-history-clear-body = The records and saved logs of finished runs will be gone. The copies of the run history kept before updates are also deleted, for all projects. You can’t undo this.
run-history-clear-confirm = Delete
run-editor-program = Program
run-editor-args = Arguments
run-editor-command = Command
run-editor-configs = Configurations to run
run-editor-connection = Database connection
run-editor-file = File
run-editor-files = SQL files
run-editor-mode = Order
run-editor-mode-sequence = One after another
run-editor-mode-parallel = All at once
run-editor-module = Module
run-editor-package = Package
run-editor-services = Services
run-editor-tasks = Tasks
run-editor-transaction = Transaction
run-editor-transaction-all = One for all files
run-editor-transaction-per-file = One for each file
run-editor-transaction-none = None
# $type: the kind of the configuration
run-editor-kind-hint = { $type ->
    [shell] Runs a command line in the login shell. Pipes and variable expansion work.
    [command] Runs a program without a shell. Choose shell if you need pipes or variable expansion.
    [npm] Runs a script of package.json. The lockfile decides the package manager (npm, pnpm, yarn, bun).
    [gradle] Runs Gradle tasks. Uses gradlew if the project has it.
    [maven] Runs Maven goals. Uses mvnw if the project has it.
    [cargo] Runs a cargo command.
    [go] Runs a go command.
    [python] Runs either a Python module or a script.
    [docker-compose] Runs docker compose up. Stopping it stops the containers.
    [mise-task] Runs a mise task.
    [sql] Runs SQL files in order on a database connection.
    [ssh] Sends a command once to a saved remote host. Not for servers that keep running.
    [compound] Runs other configurations together. sequence starts the next one only after the one before it succeeds; parallel starts them at once.
   *[other] { "" }
}
run-editor-ready = Ready when
run-editor-ready-hint = Configurations that run this one first start once the server is ready.
run-editor-ready-none = Not used
run-editor-ready-port = A port opens
run-editor-ready-log = A log line matches
run-editor-ready-pattern = Regular expression matching a log line
run-editor-ready-timeout = Longest wait
run-editor-ready-timeout-hint = 1s to 1h. 60s if empty
run-confirm-may-download = Running this can download and install packages.
run-settings-history = Save run history
run-settings-history-hint = Keeps who ran what, when, and the result for 90 days.
run-settings-logs = Save logs of finished runs
run-settings-logs-hint = Kept for 7 days with secret values masked. Secrets shorter than 6 characters or printed in another form are not masked.
run-editor-ready-port-number = Port
run-history-clear-failed = Could not delete the run history
run-history-list-failed = Could not load the run history. { $error }
run-history-log-failed = Could not load the log. { $error }
run-history-more = Show more
run-history-config-gone = This configuration no longer exists, so it can’t be run again
run-editor-ready-port-invalid = Enter a number from 1 to 65535.

## 실행 구성 `ssh`(docs/design/24-ssh-commands-plan.md)
run-editor-ssh-host = Remote host
run-editor-ssh-host-hint = A host saved in settings.toml. The address is not stored in this file.
# $name: 호스트 이름
run-editor-ssh-production = { $name } (production)
run-editor-ssh-script = Script
run-editor-ssh-script-hint = The host’s sh runs it once. Refer to arguments as "$1", "$2".
run-editor-ssh-args-hint = One per line. Spaces and quotes are passed as they are.
run-editor-ssh-timeout = Time limit
run-confirm-ssh-production = This sends a command to a production server. Check the content and address.
# $name: 호스트 이름
run-confirm-ssh-title = Send a command to “{ $name }”

## 머신별 값 비교(src/run/places.tsx)
run-places-open = Compare values by machine…
run-places-title = Compare values by machine
run-places-hint = Shows only values changed in personal files (*.local.toml). Secret values are not shown.
run-places-setting = Setting
run-places-shared = Shared value
run-places-same = Uses shared value
run-places-none = None
run-places-secret = Secret value
run-places-unknown-host = Host not saved
run-places-close = Close
run-places-empty = No values changed by machine
run-places-loading = Loading…
# $message: 오류 문장
run-places-failed = Could not load: { $message }
