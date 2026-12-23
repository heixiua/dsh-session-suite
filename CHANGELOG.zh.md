# 更新日志

每个版本的说明也同步在 [README.zh.md](README.zh.md) 与 [README.md](README.md) 顶部；
1.6.0 及更早版本的记录见这两个文件。

## 1.7.0 — 2026-12-23

### 改动

- **操作入口迁移**：重新编辑 / 回滚对话 / 回滚对话+文件迁到 DSH 0.3.0-rc.4 官方
  `conversation.chat.user-actions` 列表插槽（排在官方复制按钮之后，owner props 为
  `{ messageId }`）。不替换 `conversation.chat.node` 的 `user` 气泡渲染器；
  助手消息下只保留「删除这一轮」。
- **回滚/编辑/删除改为同会话原地**：`rollback`、`editTurn`、`deleteMessage`、
  `deleteSegment`、`resendTurn` 通过同会话 `surfaceOp replace` 隐藏活跃 surface 尾部，
  不再 fork 新会话、不再创建新会话、不再归档源会话，也不复制记忆和快照；原始日志仍只追加保留。
- **默认只回滚对话**：`rollback` 默认 `restoreFiles: false`，只原地截断对话并清理边界之后的
  会话记忆，工作区文件完全不动，也不产生撤销包。显式 `restoreFiles: true` 仍会预览实际变化文件，
  并保留 10 分钟文件+记忆撤销包。
- **确认条紧凑化与差异预览**：重新编辑/回滚确认条改为居中窄条；回滚+文件预览只列出相对目标快照
  实际发生变化的文件。

### 新增

- **从用户消息重新编辑**：`editTurn` 优先通过 `inputActions.setDraft` 回填 composer
  （宿主受限时回退到最小编辑对话框），确认后在同一会话内截断旧轮并发送修改后的版本，
  发送成功后清空输入框。工作区文件不动；该轮之后的记忆清理。
- **快照治理**：工作区文件树未变化时跳过自动快照，避免每轮堆积；手动快照和回滚保护快照照常记录。
- **0.2.x 插槽能力探测**：没有 `conversation.chat.user-actions` 声明时，四个操作回退到
  `assistant-actions`。
- 会话运行中或流式输出时禁用危险按钮并给出提示；补齐 `title` / `aria-label`、focus-visible
  样式、触屏可点区域与中英文案；`CheckpointStore` 新增只读 `checkpointPaths()`。

### 兼容性

- 快照格式、撤销包格式、`storages/dsh-session-suite` 目录结构以及 `resendTurn` /
  `resendTurn.preview` 保持兼容。撤销包新增 `restoreFiles` 字段，使「只回滚对话」的撤销绝不写文件；
  旧撤销包没有该字段时仍按原有行为恢复文件。

### 验证

- 全量自测 70/70，`check-locale.mjs` 中英一致，暗色模式 4/4，文案契约 4/4，
  运行时插槽接线 7/7。已在真实 DSH 0.3.0-rc.4 UI 验证：原地重新编辑、只回滚对话、
  回滚对话+文件、删除一轮、中断轮次重新编辑、文件未变化时跳过自动快照。