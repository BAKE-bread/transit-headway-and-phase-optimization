# 轨道交通行车间隔与换乘相位优化工作台

一款用于单线轨道交通行车组织建模、时刻表优化与可视分析的开源软件，涵盖单站高峰发车（P0）、全线高峰配车（P1）、双换乘站同步（P2）、单端与中心对称大小交路（P3）、Y 形分叉线交路匹配（P4）、末班车与维修天窗（P5）、晚点等车权衡（P6）以及市郊长线快慢车越行（P7）八类核心场景。软件全部采用合成算例与纯符号命名（线路 `A/B/C/D`、车站 `S0..Sn`、方向 `+ / -`），所有计算与数据文件均在本地离线完成，适用于运筹建模教学、调度机理分析与中小规模行车方案比选。

![桌面专业工作台：Y 形分叉线运行图、底部周期编排器与实时约束校核](assets/docs/desktop-workbench.webp)

<details>
<summary>查看轻量离线网页端界面预览（零安装单文件交互沙盒）</summary>

![离线网页交互实验台：单端大小交路实时运行与运行图](assets/docs/web-sandbox.webp)

</details>

## 获取与运行方式

本项目提供四种分发与运行方式，可根据网络带宽、安装权限与使用频率按需选择：

| 方式 | 推荐对象 | 体积与启动特点 | 能力边界 |
| --- | --- | --- | --- |
| **1. 离线单文件网页版** | 教学演示、快速体验、无安装权限环境 | 约 2.3 MB 单 HTML 文件；任意浏览器瞬开 | 包含 P0–P7 实时评估、运行图/时钟盘交互、预计算相图与 JSON 导入导出 |
| **2. Windows 单文件版（`.exe`）** | 不愿手动解压目录的 Windows 桌面用户 | 单一 `.exe` 双击即用（每次启动需数秒自动解压内置 Qt/Chromium 运行库） | 完整桌面专业工作台：本地多候选求解、三态变量锁、车底周转、参数实验台、`.topt/` 工程与 CSV/报告导出 |
| **3. Windows 便携压缩包（`.zip`）** | 高频使用桌面工作台的排班与运筹用户 | 解压一次即可秒开，无需每次重复解压临时文件 | 与单文件 `.exe` 功能完全一致 |
| **4. 命令行与源码自建** | 科研复现、二次开发、Linux/macOS/Windows 已有 Python 环境用户 | 源码轻量安装；需 Python `3.10–3.13`（推荐 `3.12`） | 完整桌面版、Python 求解器 API、命令行工具及全套单元测试 |

### 方式一：直接打开离线单文件网页版

前往 [GitHub Releases](../../releases) 下载 `transit-workbench-web-v*.html`（或直接双击仓库中的 [`docs/app_dist/index.html`](docs/app_dist/index.html)），在浏览器中离线打开即可使用，无需联网或安装运行环境。

### 方式二 / 三：直接运行 Windows 桌面版（单文件 `.exe` 或便携 `.zip`）

从 [GitHub Releases](../../releases) 按需下载以下任一版本（无需安装 Python）：
- **免解压单文件版**：下载 `transit-workbench-win64-v*.exe`，直接双击运行；
- **快速启动便携包**：下载 `transit-workbench-desktop-win64-v*.zip`，解压至本地目录后双击 `transit-workbench.exe` 启动。

建议下载后对照发布页附带的 `SHA256SUMS.txt` 核验文件完整性。打包细节与两种桌面形态的取舍说明见 [发布与分发说明](docs/release.md)。

### 方式三：命令行自行搭建（含版本范围约束）

外部依赖已在 [`pyproject.toml`](pyproject.toml) 与 [`requirements-desktop.txt`](requirements-desktop.txt) 中限定兼容版本区间（`Python >=3.10,<3.14`、`PySide6 >=6.6,<6.13`、`numpy >=1.24,<3.0`、`scipy >=1.11,<2.0`），避免上游大版本变更导致环境不兼容。

```powershell
# 1. 创建独立虚拟环境（推荐 Python 3.12）
py -3.12 -m venv .venv

# 2. 安装桌面计算版与本地求解依赖
.\.venv\Scripts\python.exe -m pip install -r requirements-desktop.txt
.\.venv\Scripts\python.exe -m pip install --no-deps -e .

# 3. 启动桌面工作台（自动加载 web/dist 或 docs/app_dist）
.\.venv\Scripts\python.exe -m transfer_phase.desktop
```

如仅使用纯 Python 精确求解核心与命令行工具，可跳过 PySide6 仅安装核心包：

```powershell
py -3.12 -m pip install -e .
# 如需 MILP 交叉验证或全局敏感度分析，可按需加装：
py -3.12 -m pip install -e ".[milp]"
py -3.12 -m pip install -e ".[analysis]"
```

## 内置场景谱系（P0–P7）

每类场景均配有独立的建模问题文档与合成基准算例（时间字段支持整数、小数或精确分数字符串，如 `"13/2"`）：

| 编号 | 场景名称 | 核心决策变量 | 问题文档 | 基准算例 |
| --- | --- | --- | --- | --- |
| P0 | 早高峰单站排班 | 90 分钟 15 班非周期发车时刻 | [P0 说明](docs/problems/P0_single_station_dispatch.md) | [`p0_peak_ramp.json`](scenarios/benchmarks/p0_peak_ramp.json) |
| P1 | 全线高峰与配车 | 始发站提前加车与 FIFO 车底上限 | [P1 说明](docs/problems/P1_line_dispatch_fleet.md) | [`p1_line_ramp.json`](scenarios/benchmarks/p1_line_ramp.json) |
| P2 | 双换乘站同步 | 主线间隔、正向相位、终点折返与运行附加时分 | [P2 说明](docs/problems/P2_runtime_dual_hub_sync.md) | [`p2_dual_hub_sync.json`](scenarios/benchmarks/p2_dual_hub_sync.json) |
| P3 | 大小交路（单端 / 中心对称） | 节拍周期、交路配比、折返站、核心插序与相位 | [P3 说明](docs/problems/P3_short_turn_service.md) | [`p3_short_turn.json`](scenarios/benchmarks/p3_short_turn.json) · [`p3_diametral_short_turn.json`](scenarios/benchmarks/p3_diametral_short_turn.json) |
| P4 | Y 形分叉线（终点 / 分叉折返） | 干线核心段 S4–S10、主辅支路与辅支穿梭 | [P4 说明](docs/problems/P4_y_branch_takt.md) | [`p4_y_branch_mode1.json`](scenarios/benchmarks/p4_y_branch_mode1.json) · [`p4_y_branch_mode2.json`](scenarios/benchmarks/p4_y_branch_mode2.json) |
| P5 | 末班车与维修天窗 | 23:00 后双向末班发车时刻、枢纽加停与天窗截止 | [P5 说明](docs/problems/P5_last_train_coordination.md) | [`p5_last_train_curfew.json`](scenarios/benchmarks/p5_last_train_curfew.json) |
| P6 | 晚点等车权衡 | S1 枢纽 B 车计划发车与限时等候上限 | [P6 说明](docs/problems/P6_holding_control.md) | [`p6_holding_full_cost.json`](scenarios/benchmarks/p6_holding_full_cost.json) |
| P7 | 快慢车越行（单向 / 双向） | S4/S10 双越行站待避、快慢配比与小站最大间隔 | [P7 说明](docs/problems/P7_express_local.md) | [`p7_express_local.json`](scenarios/benchmarks/p7_express_local.json) |

## 核心功能一览

- **交互式运行图与实时运行联动**：在运行图上直接拖动单班发车点、正向相位点、终点折返点或附加时分菱形，即时校核同向追踪间隔、车底数、频率上限与越行待避条件；支持播放实时运行模拟或手动拖动绿色时刻线，同步查看当前时刻的在途列车数、站台候车总人数、最忙车站与线路拓扑动态。
- **底部周期排班器（桌面版）**：面向 P3 / P4 / P7 提供「核心段均匀发车 / 各交路独立等间隔 / 核心与外围均衡 / 主干定基、支线插空 / 按区段频率筛选 / 逐班自由微调」六种排班方式，联动 `周期 T ⇄ 核心间隔 h₀ ⇄ 每小时列数`，并支持单班次锁定与观测站离站节拍预览。
- **变量锁定与非破坏性多候选求解（桌面版）**：支持局部精调、多样候选 Top-K、帕累托前沿与全局探索四档模式；结果先进入候选池，支持运行图方案对比线预演、变动变量与分群损益对照、单约束松弛提示，再由用户决定采纳全部、仅采纳时刻或另存为新变体。
- **车底周转、参数实验台与工程交付（桌面版）**：查看逐车底周转甘特图与折返裕度；在本地运行 What-If 矩阵、1D/2D 参数扫描、Sobol 影响力分解与规则卡拟合（支持断点续跑）；管理多变体 `.topt/` 工程并导出 `timetable.csv`、`rotations.csv` 与 `comparison_report.md`。

## 命令行求解与验证

除图形界面外，项目内置纯 Python 命令行求解入口，适合脚本批处理与精确有理数核验：

```powershell
# 分时发车、有限等候接续、沿线多站接续、两路径选择与示例演示
py -3.12 -m transfer_phase dispatch examples/dispatch.json
py -3.12 -m transfer_phase connection examples/connection.json
py -3.12 -m transfer_phase network examples/corridor.json
py -3.12 -m transfer_phase choice examples/choice.json
py -3.12 -m transfer_phase demo

# 运行全部 Python 单元测试（精确求解、事件模拟对照与后端工作台协议）
py -3.12 -m unittest discover -s tests -v
```

### 前端开发与构建（Node.js 20–24）

```powershell
cd web
npm ci
npm run dev              # 本地开发调试
npm test                 # Python-TypeScript 数值一致性与状态回归测试
npm run build            # 构建桌面版加载的常规前端产物 (web/dist)
npm run build:singlefile # 构建离线单文件网页版 (docs/app_dist/index.html)
```

## 文档与相关说明

- [建模问题目录（P0–P7）](docs/problems/) · [走廊换乘与换乘链数学推导](docs/corridor.md) · [固定顺序换乘链模型](docs/model.md)
- [无障碍阅读与键盘操作说明](docs/accessibility.md)
- [发布打包与分发策略说明](docs/release.md)
- [参与贡献与本地开发规范](CONTRIBUTING.md)

## 开源许可

本项目采用 [GNU General Public License v3.0 (GPLv3)](LICENSE) 协议开源。使用、修改或再分发本项目源码及打包产物时，请遵守 GPLv3 的署名与相同方式共享条款。
