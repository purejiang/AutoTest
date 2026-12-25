# AutoTest D0 契约冻结（v5.0, 硬冻结）

> 本文件是**唯一事实来源**。前端、后端、驱动、引擎、录制、报告各方向的实现必须严格对齐本文件；
> 如需变更，先向 Lead 提出"契约变更 + 理由"，由 Lead 改本文件（改完再改代码）。
> 冻结范围：错误码、DB 表结构、脚本 JSON（12 类节点）、驱动接口、运行事件、WS 三条通道、
> REST 端点清单、配置三级、录制事件与转换规则。冻结后新增字段只做**向后兼容扩展**。

## 0. 分层与目录（含文件归属）

```
backend/app/
  config.py            [Lead]  三级配置解析（default < file < db）
  db.py                [Lead]  SQLAlchemy engine/session、WAL、busy_timeout
  models.py            [Lead]  ORM 表（与 §2 一一对应）
  schemas.py           [Lead]  Pydantic（脚本/节点/目标）
  api_schemas.py       [Lead]  Pydantic（REST 请求/响应体）
  errors.py            [Lead]  ApiError + 错误码 + 异常处理器
  logs.py              [Lead]  统一 logger
  android/driver.py    [Lead]  Driver 协议 + 数据类 + FakeDriver（测试/联调）
  recorder/hooks.py    [Lead]  录制挂钩（注册表 + on_before_pointer/on_action）
  main.py              [be-core] 应用装配、路由注册、lifespan、静态托管
  deps.py              [be-core] 依赖注入（DB session、driver、service）
  services/
    device_registry.py [be-core] serial -> Driver 缓存 + 设备发现 + 占用表
    script_service.py  [be-core] 脚本 CRUD + 校验 + 导入导出
    settings_service.py[be-core] 设置读写 + 来源合并
  api/
    devices.py         [be-core] 设备/手动控制/截图/hierarchy/logcat/screenrecord
    scripts.py         [be-core] 脚本 CRUD
    settings.py        [be-core] 设置 + health + maintenance
    runs.py            [be-runner]
    recorder.py        [be-report]
    reports.py         [be-report]
    mirror.py          [be-media] 镜像 start/stop + WS
  android/
    adb.py             [be-driver] adb 封装（路径探测、exec、push/pull、设备发现）
    hierarchy.py       [be-driver] 层级解析/精简树/序列化
    selectors.py       [be-driver] Target -> 节点/坐标（含轮询等待）
    actions.py         [be-driver] 原子动作（click/swipe/key/text…）
    u2_driver.py       [be-driver] uiautomator2 实现
    screen.py          [be-driver] 截图/screenrecord
    scrcpy.py          [be-media] scrcpy server 推送/启动/视频 socket 解析
    getevent.py        [be-media] 物理录制 getevent 流解析
    touchmap.py        [be-media] 物理触摸坐标映射（旋转时间线+标定）
  mirror.py            [be-media] MirrorSession（每 serial 一个，帧广播/背压/静帧）
  runner/
    engine.py          [be-runner] 顺序执行、when/retry/on_fail/超时/三环保护
    context.py         [be-runner] 运行上下文（变量、seq、artifact、子脚本）
    executors.py       [be-runner] 12 类节点执行器
    controls.py        [be-runner] pause/resume/stop/step/run_from 状态机
  events.py            [be-runner] RunEventBus（seq 分配 + 落库 + 订阅）
  ws.py                [be-runner] /ws/runs/{id}
  recorder/
    session.py         [be-report] 录制会话（web/physical）、事件落库、转换脚本
    convert.py         [be-report] 手势分类 + 节点解析 + 低置信度标注
  report/
    builder.py         [be-report] 报告生成（zip: index.html/junit.xml/steps.json/screenshots/evidence/logs/network）
    templates/report.html [be-report]
  capture/
    collector.py       [be-report] RunCollector / CaptureSource（运行级采集编排）
    sources/
      logcat.py        [be-report] logcat 采集（运行期 + 手动）
      network.py       [be-report] 域名抓包（stdlib 代理，不抓正文）
      device_state.py  [be-report] 设备存储/当前网络/电量只读采样
    logcat.py          [be-report] 兼容 shim（re-export sources.logcat）
    network.py         [be-report] 兼容 shim（re-export sources.network）
frontend/src/
  main.ts / App.vue / router/index.ts / navigation.ts / layouts/AppLayout.vue / composables/useTheme.ts [fe-core]
  api/client.ts / api/<域>.ts / api/useRunEventsWs.ts / api/useRecordingEventsWs.ts [fe-core]
  types/api.ts                          [Lead]
  stores/ composables/ lib/              [fe-core 共享层；lib/h264|webcodecs|mirrorWs 归 fe-mirror]
  features/console|devices|scripts|runs|recorder|settings/** [fe-core]
  features/mirror/**                    [fe-mirror] 镜像画布/WebCodecs/输入映射/录制工具条
  styles/index.css                      [fe-core] 设计 token + shell + Element Plus 覆写
frontend-react/  v0.1.3 React 冻结备份（不参与构建，仅回滚/对照）
```

**写作用域纪律**：只改自己名下的文件。需要改别人文件 → 发消息给 Lead。需要加依赖 → 发消息给 Lead（禁止自己 `uv add` / `npm i`）。
共享内核（config/db/models/schemas/api_schemas/errors/logs/driver/hooks/types）由 Lead 维护，**不要重写**；发现契约缺陷 → 报告 Lead。

**测试要求**：每个后端队员在自己范围内写 pytest（`backend/tests/test_<域>_<模块>.py`，命名不冲突），
全部用 FakeDriver / 假 socket / tmp_path，**不依赖真机**；`uv run pytest` 全绿才算完成。
前端 `npm run typecheck` 通过；页面用 mock 数据可渲染。

## 1. 错误码与响应信封

成功：直接返回资源 JSON（列表返回 `{"items": [...], "total": n}`）。
失败（所有 4xx/5xx，含 422）：
```json
{"error": {"code": "NOT_FOUND", "message": "script not found", "details": {}}}
```
| code | HTTP | 场景 |
|---|---|---|
| INVALID_ARGUMENT | 400 | 参数非法（如 point 缺坐标、同时给 x 和 nx） |
| VALIDATION_ERROR | 422 | Pydantic/脚本校验失败，details.errors 为逐项错误 |
| UNAUTHORIZED | 401 | 配置了 token 但未带 |
| NOT_FOUND | 404 | 资源不存在 |
| CONFLICT | 409 | 运行中重复启动、录制中被抢占 |
| DEVICE_UNAVAILABLE | 503 | adb 未就绪 / 设备离线 |
| DEVICE_BUSY | 409 | 设备被其他运行/录制占用 |
| SCRCPY_FAILED | 502 | 镜像启动或协议失败 |
| UNSUPPORTED | 400 | 当前平台/浏览器/设备不支持 |
| INTERNAL | 500 | 未预期异常（日志带上下文） |
| APP_ESCAPED | — | 运行期边界错误（step_results.error / run.error，非 HTTP）：前台不在允许集合且 strict 或 auto 未命中规则；details.reason ∈ unexpected_package / no_rule_matched / probe_failed |
| POPUP_UNHANDLED | — | 运行期边界错误：规则命中但未完成；details.reason ∈ rule_exhausted / run_limit_exceeded / target_not_found / target_ambiguous / verify_failed / probe_failed / too_many_suspends |

## 2. DB 表（SQLite，WAL，短事务，busy_timeout=5000）

时间字段统一 ISO8601 UTC 字符串，写库用 `models.now_iso()`。
表结构以 `backend/app/models.py` 为准——runs/step_results/run_events/artifacts/recordings/
recording_events/reports，索引见 models.py。

**v0.2.8 起脚本与配置不存 DB：**
- 脚本 = `<scripts_dir>/<id>.json`（默认 `~/.autotest/scripts`，`runtime.scripts_dir` / `AUTOTEST_SCRIPTS_DIR` 可改），
  文件内容 `{id,name,notes,source,origin_recording_id,schema_version,created_at,updated_at,data}`；
- **归属 / 启停信封字段（v0.4.0，全部可选、additive）**：`project_id`（所属项目 id；缺失 / null / 指向已不存在
  的项目 = 未归类）、`enabled`（只有显式 `false` 才是禁用；缺失 / 其他值按启用）、`disabled_reason`（禁用原因，
  ≤500 字，启用时清空）。它们是「本机库状态」，**不进 `data`**：导出 / 导入的是脚本本体，导入的脚本默认
  「未归类 + 启用」；复制继承 `project_id` 且一律启用；回收站恢复原样保留；
- 项目注册表 = `<scripts_dir>/.projects.json`：`{"schema_version":1,"projects":[{id,name,color,notes,
  created_at,updated_at}]}`（见 §7.8）。点开头的文件不是脚本，脚本枚举一律跳过；
- 配置 = `~/.autotest/config.json`（见 §11）；
- `scripts` / `settings` 两张表只作为旧库迁移来源：启动时 `migrate_db_scripts_to_files()` /
  `migrate_db_settings_to_file()` 写入文件后清空表；文件已存在时不覆盖。
状态枚举：
- run.status：`queued|running|paused|stopping|succeeded|partial|failed|aborted|stopped|interrupted`
  - `partial`（部分通过）：运行正常跑完，存在失败节点但都按 `on_fail=continue/goto` 或子脚本 `handled` 处理；`Run.error` 保留最后一次已处理错误并带 `handled=true`，节点仍为 `failed`。
- step_results.status：`passed|failed|skipped|error`
- recording.status：`recording|paused|stopped`
- artifact.kind：`screenshot|video|logcat|hierarchy|report|screenrecord|network|device_state|metrics`（`metrics` 为 v0.5.1 additive）
- 失败节点会按需写两类证据 artifact（`step_result_id` 关联）：
  - `kind=logcat`：节点失败时的活跃 logcat 采集尾部（未开启采集则跳过，不额外等 adb dump）；
  - `kind=network`：节点开始时间窗内的域名记录（需网络抓包处于活跃状态）。
  当 run 自己启动了全量采集时，节点切片与运行级 artifact 重叠，**不再重复写**节点文件；
  由运行级 artifact + 报告时间线按节点时间窗归类。采集来自手动/别的 run 时才写节点切片，
  `meta.derived=true`、`meta.capture_owner="manual"`。两种情况下都不会额外 adb dump/重新抓包。
  - 运行级 `kind=device_state`：只读采样运行级 JSONL（见 §7.3/§7.5）；节点失败时在运行文件中追加
    `trigger="step_fail"` 样本（带 `step_id/node_address/step_result_id`），不另写节点切片；仅当
    run 未拥有设备状态采集且全局+脚本开关均开启时，才即时采样并写 `reason=step_failure` 的节点切片。
  - 采集器在运行结束收尾后发 `capture_summary` 事件；手动/运行采集互不抢占，run 结束只停本 run 的采集。

### 2.1 v0.2 数据库与来源字段（不兼容 v0.1.x）

- **旧数据库不支持**：v0.2 使用新库，不做 ALTER TABLE / 回填 / 旧数据迁移。`init_db()` 建表后执行
  schema guard：若 `scripts` 表缺少 `origin_recording_id` 列，抛 `IncompatibleDatabaseError`（RuntimeError
  子类），提示用户**先备份**，再移走/删除 `~/.autotest/data`（或自定义数据目录）下的旧库；绝不自动修改/删除数据。
- `scripts.source` 五值：`manual | mirror | physical | imported | restored`（旧 `recorded` 不再支持）。
  - `manual`：手写/新建；`imported`：导入；`mirror`：web 镜像录制转换；`physical`：物理触摸录制转换。
- `scripts.origin_recording_id`：`String(64)`、nullable、**软关联**（无 FK）。录制删除后仍保留，便于溯源；
  v0.2 不新增 `source_detail`。
- `Recording.mode=web` → 转换脚本 `source=mirror`；`mode=physical` → `source=physical`。
- 删除脚本时清空指向它的 `recordings.script_id`（录制本身与事件保留）；删除录制时保留脚本的
  `source` / `origin_recording_id`。脚本文件丢失但历史运行仍有 `script_snapshot` 时，可用
  `POST /api/scripts/restore-from-run` 恢复。

## 3. 脚本 JSON（schema_version=1，唯一数据文件格式）

结构校验用 `app.schemas`（Lead 已写，12 类节点 params 见其模型定义）；语义校验（id 唯一、
goto 目标、sub_script 存在性 warning）用 `schemas.validate_script()`。

- `variables`：`{name: str}`，脚本级**固定参数表**；创建运行时可被请求 `variables` 覆盖（只影响这一次运行，
  且只能改已声明的键；未声明 → `VALIDATION_ERROR`）。
  变量分三层（L0 根变量 / L1 主脚本变量 / L2 子脚本变量），只允许通过引用逐层传递：
  - **L0 根变量**：`~/.autotest/variables.json`（`AUTOTEST_VARIABLES` 可覆盖路径），控制台「根变量」
    表单编辑；`GET/PUT /api/variables`。根变量**不自动进入参数表**；主脚本变量默认值/运行参数值里
    用 `{{name}}` 显式引用。根变量之间可互相引用（同层），必须无环、无未知引用。
  - **L1 主脚本变量**：脚本 `data.variables` 就是本次运行的固定参数表。创建运行时解析
    （引用源 = 根变量 + 参数表，同名时参数表优先），解析后的完整表写入 `runs.variables`；执行与历史
    展示都用这份冻结值。节点字段只能引用本脚本变量表；根变量名未在表中声明时，节点里保留字面量并 warn。
  - **L2 子脚本变量**：进入 `sub_script` 时，子上下文只包含子脚本自己的 `variables` +
    `sub_script` 节点的 `variables` 显式映射（映射值先在父表插值，优先级最高）；原始值为空字符串的
    映射项视为“不传”，回退子脚本默认。子脚本不继承父脚本变量，也不读取根变量；嵌套子脚本需要逐层显式映射。
  - **同名遮蔽**：脚本变量优先于根变量，因此**建议根变量统一加 `root.` 前缀**（如 `root.account`）。
    同名且脚本默认值写 `{{同名}}` 会被判为自引用，前后端错误提示会建议给根变量换名。
  变量值自身允许引用其他变量，且支持**字符串内嵌引用**：例如 `{"base":"alice","full":"nice {{base}}"}` 会把
  `full` 解析为 `nice alice`；多引用、`{{ base }}` 带空格、值里再引用其他值都支持。解析只在变量值层面
  递归进行；未知引用保留 `{{name}}` 字面量，根变量/参数表里作为校验错误阻止保存/启动；**自引用/循环引用是
  非法输入**：运行参数弹窗会直接提示并阻止开始，`POST /api/runs` 返回 `VALIDATION_ERROR`（循环链如
  `name → name`）。节点字段插值仍保持**单遍替换**，避免把用户文本里的 `{{...}}` 无限展开。
  节点字段插值（`{{name}}`，变量名 `[A-Za-z0-9_.-]+`）作用范围：
  - 所有 target 的 `value`（click / long_click / swipe / drag / wait / assert / when 条件）；
  - `input.text`、`input.target.value`；`app.package|activity`；`shell.command`；`assert.value`；
    `sub_script.script_id|variables 的值`；`screenshot.name`；`when` 里 app 条件的 package/activity。
  - **不插值**：target 的 `point.x/y`、`index`、`by`、`key/keycode`、节点 name/description/tags、
    `on_fail.target_id`、wait 的时长等数字/枚举字段。
  未知变量（未声明且未覆盖）运行时原样保留并 emit 一条 `log` warn。
  前端编辑器对上述可插值字段提供「{{ }}」变量选择器（插入到光标处），并在节点用到未声明变量时提示；
  输入框内的 `{{name}}` 显示为**内联标签**（变量名 + `×` 删除按钮），底层值仍是原始字符串，保存/复制/接口
  格式不变。脚本设置里的变量值输入框可引用“根变量 + 同表其他变量”；运行参数弹窗的值输入框可引用
  “根变量 + 本次参数表其他值”；节点字段只列本脚本变量。
  运行参数弹窗只列脚本声明的固定参数表，不能临时增删/改名变量；按脚本记忆的上次运行参数仍在
  浏览器 `localStorage`（key 前缀 `autotest.runVars.v1.`），根变量不再存浏览器 localStorage。

- `required_variables`：`[name]`，必填参数名单；名字必须在 `variables` 里（保存/校验报错，重复也报错）。
  创建运行前对**解析后的参数表**校验：值为空或纯空白 → `VALIDATION_ERROR`，details 带
  `missing_required`，不占用设备、不创建 Run。创建运行还会**递归预检 sub_script 调用树**：用父脚本
  解析后的参数表插值映射值，任何启用的子脚本必填参数为空 → `VALIDATION_ERROR`，details 带
  `missing_sub_script_required`（含调用路径），同样不创建 Run、不占设备。子脚本进入执行前仍会兜底
  校验（手工改文件/运行中改脚本时）。前端脚本设置的每个变量有「必填」开关；运行参数弹窗标出
  「必填」并在为空/空白时禁用「开始运行」。

- 存储位置：脚本 JSON（含 steps）是**文件**，`<scripts_dir>/<id>.json`；DB 只存运行记录和
  `runs.script_snapshot`（运行时的脚本快照，改脚本不影响历史记录）。
- 子脚本内部节点的 `step_results.output.sub_script` 带
  `{parent_step_id, parent_path, depth, script_id, script_name}`：节点 id 只在单个脚本内唯一，
  `parent_path` 是从 root 起的 sub_script 节点 id 链（不含本节点），前端/报告据此区分不同脚本的
  同名节点并缩进到正确层级；旧运行缺该字段时按 `(depth-1, parent_step_id)` 回退。
  `sub_script_started` 事件带子脚本完整步骤计划（含调用节点路径 `node_path` 与每个计划节点的 `address`），
  前端据此展开未执行节点。
  运行进度只统计非 `sub_script` 的叶子节点（含子脚本内部节点），不把容器节点算入分母。
- **运行内节点地址**：持久化的 `step_results.output.node_address`（以及 step 事件、子脚本计划的
  `node_address/address`）是从 root 起的 1-based 位置链：root 节点 `1`/`2`，子脚本第 12 个子节点
  `2-12`，三层 `2-3-1`，四层 `2-3-1-4`。它只用于展示/产物命名，不写回脚本 JSON；
  `step_results.step_id` 仍是原始 `id`，`goto/run_from/深链` 继续使用它。旧运行没有该字段时，
  前端/报告按 `step_index + 树层级` 计算同样格式。产物名统一为
  `<address>_<step_id>_<名称>`（失败截图/日志加 `-fail` 后缀），允许中文。
- Target 匹配：先按显式 `by` 匹配；`by=resource_id` 始终按**本地 ID**匹配（`com.a:id/btn` 与
  `com.b:id/btn` 都规范为 `btn`，同一 SDK 可跨宿主包复用）。不存在完整 ID 精确模式；
  `android:id/button1` 这类系统命名空间保留完整形式，避免和 App 自己的同名 ID 混淆。
  `executors` 的选择器降级路径同样支持。
  读取旧脚本时在内存里把完整 ID 规范化为本地 ID（不立刻改写文件）；保存/更新时落盘。
  一次性迁移工具：`python scripts/migrate_resource_ids.py --apply`（默认预览，会备份到
  `scripts_dir/.resource-id-migration-<时间戳>/`）。
- 节点公共字段：id/name/type/description/enabled/when/timeout_ms/delay_before_ms/delay_after_ms/
  retry/on_fail/screenshot_on_fail/rerun_safety/tags/params。
- 父子脚本配置边界：父脚本 `settings`（默认重试/停顿/失败策略/失败截图/默认超时）只作用于本脚本节点；
  子脚本内部节点使用子脚本自己的 `settings`，不会继承调用方脚本默认。父脚本里的 `sub_script` 节点
  `retry/delay_before_ms/delay_after_ms/timeout_ms/on_fail/screenshot_on_fail/when/enabled` 作用于
  **整段子脚本调用**（`retry` 会让子脚本从第一步重跑，运行时不受 `rerun_safety` 保护）；运行级 logcat/
  域名采集按根脚本设置挂载，子脚本的采集开关在嵌套调用时不会重新挂载。
- 运行采集/截图脚本三态开关：`settings.logcat`、`settings.network_capture`、`settings.device_state`、
  `settings.screenshot_on_fail`、`settings.screenshot_each_step` 均为 `TriState = "follow" | "on" | "off"`，默认 `"follow"`。
  **向后兼容**：旧布尔 `true → "on"`、`false → "off"`、`null`/缺失 → `"follow"`。
  运行期有效值由「全局默认」解析：`follow` 取全局默认（`capture.logcat_auto_attach`、`capture.network.enabled`、
  `capture.device_state.enabled`、`engine.screenshot_on_fail`、`engine.screenshot_each_step`），`on`/`off` 覆盖全局默认；
  例外：`capture.network.mode != domain` 时 `network_capture` 强制不可用；手动采集工具仍受全局开关约束。
  根脚本设置决定整次运行采集，子脚本开关不重复挂载。
- 节点停顿 `delay_before_ms` / `delay_after_ms`：动作之外的节奏停顿，不计入节点超时。
  **0 = 跟随脚本默认**（`settings.default_delay_before_ms` / `settings.default_delay_after_ms`，默认 0 即不停顿），
  **非 0 = 该节点自定义**（覆盖默认，不叠加）。录制转换把真实操作间隔还原进节点 `delay_before_ms`
  （这些值 >0 即自定义），生成脚本的 `settings.default_delay_*` 固定写 0，所以录制回放节奏不受默认停顿影响。
- 回放节奏口径 `settings.timeline_mode`（`gaps` | `anchored`，默认 `gaps`）：
  - `gaps`（手写/旧脚本）：执行前整段 `sleep(delay_before_ms)`；节点自身执行与记账耗时**不在**间隔内，
    会逐步累积滞后（真机实测 ≈188ms/步，248 步 ≈46s，表现为「前几步对、跑着跑着就不对」）；
  - `anchored`（录制转换生成）：`delay_before_ms` 表示「**上一动作起点 → 本步动作起点**」的最小间隔。
    引擎以最后一次动作开始执行的活跃时刻为锚，等待 = `max(0, 间隔 − 已流逝)`；执行耗时被后续等待吸收，
    不累积。某一步特别慢只影响该步（输出 `late_ms`），下一步立即回到节奏，不会连点。`run_from` / `goto`
    跳转后以目标节点为新锚，不会为对齐绝对时间而空等。锚在**每次 attempt** 开始时刷新（retry 后不连点）；
    disabled / when 不满足的节点不更新锚。`delay_after_ms` 仍生效，但会被下一节点的锚定等待吸收。
  - 录制转换的间隔按「动作起点」（`created_at − duration_ms`）计算，长按/滑动的手势时长不会多算进等待；
    单次间隔上限取设置 `recording.gap_cap_ms`（默认 60000ms，旧实现硬截 15s），超限截断并在节点
    `description` 与转换 `warnings` 注明。
  - anchored 下步骤 `output.schedule = {gap_ms, wait_ms, late_ms, interval_ms}`（仅 `passed` 分支写入，
    失败/skipped 分支不写入）；`late_ms ≥ 1000` 时发
    `step_late` 运行事件（含 `step_id / late_ms / gap_ms / anchor_step_id`，5s 内不重复报）。
- 失败处理顺序（与 UI 文案一致）：
  1. `when` 条件：`require` 不满足 → 节点直接 failed，**不重试**；`optional` 不满足 → skipped。
  2. 动作异常：可重试且已有重试次数未用完 → 等待 `interval_ms` 后重试同一动作；`retry.count` 是
     **额外重试次数**（1 = 最多执行 2 次）。断言失败、when 不满足、运行被停止、**所有节点超时**
     （含执行线程在 200ms 内退出的普通 `STEP_TIMEOUT`）都属于不可重试：动作可能已经注入，重试会重复
     点击/滑动；需要继续/跳转请显式配置 `on_fail`。
  3. 重试用尽 / 不可重试 → 节点 failed。
  4. `on_fail`（节点优先，其次脚本 `settings.on_fail`）：`abort` 中止整个运行 / `continue` 继续下一
     节点 / `goto` 跳到目标节点（重入会重置目标及之后节点的重试计数）。
  5. `screenshot_on_fail`：节点开关为真 **且** 脚本 `settings.screenshot_on_fail` 解析后为真（follow 取 `engine.screenshot_on_fail`）才保存截图。
     失败截图会把「本来要点哪」画上去：目标/起终点是 `by=point` 时会圈出坐标（见 §「截图标注」）。
     子脚本容器因内部节点失败而失败（错误码 `SUB_SCRIPT_FAILED`）时，失败截图与失败现场
     （logcat/域名）只由内部失败节点记录，容器不重复保存；容器错误消息只标明失败节点
     （`sub script <id> failed at step <step_id>`），完整错误留在内部节点结果里。
  5b. `settings.screenshot_each_step`（三态，默认 follow 取 `engine.screenshot_each_step`=false）：每个**通过**节点执行完补拍一张截图，
     与失败截图/`screenshot` 节点互不重复（`screenshot` 节点不补拍）。截图写入该节点产物
     （`artifacts` 行 `step_result_id` 指向该步，运行详情「节点证据」可见），步骤 `output`
     追加 `screenshot_artifact_id`。代价：每步多一次 screencap（真机 0.2~0.4s，无线 ADB 更慢）；
     anchored 节奏下耗时会被下一次等待吸收，不累积滞后。
  5c. **截图标注**：三处截图（录制事件截图 / 逐节点截图 / 失败截图）落盘前都会把操作位置画上去：
     点按画红圈 + 十字准星（白描边保证深浅背景都可见），滑动/拖拽画起点红圈 + 终点蓝圈 + 连线。
     坐标就是设备当前方向像素，直接按原图落点绘制；标注失败（图片损坏/Pillow 异常）时保留原图，
     不影响录制与运行；`< 8px` 的占位图不画。截图 artifact `meta.annotated=true` 表示已标注。
  6. 子脚本传播：子脚本内部有失败节点但**没有中断**（失败节点按 `on_fail=continue/goto` 处理，
     子脚本跑到最后）时，父级 `sub_script` 节点仍记为失败（`SUB_SCRIPT_FAILED`，
     `error.handled=true`，消息 `sub script <id> completed with N failed step(s)`），但父脚本
     不再中止，后续节点照常执行；运行最终状态为 `partial`（没有未处理失败时），而不是 failed。
     子脚本内部真正 `abort` 中断时，父级仍按父节点 `on_fail`（默认 abort）处理；父节点显式设置
     `on_fail` 时以显式配置为准。节点级 `on_fail=continue/goto` 同样让该失败计入
     `handled_failed_steps`，运行状态为 partial。
     保护环错误 `TOTAL_TIMEOUT` / `MAX_STEPS_EXCEEDED` 例外：它们始终是 run 级终止，不会被父级
     `on_fail=continue` 或子脚本 `SUB_SCRIPT_FAILED` 转换吞掉。
  节点 `retry=null` 表示继承脚本默认；节点 `retry={count:0}` 表示显式不重试；脚本
  `settings.retry=null` 表示默认不重试。旧字段 `defaults.retry` 在读取/落盘时折叠进
  `settings.retry`（`ScriptData` validator + `script_service`），不再作为第二个来源。
  `rerun_safety` 只用于手动「从该节点重跑」的安全判断，不参与运行时失败处理。
- 新建脚本初值：`POST /api/scripts` 建空脚本时，`create_script` 会把 `engine.default_delay_before_ms` /
  `engine.default_delay_after_ms` / `engine.default_on_fail`（设置页 → 执行 → 运行节奏）写进脚本
  `settings`；传入的 data 已显式带这些字段时（导入/模板/复制）不覆盖。这是**只写一次初值**，
  运行时不做第三层兜底，所以全局值改动不会影响已有脚本与录制脚本。
- 脚本 `settings.default_rerun_safety`（safe/stateful/destructive）：新建节点的 `rerun_safety` 初值，
  只影响之后新增的节点；已有节点保持自己的值，不参与运行时继承。
- 运行边界 `settings.boundary`（v0.4.3，可选；缺省等价 `mode="off"`，旧脚本解析结果不变）：
  ```json
  {"mode": "off|strict|auto", "allowed_packages": ["com.example.game"],
   "max_handled_per_run": 10,
   "rules": [{"id": "allow-notification",
              "when_package": ["com.android.permissioncontroller"],
              "when_text_any": ["发送通知", "允许通知"],
              "dismiss": {"type": "click", "target": {"by": "text", "value": "允许"}},
              "max_per_run": 1}]}
  ```
  - `mode`：`off` 不检测（不增加设备调用、不发事件）；`strict` 前台不在 `allowed_packages` 即失败；
    `auto` 先按规则处理，处理不了/未命中规则即失败。
  - `allowed_packages`：精确包名列表，`mode != off` 时必须非空；最多 50 项，空白/重复报校验错误。
  - `max_handled_per_run`：1..100，默认 10；`auto` 本次运行成功处理弹窗的总次数上限。
  - `rules`：最多 50 条；`strict` 下配置了规则给 warning（不生效）。
    - `id`：必填、脚本内唯一，`^[A-Za-z0-9_-]{1,64}$`。
    - `when_package`：非空精确包名列表（≤20 项、不重复），匹配当前前台包名。
    - `when_text_any`：字符串列表（≤20 项、非空不重复）；当前层级树中任一可见节点的 `text` 或
      `content_desc` 包含任一子串即命中（大小写敏感；不支持 `{{}}` 插值）；`when_package` 含
      `allowed_packages` 中的包（应用内规则）时必填，其余情况可选。
    - `dismiss`：二选一 `{"type":"click","target":{"by":"text|resource_id|content_desc","value":"..."}}`
      （禁止 point/xpath 与非零 index；resource_id 按本地 ID 归一化）或 `{"type":"key","key":"back"}`。
    - `max_per_run`：1..20，默认 1；同一规则本次运行成功处理的次数上限。
  - **作用域**：边界是运行级安全策略，取根脚本的 `settings.boundary`，贯穿整次运行（含所有 sub_script
    子/孙脚本）；子脚本单独运行才用自己的配置。这是对“子脚本用子脚本自己的 settings”的显式例外。
  - 校验：结构/范围/正则由 Pydantic 校验；`validate_script` 追加语义错误（非 off 缺 allowed_packages、
    空白/重复包名与规则 id、应用内规则缺 when_text_any 等）；`strict` 配 rules 给 warning
    `boundary_rules_ignored`。保存/运行前都会校验，校验器始终是最终依据。
- Target：`{"by": "...", "value": "...", "index": 0}` 或 `{"by": "point", "x": 540, "y": 1200, "source_screen": [1080, 2400]}`；
  `resource_id` 的 value 只保存本地 ID（`android:id/...` 保留命名空间）。
- 跨设备坐标：`by=point` 的 `source_screen: [width, height]` 可选，表示录制/拾取时的设备分辨率；
  运行时按当前 `driver.info().screen_width/height` 换算（`x' = round(x * target_w / source_w)`，y 同理，
  clamp 到目标屏幕），同一分辨率时不变。无该字段的旧脚本保持绝对像素。
  `swipe`/`drag` 的 `from`/`to` 各自可带 `source_screen`；`path` 采样点用节点级 `source_screen`。
  录制转脚本默认 `element`（元素优先）；元素不可用时回退到带源分辨率的 point。
- `source` / `origin_recording_id` / `project_id` / `enabled` / `disabled_reason` 是资源元数据（见 §2 / §2.1），
  不属于脚本 JSON（`data`）。
- when：`null` 或一个新的条件树对象；**不接受** v0.1 的 `when.target/state` 结构。
  ```json
  {"mode": "require|optional", "timeout_ms": 0, "poll_interval_ms": 350,
   "condition": {"type": "target", "target": {"by": "text", "value": "登录"}, "state": "visible"}}
  ```
  `timeout_ms` ≥ 0（0=只求值一次）；`poll_interval_ms` 50..5000（默认 350）。
  `require` 不满足 → 节点失败 `WHEN_NOT_MET` 并走 on_fail；`optional` 不满足 → `skipped`（reason=`when_not_met`）。
  condition 是带 `type` 判别字段的递归树（v0.2 实现以下 5 类，变量/设备条件留给后续版本扩展）：
  - `target`：`{type, target, state: visible|gone}`；`point` 不能作为可见性条件（校验报 error）。
  - `app`：`{type, package, activity?, state: foreground|background}`；activity 支持全名或 `.MainActivity` 简写。
  - `time`：`{type, start: "HH:MM", end: "HH:MM", days: [1..7]}`；宿主本地时区，1=周一、7=周日；
    `start > end` 表示跨午夜，`days` 指窗口开始那一天（如周六 01:00 仍属于「周五 22:00-06:00, days=[5]」）；
    `start == end` 表示全天。
  - `group`：`{type, op: and|or, items: [...]}`，至少 1 项、至多 50 项。
  - `not`：`{type: "not", item: <condition>}`，单项取反。
  - `group`/`not` 嵌套 ≤4 层（叶子不计层）。
- 断言失败走 on_fail 但**不重试动作**；sub_script 嵌套 ≤5；click 类 target 解析失败→可重试。

## 4. 驱动接口（`app/android/driver.py`，Lead 已写）

同步接口。所有注入动作的录制钩子由 **API 层**调用，驱动层不感知录制。
- `HierarchyNode`：精简树（class_name/text/resource_id/content_desc/package/bounds/clickable/enabled/visible/children）。
- `get_driver(serial) -> Driver` 由 `services/device_registry.py` 缓存；`serial=None/"auto"` 取唯一在线设备。
- `FakeDriver`：内存假设备（假层级树 + 调用记录 + 可编程 shell），供引擎/前端联调与单测，不依赖真机。
- u2 实现（be-driver 的 u2_driver.py）必须满足同名语义；`clear_text` 用 adb 批量 keyevent（不等界面空闲）。
- **文本输入同样 adb first**：ASCII 走 `adb shell input text`（空格转 `%s` + shell 转义）；非 ASCII 用无障碍
  ACTION_SET_TEXT（u2 `set_text`）。u2 `send_keys` 是「写剪贴板 + 注入 Ctrl+V」，部分机型/游戏输入框上粘贴
  不生效、Ctrl+V 被当普通按键只输入一个 "v"（实测），不能作为唯一路径。
- **注入一律 adb first**（click/swipe/long_press/drag/key）：u2 注入 RPC 在 Unity/常驻动画界面上会同步等
  「界面空闲」约 10s，点击已生效但节点会先被 8s 节点超时判失败；`adb shell input` 不等空闲（实测 ~0.1s），
  失败才回落 u2。
- `app_clear` 清完数据会自动 `pm grant` 该应用声明的运行时权限（通知/存储/相机…），避免下次启动弹系统
  授权框挡住脚本；另有 `app_grant` 驱动方法/`app grant` 节点动作单独授权（不改数据、不启动应用）：
  读 `dumpsys package` 的 runtime permissions 后逐个 `pm grant`，best effort，失败项跳过。

## 5. 运行事件（run_events.type）

| type | payload 关键字段 |
|---|---|
| run_started | {script_id, script_name, device_serial, total_steps} |
| run_state | {status, step_index?} |
| when_started | {step_id, mode, timeout_ms, poll_interval_ms, condition_summary} |
| when_result | {step_id, mode, met, waited_ms, condition_summary} |
| step_started | {step_id, name, type, index, attempt, node_address?, sub_script?} |
| step_finished | {step_id, status, duration_ms, attempts, node_address, error?, output?, when?, sub_script?} |
| sub_script_started | {step_id, node_path?, node_address?, script_id, script_name, steps: [{id,name,type,address?}]}（进入子脚本时先广播完整计划，前端展开未执行节点；node_path 是调用节点从 root 起的 id 链，node_address 是运行内层级地址） |
| step_skipped | {step_id, reason: when_not_met\|disabled\|after_fail, node_address, when?} |
| step_retry | {step_id, attempt, error} |
| assert_result | {step_id, kind, passed, detail} |
| log | {level, message} |
| screenshot | {artifact_id, step_id, node_address?, name, captured_at?}；`captured_at` 为 v0.5.1 additive，取 `driver.screenshot()` 返回后的 UTC ISO ms |
| run_paused | {reason: user, at_step_id} |
| run_resumed | {resume_kind: hot, warnings: []} |
| manual_intervention | {kind, payload} |
| run_finished | {status, duration_ms, passed_steps, failed_steps, skipped_steps, handled_failed_steps, unhandled_failed_steps} |
| error | {code, message, step_id?, details?} |
| popup_detected | {step_id, node_address, package, activity, rule_id\|null, matched_text?}；检测到越界或规则命中时发一次（pending 阶段同签名去重） |
| popup_handled | {step_id, node_address, rule_id, package_before, package_after, activity_after, action, duration_ms, rule_handled_count, run_handled_count}；验证通过后发 |
| boundary_violation | {step_id, node_address, code, reason, package?, activity?, rule_id?, artifact_id?}；终止前发；随后现有 error 事件带同一错误码/详情 |
| capture_summary | {run_id, serial, channels: {logcat: {started, artifact_id, lines, started_at, ended_at, path, size, error}, network: {started, artifact_id, record_count, domain_count, started_at, ended_at, path, size, error}, device_state: {started, artifact_id, samples, started_at, ended_at, path, size, error}, metrics: {started, artifact_id, samples, app_fps_samples, mirror_fps_samples, started_at, ended_at, path, size, error}}（v0.5.1 追加 `metrics` 通道）, errors: [{source, message}]}；运行采集器 shutdown 结束时必发（即使全部通道未启用或失败）；仅观测，不改变 run 终态 |
| report_failed | {code, message}；运行结束自动生成报告失败时发；不改变 run 终态，run_finished 仍照常发出 |
seq：同一 run 单调递增，由 `SELECT MAX(seq)+1` 在短事务内分配，`(run_id, seq)` 唯一约束兜底（冲突重试≤3）。
WS 订阅者从内存 pubsub 收实时事件；断线用 `?since_seq=n` 从 DB 补。

**when 可观测性（v0.2）**
- 事件顺序：成功 → `when_started → when_result → step_started → step_finished`；
  optional 不满足 → `when_started → when_result → step_skipped`；
  require 不满足 → `when_started → when_result → step_finished(failed, error.code=WHEN_NOT_MET)`。
- `when` 对象：`{met, waited_ms, condition_summary}`。条件节点的 `step_results.output.when` 必带该对象，
  `step_finished` / `step_skipped` payload 也带可选 `when`；无条件节点输出与 payload 不出现 `when`。
- `WHEN_NOT_MET` 的 `error.details.when` 同样带该对象。
- `duration_ms` 仍只统计动作（when 等待不算）；等待时长只记在 `when.waited_ms`（活跃时长口径，paused 不计）。

**步骤分段计时 `output.timing`（additive，不改 DB 表）**
- 非 `skipped` 的 `step_results.output.timing` 固定为
  `{before_wait_ms, exec_ms, after_wait_ms, exec_ended_at}`；`skipped` 节点不写 `timing`。
  不新增 DB 列、不改 `step_results.duration_ms` 与 `step_finished` 事件的既有语义，`steps.json` 随
  `step_results.output` 原样带出。
- `before_wait_ms`：首次 attempt 前 `delay_before_ms` 的**实际睡眠活跃耗时**（`sleep_interruptible`
  前后 `active_elapsed_ms()` 差值，扣暂停）；不含 `when` 等待（见 `when.waited_ms`）与 retry 间隔
  `retry_interval`（`delay_before` 只在首次 attempt 前执行一次）。在进入 `delay_before` 之前失败
  （如 `when` 不满足、总超时保护环）的节点为 `0`。
- `exec_ms`：恒等于该行的 `duration_ms`（最后一次 attempt 的活跃执行耗时，含 Boundary Guard
  处置与重跑，扣暂停）。
- `after_wait_ms`：`passed` 后 `delay_after_ms` 的实际睡眠活跃耗时（同样扣暂停）；失败路径
  （含 `on_fail` handled 的 failed）为 `0`。
- `exec_ended_at`：最后一次 attempt 动作结束、`delay_after` 开始前的 UTC ISO ms **墙钟**时间；
  无 `delay_after` 的失败路径取写库时刻（`ended_at` 同基准，故 `exec_ended_at ≤ ended_at`）。
  由此墙钟区间严格分段：`[started_at, exec_ended_at]` 为执行段（含执行期暂停墙钟），
  `[exec_ended_at, ended_at]` 为后置停顿段（含后置停顿期暂停墙钟），`exec_ended_at - started_at` 与
  `exec_ms` 仅相差执行期间的暂停墙钟。前置等待区间在图上对应两步之间的空隙
  `[上一步 ended_at, 本步 started_at]`（内含 `delay_before`、首步前的 `when` 等待及上一步写库后的
  截图/证据收尾）。

## 6. WebSocket（FastAPI 原生 WebSocket，路径挂在根，不走 /api）

### 6.1 `/ws/runs/{run_id}?since_seq=0`
连接后先发 `{"kind":"state","run_id":1,"status":"running","last_seq":12}`，然后补发 since_seq 之后的历史，再实时推送。
事件帧：`{"kind":"event","seq":13,"type":"step_started","ts":"ISO","payload":{}}`。
client→server：`{"kind":"ping"}`→`{"kind":"pong"}`；`{"kind":"ack","last_seq":13}`（仅记 meta）。

### 6.2 `/ws/mirror/{serial}?token=`
1) 首条 text 为 hello：`{"kind":"hello","serial","session_id","width","height","rotation","codec":"avc1.x","sps_b64","max_size","scale_pct","configured_max_size","max_fps","video_bit_rate"}`。
   v0.2.8 起 additive：`display_width/display_height`（设备当前显示方向尺寸）与 `crop_rect`（当前显示方向 `[x,y,w,h]`，无 crop 为整屏），
   供层级叠加/脚本落点做 device↔normalized 逆映射；旧客户端忽略即可。`config` 控制消息同名字段语义一致。
   ⚠️ 其中 `max_size` 是**已算过缩放的实际上限**（设备长边 × `scale_pct`，再受用户上限约束，例：2670×70%→1868），
   `configured_max_size` 才是设置页的上限值；前端判断“设置是否已变更”必须比较 `scale_pct`/`configured_max_size`，
   直接把 `max_size` 和 `scrcpy.max_size` 比较会产生常驻假提示（`config` 控制消息同此语义）。
2) 视频帧为 binary：`[u64 BE pts_us][u32 BE payload_len][Annex B payload]`（12 字节头）。
3) 控制 text：server→`{"kind":"config",...}`（参数变化/旋转）、`{"kind":"flush","reason":"keyframe_drop"}`、
   `{"kind":"error","code","message"}`、`{"kind":"stats","fps","dropped"}`、
   `{"kind":"pointer","source":"run","action":"tap|long_press|swipe|drag","step_id","nx","ny","from","to","path","duration_ms"}`
   （v0.2.8 脚本注入前的触控回显，纯视觉、不改变输入；`nx/ny` 相对视频帧，`path` 为 `{nx,ny,dt_ms}` 数组）；
   client→`{"kind":"request_keyframe"}`、`{"kind":"ping"}`、`{"kind":"touch","action":"down|move|up","nx","ny"}`。
   `request_keyframe` 服务端按 0.8s 节流（每次 RESET_VIDEO 都是编码器重启，100~300ms 不出帧）；
   新订阅者需要的 IDR 由服务端在 subscribe 时强制请求，客户端 open/hello 不必再要。
   前端收到 `flush` 只把状态置为“等下一个 IDR”，不重建 VideoDecoder（IDR 会刷新参考帧）。
4) 背压：消费者慢→丢帧到下一 IDR 边界，补发整 GOP，先发 flush。
5) 坐标：镜像页拖动首选同一条 WS 的 `touch` 消息（严格有序、无 HTTP 开销）；REST `/touch|tap|swipe`（§7.1）为同语义兜底。
   坐标统一为归一化 nx,ny∈[0,1]（相对视频帧），后端按镜像几何反算设备像素。归一化是前端唯一坐标表达。
   Chrome 下拖动样本走 `pointerrawupdate`（不对齐 rAF，比 pointermove 早最多一帧），pointermove 只补未发过的样本。
   **每段手势必须有 up 收尾**：画布捕获失效时由 window 捕获阶段的 `pointerup/pointercancel` 兜底；
   鼠标已松开却仍收到 `pointermove/pointerrawupdate`（`buttons=0`）视为 UP 丢失，用当前位置补 up；
   窗口失焦/页面隐藏/组件卸载用最后位置补 up；WS 发不出 up 时静默回落一次 REST `/touch`。
   前端在 `up` 之前被拒绝而残留的手势，由下一次 `down` 先补 up（后端 owner 语义不变）。
6) 无 WebCodecs：前端显示引导页，后端**不**降级截图轮询。

### 6.3 `/ws/recordings/{recording_id}?since_seq=0`
`{"kind":"event","seq","type","payload","confidence","ts"}` / `{"kind":"state","status","event_count"}`；ping/pong 同上。

## 7. REST 端点（/api 前缀；JSON；请求体见 app/api_schemas.py）

### 7.1 设备与手动控制（be-core）
GET /api/devices；POST /api/devices/connect {address}；POST /api/devices/{serial}/disconnect；
GET /api/devices/{serial}/info|hierarchy?raw=|screenshot(png)|apps?keyword=&type=(all|system|third_party，`third` 为兼容别名)|logcat?lines=200；
POST /api/devices/{serial}/logcat/start|stop；GET /api/devices/{serial}/logcat/status
（start 可带 run_id/max_lines/package；package 按运行时 PID 过滤）。
`capture.logcat_auto_attach` 是采集总开关：关闭时 start 返回 UNSUPPORTED，脚本 settings.logcat 也无效（编辑器置灰）；
stop/status 不受开关限制（避免关开关后残留会话停不掉），status 带 `enabled`。运行期采集需
总开关 + 脚本 settings.logcat 同时为 true，artifact 关联 run。
脚本可设 `settings.logcat_scope`：`device`（默认，整机日志）或 `app`（只保留脚本涉及应用）；
`settings.logcat_package` 显式指定包名，留空时从 `app` 节点的 `params.package` 推断（多个包合并监听）。
app 范围按运行时 PID 过滤：开始采集解析一次、后台每 1.5s 刷新（App 重启后 PID 变化自动跟上），
日志行按 PID 保留、堆栈续行跟随上一条；手动 start 的 `package` 参数同样按 PID 过滤。
  hierarchy 响应：`{"node": HierarchyNode, "raw": str|null, "elapsed_ms": int, "node_count": int}`
  （raw=true 时**只 dump 一次**：用原始 XML 解析成树；取不到 raw 时为 null 并带 `"raw_unavailable"`。
  `elapsed_ms`/`node_count` 供前端显示"刷新慢在哪"；后端对 >800ms 的 dump、>1500ms 的截图打 WARNING）；
POST /api/devices/{serial}/targets/resolve {items:[{key,target,state?}]}（1..60，v0.2.8 只读目标探测；前端编辑器预览已移除，接口暂保留）→
{serial,elapsed_ms,dumped,items:[{key,found,x,y,bounds,matches,node,state,state_met,error}]}；
  一次 dump 解析全部目标；全 point 不 dump（dumped=false）；point 直接回坐标；index 越界/不支持 xpath 只影响该条；
  node 只回精简字段不含 children。
POST /api/devices/{serial}/tap|long_press|swipe|key|text|app|shell；
POST /api/devices/{serial}/screenrecord/start {name,bit_rate,time_limit_s} / stop（仅 API：控制台「设备录屏」入口已移除，视频录制走浏览器端）；
GET /api/devices/{serial}/screenrecord/status → {active,pending,name,time_limit_s,elapsed_s,remaining_s,started_at,last:{name,size,url}}；
  last 为最近一次录屏产物直链（/artifacts/screenrecord/…，支持 Range 播放/拖动）；
POST /api/devices/{serial}/network/start|stop；GET /api/devices/{serial}/network/status
（start 在总开关关闭时→UNSUPPORTED；stop/status 不受限，status 带 `enabled`）。
域名模式：本机 stdlib 代理 + 设备 http_proxy + adb reverse，
记录 `{ts, host, port, scheme, result?, duration_ms?}`，不安装 CA、不抓 Header/正文；同一时间只允许一台设备抓包；
停止时恢复设备原 http_proxy（无原值写 `:0`）。设备原值若指向本工具代理端口
（`127.0.0.1:capture.network.port`，上个进程硬杀/崩溃的残留）视为无原值，避免残留值被原样写回；
后端启动时自动把在线设备上这类残留 http_proxy 清成 `:0` 并移除对应 reverse（用户自配的其他代理值不动）；
后端优雅退出时停止全部抓包会话并恢复设备 http_proxy。`capture.network.port=0`（系统分配端口）时
无法预知端口，跳过残留识别。
`result`（v0.5.0 P1，additive）为 `connected | failed | timeout`，`duration_ms` 为建立上游连接
（含失败/超时）的耗时；旧记录缺这两个字段仍可被时间线与报告读取。
`capture.network.enabled` 是全局默认值；脚本 `settings.network_capture`（三态，默认 `follow`）决定本次运行是否抓：
`follow` 取全局默认，`on`/`off` 覆盖；运行中自动启停并关联 run_id（不抢占手动会话）。手动抓包仍要求全局开关打开，且不会被运行结束误停。
`capture.network.mode`（v0.5.0，默认 `domain`）仅接受 `domain`；`http` 为 P2 预留，本期设置保存校验拒绝、
手动/自动抓包均不启用（fail-closed）。旧配置键值 `off|manual|run` 在读取时仍映射为 enabled（off=false，其余=true）。

设备状态采样（v0.5.0）：
POST /api/devices/{serial}/state → `{ok: true, serial, enabled: true, sample: DeviceStateRecord}`；
  手动单次只读采样，不落 artifact；`capture.device_state.enabled=false` → 400 UNSUPPORTED；设备不可用/采样失败 → 503 DEVICE_UNAVAILABLE。
GET /api/devices/{serial}/state → `{ok: true, serial, enabled, sample: DeviceStateRecord | null}`；
  返回该设备最近一次样本（可为运行中样本或最近手动样本），不要求总开关开启；无样本时 `sample=null`。
DeviceStateRecord 与 artifact JSONL 行同构：
`{ts, trigger, storage: {total_kb, used_kb, free_kb, use_pct}|null, network: {type, airplane, mobile_data, proxy}, battery: {level, charging, temperature_c?}, app: {package, pss_kb, rss_kb}, device?: {model, android, sdk}, step_id?, node_address?, step_result_id?}`；
设备状态只读取存储/当前网络/飞行模式/移动数据/代理/电量与电池温度/型号版本，以及当前焦点应用的 PSS/RSS，
不采 SSID、应用列表或内容，不改设备设置。
- **存储降频**：`storage` 作为设备基础信息仅在 `trigger=start|manual` 采样；周期 `interval`、结束 `end` 与失败 `step_fail`
  样本均不执行 `df`（`storage=null`，仍保留网络/电量/内存）。
- **电池温度**：`battery.temperature_c` 来自同一次 `dumpsys battery` 的 `temperature`（0.1℃ 单位除以 10，合理范围 -20~120℃），
  不增加额外 adb；设备未输出该字段时不写此键（additive）。
- **应用性能**：`app.package` 取 `mCurrentFocus=Window`（缺失时退回 `mFocusedApp=ActivityRecord`）的当前前台包名；
  `pss_kb`/`rss_kb` 来自 `dumpsys meminfo <package>` 的 `TOTAL PSS/RSS`（缺 App Summary 时退回明细 `TOTAL` 行）。
  v0.5.1 起 `device_state.app` 不再写 `frames/janky_pct/fps`（应用渲染帧率由运行级 `metrics` 的 `app_fps`/`app_janky_pct` 提供，见 §7.5.1）；
  旧运行记录的这些旧字段仍可读，仅作无 `metrics` 产物时的回退。
POST /api/devices/{serial}/mirror/start|stop；GET /api/devices/{serial}/mirror/status；
POST /api/devices/{serial}/mirror/diag：浏览器每 5s 上报一条诊断采样（渲染 fps/绘制耗时/解码队列/丢帧），
落盘 `<data_dir>/diag/mirror-YYYYMMDD.jsonl`（`source=client`；后端每 10s 的 perf 打点为 `source=server`），
由 `scripts/analyze_mirror_diag.py` 分析；写盘失败只告警，不影响镜像。
> 录制挂钩：serial 有活跃录制时注入动作必须经 `app.recorder.hooks` 留痕（on_before_pointer→注入→on_action）。

### 7.2 脚本（be-core）
GET /api/scripts?query=&origin_recording_id=&source=&result=&sort=&project_id=&enabled=&limit=&offset=；
GET /api/scripts/facets?query=&origin_recording_id=&source=&result=&project_id=&enabled=；
POST /api/scripts {name,notes?,data?,project_id?}；GET/PUT/DELETE /api/scripts/{id}；POST /api/scripts/bulk-update；
POST /api/scripts/{id}/duplicate；POST /api/scripts/validate {data}；
GET /api/scripts/trash?limit=&offset=；POST /api/scripts/{id}/restore；DELETE /api/scripts/{id}/purge；
POST /api/scripts/trash/empty；
DELETE 脚本时若仍被其他脚本的启用/禁用 `sub_script` 节点引用 → 409 CONFLICT，details.references 列出
引用方；批量删除时引用方也在同一批里则不阻塞。
GET /api/scripts/{id}/export（json 附件）；POST /api/scripts/import（multipart 或 {data}）；
POST /api/scripts/{id}/run {serial,...}（快捷=POST /api/runs）；
POST /api/scripts/restore-from-run {run_id}：脚本文件丢失时从该运行快照恢复原 script_id
（文件已存在 409，快照无 steps 400；source=restored）。
创建运行前会递归预检所有 `sub_script` 引用；缺失（含子脚本里的嵌套引用）→ 400 VALIDATION_ERROR，
details.missing_sub_scripts 列出引用节点，不创建 Run。
- 脚本资源带 `source`（四值，见 §2.1）与 `origin_recording_id`（nullable）。
- `origin_recording_id` 过滤（v0.2.8 录制拆分）：只返回该次录制生成的脚本，在分页前过滤；
  与 `query` 叠加。同一录制可生成多份脚本，录制页按它展示「已生成脚本」。
- **服务端筛选 / 排序（v0.4.0，全部在分页之前生效，`total` 为命中总数）**：
  - `source=manual|mirror|physical|imported|restored`：脚本来源；
  - `result=success|partial|failed|draft`：脚本**最近一次运行**的结果桶，口径以 `app/run_status.py`
    为单一来源：`success`=`succeeded`；`partial`=`partial`；`failed`=`failed|aborted|stopped|interrupted`；
    `draft`=从未运行（无 `last_run`）；活跃态（`queued|running|paused|stopping`）不进任何桶，只在不过滤时出现；
  - `sort=updated_desc（默认，= 历史 updated_at→created_at→id 倒序）|updated_asc|name（大小写不敏感）|last_run_desc`
    （最近运行越新越靠前，从未运行的排最后）|usage_desc（近 30 天运行次数倒序，次数相同按最近运行时间倒序，
    从未运行排最后，再按 updated_desc 规则稳定排序）；同值按 id 稳定排序；
  - `project_id=<项目 id>`（见 §7.8）或 `none`（未归类，含指向已不存在项目的脚本）；未知项目 id → 404；
  - `enabled=true|false|all`（默认 `all`，不悄悄改变既有调用方语义；控制台选择器 / 子脚本候选应传 `true`）；
  - 未知 `source/result/sort/enabled` → 400 INVALID_ARGUMENT（details.expected 列出合法值）。
- `GET /api/scripts/facets` → `{total, results:{success,partial,failed,draft}, sources:{manual,mirror,physical,
  imported,restored}, projects:[{project_id,name,count}], enabled:{on,off}}`：筛选 chip 的计数。
  **每个维度在「其他筛选都生效、唯独不限本维度」的集合上计数**（标准 faceted search），所以 chip 上的数字
  就是点下去列表会返回的条数；`query`/`origin_recording_id` 不是维度，对所有计数生效；`total` = 全部筛选
  同时生效的条数。不受 `sort/limit/offset` 影响。`projects` 列出注册表里的全部项目（0 个也列，按名称排序），
  未归类（`project_id: null`）永远最后一项。
- 脚本资源 **additive** 摘要字段 `variable_count`（`data.variables` 键数）、`sub_script_count`
  （`sub_script` 节点数，含禁用节点）：列表 / 选择器展示「N 变量 · 子脚本 M」时不必读完整 `data`。
- 脚本资源 **additive** 归属 / 启停字段 `project_id`（原样返回，指向已不存在项目时前端按未归类显示）、
  `enabled`、`disabled_reason`（启用时恒为空串）。
- **禁用语义（脚本级，区别于节点级 `enabled`）**：禁用脚本仍可在脚本库看到（灰显、带「已禁用」与原因），
  但默认不出现在选择器（调用方传 `enabled=true`）、`POST /api/runs` / 快捷运行返回 422（见 §7.3）、
  被 `sub_script` 引用时父脚本启动前被拦下。删除 / 回收站语义不变。
- `PUT /api/scripts/{id}` 追加可选 `project_id` / `enabled` / `disabled_reason`，按「是否显式传入」判断：
  没传 = 不改；显式 `project_id: null` / `""` = 移到未归类（未知项目 → 422 VALIDATION_ERROR，
  details.field=`project_id`，此时记录不变）；`enabled: true` 顺带清空 `disabled_reason`。
  只传这些字段 = **元数据修改**：不重新校验内容、不改 `updated_at`（「最近修改」仍指内容改动）；
  `name/notes/data` 任一传入仍是内容修改（校验 + 刷新 `updated_at`）。三者都没传 → 400 INVALID_ARGUMENT。
- `PUT /api/scripts/{id}` 追加可选 `expected_updated_at`（乐观并发版本，读取脚本时的 `updated_at`）：传入时在
  同一把脚本写锁内比较当前记录，匹配才写入；不匹配返回 409 `CONFLICT`，details=
  `{reason:"updated_at_mismatch", script_id, expected_updated_at, current_updated_at}`，脚本文件不变；
  不传保持旧行为。内容修改时 `updated_at` 严格递增（毫秒精度下同毫秒连续写入顺延 1ms）；元数据修改仍不刷新
  `updated_at`，但显式传了 `expected_updated_at` 也会先做版本比较。脚本写锁覆盖 update/create/delete/restore/
  purge/duplicate/import/restore-from-run/批量更新/回收站清理等文件写入口；当前为单后端进程线程锁，
  不支持多个后端进程同写同一 `scripts_dir`。
- `POST /api/scripts/bulk-update {ids≤200, project_id?, enabled?, disabled_reason?}` → `{updated, failed:[{id,code,message}]}`
  （对齐 bulk-delete：去重、至少显式传一个字段否则 422、单条失败不影响其他）。用于批量移动 / 禁用 / 启用。
- `POST /api/scripts {project_id?}`：新建时直接归入项目（未知 → 422）；`duplicate` 继承 `project_id`、一律启用；
  `import` / `restore-from-run` 落未归类 + 启用；回收站 `restore` 原样保留归属与启停。
- `POST /api/scripts/validate` 对「启用的 `sub_script` 节点引用了已禁用脚本」追加 warning
  `{path: steps[i].params.script_id, code: "sub_script_disabled"}`（不阻止保存；硬拦截在运行预检）。
- 脚本文件解析结果在进程内按 `(mtime_ns, size)` 缓存：手改 / 外部工具改写文件后立刻可见，
  写入、删除、恢复走服务层时自动失效；解析失败的文件不缓存（跳过 + 告警，语义不变）。
- 脚本资源新增 **additive** 字段 `last_run`：当前脚本最新一条 Run 的摘要
  `{id,status,started_at,ended_at,created_at,device_serial,error,summary}` 或 `null`；
  list/get/update 返回（新建/复制/导入为 `null`）。列表按当前页 script_ids 用一次窗口查询
  取各脚本最新 run，禁止 N+1；不新增表/迁移。
- `DELETE /api/scripts/{id}` 为**软删除**：脚本文件移动到 `<scripts_dir>/.trash/<id>.json`（记录
  `_deleted_at`），30 天内可在回收站恢复 → `{ok,id,deleted_at,purge_at}`；
  `recordings.script_id` 软关联**保留**（恢复后录制页继续显示脚本名），只有永久删除时才清空；
  仍被其他脚本 `sub_script` 引用 → 409 CONFLICT（details.references）。
- `POST /api/scripts/bulk-delete {ids: [str]}（≤200）` → `{deleted, failed:[{id,code,message}]}`；
  ids 去重，空列表 400 INVALID_ARGUMENT；单条失败不影响其他条。不存在 → failed NOT_FOUND；
  批量删除同样是软删除（同批内部引用不互相阻塞，referenced 判定只忽略本批 ids）。
- `GET /api/scripts/trash?limit=&offset=` → `{items:[{…脚本字段, deleted_at, purge_at}], total,
  retention_days:30}`；按 deleted_at 倒序；读取时先执行过期清理（启动时也会清理一次）。
- `POST /api/scripts/{id}/restore` → 恢复原 id（保留 created_at，updated_at 刷新为当前）；
  回收站里不存在 → 404；active 已有同 id → 409。
- `DELETE /api/scripts/{id}/purge` → 永久删除回收站脚本（同时清空 `recordings.script_id`）；
  不在回收站 → 404；仍被 active **或回收站内其他脚本**引用 → 409（避免恢复父脚本时悬空）。
- `POST /api/scripts/trash/empty` → `{purged, failed:[{id,code,message}]}`；整批永久删除，
  回收站内部互相引用不阻塞；仍被 active 脚本引用 → 跳过并放入 failed。
- 回收站 JSON 文件是脚本记录 + `_deleted_at` 附加字段；脚本 active 列表/读取永不返回回收站条目。
- **脚本 id 生成规则**：新建 / 复制 / 导入由服务端分配 **12 位小写十六进制** id（如 `5eed00000001`），
  生成时对 active 脚本目录与回收站查重（冲突重试，最多 8 次仍冲突 → 500 INTERNAL）；
  文件名仍是 `<id>.json`，长度收敛但文件名正则不变。恢复（`restore` / `restore-from-run`）与录制转换
  （`rec_` 前缀）**沿用原 id**；历史 32 位十六进制 id 永久有效、零迁移，无需改名。

### 7.3 运行（be-runner）
POST /api/runs {script_id,serial?,variables?,debug?}（占用/录制中→409；必填参数解析后为空 → 422
VALIDATION_ERROR，details.missing_required；子脚本必填为空 → 422 VALIDATION_ERROR，
details.missing_sub_script_required；两种情况都不占用设备、不创建 Run）；
**禁用拦截（v0.4.0，同样不占用设备、不创建 Run，先于结构校验）**：根脚本已禁用 → 422 VALIDATION_ERROR，
details=`{reason:"script_disabled", script_id, disabled_reason}`；依赖树里启用的 `sub_script` 节点引用了
已禁用脚本 → 422 VALIDATION_ERROR，details.disabled_sub_scripts=`[{script_id,script_name,step_id,step_name,
disabled_script_id,disabled_script_name,disabled_reason}]`（只沿启用节点递归，不进入禁用子脚本内部；
缺失引用仍由 missing_sub_scripts 负责）；快捷运行 `POST /api/scripts/{id}/run` 转调同一函数，行为一致；
GET /api/runs?status=&script_id=&limit=&offset=；GET /api/runs/{id}（含 steps + artifacts：
`[{id,kind,name,path,url,size,created_at}]`，url 为 `/artifacts/<相对 artifacts_dir 路径>`，无直链为 null）；
GET /api/runs/stats?since=<iso8601>&until=<iso8601>（区间 `[since, until)` 聚合，控制台今日概览用）→
`{since, until, runs, scripts, finished, succeeded, success_rate, average_duration_ms}`：
时间按 `COALESCE(started_at, created_at)` 归属；`runs`=区间内运行总数，`scripts`=去重脚本数，
`finished`=终态运行数（`run_status.TERMINAL_RUN_STATUSES`），`success_rate`=`succeeded/finished*100`
（保留 1 位小数，`finished=0` 时为 null），`average_duration_ms`=可取得耗时的终态运行平均耗时（无则 null）；
时间非法或 `until <= since` → 400 INVALID_ARGUMENT；
运行资源 additive 字段：`variables`（当前版本起新运行 = 创建时完全解析后的**固定参数表**，根变量已解析；
旧运行 = 本次请求覆盖项）与 `effective_variables`（脚本快照 variables + `variables`，新运行即参数表），
用于回查运行参数；
DELETE /api/runs/{id}（只允许终态，或没有活跃 future 的 stopping 僵尸；queued/running/paused 与
active stopping → 409 CONFLICT，需先停止并等终态）；GET /api/runs/{id}/events?since_seq=&limit=；
GET /api/runs/{id}/capture（v0.5.0；v0.5.1 追加 `metrics` 通道）→ `{run_id, serial, active, channels: {logcat: {enabled, requested, active, lines, path, size, ...}, network: {enabled, requested, active, domain_count, record_count, path, size, ...}, device_state: {enabled, requested, active, samples, path, size, ...}, metrics: {enabled, requested, active, samples, app_fps_samples, mirror_fps_samples, path, size, ...}}}`：
  运行中返回实时状态；结束后返回内存最近摘要或按最新 artifact 行还原（重启后仍可查），run 未采集时各通道
  `requested=false` 且计数为 0/路径为空；run 不存在 → 404 NOT_FOUND。该接口只读，不影响采集生命周期。

`GET /api/runs/{run_id}/timeline`（v0.5.1 运行报表读取接口，契约详见 §7.5）：只读运行产物，不依赖 `reports` 行；仅已结束运行可用，未结束 → `409 CONFLICT`（`details.status`），不存在 → `404 NOT_FOUND`。

自动报告（v0.5.0）：`report.auto_generate=true`（默认）时，引擎在采集收尾、写入 run 终态、`release(serial, "run", ...)`
之后、发 `run_finished` 之前同步调用 `build_report(run_id, include_video=False)`；所有终态
（succeeded/partial/failed/stopped）均尝试。成功时前端收到 `run_finished` 即可查到报告；失败（含超过
`report_max_mb`）只记 `report_failed` 事件（code/message）与日志，不改变 run 终态，也不阻塞设备释放。
`report.auto_generate=false` 时仅保留手动 `POST /api/runs/{id}/report`，旧行为不变。

GET /api/runs/active?serial=（前端刷新控制台时恢复运行监控用）：返回该设备最新的活跃运行
（`queued|running|paused|stopping`）。会**跳过并顺手收尾历史僵尸**——`ended_at` 已写、
但内存里没有活跃引擎的「假活跃」运行（典型是控制接口和引擎收尾竞争导致 status 被覆盖成
`stopping`）→ 标成 `interrupted`，`error.code=ORPHAN_RUN`，不返回给前端（否则每次进控制台
都会恢复出一个关不掉的旧监控）。

运行状态写入约定（防僵尸）：
- 进程启动（lifespan）把上个进程遗留的所有活跃 Run 标成 `interrupted`（`error.code=BACKEND_RESTARTED`）；
  后端热重载/崩溃后不会残留「看起来 paused/running、实际没有引擎」的运行；
- pause/resume/stop/run_from 的状态写入是**原子条件更新**：只有 DB 里仍是活跃态才改，
  终态不可回退（避免引擎刚写完 `stopped` 又被控制接口覆盖成 `stopping`）；
- `POST /api/runs/{id}/stop` 返回的 `status` 是写后的**实际状态**：引擎已先收尾时返回终态而不是 `stopping`。
POST /api/runs/{id}/pause；**POST** /api/runs/{id}/resume-check（返回 §7.3 预检字段）；
POST /api/runs/{id}/resume {ack,resume_kind:"hot"}；POST /api/runs/{id}/stop；
POST /api/runs/{id}/debug {action:"step"|"continue"|"run_from", step_id?}。
（v0.2.8 前端运行详情暂时隐藏 `run_from` 入口；后端 API 与 controls 状态机保留，后续需要再开。）
暂停期间的手动控制放行，并必须 emit `manual_intervention` 运行事件（见 §5）。
- 单删/批量删除成功后释放该 run 的 `run` 设备占用；产物文件只删除 `artifacts_dir` 内的路径。
- `POST /api/runs/bulk-delete {ids: [int]}（≤200）` → `{deleted, failed:[{id,code,message}]}`；
  ids 去重，空列表 400 INVALID_ARGUMENT；只允许 terminal 状态（succeeded/partial/failed/aborted/stopped/
  interrupted），进行中/暂停中等非终态 → failed CONFLICT，**不自动 stop**；终态删除复用单删清理逻辑
  （step/events/artifacts/产物目录）。不存在 → failed NOT_FOUND；单条失败不影响其他条。

### 7.4 录制（be-report）
POST /api/recordings {name?,serial,mode,video?}（video=None 跟随设置，false 只录事件不录屏）；GET /api/recordings?status=&mode=&limit=&offset=（v0.2.5 起支持 mode/offset）；
GET /api/recordings/{id}；POST /api/recordings/{id}/pause|resume|stop；
GET /api/recordings/{id}/events?since_seq=&limit=；DELETE /api/recordings/{id}/events/{seq}；
POST /api/recordings/{id}/to_script {name?,include_kinds?,exclude_seqs?,include_seqs?,seq_from?,seq_to?,project_id?}
→ `{id, script_id, name, data, source, origin_recording_id, warnings:[{seq,reason}]}`；DELETE /api/recordings/{id}。
- `to_script` 的 `project_id`（v0.4.0）把生成的脚本归入项目（必须是已存在的项目，否则 422；不传 = 未归类）。
- 录制资源（创建/查询/列表/暂停恢复停止）响应新增 `script_name`：由 `script_id` 软关联查询；
  列表按当前页 `script_ids` 批量查询一次，禁止 N+1。未关联/脚本已删除时为 `null`。
- `to_script` 按 `Recording.mode` 写 `source`：`web → mirror`、`physical → physical`；写
  `origin_recording_id=recording_id`。转换出的所有节点（含自动聚焦节点）`when` 恒为 `null`。
- 节点范围（v0.2.8 录制拆分）：
  - `include_seqs`：白名单，只转换这些 seq（勾选节点，≤1000）；`null` 表示不按 seq 白名单过滤；
  - `seq_from`/`seq_to`：闭区间（分段生成），`null` 表示该侧不限；`seq_from > seq_to` → 400 `INVALID_ARGUMENT`；
  - 与 `include_kinds`、`exclude_seqs` 按 AND 叠加；不包含的 seq 直接跳过，顺序与 delay 还原不变；
  - 同一录制可多次调用：每次新建脚本，`recordings.script_id` 只指向最近一次；旧脚本保留，
    可按 `origin_recording_id` 查全。脚本 `notes` 追加范围说明（如「（节点 1–10）」）。
- `DELETE /api/recordings/{id}` 只删录制与事件，不删除/改动关联脚本的 `source` / `origin_recording_id`。
- `POST /api/recordings/bulk-delete {ids: [str]}（≤200）` → `{deleted, failed:[{id,code,message}]}`；
  ids 去重，空列表 400 INVALID_ARGUMENT；只允许 stopped，recording/paused → failed CONFLICT，
  **不自动 stop**；不存在 → failed NOT_FOUND；删除成功时删除事件与录制，单条失败不影响其他条。
- `POST /api/recordings/{id}/events/bulk-delete {seqs: [int]}（≤500）` → 同统一响应（failed 的 id 为 seq）；
  seqs 去重，空列表 400 INVALID_ARGUMENT；事件不存在 → failed NOT_FOUND；删除后重算
  `recording.event_count`；单条失败不影响其他条。

#### 7.4.1 录制视频（v0.2.8）
- 录制时若 `recording.video=true`，后端用设备端 `screenrecord` 内部按约 170s 分段；用户看到一条连续
  内容时间轴，段间空隙由前端压缩；不合并 mp4（无 ffmpeg）。
- `recording.meta.video`：
  `{enabled,status,error,started_at_ms,segment_seconds,max_minutes,min_free_mb,total_bytes,segments:[
  {index,path,url,size,capture_started_at_ms,capture_ended_at_ms,duration_ms,media_start_ms,gap_before_ms,
  screen,rotation}]}`。
  status：`starting|recording|paused|completed|partial|failed|skipped|disabled|disk_full|capped|deleted`。
- 默认不限总时长（`recording.video_max_minutes=0`）；磁盘剩余 < `recording.video_min_free_mb`（默认 500）
  时只停录屏，录制事件继续；达到上限状态 `capped`。
- 设备没有 `screenrecord`（HarmonyOS/EMUI 常见）→ `skipped`，前端回放降级为坐标示意图，录制不中断。
- 每个录制事件挂“操作前最近一帧”：后台采样线程活跃期约 0.5s、空闲约 2s 抓一张（优先 u2 JPEG，
  回退全量 PNG），动作后再等 0.15s 补一帧供下一个事件用。事件落库时复制为
  `payload.screenshot` = `/artifacts/recordings/<id>/shots/<seq>.jpg`（旧录制为 `.png`）。
  **截图是采样帧，不是点击瞬间**：`payload.screenshot_at` 是抓取时间，`payload.screenshot_age_ms`
  记录它比本次操作早多少毫秒（前端显示「早 0.6s / 近实时」）；超过 2.5s 的旧帧宁可不挂，
  也不拿动作后的画面充数。要精确画面请用录制详情「在视频中定位」。
  截图落盘前会把点击点/滑动起终点画上去（`payload.screenshot_annotated=true`）。
  删除事件/录制会同时清理 jpg/png。
- 分段 mp4 收尾校验（v0.2.8 修复）：按顶层 box 链查找 `moov`（兼容 moov 在尾/在前、64 位 largesize），
  不再依赖固定 64KB 尾部窗口；长录制（>约 100s）不会被误判为损坏而删除。
- `DELETE /api/recordings/{id}/video`：只删视频文件（segments 置空、meta.video.status=deleted），保留事件；
  录制进行中 → 409。视频文件必须是 artifacts 根内路径。
- 录制详情步骤行点击会 seek 到视频内容时间；视频画面按当前分段 `screen` 叠加点击点、
  按 seq 连成的操作路径、选中/播放中高亮（`video_screen` 只影响视频像素，坐标仍按 `screen`）；
  无视频时显示 EventMap 坐标示意图。

### 7.5 报告与维护（be-report）
POST /api/runs/{id}/report {include_video?}；GET /api/reports?run_id=；
GET /api/reports/{id}/download（zip，支持 Range）；DELETE /api/reports/{id}；
- 同一 run 最多保留一份离线导出：`POST /api/runs/{id}/report` 幂等——已有同 `include_video` 口径的导出直接返回该份，不重复生成；`{force: true}` 或口径变化时重新生成并删除旧 Report 行与旧 zip 文件。交互报表见 §7.5.1，不依赖导出。
GET /api/maintenance/stats；POST /api/maintenance/cleanup {retention_days?,dry_run?}；
POST /api/maintenance/orphans {dry_run?}；POST /api/maintenance/vacuum。
- `GET /api/maintenance/stats` 字段（只读）：`db_size`（db + -wal + -shm 实际文件大小）、
  `db_free_bytes`（SQLite freelist 可回收空间，VACUUM 后释放）、`artifacts_size`（artifacts 目录实际占用）、
  `reports_size`（reports 目录）、`diag_size`（镜像诊断日志）、`log_size`（autotest.log 轮转文件）、
  `other_size`（data_dir 里未归类杂项）、`data_dir_size`（data_dir 递归总占用）、`scripts_dir_size`
  （scripts_dir 递归，含 `.trash`）、`trash_scripts` / `trash_scripts_size`（回收站脚本数 / 占用）、
  `runs`/`artifacts`（DB 行数）、
  `oldest_run_at`、`retention_days`。
- `POST /api/maintenance/orphans {dry_run?=true}`：清理 reports/artifacts 目录中 DB 已无引用的
  文件（历史删除运行记录遗留的孤儿报告/产物）→ `{dry_run, report_files, report_bytes,
  report_rows, artifact_files, artifact_bytes, artifact_rows, freed_bytes, items}`；
  dry_run 只统计并返回前 10 个样例，不改文件/行；仍被引用的文件绝不动。
- `POST /api/maintenance/vacuum`：`PRAGMA wal_checkpoint(TRUNCATE)` + `VACUUM` + 再 checkpoint，
  回收 SQLite 空闲页/WAL → `{before_bytes, after_bytes, freed_bytes}`；会短暂锁库，前端需二次确认。
- 删除运行（单删/批量/清空运行记录）现在会同时删除该运行的 report 行与 reports_dir 下文件，
  不再产生新的孤儿报告；历史遗留孤儿用上面的 orphans 接口清理。
- `POST /api/maintenance/cleanup-selected {items:[str], retention_days?, dry_run?}`：多选一键清理
  （危险操作面板用）。`items` 取值：`expired_runs`（按 retention_days 清理过期运行/产物/报告）、
  `orphan_files`（无主报告/产物文件）、`diag_logs`（镜像诊断日志）、`runtime_log`（运行日志轮转 +
  删除旧备份）、`script_trash`（清空脚本回收站，含文件与行）、`vacuum`（数据库整理）；
  `dry_run=true` 只估算不删除。返回 `{dry_run, retention_days, items:[{item, ok, freed_bytes,
  detail}], failed:[{item, code, message}], freed_bytes, estimated_bytes}`；单项失败不影响其他项。
报告 zip：`index.html` / `junit.xml` / `steps.json` / `screenshots/` /（可选）`videos/`；
节点证据按 `artifact.step_result_id` 关联：失败节点的 logcat 与域名清单进 `evidence/`，并在
`index.html` 节点详情的「失败现场文件」、`steps.json[].evidence`、junit `<system-out>` 中呈现；
运行级 logcat / 域名 / 设备状态采集分别放 `logs/`、`network/`、`device_state/`（`device_state/` 为运行级全量 JSONL）。
时间线：运行级 logcat（`adb logcat -v time`，设备本地时间）、域名 JSONL 的 `ts` 与
`run_events`（操作/状态事件）、设备状态 JSONL 的 `ts` 按 `StepResult.started_at/ended_at` 归入节点；设备状态
条目 kind=`device_state`，含 `{at, ts, trigger, storage, network, battery, device?, text, raw, step_id?...}`；
非法/缺失 ts 的行跳过；`steps.json[].timeline.device_state` 保留节点窗口内全量条目。
`index.html` 布局与视觉对齐应用内运行报表（浅色设计 token，仍为无外部资源的自包含单文件，不含脚本）：
- 页头：`运行 #<id> · 运行报告` + 状态标签 + 脚本名/设备/起止时间/耗时；
- 顶部 5 张摘要卡（口径同应用内摘要）：运行时长（共 N 个节点）、节点结果（通过/失败、通过率、跳过）、
  帧率（应用渲染帧率优先、无则回退镜像，值=平均、hint 给最低与镜像对照）、运存占用 (PSS)（值=平均、hint 给最大与采样点数）、电量（起止与变化）；
- 「运行指标与节点」合并曲线卡（仅当有帧率或内存数据时渲染）：默认显示应用渲染帧率与内存 PSS 两条曲线（各自 y 轴、缺口/缺失不连线），
  叠加节点完整窗口色带与底部状态泳道，静态内联 SVG；指标标签展示默认开关态（应用帧率/内存为 active，镜像/电量/存储/卡顿率为 disabled）；
- 「运行环境」区块（仅当有设备状态样本时渲染）：保留设备/应用性能/网络/电池/采样卡片与网络切换列表；
- 下方为卡片式「节点」列表：`index.html` 以
**单个可展开的「节点」列表**为主视图：折叠行显示状态/耗时/毫秒时间窗（`HH:MM:SS.mmm → HH:MM:SS.mmm`）、
分段耗时条（前置等待/执行/后置停顿）与证据计数，展开后看末尾 80 行 logcat / 50 条域名、操作事件摘要、截图与失败现场；每个节点只渲染
一次（不再有第二份「节点详情」），节点生命周期事件（step_started/finished 等）不重复展示，
`sub_script` 的目标脚本名只标在容器行上。列表内滚动。落在所有窗口外的记录折叠为
「节点外记录」辅助排查（含 `device_state`，标签「设备状态」）；`steps.json[].timeline` 仍带节点窗口内的全量 logcat/network/events/device_state
条目。设备时区需与后端一致，否则 logcat 时间线整体偏移（原始文件仍在 zip 内）。
请求表当前展示域名/端口/HTTP 类型；若域名 JSONL 带可选 `method`/`path`/`status`（仅未来
明文 HTTP 采集可能提供），报告自动增加方法/接口/状态列。域名模式 HTTPS 不解密，因此没有
接口、方法、成功状态。
设备状态聚合（v0.5.0，additive）：
- `read_device_state(path)` 解析 JSONL；`build_timeline(..., device_state_paths)` 将条目按节点时间窗归类。
- `steps.json` 顶层为 `{steps: [...], environment: {...}|null}`；每个步骤保留既有字段，`timeline.device_state`
  为节点窗口内全量条目（`timeline` 其余键不变），`evidence` 等字段保持兼容。
- `environment` 摘要字段：
  `{device: {model, android, sdk}|null, storage: {start_used_kb, start_free_kb, end_used_kb, end_free_kb,
  total_kb, delta_used_kb, min_free_kb, min_free_at, samples}, network: {start_type, end_type,
  transitions: [{ts, from, to}], airplane_ever, disconnected_samples}, app: {package, pss_kb, pss_max_kb,
  rss_kb, fps, fps_avg, janky_pct, samples}, battery: {start_level, end_level, min_level, min_at,
  charging_samples, charging, samples}, samples, interval_s, started_at?, ended_at?}`。
  `app` 保留最新 PSS/RSS/FPS 与峰值/平均；`battery` 统计有效电量样本（最低值时刻、充电样本数）。
  `storage`（含其 `samples`）只统计带存储数值的样本（作为设备基础信息）；`battery` 在存在 `temperature_c` 时汇总最高温度；旧记录缺 `app`/`battery` 时对应字段降级为 null/0。
  无设备状态样本时 `environment=null`，报告不渲染环境卡/曲线，但正常生成其余内容。
- `index.html` 头部 5 张摘要卡下方为「运行指标与节点」合并曲线卡（默认两条曲线：应用渲染帧率 + 内存 PSS，各自 y 轴，
  节点色带/泳道，静态内联 SVG，缺口/缺失不连线；其余指标仅展示为默认关闭标签）；不再渲染存储剩余曲线或环境卡内独立曲线。
- `index.html`「运行环境」区块（仅当 `environment` 非空）：设备卡（型号/Android、存储基础剩余）、应用性能、电池（起止/最低电量与温度）、
  网络、采样与网络切换列表；不再渲染存储剩余曲线。无样本不渲染该卡。
- 节点明细新增「设备状态（本节点内变化）」：相邻去重后最多 50 条，仅变化点与最后一条；失败节点固定保留
  失败时刻快照（`trigger=step_fail` 或窗口内最后一条）并标 `is_failure`；折叠行 meta 显示「状态 N」计数。
  节点表格列：时间/存储剩余/网络/内存（PSS）/帧率/电量（含温度）/触发；运行级预览末尾 30 条；完整 JSONL 全在 `device_state/`。
- `junit.xml` 失败/错误节点的 `<system-out>` 在日志/域名后追加
  `--- device state（失败时刻）---` 与一行可读摘要；节点无样本时不影响既有输出。
- 报告说明文字追加设备状态为采样值（间隔 `interval_s` 秒、失败节点展示失败时刻快照）。

#### 7.5.1 运行报表（v0.5.1，additive）

定位：运行报表是应用内主入口，从运行详情直接读取已落盘产物；`POST /api/runs/{id}/report` 保留为生成离线导出 ZIP，关闭 `report.auto_generate` 或删除导出文件不影响报表。二者共用统计口径。本期报表只针对已结束运行（`succeeded/partial/failed/stopped` 等终态）；运行中实时帧率/进度仍由现有运行监控负责，不并入报表。

**接口** `GET /api/runs/{run_id}/timeline`：未结束 → `409 CONFLICT`（`details.status`）；不存在 → `404 NOT_FOUND`；产物文件缺失不报错，对应层标 `failed`/`reason="artifact_missing"`。查询参数（均 additive）：
`from`、`to`（ISO UTC，省略=运行全段）、`layers`（逗号分隔 `metrics,steps,device_state,network,screenshots,events,logcat`，默认除 `logcat` 外全部）、`buckets`（曲线降采样桶数，省略=原始点；点过多时服务端仍按上限降采样并标 `downsampled=true`）、
`logcat_limit`（默认 200，最大 1000）/`logcat_cursor`/`logcat_q`、
`network_limit`/`network_cursor`/`network_host`/`network_result`。
首屏曲线、放大细节与点击现场均调用此接口，仅范围/层/分页不同。日志与连接记录分页必返回 `total` 与 `next_cursor`，不静默截断。进程内按 `(run_id, artifact_id, path, mtime_ns, size)` 缓存解析结果；运行删除/产物清理后按 `run_id` 失效。

**时间与区间**：所有时间 UTC 存储与查询、界面按浏览器时区显示；统一半开区间 `[start, end)`，边界记录只落一边；请求范围超出运行范围时裁剪并返回 `selection.clipped=true`。
选中规则（响应 `selection.kind`）：`step`（点击步骤/步骤泳道/步骤列表 → **节点完整窗口 `[前置等待开始, 后置等待结束]`**，即 `[started_at - before_wait_ms, ended_at]`；无 `timing` 或 `before_wait_ms=0` 时即 `[started_at, ended_at]`；窗口宽度为 0 或无有效起止时回退前后各 1.5s 上下文）、`bucket`（点击折线/空白 → 采样点所在桶，桶边界取相邻采样点中点、桶不重叠）、`context`（点击失败/截图/连接节点，有归属步骤用步骤完整窗口，否则前后各 1.5s 并标上下文窗口）、`custom`（拖拽框选精确窗口）、`full`（首屏全段）。详情顶部始终显示实际选中起止时间与 `kind`。
前端选窗与主图视野解耦：上述选中规则决定**右侧详情证据窗口**（独立按 `from/to` 请求证据，主图高亮该窗口）；主图曲线、步骤列表与覆盖状态只随 `dataZoom` 缩放范围（`zoom`）变化，点击节点/框选详情不再缩没曲线与步骤列表。「回到全段」同时清除缩放与详情选窗。
查询窗口 `steps[]` 过滤与前端像素对齐：响应 `steps[]` 与请求 `[from, to]` 的重叠判断按**节点完整窗口** `[started_at - before_wait_ms, ended_at]`（无 `timing` 时为 `[started_at, ended_at]`）相交计算，避免缩放视野落在某节点前置等待段内时该节点被漏掉；前端主图曲线区与步骤泳道所有 `xAxis` 必须显式设置 `containShape: false`、`boundaryGap: false`（防止 ECharts 因柱状图 `containShape` 默认在全窗口下扩展主轴映射区间、导致与泳道刻度错位），并共用同一 `run.range` domain 与同一组 `dataZoom` 百分比状态（数据刷新 `setOption` 不得重置 `dataZoom` 缩放位置），保证任何缩放比例下紫色色带、泳道、X 轴刻度像素级对齐。

**步骤分段计时展示（additive）**：`steps[]` 每项附带 `timing`（取自 `step_results.output.timing`，
`skipped`/旧运行/非法数据为 `null`）。**全局唯一「节点完整窗口」定义**（纯函数 `stepFullWindowMs`）：
`startMs = started_at - (timing ? max(0, before_wait_ms) : 0)`，`endMs = ended_at`（`ended_at < started_at` 视为无效）。
**紫色背景带、泳道条整体、选中描边框、右侧证据窗口、左列表起止时间五处全部严格使用该区间，逐像素对齐**：
- 曲线区背景 `markArea` 色带：画节点完整窗口 `[startMs, endMs]`，左边缘即前置等待开始，右边缘即后置等待结束；
  节点无前置/后置等待（`before_wait_ms=0` 或无 `timing`）时即 `[started_at, ended_at]`。
- **X 轴下方独立步骤泳道**（`custom` series，替代原曲线上的「节点」散点圆点）：
  条厚统一 `8px`，整条严格铺满 `[startMs, endMs]`，内部从左到右依次为三段（相邻段右侧留 `1px` 间隙）：
  1. **前置等待（浅灰 `--muted`，`opacity=0.2`）**：`[startMs, started_at]`，仅当 `startMs < started_at` 时绘制；
  2. **执行（状态色实色，`opacity=0.95`）**：`[started_at, execEndMs]`，其中
     `execEndMs = clamp(exec_ended_at, started_at, endMs)`（无 `timing` 时取 `endMs`）；
  3. **后置停顿（中灰，`opacity=0.5`）**：`[execEndMs, endMs]`，仅当 `endMs > execEndMs` 时绘制。
  三段首尾相接，因此**泳道整条与紫色色带左右边缘完全一致**，选中描边框也只框 `[startMs, endMs]`。
  步骤泳道与主图共用 `dataZoom` 缩放与 `min/max` domain，重叠步骤按 `startMs ~ endMs` 分 lane（最多 4 行）；
  点击泳道条形等价于点击该步骤：右侧详情证据窗口切到该完整窗口，不改变主图缩放范围。
- 右侧详情头部与左列表分段提示写为「前置等待 X + 执行 Y + 后置停顿 Z」（三段之和即完整窗口宽度）；
  列表行右侧大字号耗时仍显示执行耗时 `duration_ms`（title 注明「执行耗时，不含前置/后置等待」）。
  图高保持 `440` 不变。

**曲线缺口（原 UI「断点」标签）**：`gaps` 仍按区间返回 `{start, end, reason}`；界面只在某条曲线**有有效点**
（`points.length > 0`）且存在缺口时显示「曲线缺口」标签，并标注曲线来源与 `reason` 中文原因；某曲线整段无有效点
（`points` 为空）时不显示缺口列表，避免与上方的「曲线不可用」提示重复误导。

**两类帧率与 `metrics` 产物**：
- `app_fps`：前台应用渲染帧率，服务端周期读 `dumpsys SurfaceFlinger --timestats`（默认 5s，`capture.app_fps.interval_s` 控制，0=关闭额外 adb）：采集开始执行 `--timestats -clear -enable`，每周期取前台包名（`dumpsys window`）与 `--timestats -dump`，按 `layerName` 匹配前台包（如 `SurfaceView[<pkg>/...]`、`VRI-<pkg>/...`）取该层统计；同一层相邻 `totalFrames` 差 / 实际耗时得区间 FPS，首点、切应用、换层或帧数回退用该层 `averageFPS`，真实 0 帧（`totalFrames` 未增长）写 `0`；采集结束执行 `--timestats -disable`。无前台包、无匹配层或层无 `totalFrames`/`averageFPS` → `unsupported`；adb 失败或超时 → `sample_failed`；`source="surfaceflinger"`，`dims` 含 `{package, layer, frames, trigger:"interval"}`。`app_janky_pct` 取匹配层 `present2present` 直方图中 ≥34ms（约低于 30 FPS）桶的帧数 / `totalFrames` × 100（累计占比，无直方图不写）。
- `mirror_fps`：镜像编码输出帧率，1s 读 `mirror.get_session(serial)` 的 `stats()/status()`（只读内存计数，不操作设备、不依赖浏览器诊断上报或全局诊断日志），附 `session_id / max_fps / width / height / scale_pct / subscribers / dropped`。
- 两条曲线独立呈现，不合并、不求平均；共用的是**同一运行级 `kind=metrics` 产物（JSONL，一行一个指标点）与同一读取接口**，采样适配器分开。指标点格式：
  `{ts, metric, value(number|null), unit, source, dims{...}, reason?}`；一条曲线只有一个单位；`value=null` 表示缺失（带 `reason`：`unsupported|sample_failed|no_session|not_running|session_changed`），`0` 是有效值。
- 缺口断线：`null` 点断线，**相邻且同 `reason` 的连续 `null` 点合并为一个缺口区间 `[首个 null ts, 末个连续 null ts]`**（reason 变化或中间出现有效点即拆开，不跨有效段合并）；相邻点间隔 `> max(2.5 × interval, interval + 1s)` 断线（`reason="gap"`）；`app_changed`（前台包名变化）、`session_changed` 断线并标注。不插值、不把缺口画成直线、不把 0 当缺失。降采样按桶返回 min/max 保住尖峰，且不跨缺口连线。
- 高频指标只写 `app_fps`、`app_janky_pct`、`mirror_fps`；存储/网络/电量/内存上下文仍由 `device_state` JSONL 提供，查询层合并为与时间轴同步的附加轨道（不同单位不共用纵轴）。

**日志索引与截图时间**：
- `kind=logcat` 运行级采集除原 `.log` 外写同 basename 伴随索引 `.idx.jsonl`，每行 `{line, received_at, offset}`：`line` 为最终文件 0-based 行号、`offset` 为起始字节偏移、`received_at` 为后端收到该行的 UTC ISO ms；环形缓冲丢头时索引与最终文件同步对齐；原始 `.log` 内容不变；artifact `meta` 追加 `index_path`、`index_lines`，索引写失败只告警。
- 有索引的日志按 `received_at` 归窗（续行/堆栈合并到首行条目并跟随首行时间），界面仍展示原文时间；无索引（旧运行、节点切片）返回整份日志并标 `coverage="full"`，不用时区假设硬切；`logcat_q` 高亮匹配但保留上下文与总数。
- `RunContext.save_screenshot` 在 `driver.screenshot()` 返回后立即记 `captured_at`（UTC ISO ms）写入 artifact `meta` 与 `screenshot` 事件 payload；旧产物无 `captured_at` 时用 `Artifact.created_at` 并标 `approx=true`。截图按拍摄时间排序入轴；失败截图（旁路线程）按拍摄时间定位，不强制归到节点时间窗；证据面板只列窗口内真实拍到的截图。

**设备快照与覆盖状态**：
- 设备快照取选区 `[start, end)` 起点之前（含等于）最近一条 `device_state` 样本，返回 `sample_ts` 与 `age_ms`；`device` 型号/版本跨样本回溯最近含 `device` 的记录；窗口内变化相邻去重、最多 50 条；窗口内无样本时仍给最近样本并标 `in_window=false`。
- 每层返回 `{state: available|not_enabled|unsupported|failed|empty, reason?, coverage:[{start,end}]}`；判定来源为 `capture_summary` 通道、各 artifact `meta` 与缺口点，区分「未开启 / 不支持 / 采集失败 / 范围内为空」。

**响应结构（顶层 additive）**：
`{run: {id,status,started_at,ended_at,range:{start,end}}, selection: {start,end,kind,step_id?,clipped}, layers: {<layer>: {state,reason,coverage}}, series: {app_fps: {metric,unit,downsampled,points,gaps}, mirror_fps: {...}}, tracks: {memory,battery,storage,janky}, steps: [...], nodes: {failures,screenshots,network_switches,network_density}, evidence: {device_state:{snapshot,changes}, network:{items,total,next_cursor}, screenshots, logcat:{items,total,next_cursor,coverage}, events}}`。

**采集与导出兼容**：
- `metrics` 随 `capture.device_state.enabled` + 脚本 `settings.device_state` 同开同关；`capture_summary` 与 `GET /api/runs/{id}/capture` channels 追加 `metrics: {enabled, requested, active, samples, app_fps_samples, mirror_fps_samples, path, size, error}`。任一采集源失败只形成缺口与原因，不影响 run 终态与设备释放。
- `device_state` 批处理移除 `@@GFX`，`app` 只保留 `package/pss_kb/rss_kb`；`environment.app.fps/fps_avg/janky_pct` 与节点「帧率」列改从 metrics 汇总，旧运行无 metrics 时回退 `device_state` 旧字段；导出 ZIP 与报表同口径，同一指标数字一致。`steps.json` 顶层 additive 增加 `metrics` 摘要（`app_fps`/`mirror_fps` 的 `samples/min/max/avg/interval_s`，无数据为 null）；`index.html` 仍为无外部资源的静态摘要、既有字段与区块不变。
- 网络采集仍为域名模式（host/port/scheme + result + duration_ms），报表呈现为「连接记录」；HTTPS 不记录方法/路径/状态/正文。不新增 DB 表、`schema_version` 保持 1、不新增脚本 `settings` 字段与节点类型；旧运行逐层降级。

### 7.6 设置（be-core）
GET /api/settings → {effective, sources, schema, config_file}
  （schema 每项含 additive `default` / `default_display`（空值默认的可读展示，如数据目录绝对路径） /
  `help`（可选长说明，前端标题右侧 HelpTip 展示） / `layer`(bootstrap|runtime) / `writable` / `env`）；
PUT /api/settings {values}（写 config.json；null=从文件移除该项；bootstrap 项 → 400 INVALID_ARGUMENT）；
DELETE /api/settings/{key}（从文件移除；bootstrap 项 → 400）；
POST /api/settings/reset（移除文件里所有设置页管理的项，启动项不动）；
POST /api/settings/reload（重新读取 config.json；返回 restart_required 列出需重启的启动项）；
GET /api/settings/scrcpy/options（白名单+校验，渲染表单用）；
GET /api/health → {status,version,db,adb:{path,version,devices},data_dir,scripts_dir,config_file}。

v0.2.5 起 `SETTINGS_SCHEMA` 补充两个 `DEFAULTS` 已有但未展示的 key：
`adb.connect_timeout_s`（int，1..120，应用组件 → ADB）、`scrcpy.jar`（string，应用组件 → scrcpy-server，留空用 vendor 内置 jar）。
v0.2.6 另新增 `scrcpy.scale`（int，50..100，按设备自然长边缩放百分比），`scrcpy.max_size` 改为缩放后的长边上限
（默认 4096，不再放大）；`scrcpy.max_fps` 范围改为 0..240、**默认 0（不限，跟随设备刷新率，与 scrcpy 一致）**；
`MirrorStartRequest.max_fps` 同步为 0..240。
不改 settings 表结构、不做 migration；主题/语言只存前端 localStorage。

### 7.7 根变量（be-core）
GET /api/variables → `{variables: {name: str}, path}`；文件不存在/空文件 → `variables={}`。
PUT /api/variables `{variables}` → 原子写 `~/.autotest/variables.json`（`AUTOTEST_VARIABLES` 可覆盖路径），
返回同一结构。校验：必须是 JSON 对象；键匹配 `[A-Za-z0-9_.-]+`；值是字符串（文件里的数字/布尔会转字符串）；
根变量之间不得有循环引用或未知引用（`VALIDATION_ERROR`，details 带 `path` 与 `errors`）。
文件损坏时 GET 也返回 `VALIDATION_ERROR`，不会静默清空/覆盖原文件。

### 7.8 项目（be-core，v0.4.0）

项目 = 脚本的归属分组（一个脚本最多属于一个项目），注册表是 `<scripts_dir>/.projects.json`（§2），
脚本只存 `project_id`；移动脚本只改一个字段，文件不动、子脚本引用不受影响。不做嵌套。

- `GET /api/projects` → `{items:[{id,name,color,notes,created_at,updated_at}], total}`，按名称排序（大小写不敏感）；
- `POST /api/projects {name, color?, notes?}`：`name` 去空白后 1–80 字、大小写不敏感唯一，重名 → 409 CONFLICT，
  空名 → 400 INVALID_ARGUMENT；`color` ∈ `""|blue|green|violet|amber|cyan|gray`，其他值 → 400；`notes` ≤ 2000 字；
  id 形如 `p_<12hex>`。**颜色是保留字段**：前端当前不用它做区分（项目作为「容器」用中性半透灰 chip + 文件夹图标展示，
  颜色只留给类型 / 状态标签），保留是为了以后需要自定义配色时不再改契约；
- `GET /api/projects/{id}`（404）；`PUT /api/projects/{id} {name?,color?,notes?}`：没传的字段不变，
  `color` 显式传空串 = 自动配色，重名 → 409；
- `DELETE /api/projects/{id}?move_to=<项目 id|none>`：项目非空且未给 `move_to` → 409 CONFLICT
  （details=`{id,count}`）；给了则把成员脚本逐个迁到目标（`none` = 未归类）再删除项目，
  → `{ok, id, moved, failed:[{id,code,message}]}`（单条迁移失败不影响其他）；`move_to` 指向自己 → 400、
  指向不存在的项目 → 404；
- 注册表文件缺失 / 损坏 = 空项目列表 + 告警（不崩溃、不自动覆盖），下一次写入才重建；
  脚本指向已删除项目时按「未归类」参与筛选与 facets，资源里仍原样返回该 `project_id`。

## 8. 录制挂钩（`app/recorder/hooks.py`，Lead 已写）

```python
pre = hooks.on_before_pointer(serial)   # click 类注入前，同步 dump_hierarchy（无录制→None）
driver.click(x, y)
hooks.on_action(serial, "tap", {"x": x, "y": y, "duration_ms": 0}, pre)
# 滑动：环缓冲 + 事后补抓（session 内部，≤2 dumps/事件）
hooks.on_action(serial, "swipe", {...})
```
kind ∈ tap|long_press|swipe|drag|input|key|app。
RecorderSession 需实现：`before_pointer() -> dict|None`、`handle(kind, payload, pre)`、`note_manual(kind, payload)`。

v0.2.5 手势回放补充：
- 录制事件 `swipe/drag` 可带 `path:[{x,y,dt_ms}]`（物理录制与镜像录制都采集；最多 240 点）。
- 手势分类同时看「起点→终点直线位移」与「轨迹离起点的最大距离」：画圆/画圈即使回到起点，
  只要轨迹范围超过 10px，就按 swipe/drag 保留 path，不再误判成点击/长按。
- 回放优先级：当前设备有活跃镜像会话 → 通过 scrcpy control 通道按 `dt_ms` 逐点注入 DOWN/MOVE/UP，
  保留轨迹形状、变速和末端停顿；没有镜像会话 → 退化为两点 u2 swipe。
- 不再使用 u2 `swipePoints` 回放录制轨迹（部分 Unity/游戏设备上会长时间不返回，卡到节点超时）；
  无轨迹的手动 drag 节点仍走驱动原生 drag。
- 节点超时自动覆盖 `duration_ms + 2s`，避免长按/长滑被默认 8s 超时截断。
物理录制：`app.android.getevent.stream_events(serial, on_touch, on_key, stop_event)` 产出
`TouchSample{t,x,y,down,tracking_id,pressure}` / `KeyEvent{t,keycode,down}`，PhysicalRecorder 消费并转换。

## 9. 时间线与三环保护（be-runner 必做）

- 轮询型等待统一 350ms（config engine.poll_interval_ms）；所有等待可被 pause/stop 打断（≥每 350ms 检查）；
- 节点 timeout_ms（默认 settings.default_timeout_ms，上限 600s）→ StepTimeout；
- 节点停顿 `delay_before_ms` / `delay_after_ms` 在动作前/后执行，实际值 = 节点值（>0）否则脚本默认
  `settings.default_delay_*_ms`；停顿同样可被 pause/stop 打断（`sleep_interruptible`），且录制脚本的默认停顿为 0；
- 节点超时规则：① 显式 `timeout_ms` 永远是硬上限；② 未显式设置时，`wait` 节点按
  「等待时长（sleep 的 ms / until 的 timeout_ms）+ 2s」自动抬升，避免继承的 8s 默认值静默截断；
  ③ `sub_script` 节点未显式设置时不再用脚本默认 8s 切整段子脚本，最多到 step_max_timeout_ms/总预算
  （子脚本内部各节点仍有自己的节点超时）；④ 截图节点未显式设置时按
  `engine.screenshot_timeout_ms`（默认 60000ms）抬升，避免 adb screencap 大图/重试被 8s 误杀。
  截图在超时/停止后才返回时直接丢弃，不落盘；失败现场截图由旁路线程采集，主引擎最多等
  `engine.failure_screenshot_timeout_ms`（默认 5000ms），超时后取消并丢弃，不能阻塞 stop/最终状态；
  stop / worker 仍在运行 / 保护环失败不采集失败截图。失败现场截图不会与仍卡在设备调用里的旧线程并发。
  UI：wait 节点未显式设置节点超时时，输入框占位符显示「自动 N ms（等待 + 2s）」；显式值小于该下限时
  显示黄色提醒，避免用户把节点超时误当成等待超时。撞到引擎上限时错误信息会写明「等待 X ms 超过节点超时上限
  Y ms，已按上限截断」；
- 运行总时长 engine.max_total_ms（默认 30min，**活跃时间**口径，paused 不计）；
- 步骤总预算 engine.max_steps（默认 2000，含 retry/goto 重跳）；
- goto 重入重置目标节点及其后的 retry 计数；重跑当前节点清零；
- stop 优先级最高：正在执行的动作最多等 5s 后强切（节点 failed，error.code=STOPPED）；
- 节点级取消令牌：节点超时/stop 强切时置位，执行线程在定位轮询与每次注入前检查；
  scrcpy 轨迹回放中止时补一个 UP 并抛错，**不**回落到 u2 两点 swipe；
- 节点超时（无论执行线程是否在 200ms 收尾窗口内退出）本轮都**不自动重试**
  （错误码仍为 STEP_TIMEOUT），避免动作已注入后重复执行；重试只用于目标解析/设备瞬时错误等
  快速失败场景。
- 镜像流式触摸按 WS 订阅者 owner 隔离（一个 serial 同时只有一个 owner 的手势）；
  WS 断开时为该 owner 补 UP，超过 30s 的陈旧手势在下一次 down 前释放；
- 取消链：父 sub_script 节点超时/强切会沿所有祖先链传播，子/孙引擎立即退出，不再写子步骤结果；
  子级等待（wait/when/暂停）同样可被父级取消打断。
- `when` 求值在引擎线程同步执行；轮询间检查 stop/父级取消/总超时，但单次 `dump_hierarchy/current_app`
  仍受驱动自身超时约束，可能超过 `when.timeout_ms`（已知限制，硬 watchdog 留后续）。
- 断点与 `run_from` 只作用于 root 脚本；子脚本同名 step id 不会误命中，子上下文也不会消费 root 的
  `pending_run_from`。
- pause/resume/step/run_from 由 controls 状态机管，run 从线程池执行（asyncio.to_thread 包同步引擎）。

### 9.1 运行期边界防护（Boundary Guard，v0.4.3）

- **检测点**：注入动作（click/long_click/swipe/drag/input 的 target 点击/clear_text/input_text/hide_keyboard/
  key/app 的 launch/stop/clear/restart/grant/shell）真正调用驱动前执行 `before_mutation()`（保留原 stop/取消/
  超时检查，再每次探测边界，探测后再次检查 stop/取消/超时）；读动作 wait until/assert/screenshot 开始前走只读评估；
  `wait_condition`、`when` 轮询、`resolve_target`/`wait_for` 定位轮询每次迭代调用 `boundary_tick()`（按 1000ms 节流）。
  `sleep` 不轮询，由下一节点闸门兜底。`mode=off` 不增加任何设备调用/事件。
- **探测**：先 `current_app()` 取前台包名/Activity；仅当需要校验 `when_text_any` 或解析 click 目标时才
  `dump_hierarchy()`，同一轮复用同一棵树；允许包且无应用内规则可能命中时不 dump。探测异常/空包名 fail-closed：
  初次判定 `APP_ESCAPED/probe_failed`，验证阶段 `POPUP_UNHANDLED/probe_failed`。
- **打断与重跑**：仅未注入时抛内部异常 `BoundarySuspended` 打断节点/when；不记失败 StepResult、不消耗节点 retry、
  不触发 on_fail、不更新 retry 计数；`step_started` 只发一次，重跑不产生额外失败结果。已注入后发现的异常只记录
  pending（写 `BoundaryState` 并发一次 `popup_detected`），不截断当前节点；下一节点闸门/轮询（pending 存在时绕过
  节流）处理。单节点被边界打断重跑上限 3 次，超出 `POPUP_UNHANDLED/too_many_suspends`。边界处理与重跑消耗活跃时间
  （计入 `max_total_ms`），不计入 `max_steps`；重跑不重复 `check_step_budget`/`step_started`/前置停顿/`step_retry`。
- **auto 判定顺序**：命中集合 = 包名命中且（无 when_text_any 或文本命中）；无命中时包允许→无弹窗继续，包不允许→
  `APP_ESCAPED/no_rule_matched`。命中集合非空且 run 已处理数达 `max_handled_per_run`→`POPUP_UNHANDLED/run_limit_exceeded`。
  按规则顺序取第一条完整可执行规则：次数耗尽记 `rule_exhausted`，click 目标缺失/歧义记 `target_not_found`/
  `target_ambiguous`（不猜坐标、不点多个）；全部被阻塞时取按序遇到的第一个 blocker reason。strict 越界报
  `APP_ESCAPED/unexpected_package`（rules 忽略）。
- **处置与验证**：执行动作前发 `popup_detected`，再检查 stop/取消/暂停；click 用节点中心坐标，key 调 `driver.key("back")`；
  动作抛错按 `POPUP_UNHANDLED/verify_failed`（details.cause）终止。验证最多 2000ms（350ms 轮询，可被 stop/pause 打断）：
  确认前台回到 `allowed_packages`；应用内规则还要确认命中的文本在层级树消失。成功累加规则/运行计数并发
  `popup_handled`，节点/when 从头重跑；失败发 `boundary_violation` 后按 `POPUP_UNHANDLED/verify_failed`（验证探测异常
  为 `probe_failed`）终止，不循环点击。
- **run-fatal 传播**：`APP_ESCAPED` / `POPUP_UNHANDLED` 与 `TOTAL_TIMEOUT` / `MAX_STEPS_EXCEEDED` 同属 run 级致命错误：
  当前节点记 failed 并带错误码/details.reason，其余节点 skipped(after_fail)，运行 failed；不可重试、不被
  `on_fail=continue/goto` 或子脚本 `SUB_SCRIPT_FAILED(handled)` 吞掉；子脚本内触发时原样上抛到根运行。
- **stop/pause**：检测、关闭、验证每轮检查 `should_stop()`/`cancelled_by_ancestor()`/`wait_if_paused()`；stop 触发
  `RunStopped` → 运行 stopped，不写边界错误码、不发 `boundary_violation`。
- **失败留证**：终止前按 daemon 线程 + `engine.failure_screenshot_timeout_ms` 模式截图（不受 `screenshot_on_fail`
  开关影响），产物名 `<node_address>_<step_id>_<名称>-boundary.png`，`meta={"source":"boundary","reason":...}`；
  不写回脚本快照；截图失败/超时不影响终止与最终状态；`boundary_violation` 与步骤 error/details 带同一 `artifact_id`。
  这是“保护环失败不采集失败截图”的显式例外；stop 时不采集边界证据。
- **尾部语义**：已注入后发现的异常不在本节点打断；若之后还有节点（含子脚本返回父级后的兄弟节点），由下一次闸门/轮询
  处理。若该节点已是运行中最后一个实际执行节点，本次运行按当前结果结束（保留 pending 的 `popup_detected` 与结束
  `log` 告警，不回溯改写已通过节点）；下一次仍声明同一 boundary 的脚本首节点闸门按实时前台兜底。边界状态不跨运行持久化。
- **固定内部常量**（`app/runner/boundary.py`，不暴露设置）：轮询检测节流 1000ms、验证窗口 2000ms / 轮询 350ms、
  单节点重跑上限 3 次。
- **非目标**：不做 OCR/图像识别；不内置任何自动点击系统弹窗的默认规则；纯 GL/Canvas 应用内弹窗仍由脚本节点处理；
  不新增节点类型，`schema_version` 保持 1；不改 `when` 强制结束架构限制；不做“弹窗时自动暂停等人确认”。

## 10. scrcpy 镜像（be-media 必做）

- 固定 scrcpy-server **v5.0.1**（官方资产名 `scrcpy-server-v5.0.1`，**无 .jar 后缀**，落地为
  `backend/vendor/scrcpy-server-v5.0.1.jar`，官方 SHA256 `764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536`，
  锁文件 `backend/vendor/scrcpy.lock.json` 已就位）；
- 启动参数（v5.0.1 实测合法集合）：`log_level max_size max_fps video_bit_rate crop display_id audio video
  control tunnel_forward send_device_meta send_frame_meta send_dummy_byte send_stream_meta clipboard_autosync power_on cleanup scid`；
  **没有 `socket=`**；socket 名由 `scid` 派生：`localabstract:scrcpy_<scid 8位小写hex>`；
  固定 `audio=false video=true control=true tunnel_forward=true send_device_meta=true send_frame_meta=true
  send_dummy_byte=true send_stream_meta=true`；jar 每次 start 前校验/必要时重推，清理时**不删设备端 jar**；
- 字节流（v5.0.1 `device/Streamer.java` 实证）：
  `[1B dummy=0x00][64B device name][4B codec id "h264"][12B session meta: flags u32|w u32|h u32]`，
  之后每包 `[12B: pts_and_flags u64 BE | size u32 BE][size B Annex B payload]`；
  flags：bit61=KEY_FRAME，bit62=CONFIG（CONFIG 包=SPS/PPS，必须消费并拼到下一个视频帧前）；
  pts = pts_and_flags & ~(1<<61) & ~(1<<62)；session meta 变化（旋转/改尺寸）→ 重发 config；
  连接顺序 video → control（只连 video 时 server 不出帧）；
- 后端→前端 WS 帧保持 `[u64 pts][u32 len][Annex B payload]` 不变（前端按此实现）；
- 分辨率：`scrcpy.scale`（50..100%）按设备自然长边缩放，再由 `scrcpy.max_size` 封顶；启动时探测
  `wm size`，探测失败回退到绝对上限；不放大。三档画质：轻量 70%、标准 85%、高清 100%（100% 为原生；4096 为 scrcpy 硬上限）；
- 帧率：`scrcpy.max_fps` 默认 **0** = 不限（跟随设备刷新率），透传 `max_fps=0`。
  已对 scrcpy master 源码核实默认值：`server/.../Options.java` 里 `maxFps`（float，未赋值即 0）、`maxSize`（0 = 不缩放）、
  `videoBitRate = 8000000`（8 Mbps）；`doc/video.md` 亦写明“默认按设备分辨率镜像”“默认码率 8 Mbps”。
  30fps 会多一帧采样等待且滚动不顺，是与 scrcpy 观感差距最大的单一因素；
  帧率是与画质正交的独立设置：限帧只在电脑解码跟不上时才需要（解码队列积压会主动丢帧，表现为一顿一顿），
  官方对性能问题的建议是降分辨率/码率而不是限帧。预设只描述画质（缩放+上限+码率），不含帧率：
  轻量 70%/6M、标准 85%/10M、高清 100%/16M；调帧率不会让预设变成“自定义”。
  `from_settings()` 对该 key 不做 `or` 兜底（0 是合法值）；
- 关键帧：`split_nals` 用 `bytes.find` 定位起始码（逐字节版在 i7-4578U 上扫一个 291KB IDR 要 37ms 并独占 GIL，
  卡住 asyncio 循环上的触摸/WS 发送）；前端热路径 `inspectAnnexB` 只看前导 NAL，P 帧不再全量切分；
- 旋转：视频尺寸变化→新 SPS→重发 config；stream→device 逆映射由 MirrorSession 维护（含 max_size/crop/rotation）；
- 崩溃/断线自动重启（≤3 次/分钟），WS 发 error 保持连接；
- 启动自检：socket 数、首帧 ≤8s、codec 字符串从 SPS 解析；
- 孤儿清理：只清理本进程历史 session 的 localabstract forward，不动别人的。

## 11. 配置分层（be-core）

配置**只存文件**，三层，从低到高：**代码默认 < 配置文件 < 环境变量**。数据库只存运行数据
（runs/step_results/run_events/artifacts/reports 等），不再有 settings 表这一层。

- 配置文件：`$AUTOTEST_CONFIG` 或 `~/.autotest/config.json`；嵌套 JSON，按点号读写
  （`{"engine":{"default_timeout_ms":5000}}` ↔ `engine.default_timeout_ms`）。
- 设置页保存 = **原子写配置文件 + 立即 `reload_file_layer()`**（临时文件 + `os.replace`），
  所以保存后即时生效；其余 key 的生效时机见 §9/§12.1（engine 下一次运行、scrcpy 重启镜像）。
- `engine.screenshot_timeout_ms`（默认 60000）：截图节点未显式设置 `timeout_ms` 时的下限；
  显式节点超时优先，最终受 `engine.step_max_timeout_ms` 限制。
- 手改配置文件后：`POST /api/settings/reload` 重载，或重启；非法 JSON 时保存接口直接 400，
  **绝不覆盖用户手写的文件**。
- 环境变量：`ENV_MAP` 白名单（`AUTOTEST_DATA_DIR` / `AUTOTEST_ARTIFACTS_DIR` / `AUTOTEST_ADB` /
  `AUTOTEST_HOST` / `AUTOTEST_PORT` / `AUTOTEST_TOKEN` / `AUTOTEST_SCRCPY_JAR`），优先级最高；
  `AUTOTEST_CONFIG` 只用于选配置文件路径，不参与值合并；
  `AUTOTEST_VARIABLES` 只用于选根变量文件路径（默认与 config.json 同目录的 `variables.json`），不参与值合并。

**v0.5.0 新增配置键**（均可在设置页查看/保存并即时生效，无需重启）：

| key | 类型 | 默认 | 说明 |
|---|---|---|---|
| `capture.device_state.enabled` | bool | `true` | 设备状态全局默认（脚本 `follow` 时生效；脚本 `on` 覆盖）；手动单次采样仍要求此开关开启 |
| `capture.device_state.interval_s` | int | `10` | 设备状态后台采样间隔秒；范围 0–600，0 = 仅在开始/结束/失败时采样；存储作为基础信息只在开始/手动采样，结束/失败/周期均不算存储 |
| `report.auto_generate` | bool | `true` | 运行结束自动生成报告（`include_video=false`）；失败只记 `report_failed` |
| `capture.network.mode` | enum | `domain` | 抓包模式；本期只接受 `domain`，`http` 为 P2 预留（保存校验拒绝，手动/自动抓包 fail-closed） |

**三态「跟随设置」新增默认键**：

| key | 类型 | 默认 | 说明 |
|---|---|---|---|
| `engine.screenshot_on_fail` | bool | `true` | 脚本 `settings.screenshot_on_fail="follow"` 时的默认开关 |
| `engine.screenshot_each_step` | bool | `false` | 脚本 `settings.screenshot_each_step="follow"` 时的默认开关 |

**v0.5.1 新增配置键**：

| key | 类型 | 默认 | 说明 |
|---|---|---|---|
| `capture.app_fps.interval_s` | int | `5` | 应用渲染帧率（SurfaceFlinger timestats）采样间隔秒；范围 0–300，0 = 关闭这部分额外 adb（不开启/不采样）；镜像输出帧率仍按 1s 只读内存计数 |

旧 `capture.network.mode` 值 `off|manual|run` 在读取时映射为 `capture.network.enabled` 并移除旧值；
新值 `domain|http` 不再移除。`SETTINGS_SCHEMA` 同步登记上述 4 项及默认值/范围/说明。

**启动项（bootstrap，`config.BOOTSTRAP_KEYS`）**：打开数据库之前就要确定的值——
`runtime.data_dir`、`runtime.artifacts_dir`、`runtime.frontend_dir`、`server.host`、`server.port`。

- 首次载入时**冻结**（`_BOOTSTRAP_LOCKED`）：运行中 reload 文件不会改变它们，只记 warning；
  `POST /api/settings/reload` 返回 `restart_required` 列出"改了但要重启"的启动项。
- 设置页只读展示；`PUT/DELETE /api/settings` 对它们返回 `INVALID_ARGUMENT`（details 带配置文件路径与环境变量名）。
- 原因：`data_dir` 里就放着数据库文件，运行中切换会出现「DB 在旧目录、artifacts 在新目录」的分裂状态。

**旧库迁移**：v0.2.8 起配置不再写 `settings` 表；启动时 `migrate_db_settings_to_file()` 把旧行一次性写入
配置文件（启动项行忽略并告警），写成功后才删除 DB 行，失败则保留待下次重试。

`GET /api/settings` 每项附带 additive 字段 `default` / `layer`(bootstrap|runtime) / `writable` / `env`，
响应顶层附 `config_file`。`config.py` 暴露 effective()/get()/sources()/layer_of()/db_writable()/env_var_for()/
write_file_values()/bootstrap_pending_changes()。

旧 note：`engine.default_delay_before_ms` / `engine.default_delay_after_ms` 只作为新建脚本的停顿初值（见 §3），
不参与运行时兜底。
## 12. 前端页面（fe-core 与 fe-mirror 边界）

v0.2.5 路由与导航：
- 主导航四项：`/console`（控制台）、`/scripts`（脚本）、`/recorder`（录制）、`/settings`（设置）；
  顶部栏不再放页面切换，设备选择在控制台镜像卡头部。
- `/` → `/console`；`/devices` → `/console`（旧链接兼容）；`/runs` → `/scripts?tab=runs`；`/runs/:id` 保留运行详情；
  `/runs/:id/timeline`（v0.5.1）为运行报表页，从运行详情「查看报表」进入，不加入左侧主导航。
- `/scripts` 用 `?tab=library|runs` 区分脚本库与运行记录，数量来自接口 `total`；`?project=<id>`
  （或 `none`）作为进入页面时的项目筛选初值；`/scripts/:id` 编辑；
  `/recorder?new=physical` 自动打开新建真机录制弹框；`/recorder/:id` 详情。
- 脚本页/编辑器「运行」统一跳 `/console?tab=auto&script=<id>`，由控制台自动控制用当前设备启动；
  不再有 RunScriptModal，也不再在编辑器里收集设备/变量。

前端边界：
- 请求走 `src/api/client.ts`（axios 封装，统一错误信封提示，baseURL `/api`）；
- 类型唯一来源 `src/types/api.ts`（Lead 已写，只许向后兼容追加）；后端响应 schema 由
  `scripts/export_openapi.py` 导出到 `docs/openapi.json`，前端 `npm run types:gen` 生成
  `src/types/generated.ts`，`src/types/contract.ts` 用编译期断言校验手写类型与生成类型一致；
  CI 会跑 `export_openapi.py --check` 与 `npm run types:check` 防止漂移；
- `features/mirror/**` 提供 canvas/WebCodecs/输入映射与 RecordingBar；控制台 `MirrorStage` 复用，
  `features/console/**` 负责控制台页面与手动/自动面板；
- 录制事件实时流：前端 `src/api/useRecordingEventsWs.ts` 连接 `/ws/recordings/{id}?since_seq=`，
  WS 不可用时回退 4s 轮询；事件表内存上限 1000 条。
- 主题：`localStorage['autotest.theme'] = light|dark|system`，`<html class="dark">` 切换；不进后端设置。

## 12.1 运行期补充约定（集成期定稿）

- **鉴权范围**：`security.token` 在 v1 只用于镜像 WS（`/ws/mirror/{serial}?token=`）校验；REST 端点不做鉴权
  （默认仅绑 127.0.0.1）。REST 鉴权与 CORS 收紧闭源进 v1.1。
- **data_dir 生效时机**：`runtime.data_dir` / `runtime.artifacts_dir` 属于启动项（§11），只能改配置文件或
  环境变量，**重启进程生效**；设置页只读展示，并提示配置文件路径与环境变量名。
- **fake 设备**：`GET /api/devices` **只在环境变量 `AUTOTEST_FAKE_DEVICE=1` 时**包含 `fake-1`
  （列表项带 `"fake": true`）；默认无真机返回空列表，不把“未连接/adb 不可用”伪装成可用设备。
  `get_driver("fake-*")` 显式传参始终可用，供联调/测试。
- **环境变量层**（优先级最高）：`AUTOTEST_DATA_DIR` / `AUTOTEST_ARTIFACTS_DIR` / `AUTOTEST_ADB` /
  `AUTOTEST_HOST` / `AUTOTEST_PORT` / `AUTOTEST_TOKEN` / `AUTOTEST_SCRCPY_JAR` / `AUTOTEST_CONFIG` /
  `AUTOTEST_VARIABLES`。
  优先级：默认 < 配置文件 < DB settings < 环境变量；启动项不参与 DB 层（§11）。
- **ScreenRecorder 产物**：设备端 `screenrecord` 录 mp4 → SIGINT 收尾 → `adb pull` → 校验 ftyp/moov → 清理设备端临时文件；
  `stop() -> (Path, size)`，失败不留损坏文件（报 DEVICE_UNAVAILABLE）。
- **录制工具条唯一入口**：控制台 → 手动控制 → 镜像录制（`RecordingBar`，固定 `mode=web`）；真机录制从录制页新建。

## 13. v1 不做（明确出界）

冷恢复/检查点、双帧一致性校验、元素吸附、图像模板匹配、OCR、批量执行、run_events 归档、
pywebview 桌面壳、截图轮询降级。触发即回复"超范围，进 v1.1 清单"。

## 14. 跨模块借用接口（并行开发的缝合线；实现方必须严格满足签名，调用方按签名 mock 测试）

### 14.1 be-driver 对外暴露
```python
# app/android/selectors.py
@dataclass
class ResolvedTarget:
    x: int; y: int
    node: "HierarchyNode | None"   # point 定位时为 None
    bounds: list[int]

class TargetNotFound(Exception): ...   # str(e) 给用户看

def resolve_target(driver, target: Target, timeout_ms: int = 0,
                   poll_interval_ms: int = 350,
                   should_abort=None, on_poll=None) -> ResolvedTarget
    # by=point 立即返回；元素定位轮询至 timeout_ms（0=只查一次）；should_abort()->bool 可打断
    # on_poll: 可选回调，每轮迭代调用一次（v0.4.3 boundary_tick）；回调异常原样向上传播

def check_condition(driver, target: Target, state: str = "visible") -> bool
    # 单次检查目标是否满足 state

def wait_for(driver, target: Target, state: str, timeout_ms: int,
             poll_interval_ms: int = 350, should_abort=None, on_poll=None) -> bool
    # 轮询等待；超时返回 False（不抛）；on_poll 语义同上
```
```python
# app/android/adb.py
def adb_path() -> str                    # config.find_adb 缓存
def run_adb(args: list[str], timeout_s: float = 15) -> CommandResult
def list_devices() -> list[dict]         # [{serial,state,meta...}]（detailed 状态）
def forward(serial, local, remote) / remove_forward(serial, local)
def push_file(serial, local, remote) / pull_file(serial, remote, local)
def shell_bytes(serial, command) -> bytes   # exec-out，二进制安全
```
```python
# app/android/u2_driver.py
class U2Driver:                          # 实现 Driver 协议
    def __init__(self, serial: str): ...
def create_u2_driver(serial: str) -> U2Driver
```
```python
# app/android/screen.py
def screenshot_png(driver) -> bytes      # 带 PNG 头校验
class ScreenRecorder:                    # 设备端 screenrecord → SIGINT 收尾 → adb pull
    def start(self, name: str, bit_rate: int, time_limit_s: int) -> None
    def stop(self) -> tuple[Path, int]   # (mp4 路径, 大小)
```

### 14.2 be-core 对外暴露（services/device_registry.py）
```python
FAKE_PREFIX = "fake"
def list_devices(refresh: bool = False) -> list[dict]     # 契约 §7.1 GET /api/devices 的 items
def get_driver(serial: str | None = None) -> Driver
    # serial=None/"auto" -> 唯一在线设备；serial 以 "fake" 开头 -> 注册表内 FakeDriver 单例
def acquire(serial: str, purpose: "run" | "recording" | "mirror", ref_id: str) -> None
    # 已被占用 -> raise ApiError("DEVICE_BUSY", ...)
def release(serial: str, purpose: str, ref_id: str) -> None
def occupancy(serial: str) -> list[dict]                  # [{purpose, ref_id}]
def is_busy(serial: str) -> bool
```
> run 与 recording 互斥、mirror 与两者兼容；同 purpose 重复 acquire 同 ref 幂等。

### 14.3 be-media 对外暴露（app/mirror.py）
```python
def map_normalized_to_device(serial: str, nx: float, ny: float) -> tuple[int, int] | None
    # 无活跃镜像返回 None（调用方报 INVALID_ARGUMENT）
def mirror_status(serial: str) -> dict                    # {active,width,height,rotation,...}
```
api/mirror.py：POST /api/devices/{serial}/mirror/start|stop、GET .../mirror/status、WS /ws/mirror/{serial}。

### 14.4 be-runner 对外暴露
```python
# app/runner/engine.py
def start_run(run_id: int) -> None          # 线程池里跑；幂等（已 running 忽略）
# app/runner/controls.py
def request_pause(run_id) / request_resume(run_id) / request_stop(run_id)
def request_debug(run_id, action: str, step_id: str | None)
def run_control_state(run_id) -> dict
# app/events.py
class RunEventBus:  @staticmethod emit(run_id, type, payload) -> int   # 返回 seq
                    @staticmethod subscribe(run_id) -> asyncio.Queue   # WS 用
                    @staticmethod replay(run_id, since_seq) -> list
```

### 14.5 be-report 对外暴露
```python
# app/recorder/session.py
class WebRecorderSession:   # 实现 recorder.hooks.RecorderSessionLike
    def __init__(self, recording_id: str, serial: str, driver_getter): ...
class PhysicalRecorder:
    def __init__(self, recording_id: str, serial: str, driver_getter): ...
    def start(self) / stop(self)
# app/report/builder.py
def build_report(run_id: int, include_video: bool = False) -> dict   # {report_id,path,size,url}
```

### 14.6 集成规则
- 所有跨模块 import 按上述签名写；对方文件暂不存在时**不阻塞自己开发**：测试里 monkeypatch/自建桩；
- main.py（be-core）用动态路由发现：遍历 app.api 包内模块，把 `router`（HTTP，可带 `/api` prefix）与 `ws_router`（WS，挂根路径）自动 include；新增模块不要再用绝对 `/api/...` 路径，也不要让 WS 走 `/api` 前缀；
- 每人只跑自己的测试：`uv run pytest tests/test_<域>_*.py -q`；全量 pytest 由 Lead 在集成时跑；
- 完成后向 Lead 发消息：改动文件清单 + 测试结果 + 已知坑。
