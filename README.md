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

### 3. 本地桌面计算版（Stage 4：PySide6 + QtWebEngine + 独立求解进程）

桌面版沿用 Web-first 薄外壳架构（`app://local/` 自定义协议 + `QWebChannel` JSON-RPC 2.0 + 独立 `spawn` 后台求解进程），在保留网页版全部交互的同时开放：
- **本地 Python 精确求解**：针对自定义约束或导入场景在独立进程实时运行精确/MILP 求解，支持进度条与中途取消；
- **实时参数空间扫描**：在「规律与参数相图」中自定义网格分辨率实时计算并绘制二维策略分区图；
- **大小交路核心段等间隔交错编排（高级）**：支持 `(大、大、小、大、小)` 等任意非等比核心段等间隔序列编排与双向折返一键对齐；
- **原生文件对话框与快捷键**：支持 `Ctrl+O` / `Ctrl+S` 原生打开与保存方案 JSON。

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
