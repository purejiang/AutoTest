# AGENTS.md

本文件给在本仓库工作的 AI 编码 agent 使用；人类向说明从 [README.md](README.md) 开始。
契约（错误码 / DB / 脚本 JSON / 驱动接口 / WS / REST / 配置）一律以
[docs/contracts.md](docs/contracts.md) 为准；本文件与契约冲突时，契约优先。

## 1. 项目是什么

AutoTest 是本地单机的 Android UI 自动化测试平台：**连接手机 → 镜像 / 录制 / 编排脚本 → 顺序执行 → 生成报告**。
前后端在同一个仓库、同一个 tag 里发布。

| 层 | 技术 |
|---|---|
| 后端 | Python 3.12、FastAPI、SQLAlchemy 2 + SQLite(WAL)、adb / uiautomator2 / scrcpy |
| 前端 | Vue 3.5 + Vite + TypeScript + Element Plus + Pinia + Vue Query + CodeMirror 6 |
| 测试 | pytest（FakeDriver，无需真机）、Vitest + happy-dom |
| 构建 / 部署 | uv、npm、PyInstaller 单文件、`scripts/*.sh` / `*.ps1` |

- `frontend/` 是唯一主前端；`frontend-react/` 是 v0.1.3 冻结回滚备份，**不要修改、不要加功能**。
- `backend/vendor/scrcpy-server-v5.0.1.jar` 和 `scrcpy.lock.json` 是离线运行资产，版本 + SHA256 锁定，不要删除或替换。
- 当前迭代是 v0.5.1（运行报表：时间轴指标与时间窗证据），计划和进度见
  [docs/v0.5.1-development-plan.md](docs/v0.5.1-development-plan.md)；上一期 v0.5.0（运行期统一采集器与设备状态报告）见
  [docs/v0.5.0-development-plan.md](docs/v0.5.0-development-plan.md)；更早的 v0.4.3（运行期弹窗防护 Boundary Guard）见
  [docs/v0.4.3-development-plan.md](docs/v0.4.3-development-plan.md)；更早的计划文档只作历史参考。

## 2. 环境与常用命令

前置：Python **3.12** + [uv](https://docs.astral.sh/uv/)；Node **20.19+ / 22+** + npm；adb 仅真机/联调需要。
首次安装：`sh scripts/setup.sh`（Windows：`powershell -ExecutionPolicy Bypass -File scripts\setup.ps1`）。

### 后端（Python / pytest / ruff）

| 目的 | 命令 |
|---|---|
| 安装依赖 | `cd backend && uv sync --extra dev` |
| 全量测试 | `cd backend && uv run pytest -q` |
| 单个测试文件 | `cd backend && uv run pytest tests/test_runner_engine.py -q` |
| 按关键字跑测试 | `cd backend && uv run pytest -q -k "mirror"` |
| Lint（CI 同款） | `cd backend && uv run ruff check app` |
| 本地起后端 | `cd backend && uv run uvicorn app.main:app --reload --port 8787` |
| 环境自检 | `cd backend && uv run python ../scripts/check_env.py` |
| 校验 OpenAPI 是否最新 | `cd backend && uv run python ../scripts/export_openapi.py --check` |
| 重新导出 OpenAPI | `cd backend && uv run python ../scripts/export_openapi.py` |
| 导入冒烟 | `cd backend && uv run python -c "import app.main"` |

### 前端（Vue / Vitest / ESLint）

| 目的 | 命令 |
|---|---|
| 安装依赖 | `cd frontend && npm install --no-audit --no-fund`（CI 用 `npm ci`） |
| 开发服务器（5173，代理到 8787） | `cd frontend && npm run dev` |
| Lint | `cd frontend && npm run lint` |
| 类型检查 | `cd frontend && npm run typecheck` |
| 单测 | `cd frontend && npm run test` |
| 单个测试文件 | `cd frontend && npm run test -- src/lib/format.test.ts` |
| 生成 API 类型 | `cd frontend && npm run types:gen` |
| 校验生成类型是否最新 | `cd frontend && npm run types:check` |
| 类型检查 + 生产构建 | `cd frontend && npm run build` |

### agent 独立项目（v0.4.2，`agent/`）

| 目的 | 命令 |
|---|---|
| 安装依赖 | `cd agent && uv sync --extra dev` |
| 全量测试 | `cd agent && uv run pytest -q` |
| Lint | `cd agent && uv run ruff check src tests` |
| 运行 CLI | `cd agent && uv run autotest status`（需后端已运行；`AUTOTEST_URL` 仅回环地址） |
| 启动 MCP stdio | `cd agent && uv run autotest mcp` |

### 仓库级脚本

| 目的 | 命令 |
|---|---|
| 开发模式（后端 8787 + 前端 5173） | `sh scripts/dev.sh` |
| 生产启动（单端口 8787，自动构建前端） | `sh scripts/start.sh` |
| 只构建前端到 `frontend/dist` | `sh scripts/build.sh` |
| 停止服务 | `sh scripts/stop.sh` |
| 离线演示（带 `fake-1` 设备） | `AUTOTEST_FAKE_DEVICE=1 sh scripts/start.sh` |
| 提交当前改动 | `sh scripts/save.sh "说明"` |
| 发版（同步版本号 + 提交 + 打 tag） | `sh scripts/release.sh <版本>` |
| PyInstaller 单文件打包 | `sh scripts/build.sh --pack` |

> 后端测试与前端测试都**不需要真机和后端服务**。`--reload` 会重启后端并中断正在执行的运行任务，跑批/演示时不要开。

## 3. 目录与改动落点

### 后端 `backend/app/`

```
main.py           应用装配；自动发现 app/api/*.py 的 router / ws_router（ImportError 会跳过并告警）
config.py         三级配置：默认 < 配置文件 < 环境变量
db.py models.py   SQLAlchemy engine/session、ORM 表（运行期数据）
schemas.py        脚本/节点/目标 Pydantic
api_schemas.py    REST 请求/响应体（OpenAPI 与前端类型的唯一来源）
errors.py         ApiError + 错误码 + 全局异常处理器
services/         业务逻辑：脚本、项目、设置、设备注册表、变量、运行预检
api/              薄路由层，一个后端域一个模块
android/          adb / hierarchy / selectors / actions / u2_driver / screen / scrcpy / getevent / driver
runner/           顺序执行引擎、上下文、12 类节点执行器、暂停/停止状态机
recorder/         录制会话、挂钩、转脚本
report/           报告 zip 构建 + 模板
capture/          logcat、网络域名抓包
mirror.py         每设备一个 MirrorSession（帧广播 / 背压）
tests/            pytest（FakeDriver，不依赖真机）
```

- 新 API：在 `app/api/<域>.py` 暴露 `router`（HTTP，自带 `/api` 前缀）或 `ws_router`（WS，挂根路径），
  `main.py` 会自动 include，**不要手工注册**。端点保持薄，校验、DB、业务规则放 `services/`。
- 设备相关只经 `app/android/` 和 `services/device_registry.py`；端点用 `get_driver_or_503()`，不要自己 new Driver。
- 共享内核（`config.py`、`db.py`、`models.py`、`schemas.py`、`api_schemas.py`、`errors.py`、`logs.py`、
  `android/driver.py`、`recorder/hooks.py`）改动要按契约做**向后兼容扩展**，不要重写。
- 测试命名 `backend/tests/test_<域>_<模块>.py`（如 `test_runner_engine.py`）；API 用例复用
  `test_core_support.py` 的 `core_client` / `fake_driver` 夹具。

### 前端 `frontend/src/`

```
features/<域>/    页面 + 域组件 + 域 composable + 域 lib（console/devices/mirror/recorder/runs/scripts/settings）
components/       跨 feature 通用组件（AppTabs / EmptyState / Notice / HelpTip / PageHead / StatusTag ...）
composables/      跨 feature 状态与浏览器能力（useTheme / usePersistentFlag / useScriptVariables）
lib/              无 Vue 依赖、跨 feature 复用的纯函数
api/              一个后端域一个模块；query key、类型、hooks 同文件
types/api.ts      手写 API 类型；types/generated.ts 与 types/contract.ts 是生成/护栏文件，不要手改
router/index.ts   路由表；navigation.ts 是左侧主导航的唯一来源
styles/           tokens.css → shell.css → index.css
```

- 新页面：`features/<域>/XxxPage.vue` → `router/index.ts` 注册；需要进主导航时再改 `navigation.ts`。
- 别名 `@` 指向 `frontend/src`。
- 跨 feature 引用必须显式且单向；已知例外只有 `console → devices/mirror`、`scripts → devices/recorder`，
  新增反向依赖先讨论。

## 4. 硬性规则

### 4.1 契约先行

- [docs/contracts.md](docs/contracts.md) 是**唯一事实来源**。改行为前先读对应章节；契约与代码不一致时先确认再动。
- 冻结范围：错误码、DB 表、脚本 JSON（12 类节点，`schema_version=1`）、驱动接口、运行事件、WS 三条通道、
  REST 端点、配置三级、录制转换规则。**新增字段只做向后兼容扩展**。
- 改契约的顺序：先改 `docs/contracts.md` → 再改后端模型/端点/执行器 → 再同步 OpenAPI 与前端类型 → 最后补测试。
- 新增节点类型、改状态枚举、改错误码、改脚本 JSON 结构属于高风险契约变更，必须同时覆盖后端校验/执行器、
  前端编辑器、示例脚本、测试和文档，不要只改一边。

### 4.2 API 与错误

- 业务错误抛 `ApiError`（`app/errors.py`，含 `not_found` / `invalid` / `conflict` / `device_unavailable` 等 helper），
  由全局处理器输出 `{"error": {"code", "message", "details"}}`；**不要**为了业务错误直接抛 `HTTPException`
  或返回裸 dict。
- 成功列表统一 `{"items": [...], "total": n}`；时间字段统一 ISO8601 UTC 字符串，写库用 `models.now_iso()`。
- HTTP 端点用 `get_db()`（请求级短事务）与 `get_driver_or_503()` 依赖注入，不要自己建 session/driver。
- 改响应结构时先改 `api_schemas.py` 的 `*Out` 模型，再跑类型同步流程（见 4.5）。

### 4.3 文件 vs 数据库

- 用户资产是文件，不是 DB：
  - 脚本 `~/.autotest/scripts/*.json`，一个脚本一个文件；
  - 项目注册表 `~/.autotest/scripts/.projects.json`；
  - 配置 `~/.autotest/config.json`；根变量 `~/.autotest/variables.json`。
  - 实际路径以 `runtime.data_dir / scripts_dir / ...` 与 `AUTOTEST_*` 环境变量为准，不要写死。
- 数据库只存运行期数据：`runs`、`step_results`、`run_events`、`artifacts`、`recordings`、
  `recording_events`、`reports`（表结构以 `models.py` 为准）。
- **任何代码和测试都不要写真实 `~/.autotest` 或仓库 `data/`**；`backend/tests/conftest.py` 已用 autouse 夹具
  隔离 `data_dir` / `scripts_dir` / `variables.json`，不要绕过它。
- 配置三层：默认 < 配置文件 < 环境变量；启动项（data_dir、artifacts_dir、frontend_dir、host、port）
  打开数据库前就要确定，运行时改了必须重启。

### 4.4 测试

- 后端测试一律 `FakeDriver` / 假 socket / `tmp_path`，**不依赖真机**。serial 以 `fake` 开头会自动路由到内存
  FakeDriver；`uv run pytest` 全绿才算完成。
- 修 bug 先写能复现的测试；不要通过删断言、放宽断言或跳过用例来“修好”。
- 前端纯逻辑（`lib/`、域工具）和共享 composable 必须有同目录 `*.test.ts`；共享组件至少覆盖 props 默认值、
  slot、关键 emit。
- 新增前端测试文件命名 `*.test.ts`，与源码同目录。

### 4.5 OpenAPI / 前端类型同步（改后端响应结构时必做）

```bash
# 1. 改 backend/app/api_schemas.py 的 In/Out 模型
cd backend && uv run python ../scripts/export_openapi.py    # 2. 重新生成 docs/openapi.json
cd frontend && npm run types:gen                            # 3. 生成 src/types/generated.ts
# 4. 按需更新 src/types/api.ts；contract.ts 是编译期护栏
cd frontend && npm run types:check                          # 5. 必须通过
cd backend && uv run python ../scripts/export_openapi.py --check
```

不要手改 `frontend/src/types/generated.ts`；CI 会校验它与 `docs/openapi.json` 一致。

### 4.6 前端 UI 约定

- 颜色、圆角、阴影、间距一律用 [frontend/src/styles/tokens.css](frontend/src/styles/tokens.css) 的 token；
  不写裸色值，不写 `html.dark .x` 补丁，深色差异通过新增 token 解决（始终深色的镜像台/日志区除外，需注释说明）。
- 复用共享组件：`AppTabs`、`EmptyState`、`Notice`、`HelpTip`、`PageHead`、`StatusTag`、`VariableField`；
  说明分层用 `.hint` / HelpTip / Notice，**不要新增 ad-hoc 警告盒子**（详见
  [docs/component-conventions.md](docs/component-conventions.md)）。
- 单文件超过 ~400 行（template + script + style）按职责拆子组件或 composable；拆分只搬代码，不改行为。
- 页面容器负责取数与编排，子组件通过 props/emits 交互；子组件不要直接调父级 API/路由。
- 布尔偏好用 `usePersistentFlag`，不要直写 localStorage；错误提示走 `api/client.ts` 的 `ApiError` +
  `notifyApiError`。
- UI 文案用中文，术语与 README / 契约保持一致。字号保持现有密度（正文 12–13px、辅助 11px），
  10px 只用于等宽元信息。

### 4.7 版本、依赖与冻结资产

- 版本号以后端 [backend/app/__init__.py](backend/app/__init__.py) 为权威。发版用 `scripts/release.sh`，
  它同步 `backend/pyproject.toml`、`backend/app/__init__.py`、`frontend/package.json`、
  `frontend/package-lock.json`；`agent/` 存在时同步 `agent/pyproject.toml`。**不要手改单处版本号**。
- 新增 Python 依赖：先确认确有必要，改 `backend/pyproject.toml` 后 `cd backend && uv lock`，不要用 pip。
- 新增 npm 依赖：`cd frontend && npm install <pkg>`，提交更新后的 `package-lock.json`；不要用 yarn/pnpm，
  不要手改 lock 文件。
- 不要修改 `frontend-react/`；不要提交 `frontend/dist`、`backend/.venv`、`node_modules`、`data/`、`artifacts/`、
  `*.db`、日志等运行时产物。
- 换行符由 `.gitattributes` 约束（`.sh` / `.command` / `.py` / `.ts` LF，`.ps1` CRLF），不要批量改行尾。

### 4.8 Git

- 提交信息用中文 Conventional Commits：`feat(scripts): …`、`fix(mirror): …`、`refactor(editor): …`、
  `style(scripts): …`、`test(...)`、`docs(...)`、`chore(...)`。scope 用页面/域（console、scripts、editor、
  recorder、runs、mirror、settings、devices、api、db、runner、report）。
- 只提交与当前任务相关的改动，不要顺手格式化无关文件（Prettier 约定：无分号、单引号、printWidth 110）。
- 未经明确要求不要 commit / push / 打 tag / 发版；绝不 force push，不改写已推送历史。
- 日常存档：`sh scripts/save.sh "改了什么"`；看历史：`sh scripts/save.sh --log`。

## 5. 完成前自检

**后端改动**

- [ ] `cd backend && uv run ruff check app`
- [ ] `cd backend && uv run pytest -q`
- [ ] `cd backend && uv run python -c "import app.main"`
- [ ] 改了响应结构 / 端点：`uv run python ../scripts/export_openapi.py --check`

**前端改动**

- [ ] `cd frontend && npm run lint`
- [ ] `cd frontend && npm run typecheck`
- [ ] `cd frontend && npm run test`
- [ ] `cd frontend && npm run build`
- [ ] 改了后端契约：`npm run types:check`

**涉及 UI / 运行链路时**

- [ ] `AUTOTEST_FAKE_DEVICE=1 sh scripts/start.sh` 用 `fake-1` 跑一次端到端（控制台 → 脚本 → 运行 → 报告）
- [ ] 改完前端确认 `frontend/dist` 已重建，否则 8787 仍是旧页面
- [ ] 行为或契约变化同步更新 `docs/contracts.md`、README 或 `docs/component-conventions.md`

## 6. 容易踩的坑

- **前端改完没生效**：后端托管的是 `frontend/dist`，源码改动需要 `npm run build` / `sh scripts/build.sh`；
  开发时用 5173（Vite 代理 `/api`、`/ws` 到 8787）。
- **测试污染真实数据**：绕过 `conftest.py` 的隔离夹具，测试会写到真实的 `~/.autotest`；新增测试不要自己直接
  构造真实路径的 config/service。
- **旧数据库不兼容**：v0.2+ 不做旧库迁移，启动时 schema guard 会拒绝旧 `~/.autotest/data`。不要自动删除用户数据，
  提示先备份再移走旧库。
- **fake 设备默认隐藏**：避免掩盖“未连接/adb 不可用”；离线演示要显式 `AUTOTEST_FAKE_DEVICE=1`。
- **409 `DEVICE_BUSY`**：设备被运行/录制占用；暂停运行后可手动控制，并会留 `manual_intervention` 痕迹。
- **镜像依赖 Chrome/Edge 的 WebCodecs**；Safari 解码慢是已知问题，遇到卡顿先看镜像诊断而不是盲目降参数。
- **变量三层语义**（根变量 / 主脚本变量 / 子脚本变量）在契约 §3，改插值、变量选择器或运行参数前先读。
- **新 API 返回 404**：检查 `app/api/<域>.py` 是否有 `router`，以及启动日志里是否出现
  `skip api module ...`（导入失败会被跳过并告警）。

## 7. 文档地图

| 文档 | 用途 |
|---|---|
| [README.md](README.md) | 功能、安装、启动、使用流程、FAQ |
| [docs/contracts.md](docs/contracts.md) | **唯一契约**：错误码 / DB / 脚本 JSON / 驱动 / 事件 / WS / REST / 配置 |
| [docs/component-conventions.md](docs/component-conventions.md) | 前端组件、样式、目录边界、说明文字分层 |
| [docs/architecture-review.md](docs/architecture-review.md) | 架构评审、已修复问题、设计决定 |
| [docs/deployment.md](docs/deployment.md) | 长期部署：Windows 服务、systemd、udev、反向代理、安全边界 |
| [docs/real-device-notes.md](docs/real-device-notes.md) | 真机联调实测、踩坑、脚本编写最佳实践 |
| [docs/device-testing-checklist.md](docs/device-testing-checklist.md) | 真机回归清单 |
| [docs/v0.5.1-development-plan.md](docs/v0.5.1-development-plan.md) | 当前迭代计划与进度（运行报表：时间轴指标与时间窗证据） |
| [docs/v0.5.0-development-plan.md](docs/v0.5.0-development-plan.md) | 上一期计划（运行期统一采集器与设备状态报告） |
| [docs/v0.4.3-development-plan.md](docs/v0.4.3-development-plan.md) | 上一期计划（运行期弹窗防护 Boundary Guard） |
| [docs/v0.4.2-development-plan.md](docs/v0.4.2-development-plan.md) | 上一期计划（对外入口 CLI + MCP） |
| [docs/openapi.json](docs/openapi.json) | 后端 OpenAPI 快照（由脚本生成，勿手改） |

## 8. 给 agent 的工作方式

1. **先读再改**：先看相关契约章节、相邻实现和测试，再决定改哪里；不确定契约/范围时先问，不要猜着改契约。
2. **小步聚焦**：一次只解决一个问题，保持 diff 可审；顺手发现的问题先记录，不在同一提交里扩大范围。
3. **自证完成**：交付前跑完第 5 节对应清单，并在回复里说明「改了什么、跑了哪些验证、还有什么风险/未做」。
4. **不伪造结果**：没跑过的测试不要声称通过；测试失败先定位原因，不要用跳过/删除断言来收尾。
