# 随手记

A small panel adds a paragraph under a heading of today's daily note, from any app. Feature 日记-4 in `docs/features.md`, ADR 0035.

## Sub-features

- `capture-open` shows the panel: `⌃⌥N`, the menu-bar item 墨, or 文件 › 随手记.
- `capture-headings` lists today's headings as chips, or the previous daily note's when today's is missing. The first is picked. Tab and Shift+Tab move.
- `capture-enter` adds the text under the picked heading, shows 已记到 …, and hides the panel. Every other byte of the note stays.
- `capture-esc` hides the panel and keeps the text.
- `capture-open-today` (`⌘↩`) also brings the vault's window forward and sends it `open-today`.
- `capture-hidden-app` re-hides mote after the panel when you had hidden it with `⌘H`.

## How to get to it (user POV)

- Press `⌃⌥N` in any app, or click 墨 in the menu bar.

## Driving it with verify-mote

Preconditions:

- A vault whose `.obsidian/daily-notes.json` names its daily notes in a format mote can name (numbers only, such as `YYYY/YYYY-MM/YYYY-MM-DD`). A copy of `~/life-os` works: `$V launch --vault ~/life-os`.
- The vault is open, per [open-vault](./open-vault.md).

Steps:

- **Open.** Native menus and the menu bar cannot be clicked over CDP. The menu item's own handler stands in for the click: `$V main-eval --js "electron.Menu.getApplicationMenu().getMenuItemById('quick-capture').click()"`. With an unlocked screen, `osascript -e 'tell application "System Events" to keystroke "n" using {control down, option down}'` presses the real shortcut; check `electron.globalShortcut.isRegistered('Control+Alt+N')` first, so the keys cannot reach another app.
- **Read.** `$V snapshot --page capture --out panel` lists the chips under `group "记到哪一节"` and the place, as in `→ 12月1日 · 生活`.
- **Capture.** `$V type --page capture --text <text>`, then `$V press --page capture --key Tab` to move to the next heading, then `$V press --page capture --key Enter`. `$V read --page capture --role status` prints 已记到 ….
- **Check the bytes.** `$V vault-diff --out after-capture` lists only today's note. Compare it with a copy taken before: the old bytes are a prefix and a suffix of the new ones, around the new paragraph.
- **Esc.** Type, then `$V press --page capture --key Escape`. `vault-diff` is unchanged, and the next open shows the same text.
- **Hidden mote.** Hide mote with `osascript -e 'tell application "System Events" to set visible of (first application process whose unix id is <pid>) to false'`, where `<pid>` comes from `$V main-eval --js process.pid`. Open the panel, press Escape, and `$V main-eval --js "electron.app.isHidden()"` prints `true` again. Unhide mote the same way before you click in the main window.
- **Proof.** `$V screenshot --page capture --out panel`, `$V theme --scheme dark` and another screenshot, then `$V stop`.

## Gotchas

- With the screen locked, macOS delivers no global shortcut and gives focus to no window. `isFocused()` is false everywhere, and the real `⌃⌥N` does nothing. Report those sub-features as not proven.
- Never send text with `osascript keystroke`. If the panel is not the key window, the keys go to the app in front.
- A script cannot bring another app forward on macOS 14 and later. Hiding mote is the way to leave another app in front.
