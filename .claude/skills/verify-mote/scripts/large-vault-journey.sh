#!/bin/bash
# Drives one build of mote through the large-vault journey and keeps the timings as evidence.
#   .claude/skills/verify-mote/scripts/large-vault-journey.sh <vault>
# Run it from the root of the checkout to prove. The vault needs 00_Inbox/Hub-Note.md with 100
# backlinks, a Daily folder, the word 原子观点, and alwaysUpdateLinks false, so renames ask first.
# Writes perf.json, vault-diff.txt and vault-after.txt to the run's evidence dir and prints its path.
set -euo pipefail
vault="$1"
V=.claude/skills/verify-mote/scripts/verify-mote.mjs
probe=.claude/skills/verify-mote/scripts/large-vault-probe.js
trap 'echo "failed at line $LINENO" >&2; node $V stop || true' ERR
step() { echo "== $*" >&2; }
step launch
evidence=$(node $V launch --vault "$vault" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).evidence))")
node $V doctor > /dev/null
node $V eval --js "$(cat $probe)"
step open
node $V dialog-answer --path '{vault}'
node $V click --role button --name 打开笔记库
node $V wait --role treeitem --name 00_Inbox --exact --timeout 60000
step backlinks
node $V click --role treeitem --name 00_Inbox --exact
node $V click --role treeitem --name Hub-Note --exact
node $V wait --role status --name 反向链接数 --timeout 60000
node $V read --role status --name 反向链接数
step search
node $V press --key Meta+Shift+F
node $V fill --role searchbox --name 搜索 --value 原子观点
node $V wait --selector '[data-query="原子观点"]' --timeout 60000
node $V read --role status --name 搜索结果数
node $V click --role button --name 文件 --exact
node $V wait --role treeitem --name Hub-Note --exact --timeout 3000 ||
  node $V click --role treeitem --name 00_Inbox --exact
for pair in Hub-Note:Hub-Note-Renamed Daily:Daily-renamed; do
  from=${pair%%:*}
  to=${pair##*:}
  step "rename $from"
  node $V click --role treeitem --name "$from" --exact --button right
  node $V click --role menuitem --name 重命名
  node $V fill --selector 'input.tree-input' --value "$to"
  node $V press --key Enter
  node $V wait --role dialog --name 更新内部链接 --timeout 180000
  node $V read --role dialog --name 更新内部链接
  node $V click --role button --name 更新链接
  node $V wait --role treeitem --name "$to" --exact --timeout 180000
done
sleep 2
node $V eval --js "(() => { window.__perf.stop = true; return JSON.stringify(window.__perf) })()" > "$evidence/perf.json"
node $V screenshot --out after-renames > /dev/null
node $V vault-diff --out after-renames > "$evidence/vault-diff.txt" || true
copy=$(node $V paths | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).vault))")
node tools/hash-vault.mjs "$copy" > "$evidence/vault-after.txt"
node $V stop > /dev/null
echo "$evidence"
