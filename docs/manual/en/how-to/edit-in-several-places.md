# Edit in several places at once

Type, delete and paste at many carets in one file. This page is for people who edit code in Pitwall.

## Add carets

| To do this | macOS | Windows, Linux |
| --- | --- | --- |
| Add the next occurrence of the word or selection | `⌃G` | `Alt+J` |
| Skip the last occurrence and take the next one | `⌘G` | `F3` |
| Return to the occurrence you skipped | `⇧⌘G` | `Shift+F3` |
| Remove the last occurrence | `⌃⇧G` | `Alt+Shift+J` |
| Select every occurrence | `⌃⌘G` | `Ctrl+Alt+Shift+J` |
| Add a caret at the end of each selected line | `⌥⇧G` | `Alt+Shift+G` |
| Add a caret on the line above or below | Press `⌥` twice, hold it, then press `↑` or `↓` | Press `Ctrl` twice, hold it, then press `↑` or `↓` |
| Add or remove a caret with the mouse | `⌥⇧`+click | `Alt+Shift`+click |
| Select a rectangle | `⌥`+drag | `Alt`+drag |
| Return to one caret | `Esc` | `Esc` |

The same commands are in **Edit** > **Carets**. You can also press `⌘⇧A` and type `caret`.

The caret you added last is the main one. It stays when you press `Esc`.

A command adds up to 1,000 carets.

## Copy and paste at each caret

1. Select text at several carets and copy it. Each selection becomes one line on the clipboard.
2. Add the same number of carets where you want the text.
3. Paste. Each caret gets its own line.

If the numbers differ, every caret gets the whole text.

## See a caret that is off the screen

The status bar shows how many carets there are. Select **Edit** > **Carets** > **Go to Next Caret** to scroll to the next one. The carets do not move.

This command has no shortcut. To add one, bind `editor.nextCursor` in [keyboard shortcuts](../configuration.md#keyboard-shortcuts).

## Next

- [Getting started](../getting-started.md)
- [Configuration](../configuration.md)
