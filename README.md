# Stash (prompt-stash)

A prompt stash for Hermes Desktop, modelled on T3 Code's `Cmd+S` / `Ctrl+S` stash.
Park a half-written prompt, ask something else, then bring the prompt back.

| Action | What happens |
|---|---|
| `Ctrl+S` (`Cmd+S` on macOS) with text in the message box | The prompt is stashed and the box is cleared. A toast offers **Undo**. |
| `Ctrl+S` on an empty box, one entry stashed | That entry comes straight back into the box. |
| `Ctrl+S` on an empty box, several entries | The stash picker opens. |
| Picker | `Up`/`Down` move, `Enter` restores, `Ctrl+Backspace` or `Delete` removes, `Esc` closes. Click a row to restore, the `x` to delete. |
| Bookmark badge beside the send button | Shows how many prompts are stashed. Click it to open the picker. |

Restoring takes the entry out of the stash: it is a queue, not a prompt library.
If the box already holds text, the restored prompt is added as a new paragraph.
The stash keeps the 20 newest entries; the toast says when the oldest one is dropped.

The shortcut is rebindable in **Settings > Keyboard Shortcuts > Stash**. Two
command-palette entries are also added: *Stash: stash prompt or restore* and
*Stash: open stashed prompts*.

## Screenshots

Taken in Hermes Desktop on Linux.

**Ctrl+S stashes the prompt.** The box clears, a toast offers Undo, and the badge counts stashed prompts.

![Prompt stashed, badge shows 2](docs/stashed.png)

**Ctrl+S on an empty box opens the picker.**

![Stash picker with two prompts](docs/picker.png)

**Enter restores the prompt** into the message box of the chat you are looking at.

![Restored prompt, badge shows 1](docs/restored.png)

## Install

```bash
hermes plugins install prompt-stash
```

Then turn it on in **Settings > Plugins** if it shows as off.

## Disclosure

- Desktop-only, SDK-only plugin. It reads and writes the message box through
  `host.composer.getDraft`, `setDraft`, `insertText` and `focus`.
- If a restored prompt cannot be shown in the message box, the entry is kept and
  its text is copied to the clipboard (`ctx.os.writeClipboard`) so it is not lost.
- Stashed prompt text is stored in this plugin's own storage (`ctx.storage`) on
  this machine. It never leaves the machine.
- No network calls, no shell commands, no gateway calls, no background polling,
  no telemetry, no credentials.
- Text only: attachments and images are not stashed.

Independent codebase. The interaction design follows T3 Code's prompt stash
(pingdotgg/t3code#4453); no code is copied from it or from any catalog plugin.

## Tests

```bash
npm install
npm test
```

Without `npm install`, point `JSDOM_FROM` at any folder whose `node_modules`
holds jsdom: `JSDOM_FROM=/path/to/folder npm test`.

The tests run the real `desktop/plugin.js` under Node with a stubbed SDK and a
jsdom document (simulated checks, not an in-app run).

## License

MIT
