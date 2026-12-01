# A large vault

In a vault of 10,000 notes, the file tree shows at once, backlinks and search answer, and a rename that updates links never freezes the window. Rules: [ADR 0033](../../../../docs/adr/0033-background-index.md). Targets: `docs/features.md`, 性能目标.

## Sub-features

- `large-open` shows the file tree before every note has been read.
- `large-backlinks` shows the backlink count of a note that 100 notes link to.
- `large-search` finds a word that is in every note.
- `large-rename` counts the links into a note and into a folder of 625 notes, then renames each and updates the links. The main process keeps answering the window all along.

## How to get to it (user POV)

- Open the vault, open `00_Inbox/Hub-Note`, search with `Cmd+Shift+F`.
- Rename `Hub-Note`, then the folder `Daily`, from the file tree's context menu, and click `更新链接`.

## Driving it with verify-mote

Preconditions:

- A generated vault with the prompt for link updates on:
  ```sh
  node tools/gen-vault.mjs /tmp/mote-vault-10k 10000
  cp -R /tmp/mote-vault-10k /tmp/mote-vault-10k-ask
  printf '{"alwaysUpdateLinks": false}' > /tmp/mote-vault-10k-ask/.obsidian/app.json
  ```
- No other mote run is live on this machine. Timings need the CPU to themselves.

Steps:

- **Journey.** Run `.claude/skills/verify-mote/scripts/large-vault-journey.sh /tmp/mote-vault-10k-ask` from the root of the checkout. It installs `large-vault-probe.js` in the window, then opens the vault, opens `Hub-Note`, searches `原子观点`, and renames `Hub-Note` and `Daily` with link updates. It prints the run's evidence dir.
- **Read.** The backlink count reads `100`. Search reads `10000 篇笔记，39766 处`. The dialogs read `检测到 100 处链接引用此笔记` and `检测到 923 处链接引用此文件夹`.
- **Timings.** Run `node .claude/skills/verify-mote/scripts/large-vault-summary.mjs <evidence>`. The probe times each step inside the page, from the user's event to the state on screen. A heartbeat asks the main process for the app version every 20 ms. `longest main-process stall` is the longest wait for its answer.
- **Against an old build.** Make a worktree of the old commit, link `node_modules` into it, and copy this checkout's `verify-mote.mjs` and `large-vault-*` scripts in. Run the journey from its root, then pass both evidence dirs to the summary. It prints both columns, the ratio, and whether both runs left the vault in the same bytes.
- **Disk.** `vault-diff.txt` lists `Daily/` and `Hub-Note.md` as removed, their new paths as added, and the 100 notes that linked to `Hub-Note` as changed. Nothing else changes.

## Gotchas

- The generated vault has `alwaysUpdateLinks: true`, which renames without asking. Then no dialog appears and the journey waits for it until it times out.
- Switching the sidebar to search and back folds `00_Inbox`. The journey opens it again.
- The search timing includes the panel's 150 ms debounce.
