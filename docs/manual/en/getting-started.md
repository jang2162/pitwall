# Getting started

Open your first project in Pitwall and look around. This page is for people who have not used Pitwall before.

## Before you start

Install Pitwall as the [README](../../../README.md#installation) describes. You need macOS 14 or later.

## 1. Open a folder

1. Start Pitwall. The welcome window opens.
2. Select **Open Folder…** and choose a folder, or drop a folder on the window.
3. Check the detected languages and tools, then select **Create**.

The project window opens with the file tree on the left and the **Structure** tool window below it.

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

The edges of the window hold the tool windows, such as **Git**, **Database**, **Run** and **Terminal**. The left and right edges each show up to two tool windows, one above the other. The bottom tool window spans the full width of the window. To move a tool window, drag its button on a side bar to another group.

## 4. Install the `pitwall` command

Select **Install Shell Command** in the **Pitwall** menu. It creates `/usr/local/bin/pitwall`. Then you can open a folder or a file from a terminal:

```bash
pitwall .
pitwall src/main.rs:42
```

The second command opens the file at line 42.

## Next

- [Connect an agent](how-to/connect-an-agent.md)
- [Work on a remote machine](how-to/work-on-a-remote-machine.md)
- [Configuration](configuration.md)
