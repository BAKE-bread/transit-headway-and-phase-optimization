# 轨道交通行车间隔与换乘相位优化实验台

从单站高峰发车（P0）出发，逐步扩展至全线高峰配车（P1）、双换乘站同步（P2）、单端与中心对称大小交路（P3）、Y 形分叉线交路匹配（P4）、末班车与维修天窗（P5）、晚点等车权衡（P6）以及市郊长线快慢车越行（P7）。项目提供精确 Python 科学计算核心与零门槛离线 Web 交互实验台，适合运筹建模教学、调度机理探索与小规模时刻表方案比选。

- **离线单文件交互实验台（P0–P7）**：直接双击打开 [`docs/app_dist/index.html`](docs/app_dist/index.html)（无需联网或安装环境）
- **旧版四题静态交互页**：[`docs/interactive.html`](docs/interactive.html) · [无障碍使用说明](docs/accessibility.md)
- **规格与问题文档**：[`docs/spec/`](docs/spec/) · [`docs/problems/`](docs/problems/)

## P0–P7 场景谱系

| 编号 | 场景名称 | 核心决策 | 基准算例 |
| --- | --- | --- | --- |
| P0 | 早高峰单站排班 | 90 分钟 15 班非周期发车时刻 | `scenarios/benchmarks/p0_peak_ramp.json` |
| P1 | 全线高峰与配车 | 始发站提前加车与 FIFO 车底上限 | `scenarios/benchmarks/p1_line_ramp.json` |
| P2 | 双换乘站同步 | 主线间隔、正向相位、终点折返与运行附加时分 | `scenarios/benchmarks/p2_dual_hub_sync.json` |
| P3 | 大小交路（单端 / 中心对称） | 节拍周期、大小交路配比、折返站与交错相位 | `p3_short_turn.json` / `p3_diametral_short_turn.json` |
| P4 | Y 形分叉线（模式 I / II） | 干线核心段 S4–S10、主辅支路与分叉站折返穿梭 | `p4_y_branch_mode1.json` / `p4_y_branch_mode2.json` |
| P5 | 末班车与维修天窗 | 23:00 后双向末班发车时刻、站停与天窗截止 | `scenarios/benchmarks/p5_last_train_curfew.json` |
| P6 | 晚点等车权衡 | S1 枢纽 B 车计划发车与限时等候上限 | `scenarios/benchmarks/p6_holding_full_cost.json` |
| P7 | 快慢车越行（单向 / 双向） | S4/S10 双越行站待避、快慢配比与小站最大间隔 | `scenarios/benchmarks/p7_express_local.json` |

线路统一采用 `A/B/C/D`、车站采用 `S0..Sn` 符号命名，`+` 表示正向、`-` 表示返程；时间支持整数、小数或精确分数字符串（如 `"13/2"`）。

## 本地开发、测试与构建

### 1. Python 科学计算核心（推荐 Python 3.10–3.12）

```powershell
# 运行全部后端精确求解与规律验证单元测试
py -3.12 -m unittest discover -s tests -v

# 重新导出前端离线数据包（scenarios/benchmarks/bundles/web_catalog.json）
py -3.12 -m transfer_phase.analysis.export_web_bundles
```

### 2. Web 交互实验台（Node.js 20+）

```powershell
cd web
npm install

# 启动开发服务器
npm run dev

# 运行 Python–TypeScript 数值一致性与回归测试
npm test

# 构建常规产物与离线单文件版（docs/app_dist/index.html）
npm run build
npm run build:singlefile
```

### 3. 本地桌面专业工作台（Stage 4.5：PySide6 + QtWebEngine + RPC v2 独立求解进程）

桌面版沿用 Web-first 薄外壳架构（`app://local/` 自定义协议 + `QWebChannel` JSON-RPC 2.0 + 独立 `spawn` 后台求解进程），**Web 端保持零门槛三栏沙盒，桌面端自动路由为 `100vw × 100vh` 专业编图工作台**：
- **统一底部水平周期编排器（Takt-Rail Composer）**：覆盖 P3 大小交路、P4 Y 形分叉线（含辅支穿梭独立轨道）与 P7 快慢车越行，支持 M1–M6 六种编排范式、`T ⇄ h₀ ⇄ TPH` 三向联动、单槽锁定、`0.25m` 对齐与 M5 非同构区段枚举；
- **五层三态约束锁与非破坏性候选暂存池（Staging Pool）**：支持 4 档求解模式（局部精调 / Top-K 多样化 / 帕累托前沿 / 全局探索），求解结果绝不静默覆盖工作草稿；提供版本校验、运行图钢蓝色叠影预览、变动变量与分群损益 Diff、单锁松弛建议（不触碰物理安全底线）以及显式「采纳全部 / 仅采纳时刻 / 另存变体」；
- **L2 场景数据表编辑、车底周转链与参数实验台**：支持车站/区间/交路/OD 表格内编辑与 `Ctrl+V` 粘贴、车底 `#01..#N` 甘特图与 F2 边际裕度分析，以及 What-If / 1D / 2D / Sobol 全局敏感度 / 规则卡重拟合（含 JSONL 断点续跑）；
- **多变体 `.topt/` 工程工作区与交付导出**：支持多变体分支/比选/独立场景修订版持久化，以及一键导出 `timetable.csv`、`rotations.csv` 与 `comparison_report.md`。

```powershell
# 首次创建虚拟环境并安装 PySide6（或在已安装 PySide6>=6.6 的 Python 3.12 环境中直接运行）
py -3.12 -m venv --system-site-packages .venv
.\.venv\Scripts\python.exe -m pip install "PySide6>=6.6"

# 启动桌面计算版（自动加载 web/dist 或 docs/app_dist）
.\.venv\Scripts\python.exe -m transfer_phase.desktop
```

### 4. JSON 导出与导入格式

点击实验台右侧控制面板的「导出 JSON」会保存包含 `{ "scenario": ..., "draft": ... }` 的完整草稿包；点击「导入 JSON」同时兼容导出草稿包与 `scenarios/benchmarks/*.json` 原始场景文件（内置 2 MB 体积上限与站序/数值合法性校验，非法输入会提示原因而不破坏当前状态）。

## 兼容旧版 CLI 命令

原有四题命令行工具与换乘链追踪依然完整保留：

```powershell
py -3.12 -m transfer_phase dispatch examples/dispatch.json
py -3.12 -m transfer_phase connection examples/connection.json
py -3.12 -m transfer_phase network examples/corridor.json
py -3.12 -m transfer_phase choice examples/choice.json
py -3.12 -m transfer_phase demo
```
