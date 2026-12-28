# mote 架构

本文写 mote 现在的结构和不能破坏的规则。术语见 [CONTEXT.md](CONTEXT.md)。为什么这样选，见 [docs/adr](docs/adr/)。功能和进度见 [docs/features.md](docs/features.md)。

本文只写不常变的东西。类型和接口以代码为准，这里只写它们在哪个文件。

## 总体结构

```
┌──────────────── mote（Electron）────────────────┐
│ 渲染进程：React 界面 + CodeMirror 6 编辑器        │
│   持有：打开的笔记的编辑状态、笔记路径列表的副本     │
│        │ IPC，接口定义在 src/core/ipc.ts          │
│        ▼                                         │
│ 主进程：Node                                      │
│   持有：磁盘读写、文件监听、笔记库索引               │
└────────┬─────────────────────────────────────────┘
         ▼
   笔记库文件夹  ◀── Obsidian、git、Claude 也会读写
         │
   mote 同步模块：src/main/sync.ts，由 syncController 按设置启停，见同步-1、step-10.md
         ▼
   mote 同步服务（独立仓库 mote-sync）  ◀── 以后的 iOS 版也连这里
```

## 模块地图

| 目录或文件                                                                                         | 负责什么                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`                                                                                        | 纯 TypeScript，主进程和渲染进程共用。不能引用 Electron                                                                                                                                                                                 |
| `src/core/ipc.ts`                                                                                  | 库内路径、笔记库配置、`MoteApi` 接口和 IPC 通道名。IPC 的唯一定义                                                                                                                                                                      |
| `src/core/text.ts`                                                                                 | 规范化文本：去掉 BOM，换行统一成 `\n`。链接位置都指向规范化文本                                                                                                                                                                        |
| `src/core/markdown.ts`                                                                             | 唯一的解析器配置（`@lezer/markdown` 加双链、嵌入、属性块），从笔记里提取链接和标签。`calloutHeader` 判断一个引用是不是 callout，读出类型和标题                                                                                         |
| `src/core/resolve.ts`                                                                              | 链接解析，照搬 Obsidian 的 `getLinkpathDest`                                                                                                                                                                                           |
| `src/core/linkText.ts`                                                                             | 新链接的文字，照搬 Obsidian 的 `fileToLinktext` 和它 `[[` 列表插入的文字。按笔记库配置选双链或 Markdown 链接，以及最短、相对、绝对路径                                                                                                 |
| `src/core/linkDest.ts`                                                                             | 链接去向：一个链接点击后去哪里。上色和点击都读它。不存在的笔记的新建路径照搬 Obsidian 的 `openLinkText`。外部网址的白名单也在这里                                                                                                      |
| `src/core/subpath.ts`                                                                              | `#标题`、`#上级#下级` 和 `#^块` 落在目标笔记的哪一处，照搬 Obsidian 的 `resolveSubpath`                                                                                                                                                |
| `src/core/model.ts`                                                                                | 链接和解析结果的类型                                                                                                                                                                                                                   |
| `src/core/fileUrl.ts`                                                                              | `mote-file://` 地址的唯一定义：库内路径和地址互转，哪些扩展名是图片、视频、HTML 或 PDF，以及各自的 MIME 类型                                                                                                                           |
| `src/core/search.ts`                                                                               | 全文搜索：分词、引号短语、不分大小写的子串匹配、按文件名排序                                                                                                                                                                           |
| `src/core/updaterTypes.ts`                                                                         | 语义化版本解析、对比与更新状态机类型                                                                                                                                                                                                   |
| `src/core/hits.ts`                                                                                 | 命中位置的预览行和按笔记分组                                                                                                                                                                                                           |
| `src/core/noteIndex.ts`                                                                            | 笔记索引：每篇笔记的规范化文本、链接和标签，反向链接和按标签查询。链接表只记解析过的笔记，没解析的笔记查反向链接时扫文本。`parseSome` 供后台解析调用。笔记按搜索结果的顺序排好                                                         |
| `src/core/weread.ts` | 微信读书网关响应的分类和各接口的解析。纯函数，不引用 Electron；主进程拿到密钥后查数据，解析错了就报接口变化 |
| `src/core/capture.ts`                                                                              | 随手记写到哪里：今天的日记有哪些标题，面板上日期和标题怎么写                                                                                                                                                                           |
| `src/core/autosave.ts`                                                                             | 自动保存的两个时间常量。渲染进程和 verify-mote 的脚本都从这里读                                                                                                                                                                        |
| `src/main/index.ts`                                                                                | 窗口、IPC 处理 |
| `src/main/weread.ts` | 微信读书只读客户端和服务：主进程持有密钥、拉个人阅读数据、维护阅读缓存、失败时保住上次数据。见 ADR 0043 |
| `src/main/capture.ts`                                                                              | 随手记的面板窗口、菜单栏的「墨」和全局快捷键 `⌃⌥N`。它选笔记库和日期，经 `Vault.addToDaily` 写今天的日记                                                                                                                               |
| `src/main/moteWindow.ts`                                                                           | 创建 `BrowserWindow` 的唯一位置。统一设置 preload、sandbox、contextIsolation、nodeIntegration 和导航守卫。lint 禁止别处 `new BrowserWindow` 或写 `webPreferences`                                                                      |
| `src/main/navigation.ts`                                                                           | 每个窗口的导航守卫：拦住离开 mote 的导航，`window.open` 只把 http、https、mailto 交给系统                                                                                                                                              |
| `src/main/fileResponse.ts`                                                                         | `mote-file` 响应的构造。每个响应带 nosniff，成功响应必须带 CSP。lint 禁止 `fileProtocol.ts` 直接 `new Response`                                                                                                                        |
| `src/main/shellPaths.ts`                                                                           | 用系统打开、定位、移入废纸篓笔记库路径的唯一入口，只收 `InVault`。lint 禁止别处直接调用 `shell` 的这三个路径函数                                                                                                                       |
| `src/main/updater.ts`                                                                              | GitHub Releases 检查、流式下载、平滑更新替换脚本生成与 IPC 处理                                                                                                                                                                        |
| `src/main/vault.ts`                                                                                | 打开笔记库、读取笔记库配置、监听外部修改、按哈希读写笔记。打开时扫完目录就返回，笔记文本在队列里接着读。安排后台解析。给同步模块列出文件、按字节和时间读写、转发文件监听                                                               |
| `src/main/vaultFs.ts`                                                                              | 改动笔记库文件的唯一模块。`locate` 和 `ensureFolder` 给出 `InVault` 路径，路上的文件夹是符号链接就拒绝。新建、覆盖、移动都只收 `InVault`。lint 禁止别的文件引入会写盘的 `fs` 函数                                                      |
| `src/main/appData.ts`                                                                              | mote 自己的文件：机器级设置和改名 journal，都在 `~/Library/Application Support/mote`                                                                                                                                                   |
| `src/main/fileProtocol.ts`                                                                         | `mote-file://` 的处理函数。只返回当前笔记库里的图片、视频、HTML 和 PDF 文件                                                                                                                                                            |
| `src/main/notes.ts`                                                                                | 扫描文件和读取笔记。扫描时 lstat 每个文件和文件夹，读出创建时间和修改时间。不引用 Electron，`tools/` 里的脚本也直接用它                                                                                                                |
| `src/main/sync.ts`                                                                                 | 同步模块：上传、下载、合并、冲突文件、删除保护、断线重连、补交。上传和下载都带文件、文件夹的创建时间和修改时间。首次连接时给服务端默认名 `vault` 的笔记库命名。只经 `Vault` 读写笔记库。不引用 Electron，`tools/sync-sim.mjs` 直接跑它 |
| `src/main/syncRemote.ts`                                                                           | 同步服务的客户端：HTTP 或 HTTPS 请求和 WebSocket。给了证书时两处都做证书固定，现阶段应用不给（ADR 0030）。`Remote` 接口让测试换成假的同步服务                                                                                          |
| `src/main/syncState.ts`                                                                            | 同步状态表的读写。先写临时文件再改名，读不出或属于别的服务器时当作空表，没有时间或文件夹的旧表从头再拉一次                                                                                                                             |
| `src/main/syncController.ts`                                                                       | 管一个笔记库的 `Sync`：读设置启动、设置变了先停再起、把状态推给显示这个笔记库的窗口。写不进去时把问题写进状态行                                                                                                                        |
| `src/main/syncServer.ts`                                                                           | 同步服务的地址：内置的默认地址，`settings.json` 里 `syncServerUrl` 的读取和校验                                                                                                                                                        |
| `src/main/ai.ts`                                                                                   | 助手的 DeepSeek 客户端：拼提示词、发请求、读流式回答。`settings.json` 里的 `aiBaseUrl` 换掉地址，测试用它接假服务                                                                                                                      |
| `src/core/daily.ts`                                                                                | 今天的日记：按 `daily-notes.json` 的格式算出路径，新日记沿用上一篇的标题，光标该放在哪，把一段文字加到某个标题下。主进程和窗口都用它                                                                                                   |
| `src/core/ai.ts`                                                                                   | 助手范围解析和日期工具：哪些笔记是日记、本周从哪天起，以及把 `@` 混选范围解析成去重的笔记路径列表。主进程和窗口都用它                                                                                                                  |
| `src/main/syncAuth.ts`                                                                             | 注册、登录、用找回码改密码。拿到的设备令牌交给主进程保存，不进窗口                                                                                                                                                                     |
| `src/preload/`                                                                                     | 用 `contextBridge` 暴露 `window.mote`。拦下去 `about:` 地址的跳转                                                                                                                                                                      |
| `src/renderer/src/workspace.ts`                                                                    | 渲染进程的状态：当前笔记库、多标签页列表、打开的笔记和它的状态机                                                                                                                                                                       |
| `src/renderer/src/NoteEditor.tsx`                                                                  | CodeMirror 编辑器，把规范化文本还原成原始字节                                                                                                                                                                                          |
| `src/renderer/src/editor/markdown.ts`                                                              | 编辑器用的语言。用共享的解析器，只加两个编辑器才读的节点属性。回车接着写列表和引用                                                                                                                                                     |
| `src/renderer/src/editor/livePreview.ts`                                                           | 实时预览的唯一字段：每次改动遍历一次语法树，再按显示源码的规则画装饰。编辑器模式和链接解析的输入也在这里                                                                                                                               |
| `src/renderer/src/editor/preview.ts`                                                               | 实时预览的数据结构：一个元素的显示源码范围、一直生效的装饰、隐藏源码时才生效的装饰                                                                                                                                                     |
| `src/renderer/src/editor/renderers.ts`                                                             | 语法节点名到渲染函数的注册表。加一种元素，就加一个文件，在这里注册一行                                                                                                                                                                 |
| `src/renderer/src/editor/inline.ts`、`headings.ts`、`links.ts`、`lists.ts`、`quotes.ts`、`code.ts` | 各种元素的渲染函数。`inline.ts` 的 `inlineStyles` 是行内样式表，表格单元格也读它                                                                                                                                                       |
| `src/renderer/src/editor/images.ts`                                                                | 图片和嵌入的渲染函数。图片放在源码下面，既不是图片也不是笔记的嵌入显示为链接。样式在旁边的 `images.css`                                                                                                                                |
| `src/renderer/src/editor/preview.css`                                                              | 实时预览的样式。颜色只用 `main.css` 里的变量                                                                                                                                                                                           |
| `src/renderer/src/editor/complete.ts`、`complete.css`                                              | 双链补全：输入 `[[` 后列出笔记，候选用快速打开的 `quickOpenMatch.ts` 排序，插入 `linkText.ts` 生成的链接。笔记列表、最近打开和笔记库配置从 `completeContext` 读                                                                        |
| `src/renderer/src/editor/follow.ts`、`follow.css`                                                  | 点击链接：在编辑器的元素上先于 CodeMirror 接住鼠标，按链接去向交给 `workspace.follow`。部件里画的链接也接得到                                                                                                                          |
| `src/renderer/src/editor/callouts.ts`、`callouts.css`                                              | callout 的渲染函数。占 `Blockquote` 的位置，不是 callout 的引用交给 `quotes.ts`。callout 的种类、别名和图标是一张表，照搬 Obsidian 1.15.1 的 `app.css`。所有种类都用强调色，样式在 `callouts.css`                                      |
| `src/renderer/src/editor/tables.ts`、`tables.css`                                                  | 表格画成一个块级组件。单元格按语法节点画，行内样式读 `inlineStyles`，链接读 `linkTarget`                                                                                                                                               |
| `src/renderer/src/editor/tasks.ts`、`tasks.css`                                                    | 任务的复选框。点击只改方括号里的 1 个字符。`editorLocked` 是 mote 忙时锁住编辑器的输入                                                                                                                                                 |
| `src/renderer/src/editor/noteView.ts`                                                              | `noteView()`：一篇笔记的每个视图都用的扩展，即语言、实时预览、点击链接和折行。主编辑器和嵌入都调用它。主编辑器再加编辑、保存和补全                                                                                                     |
| `src/renderer/src/editor/mermaid.ts`、`mermaid.css`                                                | Mermaid 图的渲染函数。占 `FencedCode` 的位置，不是 `mermaid` 的代码块交给 `code.ts`。Mermaid 库第一次画图时才加载。请求画图时读 `main.css` 的变量定颜色和字体，换配色或字体时重画。画好的图按代码和读到的值缓存                        |
| `src/renderer/src/editor/embeds.ts`、`embeds.css`                                                  | 笔记嵌入的渲染函数。占 `WikiEmbed` 的位置，图片、附件和找不到的目标交给 `images.ts`。被嵌入的笔记画在一个只读的嵌套视图里，最多套 3 层                                                                                                 |
| `src/renderer/src/FileTree.tsx`、`tree.ts`                                                         | 文件树。`tree.ts` 的比较表定 6 种排序，文件夹在前，按名字从 A 到 Z                                                                                                                                                                     |
| `src/renderer/src/QuickOpen.tsx`、`quickOpenMatch.ts`                                              | 快速打开窗口和照搬 Obsidian 的匹配打分                                                                                                                                                                                                 |
| `src/renderer/src/HitList.tsx`                                                                     | 按笔记分组列出命中位置，点一处打开笔记并选中。反向链接面板和搜索共用                                                                                                                                                                   |
| `src/renderer/src/SearchPanel.tsx`                                                                 | 左侧栏的搜索视图                                                                                                                                                                                                                       |
| `src/renderer/src/Preferences.tsx`、`preferences.css`                                              | 偏好设置的导航、外观、同步、助手和微信读书页。主进程保存主题和正文字体，并通知所有窗口                                                                                                                                                           |
| `src/renderer/src/SyncSettings.tsx`                                                                | 同步页。登录、注册、重置密码和退出登录。同步状态与侧栏共用                                                                                                                                                                             |
| `src/renderer/src/AssistantSettings.tsx`                                                           | 助手页。保存、更换或移除个人 API key，切换来源                                                                                                                                                                                         |
| `src/renderer/src/AssistantPane.tsx`、`assistant.css`                                              | 右侧助手栏：打开助手设置、选范围、提问、显示回答和来源、把回答插入笔记。回答用 `noteView()` 的只读视图画                                                                                                                               |
| `src/renderer/src/UpdateNotification.tsx`                                                          | 应用更新提示横幅与下载/重启更新交互组件                                                                                                                                                                                                |
| `src/renderer/capture.html`、`src/renderer/src/capture.tsx`、`CapturePanel.tsx`、`capture.css`     | 随手记面板的页面：输入框、标题按钮和按键。只经 `window.mote` 的随手记接口和主进程说话                                                                                                                                                  |
| `src/renderer/src/ReadingApp.tsx`、`reading.css` | 微信读书应用视图：笔记库窗口里选中应用栏的「读」后显示在右侧。概览（阅读时长、每日条形图、读得最多、偏好分类、最近想法）、书架、笔记和单书详情。只读；切到「读」时刷新一次，之后手动刷新，失败保留缓存并提示 |
| `src/renderer/src/WeReadSettings.tsx`、`weread-settings.css` | 偏好设置的微信读书页：填写、更换、移除密钥，已保存时显示「打开微信读书」按钮切到读视图。密钥只由主进程持有，窗口只见连接状态 |
| `src/renderer/src/WelcomeView.tsx`                                                                 | 无笔记库时的启动引导页：新建、打开、同步恢复与最近笔记库列表                                                                                                                                                                           |
| `src/renderer/src/CreateVaultModal.tsx`                                                            | 新建笔记库弹窗：名称、保存位置与引导笔记选项                                                                                                                                                                                           |
| `src/renderer/src/VaultSwitcherPopover.tsx`                                                        | 侧栏顶部笔记库下拉切换浮层，支持当前窗口切换、新窗口打开与移除记录                                                                                                                                                                     |
| `src/renderer/src/VaultSwitcherModal.tsx`                                                          | `Cmd+Shift+O` 快速切换笔记库弹窗，支持搜索过滤与键盘操作                                                                                                                                                                               |
| `tools/`                                                                                           | 审计笔记库、哈希对比、性能测量等命令行工具                                                                                                                                                                                             |
| `tests/e2e/`                                                                                       | Playwright 的 Electron 测试                                                                                                                                                                                                            |
| `tests/fixtures/vaults/`                                                                           | 测试笔记库                                                                                                                                                                                                                             |
| `tests/bugs/`                                                                                      | 每个修过的 bug 的登记和变异补丁。`tools/prove-bugs.mjs` 用它们证明每条性质测试抓得住它的 bug                                                                                                                                           |

以后会加的模块写在对应步骤的计划里，例如 [step-2.md](docs/plans/step-2.md)。

## 状态的持有者

每份状态只有一个持有者。不要加第二份两边都写的副本。

- 磁盘和索引归主进程。主进程先更新索引，再通知渲染进程，mote 自己保存的笔记也一样。
- 渲染进程里的反向链接列表是向主进程查询的结果，只读。切换笔记、收到笔记库变化、保存成功后重新查询。
- 渲染进程里的搜索结果也是查询结果，只读。查询词改变、收到笔记库变化、保存成功后重新查询。
- 嵌入里显示的笔记文字也是查询结果，只读。`workspace.noteText` 不打开笔记，经 `window.mote.readNote` 读磁盘。被嵌入的是正在编辑的笔记时，读编辑器里的文字。`workspace` 的 `revision` 变大时重新读。
- 正在编辑的文字归渲染进程。
- 打开的标签页列表（tabs）归渲染进程的 workspace。今天标签页（`today`）也归它：笔记库打开时算出，窗口回到前台时按日期更新。
- 渲染进程里的笔记路径列表是主进程推过来的副本，只读。
- 文件和文件夹的创建时间和修改时间归主进程。主进程从文件系统读，放在条目里推给窗口，从不写进笔记或属性。见 ADR 0036。
- 最近打开的笔记列表归渲染进程，按笔记库存在 `localStorage`。
- 编辑器模式归渲染进程的 `workspace`。整个窗口一个值，切换笔记时不变。编辑器只读它。
- 导航历史归渲染进程的 `workspace`。整个窗口一个列表和一个位置。用任何方式打开另一篇笔记都加一项。编辑器只报告光标，后退和前进时 `workspace` 把光标放回去。
- 渲染进程用笔记路径列表的副本建链接解析用的索引。它是算出来的结果，不是新的状态。
- 助手的对话归渲染进程的 `AssistantPane`，只在内存里，关窗口就没了。不写笔记库，也不写 mote 目录。
- 随手记写到哪个笔记库、哪一天，归主进程。面板每次显示时它重新选：最近用过的、有笔记库的窗口，没有时用上次打开的笔记库。
- 随手记面板里没存的文字归面板的渲染进程，只在内存里。隐藏面板不清空，存进日记后清空。
- 助手的 API key 归主进程：按用户选择使用环境变量或加密存在 `settings.json` 的个人 API key。没有选择时优先用环境变量。主进程只向窗口返回可用来源和当前来源。见 ADR 0041。

## 一篇打开的笔记的状态

渲染进程用一个状态机管理打开的笔记，不用多个布尔值。定义在 `src/renderer/src/workspace.ts`。`src/renderer/src/workspace.check.ts` 穷举事件顺序检查它，用法见 `.claude/skills/verify-open-note/SKILL.md`。

| 当前状态 | 事件                                     | 下一个状态                                        |
| -------- | ---------------------------------------- | ------------------------------------------------- |
| clean    | 你输入                                   | dirty                                             |
| clean    | 外部修改                                 | 重新读取，仍是 clean                              |
| dirty    | 停止输入，或切换笔记、退出、窗口失去焦点 | saving                                            |
| saving   | 写入成功                                 | clean，基准哈希换成新哈希。期间又输入了就是 dirty |
| saving   | 主进程报告磁盘哈希和基准哈希不同         | conflict                                          |
| saving   | 写盘出错                                 | dirty，显示错误和「重试保存」                     |
| dirty    | 外部修改                                 | conflict                                          |
| conflict | 你选了保留哪份                           | saving                                            |
| 任意     | 主进程改名或移动了这篇笔记（任何窗口）   | 状态、文字和打开会话不变，只换路径                |
| saving   | 写入在改名前发出，旧路径上找不到文件     | 按新路径重发，仍是 saving                         |
| 任意     | 磁盘上的文件被删除                       | missing                                           |
| 待建     | 打开今天的日记，磁盘上还没有             | clean，基准哈希为空，文字是上一篇日记的标题       |
| 待建     | 你输入，第一次保存                       | saving，新建文件。文件已经存在就是 conflict       |
| 待建     | 别的程序建出了这篇笔记                   | 重新读取，仍是 clean                              |

保存的回复只交给发起它的打开会话。改名经主进程的笔记库变化（`VaultChange.renamed`）通知每个窗口，不由文件树直接改路径。保存进行中又要保存时，排在它后面，不丢弃。

## 不变式

下面的规则任何改动都不能破坏。

**笔记库**

- 遵循 mote 独立笔记库规范，使用库内 `.mote/` 专属目录组织配置与资源。见 ADR 0017。
- 粘贴、拖拽或插入的新附件，集中保存到 `.mote/attachments/`，保证笔记库根目录与用户目录整洁。
- 库级配置保存在 `.mote/settings.json`，工作区状态保存在 `.mote/workspace.json`。从不写 `.obsidian`。
- mote 机器级全局设置和 journal 存在 `~/Library/Application Support/mote`。
- `npm run dev` 用 `~/Library/Application Support/mote-dev` 和假钥匙串。未签名的 dev Electron 不读正式版的钥匙串，所以不弹密码框。
- 只在这些情况下改动笔记库：保存你编辑过的笔记，改名或移动，新建笔记或文件夹，存入新附件，把文件移到废纸篓，同步模块写入或删除同步来的文件，随手记把一段话加到今天的日记。同步模块的写入用 `Vault.writeFile`，删除用 `Vault.trash`，两者都先比较基准哈希。`Vault.writeFile` 在同一个队列任务里写字节、设创建时间和修改时间；字节和磁盘上一样时只设时间。每一种都经过 `src/main/vaultFs.ts`，它不穿过符号链接。`src/main/vault.test.ts` 对 `Vault` 的每个公开方法检查这一条。
- 新建笔记只建空的 `.md` 文件，路径要通过 `parseVaultPath`。待建笔记例外：它第一次保存时用 `O_CREAT | O_EXCL` 建文件并写入你输入的文字，缺的文件夹照下面的规则新建，文件已经存在就进入冲突。只打开、不输入的待建笔记不写盘。缺的文件夹从笔记库根目录起逐级新建，已有的必须是真的文件夹，不穿过符号链接。文件用 `O_CREAT | O_EXCL` 新建，已经存在就直接打开，不覆盖。主进程先更新条目和索引，再通知渲染进程。
- 随手记只改今天的日记，用 `Vault.addToDaily`，在主进程的队列里写，不经过窗口的编辑器。它把一段话加到所选标题那一节的末尾，原有的字节、BOM 和换行都不变。日记不存在时，按上一篇日记的标题新建，缺的文件夹逐级新建，文件用 `O_CREAT | O_EXCL`。日记存在时，写之前再比一次磁盘哈希，和刚读到的不同就不写。不是 UTF-8 的日记不写，mote 不会按日记格式取名时也不写。写完先更新索引，再通知窗口。见 ADR 0035。
- 除 `.mote/attachments/` 外，忽略所有以 `.` 开头的文件和文件夹。`parseVaultPath` 拒绝其他以 `.` 开头的路径。文件树对用户自动隐藏 `.mote/`。

**字节不变**

- 只打开、不修改的笔记，文件字节不变。
- 只有状态是 dirty 时才写盘。
- 编辑器里是规范化文本。保存时还原原始 BOM 和各行的换行符，新增的换行沿用文件首个换行的格式。
- 保存直接覆盖原文件，不写临时文件再改名。改名会换掉文件的创建时间，Obsidian 按创建时间排序时会乱。

**冲突**

- 每次保存都比较磁盘哈希和基准哈希。不同时进入冲突，不覆盖。

**外部修改**

- 主进程用 `fs.watch` 递归监听整个笔记库，忽略以 `.` 开头的路径。
- mote 自己刚保存的文件，比较磁盘哈希后过滤重复通知。

**解析和渲染**

- 编辑器、索引和改名用同一份 `@lezer/markdown` 配置。见 ADR 0002。
- 阅读模式是关掉编辑的同一个 CodeMirror 视图，不是第二个渲染器。它不能输入，但能拿焦点，所以从搜索或反向链接跳过去时会显示选中的文字。
- 嵌入的笔记画在嵌套的 CodeMirror 视图里，扩展来自同一个 `noteView()`，编辑器模式固定为阅读模式。它不拿焦点，没有历史，不保存。
- 编辑器的语言用 `markdownParser.configure` 加节点属性，不加语法。所以编辑器和索引得到的语法树相同。
- 实时预览只有一个字段画装饰。显示源码的规则只写在 `livePreview.ts`：实时预览下、编辑器有焦点、选区碰到元素的范围。阅读模式下从不显示源码。
- 链接解析以 Obsidian 的 `app.metadataCache.resolvedLinks` 为准，不靠猜。见 ADR 0003。
- 全文搜索在内存里做子串匹配。见 ADR 0004。
- 查询结果不依赖后台解析的进度。没解析的笔记照旧扫文本，解析只让查询变快。后台解析每片不超过 4 毫秒，队列里有操作在跑时暂停。见 ADR 0033。
- 要读笔记文本的查询，先等打开时的读取做完。读取排在队列最前面，所以打开后马上保存的内容不会被读到的旧内容盖掉。

**安全**

- `contextIsolation: true`，`nodeIntegration: false`，`sandbox: true`。
- 渲染进程只能通过 `window.mote` 和 `mote-file://` 访问磁盘。`mote-file://` 只读笔记库里的图片、视频、HTML 和 PDF，笔记只走 `window.mote`。
- `mote-file://vault/<库内路径>` 只返回当前笔记库里的图片、视频、HTML 和 PDF 文件。它拒绝 `..` 和除 `.mote/attachments/` 外以 `.` 开头的部分、符号链接、Markdown 笔记、别的主机和非 GET 请求，拒绝时不返回任何字节。见 ADR 0007、0017、0018、0020。
- 页面内容安全策略放开图片、视频和 YouTube 嵌入：`img-src` 允许 `'self'`、`data:`、`mote-file:` 和 `https:`；`media-src` 允许 `'self'`、`mote-file:` 和 `https:`；`frame-src` 允许 `'self'`、`mote-file:` 和 YouTube。都不允许 `http:`。
- `mote-file://` 的每个响应都带 `X-Content-Type-Options: nosniff` 和 `Content-Security-Policy`。图片、视频和 PDF 用 `default-src 'none'; style-src 'unsafe-inline'; sandbox`；HTML 用一份允许自身、`mote-file:`、`data:`、`blob:`、`https:` 和行内样式的页面策略。SVG 和 PDF 是文档，这样它们即使被当成页面打开，里面的脚本也不运行。
- 窗口只显示 mote 自己的页面，因为跳到的页面会拿到 `window.mote`。主进程在 `will-navigate` 里拦下去别的地址的跳转。去 `about:` 地址不发请求，Electron 不为它发 `will-navigate`，所以 preload 在页面里拦下它。`window.open` 也只把白名单里的网址交给系统。
- 随手记面板和主窗口一样：`sandbox`、`contextIsolation`、同一个 preload、同样的跳转拦截。随手记的 IPC 只回应面板自己。
- 点击链接时，主进程只把 `http`、`https` 和 `mailto` 网址交给系统。主进程是边界，所以它自己再查一遍白名单。
- 助手只在主进程里联网。回答插入笔记时走编辑器，笔记变 dirty 后照常保存，不绕过基准哈希。
- 提问时只发助手范围里的笔记。超过 40 万字直接拒绝，不偷偷截断。
- Mermaid 的 `securityLevel` 是 `strict`，图里的文字过一遍 DOMPurify，点击回调不生效。Mermaid 不需要放宽内容安全策略。
