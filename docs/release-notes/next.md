# Pitwall (next version)

<!--
Draft of the notes for the version after 0.6.0. The release renames this file to `v<version>.md` and writes the number.
-->

**Shortcuts that open a tool window now also move the focus into it.** After `⌘1` you can use the arrow keys in the project tree
at once. `Esc` goes back to the editor. In **Terminal** and **Run**, `Esc` belongs to the program, so press the shortcut of the
window again. If the window is already open and the focus is in the editor, the first press moves the focus and the second one
closes the window.

## New

- **Search Everywhere finds more.** It also finds run configurations, flows, saved queries and settings. Flows and saved queries
  only open. A run configuration runs at once, and Pitwall still asks before a command runs for the first time. Files always come
  before runs. Nothing typed shows your recent files and recent runs.
- **Settings have a menu, and the search finds all of them.** Before, a search for "theme" or "sync" found nothing. **MCP** is now
  **Permissions and tools** and **Connection**. The names of the settings and your settings files are the same.
- **You can check for updates in the settings window**, under **Updates**.
- **Running and past runs are in one list** in the **Run** tool window. A run that failed shows its exit code in the list. The
  duration and the exit code of every run are above its log. You no longer have to close finished runs.
- **The ▶ of a line in the list of run configurations runs it.** Before, you chose a configuration first and then pressed Run.
- **You can press Run in the SQL console before you connect.** Pitwall connects and then runs what was in the console when you
  pressed it. Production connections still need **Connect** first.
- **A merge can be finished in the window with the list of conflicts.**
- **The history of requests says what each request was about**, such as the configuration or the connection.

## Changed

- **A new project opens with only the project tool window.** The editor shows more lines, and the Commit button is no longer cut off
  in a window of 1100×700. Projects that you opened before keep their layout. To get the new one, run the
  action **Layout: Default** (`⌘⇧A`).
- **The Search and Query results icons are gone.** They opened empty windows. To find text in files, press `⌘⇧F`. The results of a
  query are below the console.
- **Agent activity shows each call in two lines** instead of seven narrow columns.
- **Below 720 px, a flow shows its steps as a list.**

## Fixed

- **An error while drawing emptied the whole window.** Now only the part that failed says so, and you can try again.
- **Names were cut in narrow places**, such as production connections, the WHERE box of a table, and file names in the commit list.
- **A tool window that the debugger opens no longer closes** when it is already open, and it does not take the focus.
- **Some texts were in the wrong language**, such as the kinds of run configurations.

## Your data

- **Nothing is converted.** 0.6.0 can open your projects, layouts and settings again.
