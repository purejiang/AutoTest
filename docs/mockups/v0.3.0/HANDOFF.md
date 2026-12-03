# AutoTest v0.3.0 · 开发交接

> 定位：这是 **设计基线 + 可交互原型**，不是生产代码。
> 适合用来：对齐信息架构、视觉语言、主流程、组件拆分、状态与交互口径。
> 不适合直接照搬：数据、接口、媒体链路、设备连接、权限与异常处理仍需按本文实现。

- 原型：`index.html`（单文件，1600×1000 设计基准）
- 预览：`preview/` 40 张
- 设计说明：`README.md`
- 最后同步：v0.3.0
- 后续开发需求：见 [DEV-REQUIREMENTS.md](DEV-REQUIREMENTS.md)

---

## 1. 当前结论

| 维度 | 状态 |
|---|---|
| 视觉 / 布局 / 主题 | 可开发 |
| 主流程（控制台 / 队列 / 运行 / 产物 / 录制 / 设置） | 可开发 |
| 队列顺序执行 / 停止 | 原型已实现 |
| 设备选择 / 离线提示 / 窄窗口抽屉 | 原型已实现 |
| 弹窗 Esc / Tab 焦点闭环 | 基础已实现 |
| 数据 / 接口 | 待实现，本文给出契约 |
| 媒体（录屏 / 节点截图） | 原型模拟，需接真实链路 |
| AI | 刻意占位，不纳入本期 |
| 列表分页 / 空错加载 / 设置持久化 | 待实现 |
| 完整键盘 / 读屏 / 对比度 | 部分实现，需补 |

**结论：可以启动开发，但先把本文第 10 节的 P0 验收项作为迭代门槛。**

---

## 2. 视图与路由

| 视图 | 说明 | 原型入口 |
|---|---|---|
| 控制台 `console` | 设备、镜像、手动/自动、运行队列、运行监控 | `?view=console` |
| 脚本 `scripts` | 脚本库 / 运行记录、多选、批量操作 | `?view=scripts` |
| 编辑器 `editor` | 步骤、条件、变量、JSON、运行 | `?view=editor` |
| 运行详情 `run` | 进度、步骤、日志、产物、报告 | `?view=run` |
| 录制 `recorder` | 回放、时间轴、转脚本、录制会话 | `?view=recorder` |
| 设置 `settings` | 通用 / 启动 / 镜像 / 工具链 / 数据 / 关于 | `?view=settings` |
| 系统 `system` | 更新、诊断、环境 | `?view=system` |

原型里的 URL 参数仅用于截图/评审，不是产品路由契约。

---

## 3. 组件清单

- 布局：`app-shell`（左 rail / topbar / 内容区 / statusbar）
- 控制台：设备列、镜像 stage、HUD、动作条、显示菜单、手动面板、自动面板、运行监控、底部 transport
- 自动控制：运行队列、队列项、添加脚本弹窗、变量摘要、最近运行、AI 占位
- 运行：运行确认弹窗、进度条、步骤列表、暂停/继续/停止、产物卡、截图查看器、录屏播放器
- 列表：脚本表、运行记录表、多选/批量条、筛选 chip、搜索、分页
- 编辑器：步骤树、节点卡、执行条件、变量弹层、JSON/表单切换、脚本设置
- 录制：回放时间轴、事件列表、转脚本弹窗、录制会话
- 设置：tab、分组、开关、分段、下拉、输入、危险操作
- 通用：dialog、drawer、toast、tag、button、icon-button、segmented、switch、checkbox、select、search、empty、skeleton（待补）

建议按此拆组件，不要按 HTML 区块拆。

---

## 4. 设计令牌

原型使用 CSS 变量，开发直接映射为 design tokens：

- 背景：`--bg` / `--bg-2` / `--panel` / `--panel-2` / `--panel-3`
- 文本：`--ink` / `--ink-2` / `--muted` / `--muted-2`
- 线：`--line` / `--line-soft` / `--line-strong`
- 强调：`--accent` `#9283f7` / `--accent-fill` `#6d59e6` / `--accent-soft` / `--accent-line`
- 状态：`--pass` / `--fail` / `--warn` / `--info`
- 圆角：6 / 7 / 9 / 14
- 字号：9 / 9.5 / 10 / 10.5 / 11 / 11.5 / 12.5 / 16 / 24
- 字体：系统 UI + `--mono` 等宽
- 动效：`--d1` 160ms / `--ease-out`；`prefers-reduced-motion` 已处理

---

## 5. 数据模型（建议）

```ts
type DeviceStatus = 'online' | 'offline' | 'unauthorized';
interface Device {
  id: string; serial: string; name: string; android: string;
  status: DeviceStatus; resolution?: string; density?: number;
  arch?: string; battery?: number; lastSeenAt?: string;
}

interface Script {
  id: string; name: string; description?: string;
  steps: Step[]; variables: Variable[]; tags: string[];
  status: 'draft' | 'ready' | 'archived';
  updatedAt: string; lastRun?: RunSummary;
}

type StepType = 'click' | 'input' | 'wait' | 'assert' | 'swipe' | 'sub' | 'shot';
interface Step {
  id: string; order: number; type: StepType; label: string;
  selector?: string; value?: string; timeoutMs?: number;
  condition?: Condition; screenshot?: boolean;
}

interface Variable {
  key: string; label: string;
  source: 'external' | 'fixed' | 'env';
  value?: string; required: boolean; secret?: boolean;
}

interface Run {
  id: string; scriptId: string; scriptName: string; deviceId: string;
  status: 'queued' | 'running' | 'paused' | 'partial' | 'done' | 'failed' | 'stopped';
  startedAt: string; durationMs: number;
  stepResults: StepResult[]; params: Record<string, string>;
  artifacts: Artifact[]; failure?: Failure;
}

interface StepResult {
  stepId: string; order: number; status: 'pass' | 'fail' | 'skip' | 'running';
  durationMs: number; screenshotId?: string; logRef?: string;
}

interface Artifact {
  id: string; runId: string; stepId?: string;
  type: 'screenshot' | 'video' | 'log' | 'report' | 'json';
  path: string; mime: string; size: number; createdAt: string;
}

interface Queue {
  id: string; items: QueueItem[];
  policy: 'fail-fast' | 'continue';
  status: 'idle' | 'running' | 'done' | 'stopped' | 'failed';
}
interface QueueItem {
  id: string; scriptId: string; order: number;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'stopped';
}

interface Recording {
  id: string; name: string; durationMs: number; status: 'recording' | 'draft' | 'ready';
  events: RecordedEvent[]; videoPath?: string; scriptId?: string;
}
```

### 设备选择
- 原型：只允许选择在线设备；离线点击 toast「未连接」。
- 产品：`unauthorized` 进入授权流程；`offline` 可尝试重连；切换设备时停止当前镜像并重建。

---

## 6. 接口契约（建议）

```
GET    /api/devices
POST   /api/devices/:id/connect
POST   /api/devices/:id/disconnect
GET    /api/devices/:id/status        (或 WS)

GET    /api/scripts?q=&status=&page=&pageSize=
POST   /api/scripts
GET    /api/scripts/:id
PUT    /api/scripts/:id
DELETE /api/scripts/:id
POST   /api/scripts/import
GET    /api/scripts/:id/export

POST   /api/runs                       { scriptId, deviceId, params }
GET    /api/runs?scriptId=&status=&page=
GET    /api/runs/:id
POST   /api/runs/:id/pause
POST   /api/runs/:id/resume
POST   /api/runs/:id/stop
GET    /api/runs/:id/artifacts
GET    /api/runs/:id/log

POST   /api/queues                     { items: [{scriptId}], policy }
GET    /api/queues/:id
POST   /api/queues/:id/start
POST   /api/queues/:id/stop
DELETE /api/queues/:id/items/:itemId

GET    /api/settings
PUT    /api/settings
POST   /api/recordings
POST   /api/recordings/:id/stop
POST   /api/recordings/:id/convert    { scriptName, customNodes }
```

WebSocket `/api/events` 推送：
`device.status`、`run.step`、`run.status`、`queue.status`、`log.append`、`recording.tick`。

---

## 7. 运行 / 队列状态机

### 单次运行
```
idle → queued → running ⇄ paused → done | failed | stopped | partial
```
- `done`：全部步骤 pass
- `partial`：失败但按策略继续后续节点
- `failed`：失败且停止
- `stopped`：用户停止
- `paused`：暂停期间不推进步骤，计时是否累计由产品定（原型累计）

### 队列
```
idle → running → done | stopped | failed
item: pending → running → done | failed | skipped | stopped
```
- 默认 `fail-fast`：某项 failed/stopped，后续 `skipped`，队列 `failed`/`stopped`。
- `continue`：某项 failed 后继续下一项，最终队列 `partial`。
- 原型已实现：顺序执行、完成后自动下一项、停止当前并终止队列、状态标记；失败/继续策略待接。

---

## 8. 行为矩阵（原型 vs 生产）

| 区域 | 原型现状 | 生产必须实现 |
|---|---|---|
| 运行队列 | 顺序执行、停止、增删清空 | 失败/继续策略、持久化、重排、队列级暂停 |
| 设备列表 | 选中/离线提示/窄窗抽屉 | 连接、授权、断开、重连、设备状态 WS |
| 运行确认 | 标题/设备/参数 | 按脚本变量动态生成字段、校验 |
| 运行监控 | 步骤/计时/暂停/停止 | 接 WS、断线重连、失败现场 |
| 产物 | 截图/录屏/日志展示 | 真实文件、上传/下载、缩略图、播放 |
| 录屏播放 | 模拟播放 | `<video>`、进度/倍速、Range、封面 |
| 截图查看器 | 静态 12 张 | 按 run 的节点截图列表、键盘切换 |
| 脚本搜索/筛选 | 部分可用 | 后端搜索、分页、排序、空/错/加载 |
| 脚本新建/导入/导出 | toast 占位 | 文件解析、校验、冲突处理 |
| 编辑器保存 | toast | 校验、版本、冲突、自动保存 |
| 变量 | 静态示例 | CRUD、来源、必填、secret、引用校验 |
| 录制转脚本 | 静态预览 | 真实事件映射、自定义节点、生成草稿 |
| 设置 | 部分静态 | 持久化、重连生效、校验、回滚 |
| 显示开关 | 静态 | 与镜像/scrcpy 参数同步 |
| AI 助手 | disabled 占位 | 本期不做，保留入口 |

> 原型中所有 `data-toast` 按钮都视为「演示反馈」，不是已实现行为。

---

## 9. 状态覆盖清单

每个列表/视图至少实现：

- 空：无脚本、无运行、队列为空、无产物
- 加载：首屏 skeleton / 列表 loading
- 错误：接口失败、重试
- 离线：设备断开、镜像断开、WebSocket 断线
- 权限：未授权设备、无存储权限
- 运行：排队、运行、暂停、完成、部分通过、失败、停止
- 媒体：无录屏、录屏生成中、播放失败
- 表单：必填、格式错误、secret 脱敏、变量未定义

原型已覆盖：队列为空、空 AI 占位、离线设备不可选、运行多状态；其余待补。

---

## 10. P0 验收（开发门槛）

- [x] 队列顺序执行；完成后自动下一项；停止终止队列
- [x] 设备选择；离线提示；1080 以下设备抽屉
- [x] 弹窗 Esc 关闭；Tab 焦点在弹窗/播放器/查看器内循环
- [ ] 接口契约落地；运行/队列状态以服务端为准
- [ ] 设备连接/授权/断开/重连真实链路
- [ ] 失败策略（fail-fast / continue）与 partial 结果
- [ ] 录屏真实播放 + 节点截图真实产物
- [ ] 列表分页、搜索、空/错/加载
- [ ] 设置持久化与生效
- [ ] 焦点归还、完整键盘、读屏标签、对比度审计
- [ ] 明确最小窗口（建议 1080；低于则抽屉方案）

---

## 11. 响应式

| 宽度 | 行为 |
|---|---|
| >1440 | 完整三栏 |
| 1241–1440 | 左 218 / 右 352 |
| 1081–1240 | 左 206 / 右 330 |
| ≤1080 | 左栏隐藏；stage + 右栏；头部「设备」抽屉 |
| 编辑器 ≤1080 | 右侧栏隐藏（需补抽屉或明确不支持） |

最小窗口建议 **1080×720**；若产品要求更小，需要给编辑器右栏也补抽屉。

---

## 12. 可访问性

已做：
- `:focus-visible` 样式
- `prefers-reduced-motion`
- dialog `role="dialog"` / `aria-modal` / `aria-labelledby`
- Esc 关闭（视频 / 查看器 / 弹窗 / 设备抽屉 / 显示菜单 / 更多菜单）
- Tab 焦点闭环（弹窗 / 视频 / 查看器）

待补：
- 打开弹窗时聚焦首个可操作项，关闭后焦点归还触发按钮
- 表格/菜单/树的完整键盘操作
- 运行状态、队列状态、toast 的 `aria-live`
- 读屏标签（图标按钮、开关、运行进度）
- 颜色对比度审计（尤其 `--muted-2` 小字号）
- 焦点顺序与 skip link

---

## 13. 媒体 / 录制

- 录屏：scrcpy 录制 mp4/webm；后端存 artifact；前端 `<video>` + Range；封面取首帧。
- 节点截图：每步 pass/fail 后截图；产物列表按 step 关联；查看器支持键盘左右切换。
- 运行产物卡：截图缩略图 + 查看全部；录屏播放；日志下载。
- 录制转脚本：事件 → 节点映射；自定义节点模板；生成草稿后进入编辑器。
- 原型中的播放器/截图/转换均为 UI 模拟。

---

## 14. AI（本期不做）

保留位置与视觉，不实现：
- 生成脚本
- 分析失败
- 解释日志

接入时补：输入、流式输出、引用脚本/截图/日志、权限与隐私、失败兜底。不要为了占位先接半成品。

---

## 15. 原型限制

- 单文件 HTML，内联 CSS/JS；生产需组件化。
- 数据全部静态；无接口、无持久化（主题除外）。
- 部分按钮为 toast 演示。
- 录屏模拟；截图静态；AI disabled。
- 设备连接/授权、导入导出、分页、设置生效未实现。
- 只验证了 Chromium 1600/1280/1024；Safari/Firefox、触屏、缩放未验证。
- 无障碍仅基础；未做读屏/对比度审计。

---

## 16. 建议开发顺序

1. 组件化 + tokens + 路由骨架（控制台 / 脚本 / 运行 / 设置）
2. 设备连接 + 镜像（scrcpy/WebSocket）
3. 脚本 CRUD + 编辑器 + 变量
4. 运行引擎 + 队列状态机 + 运行详情 + 产物
5. 录制 + 转脚本
6. 设置持久化 + 列表分页/状态 + a11y 补齐
7. AI 预留（下一期）

---

## 17. 待拍板

- 最小窗口：1080 还是 1280？
- 队列默认失败策略：fail-fast 还是 continue？
- 运行暂停时计时是否累计？
- 录屏存储位置/保留天数/大小上限？
- 节点截图是全量还是仅失败步？
- 设备多选还是单选？当前原型为单选。
- AI 是否本期立项？不做则保持 disabled。
