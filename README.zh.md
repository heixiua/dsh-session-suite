# dsh-session-suite（会话套件）

## 1.7.0：操作迁到用户消息、同会话原地回滚/编辑/删除

主操作行从助手消息迁到用户消息，使用 DSH 0.3.0-rc.4 官方
`@deepseek-ai/dsh-client-ui-chat` 声明的 `conversation.chat.user-actions` 列表插槽
（位于官方复制按钮之后，owner props 只有 `{ messageId }`）。没有替换
`conversation.chat.node` 的 `user` 气泡渲染器；0.2.x 宿主没有该插槽时，通过插槽能力探测回退到
`assistant-actions`。

| 操作 | 位置 | 行为 |
|---|---|---|
| **重新编辑这条提问**（铅笔） | 用户消息操作行 | 把该条提问回填到 composer，确认后在同一会话内截断旧提问及之后的内容，并发送修改后的版本；宿主无法回填时回退到最小编辑对话框 |
| **回滚对话**（↺） | 用户消息操作行 | **默认**：在当前会话内原地截断到该提问之前，并清理之后的会话记忆；不新建会话、不归档、工作区文件完全不动 |
| **回滚对话+文件**（↺ + 文档） | 用户消息操作行 | 明确的二级选项：先预览实际变化的文件，二次确认后原地截断并恢复文件；文件与记忆可在 10 分钟内撤销 |
| **删除这一轮**（🗑） | 助手消息操作行 | 在当前会话内移除这一轮提问、回答与过程记录，不动文件；助手消息下方不再有重复的编辑/回滚按钮 |

回滚、重新编辑与删除都通过同会话 `surfaceOp replace` 隐藏活跃 surface 尾部，不 fork、不创建新会话、不归档源会话；原始日志仍按只追加保留旧事件备查。`rollback` 的 `restoreFiles` 默认为 `false`，只回滚对话时不产生撤销包；显式回滚文件时保留 10 分钟撤销包。重新编辑发送成功后会清空 composer，避免残留文本被二次发送。会话运行中或流式输出时危险按钮禁用并给出提示，每个按钮都有 `title` 与 `aria-label`。自动快照在文件树未变化时跳过，不再随每轮对话重复堆积。

全量 70/70、暗色 4/4、中英文案齐全。

## 1.6.0：砍掉 skill 层 + 拟物化面板

### 砍掉 skill 层（用户决定 C）
独立审查 agent 裁决 FAIL：43 条 skill 从未进入任何一轮真实 AI 提示词（`buildSkillSection` 零调用；会话日志技能标记 0 次、记忆标记 365 次），eval 是自造题库。已移除 skill 代码、工具、API actions、面板分区与测试。**磁盘上的 43 条 skill 数据没删**（那是用户数据，插件不再读写）；git 历史是回滚点。

### 拟物化面板
参考 GitHub 真实设计（pudge-ui、astro-skeuomorphism-theme、input-knob、dsh-ui-liquid-glass），在现有 CSS 上做视觉隐喻，不改 JSX：
- 统计数字 → 机械计数器（等宽、内凹底座、刻字高光）
- 导航行 → 抽屉卡（物理底座 + 抽拉唇）
- 按钮 → 玻璃键（高光顶边、按压行程 1.5px）
- 选中 tab → 通电光环
- 颜色全部走已验证的 theme token，无硬编码

全量 66/66，dark-mode 4/4。


为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）提供会话检查点能力：把对话
**连同工作区文件和会话记忆一起**回滚到任意一条消息，永久删除会话，把会话导出成图片或单文件网页，
并且维护一套**跨会话、跨工作区的长期记忆**。

这是一个 DSH 插件包（Host + Web Client），对标 Trae 的会话操作体验，已在 desktop profile 上验证加载。

| 能力 | 位置 |
|---|---|
| 回滚对话到某条用户消息（对话 + 记忆，不动文件） | 每条用户消息的 ↺ 按钮，输入框上方的行内确认条 |
| 回滚对话+文件（明确二次确认） | 每条用户消息的 ↺+文档 按钮，先列出快照与路径 |
| 重新编辑用户消息（同会话原地替换） | 每条用户消息的铅笔按钮，回填 composer + 确认条 |
| 删除某一轮（只动对话与记忆） | 助手消息末尾的 🗑 按钮 |
| 删除选中的一段对话 | 会话 `…` 菜单 → **删除对话片段**（可选轮次） |
| 永久删除会话 | 会话 `…` 菜单 → **删除任务**（二次确认弹窗） |
| 分享选中的片段 | 会话 `…` 菜单 → **分享会话**：勾选轮次后生成图片 / 网页 / Markdown / JSON / 复制文本 |
| 快照管理 | 会话 `…` 菜单 → **会话快照**，以及 设置 → **会话快照** |
| 长期记忆（全局 + 工作区双库） | 设置 → **长期记忆**；`【记住：…】`；`memory` 工具 |
| 用 WorkBuddy / Trae 积分跑模型 | **不在本包内** —— 见 [用 WorkBuddy 和 Trae 的积分](docs/credits.zh.md) |

### 长期记忆

两个隔离的库（`global` 与按工作区划分的 `workspace`）、四因子重要性评分（频率 · 新近度 · 情感强度 · 独特性）、
动态衰减加冷归档、相似聚类并压缩成摘要、以及从重复标签里提炼规则型记忆。

最关键的一点：**隐式记忆不会偷偷入库**。每轮结束后由一次轻量模型调用提出候选，进入设置页的待确认队列，
只有你点「保留」才真正写入；而 `【记住：…】` / `【新增全局记忆：…】` 这类显式指令会跳过队列直接写入。

评分公式、阈值、生命周期、指令、存储结构都在 [docs/long-term-memory.md](docs/long-term-memory.md)。


### 各操作分别动到什么

| 操作 | 对话 | 会话记忆 | 工作区文件 |
|---|---|---|---|
| 回滚对话（↺） | 从该用户提问之前截断 | 裁剪到该处 | **完全不动** |
| 回滚对话+文件 | 从该用户提问之前截断 | 裁剪到该处 | **恢复到指定快照**（二次确认） |
| 重新编辑（铅笔） | 同会话内截断旧轮并发送新提问 | 裁剪到该处 | 不动 |
| 删除一轮（🗑） | 提问 + 回答 + 中间的步骤一起移除 | 裁剪到该处 | 不动 |
| 删除对话片段 | 从选中的第一轮（含它的提问）截断 | 裁剪到该处 | 不动 |
| 删除任务 | 从磁盘移除 | 移除 | 不动（文件夹保留） |

只有明确选择「回滚对话+文件」才会把文件写回去，其它操作都不碰工作区。会话日志是只追加的；「截断」通过同会话 `surfaceOp replace` 隐藏旧尾部，不删除原始日志，也不会新建会话或归档源会话。

### 分享

分享弹窗会列出每一轮对话（你的提问 + 回答预览），默认全选，取消勾选即可排除。然后选输出形式：

* **图片**：把选中轮次画成一张 PNG（用 canvas 直接画，不依赖任何第三方库）；
* **网页文件**：单文件 HTML，内联样式、跟随明暗主题、可直接打印成 PDF；
* **Markdown** / **JSON**：贴进 issue 或喂给别的工具；
* **复制文本**：纯文本进剪贴板。

两种富格式都会真正**渲染 Markdown**，而不是原样吐出：标题、粗体/斜体、行内代码、代码块、有序/无序列表、引用、管道表格、链接。Host 侧把日志解析成带内联样式的 block（`lib/markdown.js`），HTML 渲染器和 canvas 渲染器吃的是同一份结构，所以网页和图片不会出现两种排版。

截图会跟着一起导出：附件不在会话日志里，Host 通过 `attachments.imageHostPath` 取到原文件，按预算内联成 data URL，网页因此仍是单文件。图片里截图按整卡宽度绘制（限高、保持比例）；网页里每张截图是一个按钮，点开用内置查看器按原始分辨率看——页面只带一小段内联脚本，不发任何外部请求。

另外要说清楚：**位图（PNG/JPG）里的图片不可能点开**。需要「点开看原图」就分享网页文件，而不是导出的 PNG。

### 导出到底包含什么

会话日志里大部分不是对话：运行环境、技能目录、时间采样、子代理回执、工具调用，以及模型在工具之间写的过渡性说明。这些都不该进导出：

* 只有 `source.kind === "user"` 的消息才算「你说了什么」，user 角色下的其它事件全部丢弃；
* 默认勾选 **只导出最终回答**：每轮保留你的提问 + 最后那条答复；
* 取消勾选则导出每个助手片段，包括工具调用之间的过程说明；
* 富格式里永远不出现工具输出，Markdown / JSON 也走同一套取舍。

同一轮里的多个助手片段会合并成一张卡片，只有工具调用、没有正文的步骤直接丢弃，不会导出成一堆空标签。

真正的「在线链接」需要一台服务器托管内容；这个包用可离线打开的网页文件来替代，而不是生成一个只有本机能打开的链接。

## 安装

从 npm 安装：

```bash
dsh plugin --profile desktop install @heixui/dsh-session-suite
```

> 发布用的是带作用域的包名，因为不带作用域的 `dsh-session-suite` 在 npm 上属于另一个项目
> （`chc-1986/dsh-session-suite`），不是这个。作用域只是 npm 上的包身份——插件 id、存储目录、
> bundle 名仍然是 `dsh-session-suite`，所以旧版本留下的数据照样能找到。

从本仓库检出目录安装：

```bash
# 从本仓库检出目录安装
dsh plugin --profile desktop install .
```

或者让运行中的 Harness 安装（`plugin_manager` 就是这样做的）：

```js
plugin_manager({ action: 'install_bundle', target: 'D:/path/to/dsh-session-suite' })
```

安装后刷新页面即可。整个套件只有一个 Host 行（`session-suite`），配置写在 `cordis.patch.yml`；Client 部分由
`package.json` 的 `dsh.client` 字段自动发现。

## 回滚是怎么实现的

DSH 的会话日志是**只追加**的，而且是唯一事实来源，所以回滚不能删除事件。套件把它做成一次原子操作：

1. **保护**：先给记忆账本拍一个临时 *undo* 快照（10 分钟有效）；只有在明确选择恢复文件时，才额外拍一份工作区
   *pre-rollback* 文件快照。
2. **对话**：`sessionController.fork({ sessionId, atSeq })` 把事件前缀完整分叉成新会话（边界包含该消息、
   沿用同一个 `cwd` 与 agent preset）。目标是**用户消息**时，分叉点取该轮提问**之前**的一条消息，因此提问与产出
   都不会留下；若是第一轮，则创建一个空会话而不是传 `atSeq: 0`。
3. **文件（需明确选择）**：`rollback.preview` 先列出将要恢复的快照和路径，二次确认后才恢复——改过的文件写回、
   轮次里新建的文件删除、会话开始前就存在的文件不动。
4. **记忆**：裁掉晚于分叉边界的记忆条目，并把留下的条目带进新会话。
5. **退休**：把原会话归档（侧边栏隐藏，日志保留），整个过程不销毁任何数据。

「撤销回滚」会还原对话、记忆和被归档的会话；如果这次回滚恢复过文件，也会还原回滚前的文件快照。默认回滚不动文件，
所以它的撤销同样不会写文件。

## 快照在磁盘上

```
%DSH_HOME%/storages/dsh-session-suite/
  sessions/<sessionId>/index.json        # 检查点索引
  sessions/<sessionId>/manifests/*.json  # 路径 -> {hash, size, mtime}
  sessions/<sessionId>/blobs/<ab>/<hash> # gzip 压缩的文件内容，按内容寻址
  memory/<sessionId>.json                # 会话记忆账本
  memory/_global.json                    # 跨会话长期记忆
  undo/<id>.json                         # 回滚撤销包
```

* **增量**：manifest 只记录路径与哈希，相同内容只存一份；未变化的文件靠上一份 manifest 的
  `(size, mtime)` 指纹直接跳过，不再读取。
* **配额**：每个会话保留最近 10 个自动检查点；锁定的一律保留；临时撤销包不占配额，10 分钟后清理。
* **忽略清单**：`node_modules`、`.git`、缓存、构建产物、日志、锁文件、二进制文件都不记录；`config.ignore`
  可追加自定义规则。
* **上限**：单文件超过 2 MiB、单次超过 4000 个文件会跳过，避免拖慢对话。

## 配置

```yaml
- insert:
    - id: session-suite
      name: dsh-session-suite
      config:
        keep: 10               # 每个会话保留的自动检查点数量
        autoCheckpoint: true   # 每轮开始时自动拍快照
        maxFileBytes: 2097152
        maxFiles: 4000
        sweepIntervalMs: 300000
        ignore: []             # 追加的忽略规则
```

## 目录结构

```
index.js            Host 半部：注册路由、按轮拍快照、清理定时器
client.js           Client 半部：菜单行、消息操作、确认条、弹窗、设置页
lib/api.js          受保护的 Fetch 路由（POST api/session-suite）
lib/service.js      会话操作：rollback / undo / delete / share / deleteMessage
lib/checkpoints.js  内容寻址的增量快照存储
lib/memory.js       会话记忆账本（支持按序列裁剪）
lib/share.js        会话日志 → Markdown / 文本 / JSON
locale/{en,zh}.json 插件管理器的展示信息与文案
tools/              自测脚本与预清理脚本（不随插件打包）
docs/               需求与 API 笔记
```

## 0.4.0 改了什么

本次重构的是记忆引擎，会话相关功能未变。

| 方面 | 改前 | 改后 |
|---|---|---|
| 重复记忆 | 46 条里同一主题占 7 条 | 维护幂等（连续 6 轮验证）；存量重复已合并进冷库 |
| 常驻层 | 2 条扁平记忆，混在「相关」区块里 | 最多 5 张主题卡片，独立分区标注 |
| 情景记忆 | 没有 | `kind: 'episode'`，带发生时间、情境、结果；衰减加倍 |
| dense 重排 | 实现了但默认关，权重未验证 | **可选，默认关**；权重经实测校准（8 条改写查询 MRR 0.535→0.760，recall 不变） |
| 隐私分级 | 只有 scope | `public`/`internal`/`secret`；凭据自动识别；secret 永不注入、永不导出 |
| 隐式队列 | 关键词闸门误杀 7/10 合法候选 | 闸门已移除；空队列会说明原因 |

**embedding 是可选增强，默认不下载任何东西。** 不装模型就是纯词法检索，功能完整；装了才有跨语言与改写召回。
实测效果与安装方式见 `docs/memory-architecture.md` 和 `tools/download-embedding.mjs`。

## 0.4.1 改了什么

新增侧边栏入口，修掉几个「看起来能用、实际没生效」的问题，并把界面上说不清的数字说清楚。

| 方面 | 改前 | 改后 |
|---|---|---|
| 入口位置 | 只能在 设置 → 会话快照 / 长期记忆 里找，三步才能到 | **左侧栏「会话套件」图标**，点开即用；设置页那三个重复入口已移除 |
| 记忆总数 | 面板显示 17，设置页显示 51 —— 同一句话两个数 | 面板遍历**所有已登记工作区**；每个数字都写明统计口径，并给出分工作区明细 |
| 归档恢复 | 点了没反应，磁盘上的标记纹丝不动 | 修了两个 Host 服务参数形状不一致的问题，恢复真正生效 |
| 快照数量 | 预算 10 张，列表却有 16 张，无从解释 | 区分「自有 10 张」与「继承 6 张」，继承项打徽章并说明为何不计入预算 |
| 隐式提取模型 | 只能选「关闭」和「用当前模型」，看不到自己配的模型 | 从 Host 的 llm 服务枚举真实可用模型；**默认关闭，不选就不消耗 token** |
| 长列表 | 配置区被五十条记忆挤到看不见 | 列表独立滚动，配置区始终可见 |
| 会话记忆 | 一个从未写入的残缺区块，旁边就是 dsh 自带的轨迹 | 已移除 —— 轨迹是权威且不可改，手写笔记只会误导 |

**关于记忆总数为什么会有多个数字**：长期记忆分「全局库」和「各工作区的库」。
`longterm.list` 不带 `cwd` 时只返回全局库，带上才是全局 + 该工作区。面板没有工作区概念，
于是只显示了全局那部分。现在面板会遍历所有已登记工作区，并在界面上直接列出每个库的条数。

## 测试

全部自测脚本都在临时目录里跑，不会碰真实的 DSH 数据。

```bash
node tools/selftest.mjs                    # 快照 / 忽略规则 / 恢复 / 淘汰 / 记忆
node tools/selftest-rollback.mjs           # 默认回滚 / 文件回滚 / 预览 / 撤销 / 删除与分享
node tools/selftest-edit-turn.mjs          # 重新编辑分叉、撤销、失败回退与 API 透传
node tools/selftest-user-actions.mjs       # 用户操作行插槽、禁用守卫、回填 composer、0.2.x 回退
node tools/selftest-memory-dedupe.mjs      # 维护幂等，重复不再生成
node tools/selftest-resident-cards.mjs     # 常驻卡片分组与预算
node tools/selftest-episode-memory.mjs     # 情景记忆类型与衰减
node tools/selftest-memory-privacy.mjs     # 隐私分级与导出过滤
node tools/selftest-implicit-queue.mjs     # 隐式候选不再被误杀
node tools/selftest-memory-conflicts.mjs   # 矛盾对只入队，绝不自动裁决
node tools/selftest-pain-distill.mjs       # 失败轮自动提炼教训，去重且封顶
node tools/selftest-p2p3-wiring.mjs        # 两个功能每一层都真的接上了
node tools/selftest-surface-shadow.mjs     # 就地回退标记绝不会被当成用户提问
node tools/probe-dense-rerank.mjs          # dense 重排的实测对比（需要模型）
```

## 1.5.0：tags 收敛到唯一写入口

审计发现 118 条记忆有 49 个不同标签，但根因**不是词表缺失**——`tags.js` 早就有受控词表。真正的问题是**词表只挂在 memory-host 的 memory 工具路径上**，`api.js` / 聚类 / pain / 老 remember() 等写入路径直接存原样 tags，绕过了归一化。

**修法**：把归一化下沉到唯一写入口 `MemoryEngine.remember()`：

- 入口算一次 `canonicalTags = normalizeTags(input.tags)`，entry 和 `inferTier()` 都用它
- `comparable()` 补上全角 ASCII 折叠（`ＤＳＨ` → `dsh`）——之前会分裂成两个标签
- 新增 `selftest-tags-controlled.mjs` 7 项，锁住"任意路径写入都被归一化""别名不产生第二个标签""停用词不落盘""词表不随写入增生"

**存量数据不需要清理**：审计确认 49 个现有标签全部被当前词表接受，`migrate-tags.mjs` dry-run 0 改动。它们不是乱标签，是有效的低频主题。迁移脚本保留为安全网（默认 dry-run），没有执行。

全量 72/72。

## 1.4.1 热修：技能面板显示 "skills.list failed"

1.4.0 装好后，面板「技能规则」显示 `skills.list failed` 并显示"还没有技能"，但 API 实际返回 43 条——是我没看清 `call()` 的契约。

**根因**：`client.js` 的 `call()` 内部已经拆开了 `{ok, data}`，成功时 `return parsed.data`，失败时直接 throw。而 SkillsSection 照搬别的 section 写法，又检查了一次 `result.ok`、`result.data`——它拿到的是 data 本身，这两个字段当然不存在，于是误报失败、把 43 条技能全吞了。

**修法**：SkillsSection 直接用 `.then(data => setData(data))`，去掉多余的 `.ok`/`.data` 检查。加了回归测试锁住这个契约（断言 SkillsSection 里没有 `result.ok` / `result.data`）。

全量 71/71。

## 1.4.0：43 条规则的可视化面板

你自己的 43 条技能规则（存在 `~/.dsh/storages/dsh-session-suite/skills/`，不是 DSH 原生的 SKILL.md）之前完全看不到——只有 `skill_list` 工具能读。本版在 session-suite 面板里加了一个「技能规则」分区。

**为什么不用第三方 skill manager**：那些插件（MichengAI/dsh-skills-manager 等）管理的是 DSH 原生的 `~/.dsh/skills/`，跟我们插件自己的 43 条规则是两套东西；而且你实测 MichengAI 那个和你的 DSH 版本不兼容。改自己的 client.js 反而最稳——它是手写源码，不是打包产物。

### 做了什么

- `lib/api.js` 新增三个 action：`skills.list`（含历史版本）、`skills.retire`、`skills.rollback`。**只读我们自己的 skill store，绝不碰 Host 的 workspace.json / sessions/**（1.1.0 事故的铁律）
- `client.js` 面板新增「技能规则」分区：搜索过滤、卡片列表（名称/状态/版本/正文/触发词）、展开看历史、退役、回滚到任意版本
- 设计取 `design-taste-frontend` 的纪律但不套营销结构：等边距、单一卡片风格、字重层级、hover 抬升 2px、无紫色、无装饰渐变
- **暗色模式**：第一轮用了 5 个不存在的 theme token，`selftest-dark-mode` 当场抓到（fallback 会把深色写死成浅色），换成项目已验证的 `border-l1`/`bg-layer-1`/`label-tertiary` 后通过

### 验证

- `selftest-skill-ui.mjs` 8 项（含 screens 注册、i18n 双语、真实 `createRoute` 端到端读到技能）
- `selftest-dark-mode.mjs` 4 项全过
- 全量 71/71

注意：换新版后需要**重启 DSH** 才会加载新的 client.js。

## 1.3.0：自动进化落地

1.2.0 只有"模型主动提议"一条路径，没有种子、没有自动钩子——结果就是装了两天、技能库空空如也。这是我上一版的判断失误（说"等跑稳再上阶段 3"，但阶段 1 本身就没有自驱力）。

**本版补上两个缺口**：

### 1. turn/end 自动提炼（无定时器、无模型调用）

`ctx.on('session/event')` 的 `turn/end` 钩子里，读取本轮 `source.kind` 为 user 的真实消息，交给 `lib/skill-evolve.js` 提炼规则：

- 用户的纠正语句本身**就是**规则（"必须先 X 再 Y"），逐字保留，不让模型改写（省调用、免漂移）
- 工具报错、runtime-context、skill-catalog、compact-checkpoint、子代理回报**全部过滤掉**（`source.kind` 白名单）——否则会提炼出没人说过的"规则"
- 所有候选仍走 1.2.0 的十道门禁，没有特权写入路径
- 重复纠正会**更新同一条规则**（确定性 id + 幂等），不会堆出孪生技能
- 只在 `turn/end` 触发，不新增定时器（AGENTS.md W7）

### 2. 一次性回填

`tools/backfill-skills-from-memory.mjs` 从 118 条记忆里筛出 52 条 base 层、带指令词的铁律，过门禁后落盘 43 条全局技能。这样技能层不再"看起来是坏的"。

回填只写我们自己的 skill store，**绝不碰 Host 状态**（`workspace.json`、`sessions/`）——那是上次弄丢会话的教训。

### 一个门禁修正

G10（模糊措辞）原本会拒绝"不要凭记忆写"——但它是在**禁止**一个坏行为，正是最有价值的规则。修法：模糊词前有"不要/禁止/别/不能"时放行；别处的模糊词仍拒绝。

### 验证

- `selftest-skill-evolve.mjs` 6 项（含幂等：重复纠正更新同一条而非创建孪生）
- `selftest-skill-hook.mjs` 5 项（含"内部管道事件不变成规则"）
- `skill-eval.mjs`：10/10 命中、4/4 无关零注入、平均 70 字
- 全量 69/69

**边界**：这仍是"确定性提炼"，不是 GEPA 式变异优化。真正的自动进化（生成候选→门禁→eval 打分→严格优于才替换）要等技能库跑一段时间、eval 集积累够再做。现在先把"能自己长出规则且不出错"跑稳。

## 1.2.0：技能层（带门禁的自我进化，第一阶段）

**核心原则**：**模型提议，代码是唯一写者。** 技能是**数据**（文本 + 触发词），永远不是代码——不 import、不 eval、不热挂载。这是本层与"让 AI 自己写插件"方案的分界线。

### 1.1.2 顺带修的严重 bug

`stripStorage()` 会从 `workspace.json` 的 `sessionIds` 里摘掉被删的子代理 id。如果那个 id 曾被登记过（用户手动打开过），**主会话会从侧边栏消失**——这正是之前"小说系统"会话不见的原因，且 Host 重启后会用自己的状态重写该文件，手工修复也会被抹掉。

修法：**删除路径绝不写 `workspace.json`**。它只清投影缓存（可重建的缓存）。回归测试用 stub 记录所有 workspace 写调用，断言次数为 0。

### 技能对象

```jsonc
{
  "id": "skl_<确定性hash>",     // 由 name+scope 算出，模型不得指定
  "name": "改 Host 状态前先查契约",
  "scope": "workspace|global",
  "trigger": { "keywords": [...], "situations": [...] },  // 必填，这就是它的索引
  "body": "先 cordis_inspect 核对方法名与参数，再改。",
  "evidence": { "source": "incident|review|user", "occurrences": 3 },
  "version": 2, "status": "active|deprecated"
}
```

### 十条门禁（G1–G10，代码强制，每条都有拦截证据）

| # | 门禁 | 拦什么 |
|---|---|---|
| G1 | schema | 缺字段、body>2000字、未知 scope |
| G2 | 确定性 id | 模型自造 id（防重命名伪装成新技能） |
| G3 | 重名 | create 时名字已存在 → 要求走 update |
| G4 | 近重复 | 与别的技能 body 相似度≥85% → 要求合并 |
| G5 | 作用域泄漏 | body 含本地路径/凭证/本地端点却是 global |
| G6 | 触发完备 | keywords 少于 2 项（找不到的技能等于不存在） |
| G7 | 证据充分 | source=review 但 occurrences<2 |
| G8 | 可执行 | body 没有"先/必须/禁止/之前"等指令词 |
| G9 | 乐观锁 | expectedVersion 不匹配（防并发覆盖） |
| G10 | 模糊措辞 | "凭记忆/应该没问题/尽量"等不可证伪表述 |

### 注入

复用 `retrieval.js` 的打分思路但**独立预算**（最多 2 条 / 700 字），不挤占记忆配额。加了**相对地板**（0.75×最高分）：实测没有地板时一条问题会注入 2–3 条，其中只有 1 条是答案——和记忆闸门"一个强命中拖进弱邻居"是同一个病。

### 实测（`tools/skill-eval.mjs`，10 场景 + 4 无关）

- 正确技能命中 **10/10**
- 无关问题零注入 **4/4**
- 注入字数：最小 62 / 最大 82 / 平均 **70**（加地板前是 106）

### 三个工具

`skill_propose` / `skill_list` / `skill_retire`（retire 可带 version 回滚）。历史版本全部留档，技能从不硬删除。

全量 67/67。

## 1.1.1 热修：撤销 1.1.0 的非法 catalog 事件

**1.1.0 会让会话打不开**：我在删除子代理后向父会话追加了
`subagent/catalog` 的 `version:3, mode:'removed'` 事件，但本机 DSH 的 schema
（`dsh-subagent/lib/types/catalog.js`）只接受 version 0/1/2 与
one-shot/continuable/external/unknown。日志里只要出现这条事件，整个会话加载就报
`invalid_union / invalid_value, path ["mode"]`，页面直接崩。

- 移除 `retireCatalog()` 及所有调用，**不再写任何 catalog 事件**
- 被删子代理仍作为历史条目留在父会话目录里——这是 append-only 日志的既有
  限制（参考插件同样如此），不是能靠写一条事件解决的
- 测试改为反向断言：必须写出 0 条 `subagent/catalog`；并直接读本机 schema
  源文件确认 `removed` 不在合法值里
- 数据修复：`tools/repair-bad-catalog.mjs` 已清掉受影响的 1 个会话里的 13 条
  非法事件（备份原日志保留），全盘复查 0 残留

注意：截图里另 33 条 `subagent/descriptor` 的 `version:3, mode:continuable`
是 DSH 自己写的合法事件（descriptor 的 v3 就是当前版本），不是这次的问题。

## 1.1.0 改了什么

补齐"只删子代理、不删主会话"的能力。参考 `heiheiha798/dsh-plugin-subagent-delete`，但只实现删除这一块（`release` 暂不做）。

**为什么之前做不到**：我们已有 `deleteSession({cascade:true})`，但那是"删主会话时连带删子代理"——方向相反。要"只删子代理"就必须传子代理 id 进去，而旧代码依赖 `sessionController.list()` 发现后代，该列表会过滤 `origin==='subagent'` 的行；十几个子代理时列表从源头就不全。

**新增 `lib/subagent-delete.js`**：

- 发现：优先 `ctx.subagents.listDescendants(root)`（官方 catalog 投影，不依赖被过滤的 session list），失败回退到持久化 header 血缘遍历
- **root 永远不在后代集合里**；外部 id、调用者自己的 id 都报 `not-your-subagent`
- 释放：`ctx.subagents.drainChildren(parent, ids)` + running 子代理 `cancel`/`whenIdle`，15 秒超时上界且不泄漏 timer
- 删除：子节点优先；每个目标清日志目录、projcache、workspace 记账
- 在父会话追加 `subagent/catalog` v3 `mode:'removed'`墓碑——父会话日志只追加，不重写
- 用瞬时 marker 会话触发 web 客户端刷新 session list / 投影
- 两种 id 写法（`uuid` 与 `session-uuid`）统一处理

**两个模型工具**：`list_subagents`、`delete_subagents`（可一次传多个 id，`recursive:true` 删整棵子树）。caller 只从执行中的 agent 取，不接受模型传入。

**测试**：`selftest-subagent-delete.mjs` 15 项，最关键的断言是——**主会话日志在删除前后 sha256 字节完全一致**；另有 `selftest-subagent-tools.mjs` 4 项（注册契约、caller 不可删、dispose）。全量 65/65。

## 1.0.5 改了什么

修掉注入闸门的 AND 判定：此前 `weak = cov < 门 && bm < 门`，意味着**任一单项达标就放行整块**。实测无关查询 `明天天气` cov0.299/bm0 靠 coverage 漏过，`世界杯` cov0.164/bm3.85 靠 bm25 漏过。

**新的判据**（由标注集推导，不是拍阈值）：每条候选算两个归一化值 `cov/0.28`、`bm/3.0`，取平均并要求各自≥0.5；coverage≥0.8 时单独放行（短文档 cov1.0 但 bm25 天然低，纯 min 判定会把整个单主题库清空）。

**为什么 bm 门从 3.8 降到 3.0**：标注集里最弱的一条真命中 bm25=3.11——3.8 的门会拒绝一个正确答案。coverage 门保持 0.28（真查询最低 0.325，无关最高 0.299）。

**验证方法**：新建独立标注集（11 条相关查询 + 5 条无关），每个期望答案用真实文本片段锚定，构建时自检片段可解析。`tools/benchmark/` 下的 `floor.mjs` / `composite.mjs` / `rank-signal.mjs` / `topic-signal.mjs` / `validate-*.mjs` 记录了完整的推导过程：
- 之前：相关命中 9/11，无关全拒 2/5，平均每条无关注入 1.20 条 / 1336 字
- 之后：相关命中 **9/11 不变**，无关全拒 **4/5**，平均 **0.80 条 / 1247 字**

唯一漏过的 `今晚吃什么` 是因为库里有一条记忆**引用了这个查询本身**（那条讲"RRF 把垃圾查询排到 0.952"的教训）。benchmark 脚本早有 `junkQuoted` 概念识别它——没有任何覆盖度/bm25 阈值能区分"引用了查询的记忆"和"真正回答查询的记忆"，强行调只会误杀真查询。这条如实记录，不在本版解决。

标注数据 `queries.floor.json` 含真实记忆文本，按既有规则不入库（`.gitignore`）。

全量 63/63。

## 1.0.4 改了什么

给记忆加两条正交的维度：**层级（tier）**和**主题（topic）**。之前只有 `scope`（全局/工作区）一个维度，它回答"存在哪"，回答不了注入真正要解决的两个问题。

**为什么需要 tier**
一条「never commit a .bat with a BOM」的教训，在提示词完全没提到 .bat 时依然适用；一条「视频队列返回 503」的记录则不然。相似度排序分不出这两种，因为后者在字面上反而更"像"。于是：

- `base`：每一轮都该在场（规则、教训、被冻结的条目）
- `project`：本项目的做法（工作区事实）
- `detail`：问到才给（全局事实、事件、摘要）

**为什么需要 topic**
一个工作区里的两个不相关问题，此前竞争同一份预算。195 条记忆里，`dsh` 出现在 44 条、`插件` 34 条——它们是**产品名和动作名，不是主题**。真正的主题是 `记忆`(28)、`模型`(25)、`会话`(17)、`npm`(13)、`回滚`(12) 这些跨工作区、覆盖率 5–20% 的词。

- 主题词来自实测词表；`dsh` 永不作为主题，`插件` 只作兜底（否则 35 条插件开发知识会无主题）
- 无主题是合法结果，不塞进"其他"桶——那会重建要修的问题
- 召回时每个主题最多占 2 个位置；只有当整个候选集都是同一主题时才放开上限（否则会让本可填满的槽位空着）
- `maintain()` 每轮为缺失的条目补上 tier/topic

**一次性回填（195 条）**
```
tier:   base 107 / project 63 / detail 25   （missing 0）
topic:  94 条有主题，17 条无（可被相似度召回，不参与主题预算）
        最大主题 `插件` 16 条 = 14%，不再是桶
```

**顺手修掉**
- `residentCards` 原按"第一个 tag"分组，产出 `错误教训(19)`、`dsh(10)` 这种以种类命名的卡片；改为按 topic 分组
- `maintain()` 的分类结果从未写盘（只加了计数），修正后 `classified` 才名副其实
- 孤儿工作区库：`38f228fc` 的 25 条记忆因 key 算法变更而不可达，已合并回 `adc4582d`（0 条重复）

**明确没做的**：逐条相关性地板。试过三版（绝对值、相对最强者的 40%、两者取或），每版修好一处、弄坏另一处——最后一版会把 5 条真实命中压成 1 条。那是检索质量调参，不该和分层改造挤在同一个版本里，已完整回退。

测试：新增 `tools/selftest-tiers.mjs`（18 项，含"project 真的会出现""dsh 永不成为主题""单主题库仍填满槽位""maintain 会补分类"四个回归）。全量 63/63。

## 1.0.3 改了什么

修掉三件互相咬合的事：**工具报错被当成"用户的教训"入库**、**裁决过的记忆在界面上看不出痕迹**、**模型能替你裁决冲突**。

**1. 工具报错不再变成"用户说"**
`cueSentence()` 在消息里找不到纠正线索时会退回"正文开头 120 字"。用户把
`HTTP 503: {"code":"video_queue_full"...}` 和 `edit error: old_string was not
found in` 贴进对话后，这两段机器输出就被抄进了 `用户说：…` 槽位，生成 5 条
"教训"。教训是免淘汰的（`LESSON_TAGS`），所以这类噪声是**永久**的，而且其中
两条后来还凑成了一对"互相矛盾"，逼用户在两段堆栈之间做裁决。

- 新增 `looksLikeToolError()`：识别 HTTP 状态、JSON `"code"/"message"` 对、
  异常类名、`ENOENT/EACCES/ZSTD_error_*` 等 errno、`error:` 前缀、
  `old_string was not found`、`at f (` 栈帧、`Traceback`。判定为机器输出的一律
  不入库。
- `cueSentence()` 找不到线索时返回**空串**，不再退回正文开头。
- `distillLessons()` 二次把关：即使找到了线索，引用本身若是机器输出也不采用。

**2. 裁决过的东西现在看得见**
`supersededBy` 一直写在磁盘上，但列表行只渲染 `frozen` 徽标，没有"已淘汰"。
于是昨天裁决过的记忆，今天看起来和普通记忆一样，用户以为自己的记忆丢了。

- 列表行新增 **已淘汰** 徽标（hover 显示被哪条取代）。
- 冲突队列为空时不再渲染 `null`（等于什么都不显示，和"面板坏了"无法区分），
  而是明说：没有需要裁决的，输的一方标为已淘汰、赢的一方标为已冻结。

**3. 模型不再能替你裁决**
`settleConflict()` 有两个入口：界面按钮，以及 `memory` 工具的 `resolve`
action。后者意味着模型可以在你没参与的情况下把一对冲突裁决掉——本次事故正是
如此：11/16 20:26 由模型写入 `supersededBy` 与 `frozen`，用户 11/17 才看到面板，
还以为是自己的操作没生效。

- `resolve` 现在**只预览**：返回将被淘汰/冻结的是哪一条，不写盘。
- 真要写必须传 `confirm: true`（已在工具 schema 里声明，否则该参数会被校验丢弃，
  守卫永远走不到）。
- 未知 id 返回说明而不是抛错。

测试：新增 `tools/selftest-pain-noise.mjs`（21 项，含"贴着报错原文的纠正仍被拒绝"
和"真实纠正仍然入库"双向断言）与 `tools/selftest-conflict-ux.mjs`（8 项）。
全量 62/62 通过。

## 1.0.2 改了什么

修掉「点了删除，界面没反应」，以及一个让归档空白会话**永远删不掉**的判定错误。

- **列表不刷新（主因）**。隐藏会话与归档会话两处 `runClean` 删完只调
  `setSelected(new Set())`，唯独没调 `bump()`；而这两个列表只由 `[rev]`
  副作用重新拉取。于是文件已经删掉、行却还留在屏幕上——被当成「删不掉」。
  现在两处都在 `finally` 里 `bump()`，失败也会刷新。
- **`registrySessionIds()` 把「标记」当成了「占位符」**。它原先会把
  `global.archivedSessionIds` / `global.pinnedSessionIds` 一并收进返回值，而
  `hiddenSessions()` 用这个集合判断「已注册的空白会话 = 工作区 New Session
  占位符，必须保护」。结果是：任何**被归档过的**空白会话都被误判成受保护
  占位符，既不出现在隐藏列表、也不出现在归档列表，任何面板都碰不到它。
  现在它只返回 `tables.workspaces[*].sessionIds`；需要「所有提到过的 id」
  （幽灵清理用）请用新增的 `allRegistrySessionIds()`。
- **运行中的行被静默丢弃**。`sweepHiddenSessions` 把 running 的行从候选里
  过滤掉后返回 `removed=0 failed=0`，一句提示都没有。现在这类行进
  `skipped` 并带原因，界面显示「仍在运行，请先关掉」。
- **确认后什么都没删也要说话**：新增 `hidden.nothingDone` 文案（中英各一）。
- **级联方向明确为只向下**：选中一行时连带删除它名下的子智能体，绝不向上
  找父会话。实测删掉一个子智能体后，父会话日志 sha256 完全不变、3052/3052
  事件仍可解码，子智能体 relay 回来的内容也仍在父会话里。
- 测试：`tools/selftest-hidden-delete.mjs` 新增 11 项；`selftest-cleanup.mjs`
  把原先「归档标记也算已注册」的断言（它把这个 bug 固化成了预期）改为
  「只算工作区入口」，并加了一条回归用例。全量 60/60 通过。

## 1.0.1 改了什么

修掉「删除子智能体会话后 Host 直接退出」。`hiddenSessions()` 用流式 zstd
只读每条日志的 header；删除/重写日志的竞态会留下半帧，`ZstdDecompress`
异步抛 `ZSTD_error_prefix_unknown`，而 readline 不会把这个错误转发进
`for await`，于是在 Node 24 上变成未捕获异常、整个 Host exit 1。

- `readSessionHeader()` 给文件流和解压流都挂 error 监听，记录首个错误并
  关闭 readline 释放迭代器，`finally` 里幂等销毁两个流；坏帧按函数原有
  契约降级为「无 header」，不再拖垮 Host。监听刻意保留到流销毁为止——
  在 `finally` 里提前移除，会让迟到的 `error` 重新变成 unhandled。
- 纯防御改动：零新依赖、零签名变更。
- `tools/selftest-hidden-sessions.mjs` 从 12 项加到 15 项：截断帧、覆写
  magic、以及**源文件侧读错误**（删除竞态下的 ENOENT/EACCES 同类，用同名
  目录稳定产生 EISDIR）三种坏输入，断言扫描正常返回且零未捕获异常。
- `tools/mutation-zstd-guard.mjs` 用固定 ref `d271187` 的旧实现跑同一用例
  并与工作树对照：旧实现抛 `uncaught EISDIR`、新实现安静，证明用例真能
  抓到 bug、守卫真的生效。
- 实测澄清：**坏 zstd 帧本身并不致命**。magic 在偏移 0 就坏时，readline
  会把 error 转发进 `for await` 的 catch（旧实现本来就接得住）；尾部损坏
  则因为读到 header 后立刻销毁源流而根本没被解压到。两版 Node
  （22.22.2 / 24.21.0）行为一致。真正致命的是 `input.pipe(zstd)` 不转发
  **源流**错误，而旧实现没给 `input` 挂 error 监听。

**profile 层不归本仓库管**：`cordis.patch.yml` 的 `compaction-basic` 必须
保持 `retainRatio < thresholdRatio`（引擎 `index.js:156` 用 `>=` 校验，相等
会让插件加载失败并连带 `command-compact: pending`）。本套件自带的
`cordis.patch.yml` 只声明 session-suite 自己的行，**不含 `compaction-basic`**；
不要往里写全局压缩策略，那会覆盖所有使用者的配置。

## 1.0.0 改了什么

修掉「这几个会话一直清理不掉」。之前我给的「它们不是归档会话」数据上没错，
但**作为解释是错的**：真因是宿主有一层过滤跑在归档过滤**之前**。

`dsh-client-ui-workspace` 的 `sessionVisible()` 会先隐藏
`origin === 'subagent'` 的会话、以及 `blank === true` 且不是当前会话的会话，
**然后**才轮到 `archivedFilter`。所以哪怕切到「显示归档」，blank 会话照样
出不来；而 `@` 候选来自 `sessionPersistence.list()`，完全不看这两个标记。
结果：bot 插件留下的日志在侧边栏看不见、归档页够不着，却永远出现在 `@`
列表里。本机实测 **15 条 / 5.8 MB**，包含 `Chief` 两条、归档的 blank 空壳，
以及一堆 subagent 调研会话。

**新增「隐藏会话」页**（套件面板第四个入口）：

- `hiddenSessions()` 只扫一遍 `sessions/` 与投影缓存，用流式 zstd 解压
  只读每条日志的 header，不全量载入。只列 `blank` / `subagent` 行，显示
  `@` 里那个标题、cwd、日志大小和归档标记。
- 判定保守：正常对话绝不出现在列表；仍登记在 `workspace.json` 的 blank
  行是对应工作区的**新会话占位**，受保护；当前 blank 会话受保护；
  执行时运行中的会话一律跳过。
- `previewHiddenSweep` / `sweepHiddenSessions` 沿用归档页那套显式
  `sessionIds` 契约：预览 dry-run，执行时重新扫描并与**当前**隐藏集合求交，
  伪造 id 或已变可见的会话都删不到。删除复用 `deleteSession`，注册表标记、
  缓存、记忆、undo 包走同一套规则。
- 新增 12 项自测（占位保护、当前会话保护、白名单、空选择、部分失败、
  真变异验证、zstd 支持）+ 1 条 wiring 断言。59/59 自测、locale 331/331、
  插件审计 0 失败、暗色模式未改动。

1.0.0 的意义：三类会话残留——归档标记、孤儿缓存、宿主隐藏会话——
现在都能在插件里清掉了。

## 0.10.8 改了什么

把 2026 年 [LLM Wiki 模式](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
里对长期记忆**有用的一半**落地了——没有把记忆库改成一堆 Markdown 文件，
因为那样会丢掉 `scope` / `privacy` / `factKey` / 衰减，也会破坏 Windows 上
Host 侧的安全集成。

核心区别是**工作在什么时候做**：RAG 在查询时重新发现知识，编译式 wiki
在导入时整合新材料并维护一个可导航的索引。我们的引擎本来就有轻量编译
（`maintain()` 聚类成 summary/rule、`factKey` 取代、`residentCards`），
但检索仍是一次性把 top-k 文本贴进 prompt。三处定点改动：

1. **编译式索引 + 按需展开。** 新增 `indexCards()`：给出「主题 → 稳定条目
   id」的小目录；`expand(ids)` 按 id 精确取全文。`indexMode: true`
   （**默认关闭**）时注入目录而非扁平卡片，并告诉模型只对真正需要的主题
   调 `memory(action=expand, ids=[...])`。索引构建失败自动回退到扁平卡片，
   所以开关随时可以翻回去。secret 既不进索引，也不允许展开。
2. **矛盾检测前移到写入时。** `#detectIngestConflicts()` 在 `remember()`
   内运行，新写入的相反断言立即进矛盾队列，不用等 30 分钟的 `maintain()`
   定时器。只扫同 store 配对（跨 store 仍由 `maintain()` 负责，它本来就要
   加载两个库）。整段包 try/catch——记账绝不能拖垮一次写入。
   `ingestConflictScan: false` 是关闭开关，也是测试里的变异钩子。
3. **只读 `lint()`。** 报告无标签、缺 `factKey`、无结构条目、未决矛盾、
   secret 数量、维护是否超期。**不改任何分数、不归档任何条目**；设置页新增
   「运行体检」卡片。

新增 API action `longterm.index` / `longterm.expand` / `longterm.lint`，
工具新增 `expand`；新增 15 项自测（含真变异验证：关掉 ingest 扫描后早期
队列必须消失）、1 条 wiring 断言。58/58 自测、locale 316/316、插件审计
0 失败、暗色模式未改动且仍通过。

## 0.10.7 改了什么

社区对 0.10.6 归档清理的反馈：「希望能选择删除哪些归档会话」「我筛了 50 个，
预览还是全部」。两条都成立——第二条是实打实的 bug：`previewArchivedSweep`
分支根本没把 `limit` 传给 service，所以预览永远覆盖整个归档集合，而且当时
压根没有逐条勾选。

- **显式选择驱动全流程。** 每行都有复选框，另有「全选 / 清空选择 / 选前 50 个」。
  预览和执行发送**同一份** `sessionIds`：选 50 → 预览 50 → 只删这 50。
  空选择是 no-op（两个按钮都禁用），绝不会静默变成"全选"。
- **服务端白名单。** 已选 id 与**当前**归档集合求交集；过期、伪造、或已被恢复的
  id 一律忽略并通过 `ignoredIds` 报告。选择里运行中的会话跳过并报告。另有 5000
  条上限防止超大载荷。
- **预览过期保护。** 选择、目标、批次数任一变化都会让预览失效；执行前还会再比对
  一次 id 列表，变了就拒绝并提示重新预览。
- `limit` 现在**同时**传给预览和执行，作为「全选」时的二级上限保留。
- 新增 6 项自测（`selftest-archive-sweep.mjs` 共 19 项）覆盖「80 个里选 50」、
  空选择、白名单、运行中跳过、预览与执行字节数一致；2 条 wiring 断言锁死 API 透传。
- 反馈确认暗色模式已通过，本版未改动该部分。

## 0.10.6 改了什么

三个改动，都来自实测反馈，不是凭印象。

**暗色模式。** 面板用了 5 个主题里根本不存在的 CSS 变量名
（`--dsw-alias-bg-l2`、`--dsw-alias-bg-l3`、`--dsw-alias-brand`、
`--dsw-alias-bg-overlay`、`--dsw-alias-state-warning-primary`），还自造了一个
`--dsw-alias-bg-layer-4`。它们全部静默回退到写死的 `#fff`，而文字 token
**会**随暗色翻转——结果就是白底配近白字。现在 19 个引用 token 全部换成
真实存在的 `bg-layer-1..3` / `bg-overlay` / `brand-primary` /
`state-warn-primary` / `link`；新增自测会直接读 DSH 自带的主题插件，断言每个
颜色 token 都有明暗两份定义、旧名字一个都不许回来。

**归档会话批量清理。** Bot 类插件（BotHarness / Tobs 等）会留下上千个归档标记，
既没有会话日志也没有快照。Host 没有批量入口，而归档页还雪上加霜：每行都调
`list()` + `stats()`，上千行就是上千次目录遍历，页面直接超时、快照数全显示 0。
本机实测：15 个归档 id 里 **14 个是纯注册表残留**（没有日志）。

- 新 action `listArchived`：从注册表 + **一次** `snapshotIndex()` 扫描拼出整张表；
  页面最多渲染 200 行，剩下的走批量清理。
- 新 action `previewArchivedSweep` / `sweepArchivedSessions`，两个目标：
  `sessions`（删会话、日志、快照、缓存、记忆）和 `snapshots`（只清快照、保留会话）。
  **预览是 dry-run，执行必须过确认弹窗**，`limit` 可控制每批数量。
- 没有物理日志的幽灵标记直接清注册表，不走 `deleteSession`（后者会按设计拒绝
  「无文件」的会话，否则上千个全都会失败）。运行中的会话一律跳过并报告。
- `lib/cleanup.js` 新增纯函数 `sweepArchived` / `sessionLogSizes` /
  `snapshotIndex`，13 项自测在临时目录里验证落盘行为。

**回归**：57/57 自测全绿、中英文案齐全、插件审计 0 失败（1 项已记录的 KNOWN）、
5 个入口文件语法检查通过。

## 0.10.5 改了什么

排查「删了会话，用 `@` 还能看到」时确认：`@` 的候选来自 DSH 内核
`sessionPersistence.list()`（只扫真实 `.jsonl.zstd` 日志），**不读本插件数据**，
所以删除日志文件后 `@` 本来就不会再列。但同一轮排查确实挖到两类真残留：

| 残留 | 数量（本机实测） | 影响 |
|---|---|---|
| `storages/session_projcache/sessions/` 里无日志的孤儿缓存 | **23 个 / 4.0 MB** | 占磁盘，旧版本删除路径留下的 |
| `workspace.json` 里指向已删会话的死 id | **11 个**（`archivedSessionIds` 11、工作区 `sessionIds` 3） | 别的插件仍能把幽灵 id 解析出来 |

根因是 `#purgeSession` 末尾的 `#unarchive()` 只清**归档标记**，而
`workspace.json` 的其它数组、以及 Host 之后写回的 id 都清不掉。

**已做的两件事**：

1. **本机存量已清理并备份**：删 23 个孤儿缓存、从注册表移除 11 个死 id；
   27 个真实会话日志和它们的缓存一条没动。备份在
   `D:\AI sandbox\dsh-sandbox\_cleanup-backup-20261111-2113`。
2. **删除能力增强**：新增 `lib/cleanup.js`（纯函数，可单测）
   - `deleteSession` 末尾额外 `purgeRegistryId()`（按 id 清所有数组）+ 只针对本 id 的缓存清理
   - 两个新 action `sweepGhostCaches` / `purgeRegistryGhosts`，**默认 dry-run**，
     设置页「清理会话残留」按钮两步确认，可清历史孤儿
   - 判定保守：缓存只在**没有任何会话日志**时才算孤儿；单会话删除绝不扫别人的缓存
   - 15 项新自测 + 一条 wiring 断言固定住接线

`@` 的行为没变也不该变——它归内核管。这版清的是我们自己的删除尾巴。

## 0.10.4 改了什么

0.10.3 的 Markdown 导出实测发现一个真问题：侧边栏面板拿不到 cwd（`runtime.resolveCwd()`
返回空），于是导出只有**全局库 69 条**，工作区记忆整节是空的，但文件看起来完整——
比报错更危险。

- 改为**导出全部已登记工作区**，每个工作区单独一节，不依赖调用方提供 cwd
- 同名路径的多个 hash 条目合并，不再出现重复章节
- 头部写明「全部 N 个」，末尾仍报 secret 隐藏数
- 实测：207 条（原 69）、6 个工作区、隐藏 2 条 secret

顺带把「长期记忆」页拉宽：`.dss-panel` 760→1120、`.dss-section` 720→1080，
消除宽屏下两侧大片空白。

## 0.10.3 改了什么

对照 [zilliztech/memsearch](https://github.com/zilliztech/memsearch/tree/main/plugins/dsh) 做的两项「可迁移性 / 可观测性」补强，不引入任何外部依赖。

**① 记忆可导出为纯 Markdown（`longterm.exportMarkdown` / `longterm.exportMarkdownFile`）**

以前的 `longterm.export` 是给「分享给别人」用的 JSON，只导 `public`；而库里绝大多数条目默认是
`internal`，拿它当个人备份几乎是个空文件。新的导出是给**拥有者自己**看的：

- `public` / `internal` 都导出，`secret` 永不出现（连 id 和占位名都不写，只报总数）
- 热库和冷归档都带上，换机器不会静默丢掉归档条目
- 每段标注日期、隐私级、`archived` / `pinned`、标签；纯文本，可进 git、可喂给别的 Agent
- 明确写了「不是回导入格式」——本插件不提供从 Markdown 反向写库，避免误以为双向同步
- 渲染器是纯函数（`lib/memory-markdown.js`），10 项单测固定住 secret 排除、计数、转义等契约

设置页「可迁移的记忆快照」一键下载。实测本机真实库导出 125 条、隐藏 1 条 secret。

**② 失败可见（`longterm.status` 的三个诊断进设置页）**

`longterm.status` 早就返回 `recall` / `install` / `extraction`，但界面只显示了 `pain`，
所以「召回重建失败、钩子没装上、提取没跑」三种状态从外面看都是「没有记忆」。新增一张
「记忆子系统状态」卡片，把这三件事直接说出来。

顺带修了一个接线缺陷：`LONGTERM_ACTIONS` 是显式白名单，新增两个 `longterm.*` action 时如果
不登记，关掉 `longTermMemory` 后会绕过守卫打到 undefined 引擎。现在 `selftest-p2p3-wiring.mjs`
会扫描所有 `case 'longterm.*'` 并断言它们都在白名单里——这条断言就是这次加出来的。

已发布为 `@heixui/dsh-session-suite@0.10.3`。

## 0.10.2 改了什么

一个修复，针对只有「另一个插件就地回退」时才会出现的缺陷。

DSH 的事件日志是只追加的：回退删不掉事件。所以 `dsh-purge-community` 的做法是追加一条**空**的
`user/message`，带 `surfaceOp` 去替换一段 seq 区间，由渲染层把被覆盖的部分藏起来。这条记录
`source.kind === 'user'`（它确实是以用户身份写的）、`content: []`。

本项目所有走 seq 的路径都排除了「非 user 来源」，却从没检查过一条 user 消息**有没有内容**，
于是装上 purge 之后：

| 位置 | 之前 | 现在 |
|---|---|---|
| 「重发这一轮」 | `lastUserTurn` 返回标记所在的轮次，对话框答「第 N 轮不是由你发的提问开始的」——指向一个根本不存在的轮次 | 跳过标记轮，找到真正的最后一条提问 |
| 「删除到此为止」 | `previousUserSeq` 返回标记的 seq，切点整体晚一轮 | 切点只来自真实提问 |
| 导出头部 | 回退标记、压缩检查点都被算进条数，头部声称的用户消息比正文里能看到的多一条 | `summarize` 只数真实提问 |
| 导出正文 | `curateEvents` 放行标记，`renderMarkdown` 于是输出一个空的 `### User` 标题 | 控制记录不再进入任何投影 |

判定看形状而不看插件名：`surfaceOp.op === 'replace'` 能抓住任何一家用同一套写法的实现，
`rewind-` 的 id 前缀只是老版本的补充信号。`lib/util.js` 里的 `isUserPromptEvent` 现在是这
四处共用的一条断言；纯图片提问仍然算数——没有文字的一张截图也是提问。

同时装两套回退仍然不是好主意，但理由在另一处（两者对文件和记忆的处理不一致），那是配置选择，
不是 bug。事件形状由 `node tools/selftest-surface-shadow.mjs` 固定住。

## 0.10.1 改了什么

0.10.0 上线后对着真实记忆库审计发现的五个缺陷，全部有实测证据。

| 方面 | 之前 | 现在 |
|---|---|---|
| 跨 store 矛盾 | 扫描在「每个 store 的循环内部」，所以全局规则与工作区规则互相矛盾时，**两条都注入同一个提示词、且永不入队**（实测：相似度 0.737，两侧都注入，队列为空） | 扫描额外把全局库与各工作区库对比；裁决时把输的一方写回它自己所在的 store |
| 队列读取 | `conflicts(cwd)` 用工作区过滤共享队列文件后把过滤结果写回，于是「不是我的」被当成「已失效」——**在任一工作区打开记忆页，就删掉其他所有工作区待裁决的矛盾**（实测 1 → 0） | 只清理本次真正检查过的条目，其他工作区的原样写回 |
| 教训里带凭据 | 失败信息里回显 `sk-…` 会让整条提炼出的教训被标 `secret`，而 secret 永不注入——**教训（防止该错误的知识）消失了，凭据却留在库里** | 捕获时脱敏成 `[已脱敏]`，教训保持可注入 |
| 解析不到工作区 | `remember({scope:'workspace'})` 没有 `cwd` 会抛错，hook 捕获后只记日志，教训静默丢失 | 回退到全局库——一条到处都适用的教训本就该放那里 |
| 每轮开销 | 痛苦轮 hook 在每次 `turn/end` 重读并重解析整个会话日志：4 万事件实测 **JSON 解析 186ms，而检测只要 1.15ms** | 只读最后一轮窗口，开销降低 94% |

另有两个小的：自查纠错线索仍会误伤散文（「实际上全部生效了…算错了」）；反转裁决后旧赢家同时带 `supersededBy` 和 `frozen`，让一条已退役的记忆看起来像被用户钉住的。

## 0.10.0 改了什么

两个功能出自同一个毛病：记忆库对错误的东西很自信。

| 方面 | 之前 | 现在 |
|---|---|---|
| 互相矛盾的记忆 | 被纠正的旧观念原样留在库里，和新观念一起注入，模型只能按新旧掷硬币 | 成对检测后**入队**，由人来选哪条为真；输的那条标 superseded，赢的冻结 |
| 纠错被吞 | 长记忆只改一个从句，相似度 0.88 就会走「重复」分支：旧说法被强化，新说法**被静默丢弃** | 反极性的近重复不再被吞，两边都留在库里交给队列裁决 |
| 失败的轮次 | 一轮搞砸了什么都不会留下——模型当时正在救火，最不会写教训 | 从该轮自己的事件日志**自动提炼**教训，按失败主题去重，每库封顶 12 条 |
| 聚类 | 矛盾对会被合并成一句「必须…；绝不…」 | 待裁决的矛盾对不聚类；教训也不聚类 |
| 密钥误标（P2a） | 光出现「密钥 / token / secret」就算凭据，实测 8 条误标全部是误判，被静默封存 | 只认凭据**实体**（前缀、分隔符、17 位号、卡号、手机号、邮箱） |

**为什么矛盾不自动裁决。** 「同主题、反极性」同样能匹配：被撤回的旧观念、加了条件的规则、计划与实情。检测器分不清这三种，猜错就等于悄悄改写用户的信念。所以检测自动，裁决留给人。

**立场是按从句比的，不是按整条。** 真实记忆有 100–300 字、包含多个从句；实测本库 64 条活跃记忆里有 29 条同时含「要求」和「否定」，所以「这条是不是在禁止」对它们没有答案。第一版遇到这种就放弃判断，45 个人造矛盾里漏掉 20 个。改成按句号/分号切句、逐句比对后，改一个从句就能被发现，其余部分不必变。

**为什么教训提炼不调模型。** 本套件试过七次「每轮后台调一次小模型」，一次都没触发过，其中一次直接把 Host 搞崩；而且它对每一轮都要花钱，包括没出问题的那些。改成读该轮自己的事件日志：不调模型、不联网、不花 token，这才让它有资格每轮都跑。

## 已知边界

* 回滚不改写日志，而是「分叉到目标消息之前 + 归档原会话」。这是只追加日志支持的唯一形态，也正是撤销能够成立的原因。
* 重新编辑采用「从目标提问之前分叉 + 发送新提问」而非原地替换；原对话归档并保留 10 分钟撤销包。0.2.x 回退路径使用 `resendTurn`，只在同一会话里追加新一轮。
* 快照覆盖的是文件，不覆盖外部副作用：数据库状态、运行中的进程、网络调用都不在其中。
* 跨会话记忆是本套件自己的账本（`memory/`），不是 DSH 内核能力；因为由套件拥有，所以能一起回滚。
* HTTP 路由受 DSH Connection 保护（Host/Origin 校验 + 浏览器会话），只有已鉴权的 Web GUI 能访问。

## 许可证

MIT。
