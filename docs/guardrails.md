# 防止旧 bug 回来的检查

每修一个 bug，都要有一条性质测试。`npm test` 跑 `node tools/prove-bugs.mjs --coverage`，检查每个 `fix` 提交都登记在 `tests/bugs/bugs.json`，测试文件和变异补丁都在，测试标题带着编号。

除了针对单个 bug 的性质测试，下面这些检查按类别拦住整类问题。优先用类型和 lint，类型和 lint 写不出来的才用性质测试或源码检查。

| 类别 | 过去的 bug | 检查 |
| --- | --- | --- |
| 编辑器预览的显示范围 | `188f1f4`、`38a6e0c`、`fcb60b9`、`4c439a5` | `PreviewItem` 用 `span` 表示元素范围，用 `reveal: Span \| null` 表示是否显示源码。不再用 `-1` 或 `0:0` 当“永不显示”。`preview.test.ts` 用随机笔记和选区检查列表、待办、表格始终画成部件 |
| 编辑器回车与补全 | `d00915b`、`f847b6d`、`8790135`、`e0fefbb`、`7ebe35b` | `preview.test.ts`、`complete.test.ts` 的性质测试。lint 禁止在 `markdown.ts` 外直接引入 `insertNewlineContinueMarkup`，必须走会先 `forceParsing` 的 `continueMarkdownNewline` |
| 打开的笔记保存状态机 | `6508f41`、`e29070e-saving`、`e29070e-dropped`、`e29070e-editor`、`50640a4` | `workspace.check.*.test.ts` 穷举事件顺序 |
| 笔记库路径与编码 | `175110f`、`d7405e3`、`5ab5f43`、`3485fc9` | lint 只允许 `vaultFs.ts` 写盘；`InVault` 路径只能由 `locate` 或 `ensureFolder` 给出；系统打开、定位、移入废纸篓只走 `shellPaths.ts`，只收 `InVault`。`vault.test.ts`、`fileTimesPrecision.test.ts` 用真实目录和任意字节检查 |
| 文件和文件夹时间 | `9b20b51`、`3485fc9` | `folderTimes.test.ts` 的性质测试：每一步新建、移动、删除或存附件后，所有条目的时间都和磁盘一致；`fileTimesPrecision.test.ts` 检查任意 APFS 时间 |
| 窗口导航与协议响应 | `753ba14-navigate`、`753ba14-open`、`753ba14-headers`、`bbc644b` | 只能通过 `createMoteWindow` 创建窗口，它固定 preload、sandbox、contextIsolation 和导航守卫；lint 禁止别处 `new BrowserWindow` 或写 `webPreferences`。`navigation.test.ts` 和 `src/preload/index.test.ts` 检查守卫逻辑。`mote-file` 响应只由 `fileResponse.ts` 构造，成功响应必须带 CSP，所有响应带 nosniff；lint 禁止 `fileProtocol.ts` 直接 `new Response` |
| 菜单关闭 | `95bfad9`、`63e5f8f` | 菜单都走 `MenuLayer`。lint 禁止别处写 `context-menu-backdrop`；`tools/check-guardrails.mjs` 检查渲染 `context-menu` 的组件都引入 `MenuLayer`；`tests/e2e/dismiss.spec.ts` 检查真实窗口 |
| 链接和块 id | `7c3fa90` | `npm test` 用 `tools/compare-links.mjs` 对照 Obsidian 导出的链接和子路径位置 |
| 界面布局和交互 | `03b19e5`、`d183786`、`b0544d3`、`35ab24e`、`2a18bc5`、`559fd5d`、`753ba14-focus`、`92029be-layout`、`614bafc`、`beb370a`、`71780ce`、`1e88121` | `tests/e2e/` 里的性质测试；`tools/check-guardrails.mjs` 检查侧栏 `.pane.sidebar` 总宽把应用栏宽度加在 `--sidebar-width` 外面，增删应用栏不会挤窄笔记侧栏 |
| 嵌入笔记焦点 | `ef4ac34`、`ef32746` | `embeds.test.ts` 的性质测试 |
| 自动保存、同步、更新器 | `6470412`、`0981906` | 各自的性质测试 |

新增检查时，先问能不能用类型表示。不能就用 lint 规则，再不能就用性质测试。新增一个 `fix` 提交时，在同一个 PR 里登记 `bugs.json` 和变异补丁。
