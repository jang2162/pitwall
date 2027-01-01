# Getting started

Open your first project in Pitwall and look around. This page is for people who have not used Pitwall before.

## Before you start

Install Pitwall as the [README](../../../README.md#installation) describes. You need macOS 14 or later.

## 1. Open a folder

1. Start Pitwall. A window opens with a new tab.
2. Select **Open Folder…** and choose a folder, or drop a folder on the window.
3. Check the name and where the settings are saved, then select **Create**.

The new tab becomes the project, with the file tree on the left.

**Save settings** decides where the project settings go:

- **In .pitwall/ (committed)** keeps them in the project folder, so your team can share them.
- **Personal only** keeps them outside the project folder.

## 2. Decide whether you trust the project

A project's runtime settings, such as `mise.toml`, can run scripts on your computer. Pitwall asks whether you trust the project before it uses them.

Choose **Trust** for your own code. Choose **Don't Trust** to look around first. You can change this in the status bar.

## 3. Look around

| To do this | Press (macOS) |
| --- | --- |
| Search everything | `Shift` twice |
| Find an action by name | `⌘⇧A` |
| Go to a file | `⌘⇧O` |
| Find text in all files | `⌘⇧F` |
| Switch projects | `⌘⇧P` |
| Go to the next or previous project tab. With one tab, go to the next or previous window | `` ⌘` `` or `` ⌘⇧` `` |

**Search Everywhere** finds files, symbols, run configurations, flows, saved queries, tables, settings, actions, projects and branches in one place. Choose a line and press `Enter` to open it. A run configuration runs at once instead. Before a command runs for the first time, Pitwall shows it and asks.

The buttons on the edges of the window open and close the tool windows, such as **Commit**, **Database**, **Run** and **Terminal**. The left and right edges each show up to two tool windows, one above the other. The bottom tool window spans the full width of the window. To move a tool window, drag its button on a side bar to another group.

In **Terminal** and **Run**, hold `⌘` and click a web address or the path of a file in the project to open it. Web addresses open in your browser. Files open in the editor. Point at a link to see what it opens. Right-click it to copy the address or the path.

You can also keep a file in its own window, for example on a second screen:

| To do this | Do this |
| --- | --- |
| Move a file to a new window | Drag its tab out of the window, or right-click the tab and select **Move to New Window** |
| Add another file to that window | Drag its tab onto the window |
| Move the file back | Close the window, or right-click the tab and select **Move to Project Window** |

The bar at the bottom shows the branch, the cursor position, and the language of the file in that window. The window belongs to its project tab. It closes with the project tab, and it does not open again the next time you start Pitwall. The files are then in the project window.

## 4. Open more projects

Each project opens in its own tab at the top of the window. A project has one tab. If you open it again, Pitwall shows that tab.

| To do this | Do this |
| --- | --- |
| Open another project | Press `⌘⇧T` or select **+**, then choose a project |
| Change the order of tabs | Drag a tab |
| Close the project tab | Press `⌘⇧W` |
| Work with two windows | Select **New Window** in the **File** menu |
| Move a tab to a new window | Drag the tab out of the tab row, or right-click it and select **Move Tab to New Window** |
| Move a tab to another window | Drag the tab onto the tab row of that window (macOS), or right-click it and select **Move Tab to Window** |

`⌘W` closes the file tab that you are in. If no file is open, it closes the project tab.

To cancel a drag, press `Esc`. If the window has only one tab, dragging the tab out moves the window.

A tab keeps its unsaved edits and terminals when you move it. The **Window** menu has the same commands for the current tab.

Pitwall opens the same windows and tabs the next time you start it.

> [!NOTE]
> A project tab from the last time loads when you first select it. Until then, answer requests for that project in the [overview](how-to/connect-an-agent.md#answer-requests-from-other-projects).

## 5. Install the `pitwall` command

Select **Install Shell Command** in the **Pitwall** menu. It creates `/usr/local/bin/pitwall`. Then you can open a folder or a file from a terminal:

```bash
pitwall .
pitwall src/main.rs:42
```

The second command opens the file at line 42. If the project already has a tab, the file opens there.

## Next

- [Connect an agent](how-to/connect-an-agent.md)
- [Edit in several places at once](how-to/edit-in-several-places.md)
- [Work on a remote machine](how-to/work-on-a-remote-machine.md)
- [Run queries and commands as a flow](how-to/run-a-flow.md)
- [Configuration](configuration.md)
