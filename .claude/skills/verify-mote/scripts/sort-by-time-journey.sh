#!/bin/bash
# Sorts the file tree by 修改时间 and by 创建时间 on a copy of a vault, and checks one folder's order
# in the window against lstat. Keeps screenshots, the orders and the vault diff as evidence.
#   .claude/skills/verify-mote/scripts/sort-by-time-journey.sh <vault> <folder>
# Run it from the root of the checkout to prove. <folder> is a top-level folder of the vault.
set -euo pipefail
vault="$1"
folder="$2"
V=.claude/skills/verify-mote/scripts/verify-mote.mjs
check=.claude/skills/verify-mote/scripts/tree-order.mjs
trap 'echo "failed at line $LINENO" >&2; node $V stop || true' ERR
step() { echo "== $*" >&2; }
step launch
evidence=$(node $V launch --vault "$vault" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).evidence))")
node $V doctor > /dev/null
copy=$(node $V paths | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).vault))")
step open
node $V dialog-answer --path '{vault}' > /dev/null
node $V click --role button --name 打开笔记库 > /dev/null
node $V wait --role treeitem --name "$folder" --exact --timeout 60000 > /dev/null
node $V click --role treeitem --name "$folder" --exact > /dev/null
prefix=$(node -e 'console.log(JSON.stringify(process.argv[1] + "/"))' "$folder")
shown="(() => JSON.stringify([...document.querySelectorAll('[role=treeitem][aria-level=\"2\"]')].map((row) => row.dataset.path).filter((path) => path.startsWith($prefix))))()"
for pair in mtime-desc:修改时间（从新到旧） ctime-asc:创建时间（从旧到新） ctime-desc:创建时间（从新到旧） mtime-asc:修改时间（从旧到新）; do
  order=${pair%%:*}
  label=${pair##*:}
  step "$label"
  node $V click --role button --name 更改排序方式 > /dev/null
  node $V click --role menuitemradio --name "$label" > /dev/null
  node $V wait --role menu --name 排序选项 --state hidden > /dev/null
  node $V screenshot --out "sort-$order" > /dev/null
  node $V eval --js "$shown" > "$evidence/shown-$order.json"
  node "$check" "$copy" "$folder" "$order" "$evidence/shown-$order.json" > "$evidence/order-$order.txt" ||
    { cat "$evidence/order-$order.txt" >&2; false; }
  tail -1 "$evidence/order-$order.txt" >&2
done
step vault-diff
node $V vault-diff --out after-sort --expect-unchanged > "$evidence/vault-diff.txt"
cat "$evidence/vault-diff.txt" >&2
node $V stop > /dev/null
echo "$evidence"
