# 修过的 bug

每个修过的 bug 都有一条性质测试。`node tools/prove-bugs.mjs` 证明这条测试真能抓住它：

1. 在今天的代码上跑这条测试，每次都通过。
2. 打上变异补丁，让 bug 重新出现。
3. 再跑这条测试，每次都失败，而且失败的是标题带编号的那条。
4. 撤掉补丁。按 Ctrl-C 也会撤掉。

fast-check 每次运行换一个种子，所以跑 N 次就是 N 次独立的搜索。结果分三种：VERIFIED（修复后 N/N 通过，放回 bug 后 N/N 失败）、WEAK（只抓到一部分）、NOT VERIFIED。

```sh
npm test                                   # 包含 prove-bugs --coverage，检查每个 fix 都登记了
npm run test:bugs                          # 全部，每个 3 次
node tools/prove-bugs.mjs 7c3fa90 --runs 5 # 一个，5 次
node tools/prove-bugs.mjs --coverage       # 只查每个 fix 提交都登记了
```

## 文件

| 文件           | 内容                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `bugs.json`    | `bugs`：每个 bug 的编号、跑测试的工具、测试文件、用户看到了什么。`excluded`：没有性质测试的 fix 提交和原因 |
| `<编号>.patch` | 变异补丁                                                                                                   |
| `proof.md`     | 最近一次 `prove-bugs` 的输出                                                                               |

编号是修复提交的短哈希。一个提交修了几个 bug 时，编号写成 `<哈希>-<短名>`，例如 `753ba14-headers`。

## 把一个 bug 变成性质测试

1. 读修复提交：`git show <哈希>`，连同提交说明。用一句话写出性质：用户能观察到的、对所有输入都成立的规律。
2. 在 `bugs.json` 登记的测试文件里写测试。标题以编号开头：`it('7c3fa90: ...')`。
   - 用 fast-check：`fc.assert(fc.property(...))`，真实窗口里用 `fc.asyncProperty`。
   - 经公开接口驱动代码。期望值从需求推出来，不从被测代码算出来。
   - 生成器要覆盖触发 bug 的那类输入，但不要把反例写死。好的生成器让 bug 在默认的 100 次里稳定出现。
   - 编辑器的测试在 happy-dom 里建真实的 `EditorView`：文件第一行写 `// @vitest-environment happy-dom`，`view.focus()` 之后等约 20 ms，CodeMirror 才把焦点交给实时预览。
   - 时间：新写的一条 Vitest 性质不超过 2 秒，一条真实窗口性质不超过 30 秒。已有的穷举检查（`workspace.check`）本身要几十秒，只给它的场景加编号时不受这条限制。
3. 写变异补丁。能直接反做就反做：`git show <哈希> -- <文件> | git apply -R`。不能时手工移植，尽量逐字保留修复前的那几行。只放回构成 bug 的行。然后 `git diff > tests/bugs/<编号>.patch`，再 `git checkout <文件>`。
4. `node tools/prove-bugs.mjs <编号> --runs 5`，必须 VERIFIED。WEAK 就改生成器，让它更容易碰到触发条件。
5. 测试和补丁放在同一个提交里。

## 性质在今天的代码上就失败

先确认是真 bug，不是生成器或期望值错了：在真实窗口或 happy-dom 里看用户实际看到什么。是真 bug 就修根因，测试和修复放在一个提交里。然后在下一个提交里用这个修复提交的哈希登记它，写变异补丁，跑 `prove-bugs`。

## 新修一个 bug

同一个 PR 里：修复提交带上性质测试，下一个提交登记编号和变异补丁。`--coverage` 会列出没登记的 fix 提交。
