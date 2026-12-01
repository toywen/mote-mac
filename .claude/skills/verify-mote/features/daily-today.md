# Open on today's daily note

A vault that keeps daily notes opens on today's note, in the pinned 今天 tab, with the cursor under the first heading. When today's note is not on disk yet, it is a pending note: it shows the last daily note's headings and nothing is written until you type. See 日记-1 to 日记-3 and 验收-5 in `docs/features.md`.

## Sub-features

- `daily-open` opens today's note when the vault is opened.
- `daily-pending` shows the last daily note's headings and writes nothing.
- `daily-create` creates the note and its folders on the first typed text.

## How to get to it (user POV)

- Open a vault with daily notes, or launch mote with one as the last vault.
- Click the 今天 tab, or choose 文件 › 今天的日记.

## Driving it with verify-mote

Preconditions: a copy of `~/life-os`, which has `.obsidian/daily-notes.json` with `Daily` and `YYYY/YYYY-MM/YYYY-MM-DD`.

- **Today exists.** `$V launch --vault ~/life-os`. Get the copy's path from the launch output, then `$V dialog-answer --path <vault>` and `$V click --role button --name 打开笔记库 --exact`. Wait with `--timeout 90000`; the vault is large. `$V eval` shows `data-note-path` is today's path, the only tab's label is `今天的日记 <date>`, the editor has focus, and the caret is at the end of the last line under the first heading. `$V vault-diff --expect-unchanged` prints `unchanged`.
- **Today is pending.** Copy `~/life-os` without `.git` to a temp dir, delete today's month folder there, and launch with `--vault` on that copy. After opening, the editor shows the headings of the last daily note, the header shows 写下第一个字后新建, the caret is on the empty line under the first heading, and `vault-diff --expect-unchanged` prints `unchanged`.
- **First text.** `$V ime --text zaoqi --commit 早起 --no-enter`. The note appears with the headings and 早起 under the first one. `vault-diff` lists only the month folder and the note as added.
- **Proof.** `$V screenshot`, then `$V stop`.

## Gotchas

- `dialog-answer` needs the real path; the `{vault}` placeholder only works in `launch`.
- The welcome view's open button is named 打开笔记库; its text says 打开已有文件夹.
- 2026-12-01 run: both cases passed on life-os copies (runs 20261201-051557-a3f7 and 20261201-052410-5b23).
