### Strings shared by every window: actions, Find Action and Search Everywhere, theme and language switchers, keymap file errors, Open In.

# The language's own name. The language switcher lists every language by this message of that language.
language-name = English

window-title-settings = Settings

action-find = Find Action
action-settings = Settings
action-cli-install = Install Shell Command
action-window-close = Close Window
# $theme: light | dark | system
action-theme =
    { $theme ->
        [light] Theme: Light
        [dark] Theme: Dark
       *[system] Theme: System
    }
# $name: the language's own name (language-name of that language)
action-language = Language: { $name }
action-language-system = Language: System

find-action-label = Find Action
find-action-placeholder = Action name
find-action-empty = No matching actions
# $reason: why the OS takes the key
find-action-reserved = Reserved by the OS ({ $reason }), the app never receives it
# What the OS does with the key ($reason above)
reserved-key-hide-app = hide the app
reserved-key-minimize-window = minimize the window
reserved-key-quit-app = quit the app
reserved-key-switch-app = switch apps
reserved-key-spotlight = Spotlight
reserved-key-input-source = switch the input source
reserved-key-mission-control = Mission Control
reserved-key-app-windows = windows of the app
reserved-key-force-quit = force quit
reserved-key-close-window = close the window
reserved-key-security-screen = security screen
reserved-key-lock = lock the screen
reserved-key-show-desktop = show the desktop

theme-switcher-label = Theme
theme-system = System Theme
theme-light = Light Theme
theme-dark = Dark Theme

# $error: what was wrong with keymap.toml
keymap-file-error = Keymap file error, using the previous keymap: { $error }
# $warnings: the warnings joined with "; "
keymap-file-warning = Keymap file warning: { $warnings }


## Search Everywhere (Shift Shift) and its tabs: Go to File, Recent Files, Project Switcher. src/search-everywhere.

action-search-everywhere = Search Everywhere
action-goto-file = Go to File
action-recent-files = Recent Files
action-project-switcher = Switch Project
search-everywhere-label = Search Everywhere
search-recent-files-label = Recent Files
search-tab-all = All
search-tab-files = Files
search-tab-actions = Actions
search-tab-projects = Projects
search-tab-branches = Branches
search-tab-runs = Runs
search-tab-db = DB
# Headings of the All tab
search-recent-runs = Recent Runs
search-queries = Saved Queries
search-db-objects = Tables and Views
search-settings = Settings
# At the end of a run configuration: choosing it runs it. At the end of a flow: choosing it opens it
search-run-now = Run
search-open = Open
search-flow = { $steps ->
    [one] Flow · { $steps } step
   *[other] Flow · { $steps } steps
}
# $what is the kind of the configuration (npm, cargo …), $machine the name of the machine that runs it
search-on-machine = { $what } · { $machine }
# $group is a name in the menu of the settings window
search-setting-in = Settings › { $group }
search-placeholder-all = Files, symbols, runs, DB, settings, actions, projects, branches
search-placeholder-files = File name, or name:line to go to the line
search-placeholder-projects = Project name
search-placeholder-branches = Branch or tag name
search-placeholder-runs = Run configuration or flow name
search-placeholder-db-objects = Saved query, table or view name (only tables and views the explorer has read)
search-placeholder-recent-files = File name
search-empty = Nothing found
search-more = More
search-no-recent-files = No files opened in this project yet
search-files-searching = Searching…
search-files-busy = File search is busy, searching again shortly
# $message: why it failed
search-failed = Search failed: { $message }
# $shown: how many are shown, $matched: how many matched
search-files-truncated = { $shown } of { $matched }
# $line: the line to go to (from 1)
search-files-at-line = line { $line }
search-recent-badge = recent
search-current-project = this tab
machine-this = This computer
machine-marks-label = Machines
machine-mark-title = Machine: { $machine }
machine-on = This runs on the checkout on { $machine }
search-db-table = table
search-db-view = view
# $key: ⌘↩ or Ctrl+Enter
search-db-open-data = { $key } data
search-db-none = No cached names yet. Expand a connection in the Database Explorer and its names show up here
search-db-untrusted = DB objects are hidden in a project you have not trusted
search-db-truncated = Too many cached names, searching only the first part

## Go to Symbol (Cmd+Alt+O), Go to Class (Cmd+O) and the Symbols tab of Search Everywhere (M4-16). src/search-everywhere/symbol-tab.tsx.

action-goto-symbol = Go to Symbol
action-goto-class = Go to Class
search-tab-symbols = Symbols
search-classes-label = Go to Class
search-placeholder-symbols = Function, type or method name
search-placeholder-classes = Class, struct, interface or enum name
search-symbols-busy = The symbol index is busy, searching again shortly
search-symbols-waiting-server = Waiting for the language server…
search-symbols-suspended = The file list was cancelled, so no symbols were found
search-symbols-rebuild = Rebuild
search-symbols-outside = external
# $line: the line (from 1)
search-symbols-at = line { $line }
search-symbol-kind-module = module
search-symbol-kind-class = class
search-symbol-kind-struct = struct
search-symbol-kind-interface = interface
search-symbol-kind-trait = trait
search-symbol-kind-enum = enum
search-symbol-kind-enumMember = enum member
search-symbol-kind-typeAlias = type alias
search-symbol-kind-function = function
search-symbol-kind-method = method
search-symbol-kind-constructor = constructor
search-symbol-kind-field = field
search-symbol-kind-property = property
search-symbol-kind-constant = constant
search-symbol-kind-variable = variable
search-symbol-kind-macro = macro
search-symbol-kind-impl = impl

## Settings window: Appearance, and "External Tools > Open Pitwall from Orca" (docs/design/04-features.md F8-6). The keys are mapped in apps/desktop/src/settings/strings.ts.

settings-theme = Theme
settings-size = Interface size
settings-size-note = Size of the side buttons, tab strip, top bar and status bar
settings-size-default = Default
settings-size-compact = Small
settings-language = Language
settings-language-system = System
# $error: why the setting could not be saved
settings-language-failed = Could not change the language: { $error }

settings-orca-title = Open Pitwall from Orca
settings-orca-intro = In Orca, add an app under Settings → General → Open in menu and enter the values below.
settings-orca-label = Label
settings-orca-command = Command
settings-orca-copy = Copy
# $value: the value to copy
settings-orca-copy-value = Copy { $value }
settings-orca-copied = Copied
# $error: why the clipboard could not be written
settings-orca-copy-failed = Could not copy: { $error }
settings-orca-checking = Checking…
# $error: why the check failed
settings-orca-check-failed = Could not check: { $error }
settings-orca-recheck = Check Again
settings-orca-installed = Installed
settings-orca-not-installed = Not installed
settings-orca-other-link = Points elsewhere
settings-orca-not-a-link = Cannot install
settings-orca-on-path = On PATH
settings-orca-not-on-path = Not on PATH
settings-orca-other-on-path = A different pitwall on PATH
# Not installed at the install location, but the pitwall on PATH is already this app
settings-orca-works-from-path = On PATH (outside the install location)
# $target: the install location (/usr/local/bin/pitwall)
settings-orca-detail-installed = { $target } points to this app.
settings-orca-detail-missing = There is no shell command at { $target }.
# $points: where the link points
settings-orca-detail-other-link = { $target } points elsewhere: { $points }
settings-orca-detail-not-a-link = { $target } is a file Pitwall did not create, so the command cannot be installed. Move or remove it, then check again.
# $path: the pitwall found on PATH
settings-orca-detail-works-from-path = { $path } runs this app, and that is what Orca runs, so the shell command at { $target } is not needed.
# $path: the pitwall found on PATH
settings-orca-detail-other-on-path = The first one on PATH is { $path }. Orca runs that one.
# $resolved: that path with its symlinks resolved
settings-orca-detail-resolved = Actual file: { $resolved }
settings-orca-install = Install Shell Command
settings-orca-installing = Installing…
# $app: this app's binary, $target: the install location
settings-orca-source-development-build = This is a development build ({ $app }), so it is not installed at { $target }: your pitwall command would point at this build and break once it is deleted. To try installing, start the app with PITWALL_SHELL_COMMAND_TARGET set to an absolute path in a temporary folder.
# $app: this app's binary
settings-orca-source-transient = Pitwall is running from { $app }, which goes away when the disk image is ejected or the Mac restarts. Move Pitwall to the Applications folder, open it from there, and install.
# $target: the install location
settings-orca-absolute = Orca cannot find this app on PATH. Enter the absolute path { $target } as the command.
# $reason: why the login shell environment could not be read
settings-orca-path-fallback = Could not read the login shell environment, so this used the app's PATH. It may differ from the PATH Orca sees ({ $reason }).
settings-orca-worktree = Worktrees Orca creates do not have the uncommitted .pitwall/*.local.toml files; Pitwall then reads the ones in the main repository. To copy them into worktrees as well, list literal paths such as .pitwall/project.local.toml in .worktreeinclude at the repository root (Orca does not accept globs).

## Settings window, DB page (M3-20). The host judges the ranges.
settings-db-title = Database
settings-db-intro = Changes apply from the next run or connection.
settings-db-loading = Loading…
settings-db-failed = Could not change the setting: { $error }
settings-db-grid-max-rows = Grid row limit
settings-db-grid-max-bytes = Grid byte limit
settings-db-cell-max-bytes = Cell limit
settings-db-redis-response-timeout = Redis response timeout
settings-db-redis-key-separator = Redis key separator (initial)
settings-db-connect-timeout = Default connect timeout
settings-db-unit-rows = rows
settings-db-unit-bytes = bytes
settings-db-unit-seconds = seconds
settings-db-apply = Apply
settings-db-reset = Reset to Default
settings-db-default = default { $value }
settings-db-range = range { $min } to { $max } { $unit }
settings-db-now = now { $value }
settings-db-not-integer = Must be an integer
settings-db-out-of-range = Must be an integer from { $min } to { $max }
settings-db-not-text = Must be text
settings-db-bad-separator = Must be 1 to { $max } characters without spaces or control characters
settings-db-file-refused = Not using { $key } from settings.toml, using the default: { $reason }

## Open In (⌥F1) and Open in Default External Tool (⌘⌥E).

action-open-with = Open In…
action-open-with-default = Open in Default External Tool

open-with-label = Open In
# $project: the project name
open-with-title = Open { $project } in
open-with-placeholder = Tool name
open-with-empty = No matching tools
open-with-loading = Loading tools…
open-with-default-badge = default
# $reason: one of the open-with-problem-* messages
open-with-unavailable = Not usable: { $reason }
open-with-no-default = No default tool is set. Pick one here, or set [open_with] default in settings.toml.
# $tool: the tool id the settings name
open-with-unknown-default = The default tool “{ $tool }” is not available on this system. Pick one here.
# $tool: the tool's label; $reason: one of the open-with-problem-* messages
open-with-failed = Could not open with { $tool }: { $reason }
# $command: the command line that was run, for trying it in a terminal
open-with-command = Command: { $command }
open-with-dismiss = Dismiss
open-with-default-tool = the default external tool
open-with-list-failed = Could not read the external tools: { $error }
open-with-problem-unknown-tool = the tool is not available on this system
# $message: what is wrong in settings.toml
open-with-problem-invalid-tool = its settings are invalid ({ $message })
# $variable: the template variable without braces, e.g. branch
open-with-problem-missing-variable = the command uses {"{"}{ $variable }{"}"}, which has no value here
# $path: the project folder
open-with-problem-project-root-missing = the project folder { $path } does not exist
# $program: the program name; $source: login | process (which PATH was searched)
open-with-problem-not-found =
    { $source ->
        [login] “{ $program }” is not on the login shell PATH
       *[process] “{ $program }” is not on the app's PATH (the login shell PATH could not be read)
    }
# $path: the bundle folder
open-with-problem-bundle-path = App bundles run when opened, so it was not opened: { $path }
# $program: the program path; $message: the OS error
open-with-problem-spawn-failed = { $program } could not start ({ $message })
# $code: the exit code, or "signal" when a signal ended it
open-with-problem-exited =
    { $code ->
        [signal] the command was ended by a signal
       *[other] the command exited with code { $code }
    }

## Language server status (status bar `lsp` item, status popup, banner above the tab) and tool management (Settings > Tools, the license and source confirmation dialog, update notices) — 15-m4-plan M4-17.

## Status bar item. Each state has its own words (never colour alone — 10-ui 「접근성 · 기타」).

lsp-status-starting = Starting
lsp-status-ready = Ready
# $title: the server's progress title, $percent: 0 to 100
lsp-status-progress = { $title } { $percent }%
lsp-status-progress-unknown = { $title }…
lsp-status-error = Error
lsp-status-crashed = Stopped after errors
lsp-status-expired = Expired, update needed
lsp-status-restart-needed = Restart needed
lsp-status-restart-suggested = Restart suggested
lsp-status-not-installed = Not installed
lsp-status-runtime-missing = Runtime missing
lsp-status-untrusted = Untrusted
lsp-status-disabled = Off
lsp-status-stopped = Stopped
lsp-status-offline = Disconnected
# $count: other servers serving the same document
lsp-status-more = +{ $count }
# $server: server id
lsp-status-hint = Show the status of language server { $server }

## Status popup

lsp-status-popup-title = Language servers
lsp-status-root = Root
lsp-status-version = Version
lsp-status-found = Found in
lsp-status-found-settings = Configured path
lsp-status-found-project-local = Inside the project
lsp-status-found-path = PATH of the runtime environment
lsp-status-found-installed = Installed by Pitwall
lsp-status-unknown = -
lsp-status-restart = Restart
lsp-status-stop = Stop
lsp-status-log = Open Log
lsp-status-disable = Turn Off in This Project
lsp-status-enable = Turn On in This Project
lsp-status-ask-again = Offer the Install Again
lsp-status-install = Install…
lsp-status-update = Update
lsp-status-close = Close
# $file: the personal settings file written
lsp-status-disabled-note = Saved to { $file }. These personal settings are not committed.
lsp-status-action-failed = Language server action failed
# $server: server id
lsp-status-log-title = { $server } log
lsp-status-log-empty = No log yet
lsp-status-log-truncated = The beginning is left out (last 256 KiB)
# $message: why it could not start
lsp-status-failed-detail = Could not start: { $message }
lsp-status-crashed-detail = It crashed five times within three minutes. Use Restart to start it again.
lsp-status-expired-detail = The { $server } build has expired (preview builds stop working 30 days after their build date). Update installs the latest version and starts it again.
lsp-status-update-failed = Could not update { $server }
lsp-status-expired-external = The { $server } build has expired. Pitwall did not install this server, so replace the executable with a newer build and restart it: { $path }
lsp-status-no-newer-build = No newer { $server } build yet. The current one has expired too. Update again once a new build is out.

## Why a server cannot start (banner and popup)

# $tool: JDK, Node or Python, $needed: version range (>=25), $install: the mise command
lsp-runtime-missing = The server needs { $tool } { $needed }. Install it with `{ $install }`. The version pinned by the project does not change.
lsp-untrusted = Trust the project to turn on language servers
lsp-trust = Trust…

## Banner above the tab

# $language: language name, $server: server name, $license: license (SPDX)
lsp-banner-not-installed = The { $language } language server { $server } ({ $license }) is not installed
lsp-banner-not-installed-plain = The { $language } language server { $server } is not installed
lsp-banner-install = Install
lsp-banner-settings = Settings
lsp-banner-dont-ask = Don't Ask in This Project
# $server: server name
lsp-banner-installing = Installing { $server }…
lsp-banner-failed = Could not install: { $message }
# Banner and notices of another machine's document (M7-31). $machine is the Desktop alias of that machine.
lsp-banner-on-machine = { $machine }: { $text }
lsp-banner-offline = { $machine } is disconnected. The language server status is checked again once it reconnects.

## License and source confirmation (first time only — decision M4-D2)

# $name: package, $version: version
tools-confirm-title = Install { $name } { $version }
tools-confirm-update-title = Update { $name } to { $version }
tools-confirm-machine = Installs on { $machine }, by that machine's installer
tools-confirm-intro = This package is downloaded for the first time. Check where it comes from and its license.
tools-confirm-changed = The version, license or source changed while you were confirming. Check the new values.
tools-confirm-description = Description
tools-confirm-version = Version
tools-confirm-license = License
tools-confirm-source = Source
tools-confirm-integrity = Integrity
tools-confirm-integrity-pinned = Checked against a SHA-256 pinned by Pitwall
tools-confirm-integrity-none = No checksum, so tampering with the download cannot be detected
tools-confirm-integrity-vendor = Checked against the distributor's checksum. This catches tampering in transit, not a compromised server.
tools-confirm-size = Download size
tools-confirm-size-unknown = Unknown
tools-confirm-note = Note
tools-confirm-homepage = Homepage
tools-confirm-cancel = Cancel
tools-confirm-install = Install
tools-confirm-update = Update

## Settings > Tools

tools-title = Tools
tools-intro = Installs language servers and formatters from the Mason registry.
tools-loading = Loading…
# $error: the error text
tools-load-failed = Could not load: { $error }
tools-installed = Installed tools
tools-installed-empty = No tools installed
tools-col-name = Name
tools-col-version = Version
tools-col-language = Language
tools-col-category = Category
tools-col-license = License
tools-col-size = Size
tools-col-checksum = Checksum
tools-col-servers = Used by
tools-col-actions = Actions
tools-checksum-pinned = Pinned hash
tools-checksum-none = No checksum
tools-checksum-vendor = Distributor checksum (same server)
# $version: previous version
tools-previous = Previous { $version }
# $problem: why it cannot be used
tools-problem = Reinstall needed: { $problem }
# $version: version to get
tools-update-to = Update to { $version }
tools-rollback = Roll Back
tools-uninstall = Uninstall
tools-log = Install Log
tools-log-empty = No install log
tools-log-close = Close
tools-search = Search the registry
tools-search-placeholder = Name or description
tools-filter-category = Category
tools-filter-language = Language
tools-filter-all = All
tools-install = Install
tools-installed-badge = Installed
tools-bundled = Default bundle
tools-deprecated = No longer maintained
# $reason: why it is not supported
tools-unsupported = Cannot be installed on this machine ({ $reason })
# $count: results shown
tools-truncated = Too many results; showing { $count }
tools-search-empty = No matching packages
tools-registry = Registry
# $version: current version, $pinned: pinned version
tools-registry-version = Version { $version } · pinned { $pinned }
# $time: when it was fetched
tools-registry-checked = Last checked { $time }
tools-registry-snapshot = Built-in snapshot (never fetched)
tools-registry-latest = Use the latest registry (checked once a day)
tools-registry-fetching = Fetching…
# $error: the error text
tools-registry-error = Last fetch failed: { $error }
# $name: package
tools-busy = Working on { $name }…
# $name: package, $message: the error text
tools-failed = { $name }: { $message }
tools-open-failed = Could not open { $url }: { $message }
# $name: package, $version: version
tools-done = { $name } { $version }
# $runtime: node or python
tools-runtime-missing = { $runtime } is needed. Install it with mise (mise use -g { $runtime }).

## Update notice and action

action-tools-manage = Open Tool Management
# $count: tools with an update
tools-updates-title =
    { $count ->
        [one] 1 tool update
       *[other] { $count } tool updates
    }
# Add checkout (branch popup "+ Add Remote Checkout…" · the remote host's [Add Checkout…]) — adds another machine's checkout to a bundle
checkout-add-action = Add Remote Checkout…
checkout-add-title = Add Remote Checkout
# $project: the bundle (project) name
checkout-add-into = Adds another machine's checkout to “{ $project }”. It must be the same repository (a clone with a common commit).
checkout-add-new = Makes a new project from a repository on this machine. It has no checkout on this computer.
checkout-add-machine = Machine
checkout-add-no-machines = You have not connected to any machine yet. Connect from Remote Hosts in a new tab first.
checkout-add-path = Path
checkout-add-path-hint = An absolute path on that machine (inside the Relay's roots)
checkout-add-submit = Add
checkout-add-cancel = Cancel
checkout-add-close = Close
# $machine: machine name
checkout-add-running = Checking the history of the checkout on { $machine }… The status bar shows the progress too
checkout-add-connecting = Connecting to { $machine }…
checkout-add-added = Checkout added
checkout-add-allow-large = Add Anyway
# $count: a lower bound of the files counted
checkout-add-large = This path holds more than { $count } files. Check that you picked the repository folder.
checkout-add-not-git = That path is not a git repository
checkout-add-no-commits = That checkout has no commits yet. Pitwall cannot tell whether it is the same repository.
checkout-add-second-clone = That machine already has another clone of this project. Each machine can have only one. Use a worktree of the existing checkout.
checkout-add-already = This checkout is already added. Pick it from the branch menu.
# $machine: machine name
checkout-add-no-common = It shares no commit with the checkout on { $machine }. It is not the same repository.
checkout-add-shallow = It is a shallow clone, so Pitwall cannot tell whether it matches the checkout on { $machine }. Fetch deeper and try again.
checkout-add-other-bundle = That checkout already belongs to another project
checkout-add-changed = The project's checkouts changed while checking. Add it again.
# $machine: that machine's name — this project is Personal only and that machine's Pitwall cannot make it so (decision D87)
checkout-add-config-mode = This project keeps its settings outside the repository (Personal only), and the Pitwall on { $machine } is too old to do the same. Update it and try again.
# $seconds: the time limit in seconds
checkout-add-timed-out = Stopped after { $seconds } seconds without confirming that it is the same repository. Try again.
checkout-add-cancelled = Adding was cancelled
checkout-add-cancelled-added = The checkout was added before you cancelled. Find it in the branch menu.
# $machine: machine name, $path: the path on that machine, $config: that machine's relay.toml
checkout-add-outside-roots = { $path } is outside the folders { $machine } lets Pitwall use. On { $machine }, add it (or a folder above it) to `roots` in { $config }. The next Add picks it up, no restart needed.
checkout-add-no-roots = { $machine } does not let Pitwall use any folder yet. On { $machine }, add { $path } (or a folder above it) to `roots` in { $config }. The next Add picks it up, no restart needed.
# $machine: machine name, $detail: that machine's reason
checkout-add-refused = { $machine } refused: { $detail }
checkout-add-all-taken = Every machine you have connected to already has a checkout of this project. Each machine can have only one. To use another folder there, make a worktree.
checkout-add-unavailable = Pitwall is not connected to that machine. Connect from Remote Hosts and try again.
# $message: why it failed
checkout-add-failed = Could not add the checkout: { $message }

## RPC errors shown to people (packages/rpc-client `setRpcErrorDescriber` — the window's language).

# A request or answer over the link frame limit failed alone (crates/pw-link mux.rs — M7-32). $size: its size, $limit: the limit (both with units)
rpc-error-message-too-large = This request or its answer ({ $size }) is over the { $limit } limit of the link to the other machine, so only this request failed. Narrow it (fewer files, a smaller range) and try again.

# A host notification from the other machine was over the link limit and was left out (19-v1-plan V1-17)
notification-dropped-too-large = A notification from the other machine was too large and was left out

## Settings window — table-based screen (V1-21)
## The menu of the settings window. `settings-find-*` is never shown: the search also finds a group by these words.
settings-group-app = App
settings-group-work = Work
settings-group-agents = Agents
settings-group-device = Device
settings-group-project = Project
settings-pane-look = Appearance
settings-pane-editor = Editor and terminal
settings-pane-update = Updates
settings-pane-git = Git
settings-pane-run = Run
settings-pane-db = Database
settings-pane-tools = Language tools
settings-pane-agent-tools = Permissions and tools
settings-pane-agent-connect = Connection
settings-pane-sync = Settings sync
settings-pane-cli = Command line and Orca
settings-pane-project = Project settings
settings-agent-connect-title = Agent connection
settings-servers-title = Language servers and debuggers
settings-diagnostics-title = Diagnostics
settings-nav = Settings menu
settings-version = Current version
settings-check-updates = Check for Updates
settings-checking-updates = Checking…
settings-check-updates-failed = Could not check for updates: { $error }
settings-open-settings-file = Open Settings File
settings-project-of = Project settings: { $name }
settings-find-look = theme dark light mode density
settings-find-editor = editor terminal
settings-find-update = update version preview
settings-find-git = git
settings-find-run = run history
settings-find-db = database sql
settings-find-tools = language server formatter debugger lsp dap
settings-find-agent-tools = mcp agent permission
settings-find-agent-connect = mcp agent
settings-find-sync = sync backup
settings-find-cli = cli shell command
settings-find-project = project

settings-keys-search = Search settings
settings-keys-other = Other settings
settings-keys-loading = Reading settings…
settings-keys-failed = Could not read or write settings: { $error }
settings-keys-none = No matching settings
settings-keys-not-connected = Not connected to the host yet
settings-keys-project = Project
settings-keys-project-none = (Choose a project)
settings-keys-pick-project = Choose a project to see its settings
settings-keys-layer-pick = Write to
settings-keys-layer-shared = Shared (project.toml, committed)
settings-keys-layer-personal = Personal (project.local.toml, not committed)
settings-keys-layer-personal-folder = Personal (under projects/ in the settings folder)
settings-keys-personal-only-project = This project keeps its settings only in the personal folder; it has no shared file
settings-keys-writes-to = Writes to: { $path }
settings-keys-open-file = Open as File
settings-keys-open-failed = Could not open { $path }
settings-keys-file-missing = No file yet; it is created on the first change
settings-keys-link = This file (or the .pitwall folder) is a link, which may point outside the project, so it is neither opened nor written. Replace the link with a plain file
settings-keys-hidden-chars = The value has invisible characters:
settings-keys-expand = Expand ({ $count } characters)
settings-keys-collapse = Collapse
settings-keys-secret-structured = A list or table value cannot be edited here; use Open as File
settings-keys-layer-builtin = Built-in default
settings-keys-layer-global = Global
settings-keys-layer-shared-tag = Shared
settings-keys-layer-personal-tag = Personal
settings-keys-personal-only = Personal file only
settings-keys-reset = Reset to Default
# The personal layer wins the key in the shared tab (V1 field check 2, F-6). $file is the personal file's name (project.local.toml).
settings-keys-overridden = The personal file ({ $file }) takes priority. A change here applies once the personal value is removed.
settings-keys-overridden-clear = Remove the Personal Value
settings-keys-default = Default { $value }
settings-keys-unset = (not set)
settings-update-channel-stable = Stable
settings-update-channel-preview = Preview
settings-update-channel-hint = With Preview, Pitwall also gets versions before their release. If you switch to Stable, it keeps this version until a higher stable version is released.
settings-keys-name = Name
settings-keys-not-json = Not valid JSON
settings-keys-secret = Secret; the value is not shown
settings-keys-secret-new = New value (Enter to save)
settings-keys-scope-global = the global settings
settings-keys-scope-project = the project settings
settings-keys-scope-both = the global or project settings
settings-keys-kind-bool = true or false
settings-keys-kind-int = an integer
settings-keys-kind-text = text
settings-keys-kind-choice = a choice
settings-keys-kind-text-list = a list of text
settings-keys-kind-choice-list = a list of choices
settings-keys-kind-text-map = a table of names to text
settings-keys-kind-table = a table
settings-keys-refused-bad-key = { $key } is not a valid settings key
settings-keys-refused-unknown = { $key } is not in the settings key table
settings-keys-refused-scope = This key belongs only in { $allowed }
settings-keys-refused-layer = This key belongs only in the personal file, not the shared one
settings-keys-refused-type = Wrong type of value; expected { $expected }
settings-keys-refused-range = Must be between { $min } and { $max }
settings-keys-refused-choice = Must be one of: { $choices }
settings-keys-refused-denied = Cannot write: { $error }

## Settings > Sync (V1-30 — settings/sync-section.tsx)
settings-sync-title = Settings sync
settings-sync-intro = Syncs settings with your other machines through a private git repository. Secrets, values specific to this machine and settings.local.toml are left out.
settings-sync-two-ways = Leave this off if you already sync the settings folder as dotfiles.
settings-sync-network = When on, the app contacts the repository every time it starts.
settings-sync-loading = Reading the sync settings…
settings-sync-failed = Could not read the sync settings: { $error }
settings-sync-repo = Repository address
settings-sync-enable = Turn on and sync
settings-sync-disable = Turn off
settings-sync-off = Off. The repository and the settings in it are kept.
settings-sync-run = Sync now
settings-sync-running = Syncing…
settings-sync-device = This machine's name: { $name }
settings-sync-last-none = Not synced yet
settings-sync-last-synced = Last synced { $time } · files changed on this machine: { $written }
settings-sync-last-pushed = Sent to the repository
settings-sync-last-conflicts = { $time } Stopped because the same settings changed differently on both sides. No file was changed.
settings-sync-last-failed = { $time } Could not sync: { $reason }
settings-sync-last-written = Files written before it stopped: { $files }
settings-sync-message = Details:
settings-sync-ignored = Ignored keys that are not synced in the received files: { $keys }
settings-sync-action-failed = Could not do that: { $error }
settings-sync-reason-not-configured = Sync is off or has no repository address
settings-sync-reason-invalid-address = That repository address is not accepted (only https, ssh or user@host:path)
settings-sync-reason-unexpected-git-config = The sync repository's git config holds values Pitwall did not put there. Remove that folder and sync again.
settings-sync-reason-busy = Another sync is running
settings-sync-reason-git = git failed (including sign-in or network)
settings-sync-reason-unsafe-repository = The repository holds links, submodules or odd paths, so it stopped. Nothing was done
settings-sync-reason-too-large = The repository is too large. Nothing was done
settings-sync-reason-invalid-file = A file on this machine or in the repository cannot be read (not TOML or not UTF-8)
settings-sync-reason-file-changed = A file on this machine changed while syncing. Sync again.
settings-sync-reason-remote-moved = Another machine sent its changes first. Sync again.
settings-sync-reason-io = Could not write a file
settings-sync-reason-cancelled = Cancelled
settings-sync-reason-first-sync-choice = Choose how to start
settings-sync-first-title = This repository already holds settings
settings-sync-first-intro = This machine has settings too, and the two have never synced together. Choose how to start.
settings-sync-first-overwrite = Overwrite with this machine's
settings-sync-first-overwrite-note = Replaces the repository with this machine's settings. Values and files only in the repository are removed.
settings-sync-first-take = Take the repository's
settings-sync-first-take-note = Replaces this machine's settings with the repository's. Values and files only on this machine are removed. Commands, servers and approval policy wait for review.
settings-sync-first-merge = Merge
settings-sync-first-merge-note = Merges key by key. Keys that differ on the two sides show up as conflicts to pick one by one.
settings-sync-conflicts-title = Conflicting settings
settings-sync-conflicts-intro = Only the picked values are written to those keys; everything else syncs as usual. Pick every key to sync.
settings-sync-conflict-local = This machine
settings-sync-conflict-remote = Other machine
settings-sync-conflict-base = At the last sync
settings-sync-conflict-apply = Sync with the picked values
settings-sync-value-none = (none)
settings-sync-review-title = Waiting for review: { $count }
settings-sync-review-intro = Commands, servers, connection targets and approval policy changed on another machine. They are not written to this machine until you take them. Discarding keeps them off this machine.
settings-sync-review-kept = { $count ->
    [one] { $count } unreviewed change remains. Turn sync on again with the same repository to review it.
   *[other] { $count } unreviewed changes remain. Turn sync on again with the same repository to review them.
}
settings-sync-review-whole-file = Whole file
settings-sync-review-local = This machine's value
settings-sync-review-remote = Received value
settings-sync-review-from = From { $device } · { $time }
settings-sync-review-from-unknown = Sender unknown · { $time }
settings-sync-review-changed = The received value changed again while you were reviewing
settings-sync-review-reasked = Another machine changed the value you rejected
settings-sync-review-accept = Accept
settings-sync-review-discard = Reject
settings-sync-review-accept-all = Accept All
settings-sync-review-discard-all = Reject All
settings-sync-review-item-failed = { $key }: { $error }
settings-sync-review-secrets-dropped = { $count ->
    [one] Accepting this removes { $count } secret from this machine, because the order of the list changed. Enter it again afterwards.
   *[other] Accepting this removes { $count } secrets from this machine, because the order of the list changed. Enter them again afterwards.
}
settings-sync-secrets-dropped = { $count ->
    [one] { $count } secret was removed from this machine, because the order of the list changed. Enter it again.
   *[other] { $count } secrets were removed from this machine, because the order of the list changed. Enter them again.
}

## Project tab strip (src/tabs/tab-strip.tsx)

tabs-label = Project tabs
# Name of a tab that shows the new tab page instead of a project, and of the + button.
tabs-new-tab = New Tab
tabs-close = Close { $name }
tabs-unsaved = Unsaved changes
tabs-approvals =
    { $count ->
        [one] { $count } MCP approval waiting
       *[other] { $count } MCP approvals waiting
    }
tabs-machine = Working on { $name }
tabs-dead = Stopped unexpectedly
# The page of a tab whose webview process ended (src/tabs/crashed-tab.tsx). $name: project name
tabs-crashed-title = “{ $name }” stopped unexpectedly
tabs-crashed-title-unnamed = This tab stopped unexpectedly
tabs-crashed-lost = This tab lost:
tabs-crashed-lost-edits = Unsaved edits
tabs-crashed-lost-terminals = Terminals running on this computer
tabs-crashed-kept = Saved files and running run configurations are not affected. Reloading opens the project again.
tabs-crashed-reload = Reload
tabs-crashed-close = Close Tab
# $command: show | newTab | close | closeOthers | move | reveal | reorder
tabs-failed =
    { $command ->
        [show] Could not show the tab: { $message }
        [newTab] Could not open a new tab: { $message }
        [close] Could not close the tab: { $message }
        [closeOthers] Could not close the other tabs: { $message }
        [move] Could not move the tab: { $message }
        [reveal] Could not show the folder: { $message }
       *[other] Could not reorder the tabs: { $message }
    }
tabs-dismiss = Dismiss
tabs-menu-close = Close
tabs-menu-close-others = Close Other Tabs
tabs-menu-move-to-new-window = Move Tab to New Window
tabs-menu-move-to-window = Move Tab to Window
# $platform: mac | win | linux
tabs-menu-reveal =
    { $platform ->
        [mac] Reveal in Finder
        [win] Show in Explorer
       *[other] Show in File Manager
    }
tabs-action-next = Next Project Tab
tabs-action-previous = Previous Project Tab
tabs-action-new = New Tab
tabs-action-close = Close Project Tab
tabs-action-close-others = Close Other Project Tabs
tabs-action-move-to-new-window = Move Project Tab to New Window
tabs-action-move-to-window = Move Project Tab to Window
# $platform: mac | win | linux
tabs-action-reveal =
    { $platform ->
        [mac] Reveal Project in Finder
        [win] Show Project in Explorer
       *[other] Show Project in File Manager
    }

# Names that shared parts (buttons, dialogs, inputs) give themselves
part-close = Close
part-maximize = Maximize
part-clear-search = Clear Search
part-show-password = Show Password
part-hide-password = Hide Password
part-draw-failed = Could not show this part of the window
part-draw-again = Retry
