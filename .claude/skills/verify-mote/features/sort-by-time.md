# Sort the file tree by time

The sort menu in the sidebar header sorts the file tree by file name, 修改时间 or 创建时间, each both ways, as Obsidian's file explorer does. Main reads both times from the file system. Nothing is written to the vault.

## Sub-features

- `sort-mtime` sorts files by 修改时间, new to old or old to new.
- `sort-ctime` sorts files by 创建时间, new to old or old to new.
- `sort-folders` keeps folders first, from A to Z, in every order.
- `sort-save` moves a note up under 修改时间（从新到旧） once mote saves it.

## How to get to it (user POV)

- Click the `更改排序方式` button in the sidebar header, then pick an order.
- When the sidebar is narrow, the orders are in the `更多` menu.

## Driving it with verify-mote

Preconditions:

- A vault with a top-level folder whose files differ in 修改时间 and 创建时间. In `~/life-os`, `Investing` has 5 files whose three orders all differ, and 2 folders.

Run the journey from the repo root:

```sh
.claude/skills/verify-mote/scripts/sort-by-time-journey.sh ~/life-os Investing
```

It does these steps:

- **Open.** Launches on a copy, opens it, and expands the folder.
- **Sort.** For each time order, clicks `更改排序方式`, then the order's `menuitemradio`, and saves a screenshot `sort-<order>.png`.
- **Check.** Reads the paths the window shows in the folder into `shown-<order>.json`. `tree-order.mjs` sorts the folder's entries by `lstat` of the copy and compares. `order-<order>.txt` holds both lists and the times, and ends in `match`.
- **No writes.** `vault-diff --expect-unchanged` prints `unchanged`.

`sort-save` is the Electron test `the file tree sorts by modified and created time, and a saved note moves up`. It sets the times with `fs.utimes`.

## Gotchas

- The copy is an APFS clone. Check its times, not the original's: `tree-order.mjs` reads the copy.
- On macOS, `fs.utimes` with a modified time before the birth time moves the birth time back to it. Set the birth time first, then move the modified time forward.
- Writing a temp file and renaming it over a note resets its 创建时间. mote writes in place, so a save keeps it.
