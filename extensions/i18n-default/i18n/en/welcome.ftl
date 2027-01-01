### Welcome window (S1 · S2 · S3, docs/design/10-ui.md 「S1. 웰컴 / 프로젝트 런처」 ~ 「S3. 프로젝트 생성 · 자동 감지」). The keys are mapped in apps/desktop/src/welcome/strings.ts.

welcome-nav-label = New Tab
welcome-nav-projects = Projects
welcome-nav-remote-hosts = Remote Hosts

welcome-list-label = Project list
welcome-list-search = Search projects
welcome-list-empty = No projects
welcome-list-no-match = No matching projects
welcome-list-favorite = Favorite
# 행의 현재 브랜치(스크린 리더 이름 · 툴팁). git 을 실행하지 않고 HEAD 를 읽는다(git.projectBranches)
welcome-list-branch = Branch { $name }

welcome-button-new-project = New Project…
welcome-button-open-folder = Open Folder…

welcome-menu-open = Open
# $platform: mac | win | linux
welcome-menu-reveal =
    { $platform ->
        [mac] Reveal in Finder
        [win] Show in Explorer
       *[other] Show in File Manager
    }
welcome-menu-remove = Remove from List

welcome-action-new-project = New Project
welcome-action-open-folder = Open Folder
welcome-action-open = Open Selected Project
# $platform: mac | win | linux
welcome-action-reveal =
    { $platform ->
        [mac] Reveal Selected Project in Finder
        [win] Show Selected Project in Explorer
       *[other] Show Selected Project in File Manager
    }
welcome-action-remove = Remove Selected Project from List
welcome-action-create = Create Project

welcome-drop = Drop a folder to create a new project

# $reason: why the registry file was replaced, $backup: path of the old file
welcome-storage-recovered = The project list file was damaged and has been recreated ({ $reason }). Old file: { $backup }
welcome-storage-read-only = The project list is read-only and cannot be changed ({ $reason })
welcome-storage-memory = Could not open the project list file. The list looks empty and cannot be changed ({ $reason })

welcome-find-label = Find Project
# $path: the file or folder being opened
welcome-find-title = Choose a project for { $path }
welcome-find-search = Folder path
welcome-find-empty = No matching candidates
welcome-find-loading = Looking for candidates…
welcome-find-recommended = recommended
welcome-find-worktree-main = main repository of the worktree
welcome-find-pick-folder = Choose Folder…
welcome-find-file-only = Open the file without a project

# $name: the project name being created
welcome-create-title = New Project
welcome-create-name = Name
welcome-create-root = Root
welcome-create-change-root = Change
welcome-create-choose-root = Choose…
welcome-create-root-none = Not chosen
welcome-create-config-mode = Save settings
welcome-create-repository = In .pitwall/ (committed)
welcome-create-personal = Personal only
welcome-create-cancel = Cancel
welcome-create-submit = Create

# $path: the file the user tried to open
welcome-notice-file-not-in-project = The new project does not contain { $path }, so only the project tab was opened

# $what: one of the welcome-error-* labels below, $message: the error text
welcome-error-action = { $what } failed: { $message }
welcome-error-open = Open project
welcome-error-remove = Remove from list
welcome-error-pick-folder = Choose folder
# $platform: mac | win | linux
welcome-error-reveal =
    { $platform ->
        [mac] Reveal in Finder
        [win] Show in Explorer
       *[other] Show in file manager
    }
welcome-error-create = Create project
welcome-error-find-project = Read the find-project request
welcome-error-open-file = Open the file
welcome-error-candidates = Find root candidates

# Remote hosts tab (S8 — 18-m7-plan M7-08).
welcome-remote-label = Remote hosts
welcome-remote-empty = No remote hosts
welcome-remote-add-hint = To add a host, register it in ~/.ssh/config or under [[remote_hosts]] in settings.toml.
welcome-remote-source-settings = settings
welcome-remote-source-ssh-config = ssh config
welcome-remote-connect = Connect
welcome-remote-disconnect = Disconnect
welcome-remote-retry = Retry
welcome-remote-show-log = Connection log
welcome-remote-hide-log = Hide log
welcome-remote-trust = Trust this new machine
welcome-remote-stages = Connection stages
welcome-remote-stage-direct = Direct
welcome-remote-stage-ssh = SSH
welcome-remote-stage-install = Install
welcome-remote-stage-daemon = Daemon
welcome-remote-stage-handshake = Handshake
# Stage marks (18-m7-plan M7-30)
welcome-remote-stage-skipped = Not tried on this connection
welcome-remote-stage-fell-back = Tried; it did not come up, so the connection moved on to SSH
welcome-remote-status-idle = Disconnected
welcome-remote-status-by-user = Disconnected by you
welcome-remote-status-connecting = Connecting: { $stage }
welcome-remote-status-connected = Connected
welcome-remote-status-resuming = Disconnected, reconnecting
welcome-remote-status-reconnecting = Reconnecting in { $seconds } s (attempt { $attempt })
welcome-remote-status-machine-changed = A different machine answered. Before { $expected }, now { $found }. Trust it only if you replaced the machine.
welcome-remote-failed = Failed at { $stage }
# After a failure stopped the link — it does not retry on its own (V1 hands-on round 1, F-3 · O-3)
welcome-remote-stopped = It does not reconnect on its own. Use Retry.
# The short form for failures whose text already names Retry (sign-in, local network — follow-up A review P-4)
welcome-remote-stopped-short = It does not retry on its own.
welcome-remote-failure-host-key-changed = The host key changed and ssh refused. Fix known_hosts yourself.
welcome-remote-failure-host-key-not-accepted = The host key was not accepted.
welcome-remote-failure-ssh = ssh could not connect (network or sign-in).
# macOS local network privacy (18-m7-plan M7-30): ssh ends with "connect to host … Undefined error: 0"
welcome-remote-failure-local-network-blocked = macOS may have blocked Pitwall from the local network (the same error shows right after waking, before the network is back). If it did, turn Pitwall on in System Settings → Privacy & Security → Local Network, then Retry. An app update can turn it off again.
# The same failure while reconnecting (backing off) — there is no Retry button then, and turning it on lets the next attempt connect (follow-up A review R-1)
welcome-remote-failure-local-network-blocked-retrying = macOS may have blocked Pitwall from the local network. Turn Pitwall on in System Settings → Privacy & Security → Local Network and it reconnects on its own. If the computer has just woken up, wait a moment.
welcome-remote-failure-auth = ssh could not sign in. Check the password or key and use Retry.
welcome-remote-failure-unsupported = The remote platform is not supported. Nothing was uploaded.
welcome-remote-failure-install = Installing or pairing the relay failed.
welcome-remote-failure-version-mismatch = The relay's version differs from this app.
welcome-remote-failure-rejected = The relay did not accept this device.
welcome-remote-failure-link = The link did not come up or dropped.
welcome-remote-failure-already-connected = This machine is already connected under another host name.
welcome-remote-failure-unavailable = Remote hosts are not available.
welcome-remote-last-connected = Last: connected ({ $when })
welcome-remote-last-disconnected = Last: disconnected ({ $when })
welcome-remote-last-failed = Last: failed ({ $when })
welcome-remote-master = SSH master connection open
welcome-remote-log-title = { $name } connection log
welcome-remote-log-empty = Nothing logged yet
# Under the disconnect button while reconnecting (M7-09 review, recommendation 7)
welcome-remote-disconnect-holds = Even if you disconnect, the relay keeps that machine's runs and terminals for its resume window (2 minutes).
# Asked before Disconnect — only when another project tab or agent session uses that link (follow-up A). $count: how many
welcome-remote-disconnect-ask-windows =
    { $count ->
        [one] another project tab
       *[other] { $count } other project tabs
    }
welcome-remote-disconnect-ask-agents =
    { $count ->
        [one] an agent session
       *[other] { $count } agent sessions
    }
# $users: the two above joined with " · "
welcome-remote-disconnect-ask = Used by { $users }. Disconnecting drops the link for all of them (runs and terminals stay).
welcome-remote-disconnect-ask-unknown = Other project tabs or agent sessions may use this link (could not read how many). Disconnecting drops the link for all of them (runs and terminals stay).
welcome-remote-disconnect-ask-title = Confirm disconnecting
welcome-remote-disconnect-cancel = Cancel
welcome-remote-old-title = Old relay versions
# $version: the old version, $runs: runs left, $terminals: terminals left
welcome-remote-old-left =
    The old relay { $version } still has { $runs ->
        [one] 1 run
       *[other] { $runs } runs
    } and { $terminals ->
        [one] 1 terminal
       *[other] { $terminals } terminals
    }.
# $links: other Desktop connections on that old version
welcome-remote-old-links =
    { $links ->
        [one] 1 other Desktop connection uses this old version. Stopping it cuts that one too.
       *[other] { $links } other Desktop connections use this old version. Stopping it cuts them too.
    }
welcome-remote-old-stop = Stop the old version
# $links: connections cut with it
welcome-remote-old-stop-links =
    Stop the old version (cuts { $links ->
        [one] 1 connection
       *[other] { $links } connections
    })
# $version: the old version that does not answer
welcome-remote-old-silent = The old relay { $version } does not answer, so it cannot be stopped.
welcome-remote-old-stopped = Stopped the old relay.
welcome-remote-old-stopping = Stopping the old relay.
welcome-remote-old-changed = It changed after you looked, so it was not stopped. Check the new counts and choose again.
welcome-remote-old-gone = That old relay had already ended.
welcome-remote-old-no-answer = That old relay does not answer, so it was not stopped.
welcome-remote-command = Use the pitwall command on the remote (~/.local/bin/pitwall)
welcome-remote-command-other = ~/.local/bin/pitwall is another file, so it is left alone.

## Device section (18-m7-plan M7-23 ③) — the relay's pairing table
welcome-remote-devices-show = Devices
welcome-remote-devices-hide = Hide devices
welcome-remote-devices-title = Devices paired with this relay
welcome-remote-devices-unreadable = Could not read the device list.
welcome-remote-devices-unnamed = (no name)
welcome-remote-devices-you = This Desktop
welcome-remote-devices-role-owner = owner (everything)
welcome-remote-devices-role-mobile = mobile (view and allowed actions)
welcome-remote-devices-role-readonly = readonly (view only)
# $when: when the device was paired
welcome-remote-devices-paired-at = Paired { $when }
# $when: when the device last connected
welcome-remote-devices-last-seen = Last seen { $when }
welcome-remote-devices-unknown = unknown
welcome-remote-devices-never = never
welcome-remote-devices-unpair = Unpair
welcome-remote-devices-unpair-confirm = Unpair it
welcome-remote-devices-cancel = Cancel
welcome-remote-devices-confirm-title = Confirm unpairing
# $name: the device to unpair
welcome-remote-devices-confirm = Unpairing { $name } cuts its connections and terminals at once, and it cannot connect again.
welcome-remote-devices-confirm-self = Unpairing this Desktop cuts this connection at once. To come back, pair again over SSH.
welcome-remote-devices-confirm-last-owner = This is the last owner device of the relay. After unpairing, no device can manage it and the only way back is pairing again over SSH.
welcome-remote-devices-code-role = Role of the new device
welcome-remote-devices-show-code = Show a code
# $until: when the code ends
welcome-remote-devices-code-hint = Enter this code on the new device. It works once, until { $until }. Three wrong tries or a new code end it.

## Direct links (18-m7-plan M7-24) — QUIC + Noise, code pairing, search, resident relay
welcome-remote-via-direct = Direct (QUIC)
welcome-remote-via-ssh = SSH
# $count: agent sessions that hold this host's link (MCP calls aimed at that machine)
welcome-remote-agents =
    { $count ->
        [one] Used by an agent session
       *[other] Used by { $count } agent sessions
    }
welcome-remote-agents-hint = An agent session holds this link. It stays up after every window closes, until the session ends.
welcome-remote-resident = Start the relay at login
welcome-remote-resident-hint = On Linux, run `loginctl enable-linger` to keep it after you log out.
welcome-remote-devices-wide = This relay accepts direct links on every network, public addresses included. [listen] interfaces in relay.toml is "all".
# $addresses: the listening addresses
welcome-remote-devices-listening = Direct links on: { $addresses }
welcome-remote-devices-not-listening = No direct links (SSH only).
welcome-remote-direct-open = Add a relay with a code…
welcome-remote-direct-title = Add a relay with a code
welcome-remote-direct-hint = Run `pitwall-relay pair` on the remote machine, or create a code under Devices on a device that is already connected.
welcome-remote-direct-search = Search
welcome-remote-direct-searching = Searching…
welcome-remote-direct-source-tailscale = Tailscale
welcome-remote-direct-source-lan = LAN
welcome-remote-direct-listening = Answers (pairing checks who it is)
welcome-remote-direct-not-listening = No answer
welcome-remote-direct-nothing = Nothing found. Type the address.
welcome-remote-direct-address = Address
welcome-remote-direct-port = Port
welcome-remote-direct-code = Code (6 digits)
welcome-remote-direct-nickname = Name for this host
welcome-remote-direct-pair = Pair
welcome-remote-direct-cancel = Close
# $name: the added host name
welcome-remote-direct-paired = Added { $name }.

# 현황(docs/design/23-overview-plan.md)
overview-title = Overview
overview-waiting = Requests waiting for approval
overview-running = Running
overview-history = Request history
overview-view = View
overview-go-to = Go to project
overview-answered = Already answered in another window
overview-ended = This request timed out or the agent canceled it
overview-answer-failed = Could not send the answer. Try again.
# Accessible name of a button in a request row. $action: button text, $project: project, $tool: tool
overview-on-request = { $action }: { $project }, { $tool }
# Accessible name of the number on the Overview menu while another menu is open
overview-nav-waiting = { $count } waiting for approval
overview-by-agent = Started by an agent
overview-no-project = No project
overview-just-now = Just now
overview-root-missing = Folder not found
overview-git-failed = Could not read the Git status
overview-retry = Retry
overview-history-filter = Status filter
overview-history-all = All statuses
overview-history-more = Show more
overview-history-failed = Could not load the request history
overview-history-no-match = No matching requests
overview-history-empty = No requests yet
overview-allowed-once = Allowed once
overview-allowed-session = Allowed for the session
overview-allowed-failed = Allowed, but failed
overview-changes = { $count } changed files
overview-ahead = { $count } unpushed commits
overview-runs = { $count } running
overview-agents = { $count } connected agents
overview-state-allowed = Allowed
overview-state-auto = Approved automatically
overview-state-denied = Denied
overview-state-timed-out = Timed out
overview-state-cancelled = Canceled by the agent
overview-state-app-closed = App quit
overview-state-no-window = No window open
overview-state-backlog = Too many waiting
overview-state-changed = Not run, target changed

## 원격 호스트의 명령 권한(docs/design/24-ssh-commands-plan.md, src/welcome/remote-access.tsx)
remote-access-open = Command access…
# $name: 호스트 이름
remote-access-title = Command access: { $name }
remote-access-production = Production server
remote-access-production-hint = Blocks every command from agents. Your own commands ask for confirmation each time.
remote-access-agent = Allow commands from agents
remote-access-agent-hint = Agents see the host name and can send commands. The address and user are not shared.
remote-access-connect = Connection time limit
remote-access-connect-hint = For example 30s or 5m. 60 seconds when empty. Allow more time for a host where you approve the sign-in on a phone or in a browser. Time you spend entering a password in Pitwall does not count.
remote-access-connect-invalid = Enter a time like 30s, 5m, or 1h. It can be from 5 seconds to 1 hour.
remote-access-approval = Approval
remote-access-ask = Approve every command
remote-access-ask-hint = You review and approve each command.
remote-access-saved = No approval for reviewed configurations
remote-access-saved-hint = Run configurations you reviewed run right away. If the content or address changes, approval is required again.
remote-access-session = Allow for a session
remote-access-session-hint = Asks the first time. After “Allow for this session”, it does not ask again until that agent disconnects.
remote-access-never = Run everything without approval
remote-access-never-hint = Runs every command right away and records it in the request history.
remote-access-never-warning = An agent misled by text in a log or query result can run any command on this host. Nothing prevents it from deleting files or changing data.
remote-access-save = Save
remote-access-cancel = Cancel
remote-access-mark-production = Production
# $approval: 승인 방식(remote-access-ask 등)
remote-access-mark-agent = Agents: { $approval }
# $message: 오류 문장
remote-access-save-failed = Could not save: { $message }

## 현황의 원격 호스트와 다른 머신(src/welcome/overview.tsx)
overview-open-hosts = Hosts where agents run commands without approval
# $when: 끊긴 때(「3분 전」 · 「방금」)
overview-stale = Disconnected, as of { $when }
