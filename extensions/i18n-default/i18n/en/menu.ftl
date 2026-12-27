### Native menu (apps/desktop/src-tauri/src/menu.rs). Rust draws these. $app is the app name.

menu-app = Pitwall
menu-file = File
menu-edit = Edit
menu-window = Window
menu-help = Help

menu-about = About { $app }
menu-settings = Settings…
menu-install-shell-command = Install Shell Command
menu-services = Services
menu-hide = Hide { $app }
menu-hide-others = Hide Others
menu-show-all = Show All
menu-quit = Quit { $app }

menu-new-tab = New Tab
menu-new-window = New Window
menu-close-project-tab = Close Project Tab
# ⌘W(키맵 액션 window.close): 에디터 탭이 있으면 그 탭, 없으면 프로젝트 탭을 닫는다.
menu-close = Close
# ⌘S(키맵 액션 editor.save): 활성 탭의 문서를 저장한다.
menu-save = Save

menu-undo = Undo
menu-redo = Redo
menu-cut = Cut
menu-copy = Copy
menu-paste = Paste
menu-select-all = Select All
# Submenu of the multiple caret commands
menu-carets = Carets

menu-next-project-tab = Next Project Tab
menu-previous-project-tab = Previous Project Tab
menu-move-tab-to-new-window = Move Tab to New Window
menu-move-tab-to-window = Move Tab to Window
menu-minimize = Minimize
menu-maximize = Zoom
menu-fullscreen = Toggle Full Screen

menu-search-everywhere = Search Everywhere…
menu-find-action = Find Action…
menu-copy-diagnostics = Copy Diagnostic Info
menu-check-updates = Check for Updates…
# Replaces menu-check-updates once a new version is found. $version: the new version.
menu-update-available = Update to { $version }…

## "Install Shell Command" result dialog (apps/desktop/src-tauri/src/shell_command.rs). $target: where the command was installed.

shell-command-title = Install Shell Command
shell-command-installed = Installed the 'pitwall' command at { $target }.

    Run `pitwall <path>` in a terminal to open it in Pitwall.
shell-command-already = The 'pitwall' command at { $target } already opens this app.
# $previous: what the old link pointed to
shell-command-replaced = Installed the 'pitwall' command at { $target }.

    It replaced a link to { $previous }.
# $error: why it failed
shell-command-failed = Could not install the 'pitwall' command.

    { $error }

## Update dialogs (apps/desktop/src-tauri/src/update.rs). $app: the app name, $current: the running version, $version: the new version.

update-title = Software Update
update-available = { $app } { $version } is available. You have { $current }.

    Install it and restart { $app } now?
update-install = Install and Restart
update-later = Later
update-none = { $app } { $current } is the latest version.
# $reason: one of the update-reason-* sentences
update-check-failed = Could not check for updates.

    { $reason }
# $reason: one of the update-reason-* sentences
update-install-failed = { $app } { $version } was not installed. You can keep using this version.

    { $reason }
update-reason-no-manifest = There is no update information for this version. Download the app from the release page.
update-reason-signature = The signature of the downloaded file does not match, so it was not installed.
update-reason-no-package = The new version has no file for this computer.
update-reason-read-only = { $app } is running from a place that cannot be changed. Move it to the Applications folder, open it from there, and try again.
update-reason-permission = { $app } did not get permission to replace the app. Try again with an administrator account.
update-reason-app-moved = The app could not be put back in its place and was left under another name. Download { $app } again from the release page.
update-reason-network = The server did not answer. Check the network connection and try again.
update-reason-other = The log has the details. You can also download the app from the release page.
# The deb/rpm install found a newer release but cannot update itself.
update-package-manager = { $app } { $current } was installed with a system package (deb or rpm), so it does not update itself.

    Update it with your package manager, or download a new package from the release page.
# After downloading an update, a window chose Cancel in its unsaved-edits prompt while every window was closing.
update-restart-cancelled = { $app } did not restart because a window kept its unsaved edits.

    The update is installed when you quit { $app }.
update-already-running = An update check or download is already running. Try again in a moment.
update-dev-build = Development builds do not check for updates.

# A tab whose page hung while it was being closed. $name: project name
tab-hung-title = The tab is not responding
tab-hung = “{ $name }” is not responding, so it cannot be asked about unsaved edits.

    If you close it, its unsaved edits are lost. If you wait, nothing is closed.
tab-hung-close = Close and Lose Edits
tab-hung-wait = Wait

# Runs that end when a tab whose page crashed or hung is closed; it cannot ask by itself. $name: project name, $count: number of runs, $runs: run names
tab-runs-title =
    { $count ->
        [one] 1 run is still running
       *[other] { $count } runs are still running
    }
tab-runs = Closing “{ $name }” ends these runs and their child processes: { $runs }

    If you cancel, nothing is closed.
tab-runs-close = End and Close
tab-runs-wait = Cancel
