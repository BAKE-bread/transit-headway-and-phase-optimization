# v1.0.1 Release Notes / 发布说明

> **First Public Release / 首次公开发布** · License: [GPL-3.0-only](../LICENSE)

## 中文说明

**轨道交通行车间隔与换乘相位优化工作台 v1.0.1** 首次公开发布，提供离线单文件网页版与本地桌面专业工作台双端形态，所有计算与工程文件均在本地离线完成。

### 核心功能
- **八类典型行车组织场景（P0–P7）**：覆盖单站/全线高峰排班、双换乘站同步、单端与中心对称大小交路、Y 形分叉线交路匹配、末班车与维修天窗、晚点等车权衡及快慢车越行。
- **双端交互体验**：
  - **离线单文件网页版（`.html`）**：约 2.3 MB，任意浏览器双击即用，提供实时评估、运行图/时钟盘交互、策略相图与 JSON 导入导出。
  - **桌面专业工作台（`.exe` / `.zip`）**：内置本地多进程精确求解器、变量约束锁、多变体比选、车底周转核查、多维参数实验台、`.topt/` 多变体工程及 CSV/报告导出。
- **界面与稳定性打磨（v1.0.1）**：
  - 修复桌面端窗口最大化时「线路实时运行」面板过大且不可调节、挤压下方视图的问题，新增可手动拖拽调高的分割手柄；
  - 「三维时空图」与「参数实验台」图表升级为全容器自适应缩放，运行图支持高精度 SVG 坐标映射与实时播放联动；
  - 统一中文字体栈与行高排版，消除文字压缩、半裁切与标签重叠；
  - 修复 P4 候选方案采纳校验、P0 基准差值与候选排序、P7 求解进度反馈与切换场景任务清理，以及 1440×920 默认尺寸下一键分屏等问题；网页端将「运行结果」置顶以便调参即时可见。

### 分发产物选择

| 产物 | 文件名 | 适用场景 |
| --- | --- | --- |
| **离线单文件网页版** | `transit-workbench-web-v1.0.1.html` | 无需安装，浏览器双击瞬开，适合快速体验与教学演示 |
| **Windows 单文件版** | `transit-workbench-win64-v1.0.1.exe` | 免解压双击运行（每次启动需数秒自动解压内置运行库） |
| **Windows 便携包** | `transit-workbench-desktop-win64-v1.0.1.zip` | 解压一次后双击 `transit-workbench.exe` 秒开，适合高频深度使用 |
| **Python 源码与 Wheel** | `transit_headway_and_phase_optimization-1.0.1-*.whl` / `.tar.gz` | 轻量源码安装（Python 3.10–3.13），适合科研脚本与跨平台自建 |

校验完整性（附 `SHA256SUMS.txt`）：
```powershell
Get-FileHash transit-workbench-win64-v1.0.1.exe -Algorithm SHA256
```

---

## English

First public distribution of **Transit Headway & Phase Optimization Workbench v1.0.1** — an offline, open-source rail timetable modeling, optimization, and visual analysis workbench.

### Highlights
- **8 Rail Operating Scenarios (P0–P7)**: Peak single-station & full-line dispatch, dual-hub transfer synchronization, radial & diametral short-turn, Y-branch service matching, last-train & maintenance curfew, stochastic delay holding trade-off, and express/local overtaking.
- **Dual-End Delivery**:
  - **Offline Single-File Web App (`.html`, ~2.3 MB)**: Zero-install browser edition with live evaluation, interactive time-space diagrams, clock dials, precomputed regime maps, and JSON import/export.
  - **Desktop Professional Workbench (`.exe` / `.zip`)**: Local multi-process exact solver, variable lock matrix, multi-variant comparison, rolling-stock rotation inspector, parametric lab, `.topt/` projects, and CSV/Markdown exports.
- **v1.0.1 Polish & Fixes**:
  - Added resizable height handle and proportional clamping for the desktop live-schematic strip so maximized windows never crush lower views;
  - Made the 3D Space-Time Cube and Parametric Lab charts fully container-responsive with accurate SVG drag coordinate mapping;
  - Fixed CJK typography compression, text/table clipping, and overlap across desktop and web viewports;
  - Resolved P4 candidate adoption validation, P0 baseline diff & candidate ranking, P7 live solve progress/cancellation on scenario switch, default 1440×920 split-view activation, and moved the Web KPI summary card above controls for immediate feedback.

### Distribution Packages

| Package | Artifact | Recommended For |
| --- | --- | --- |
| **Offline Web App** | `transit-workbench-web-v1.0.1.html` | Instant browser launch, zero installation, demos & teaching |
| **Windows Standalone** | `transit-workbench-win64-v1.0.1.exe` | Single-file executable (unpacks bundled Qt/Chromium runtime on launch) |
| **Windows Portable** | `transit-workbench-desktop-win64-v1.0.1.zip` | Extract once for instant startup; best for frequent desktop use |
| **Python Wheel / sdist** | `transit_headway_and_phase_optimization-1.0.1-*.whl` / `.tar.gz` | Lightweight CLI, Python API, and cross-platform builds (Python 3.10–3.13) |

Verify integrity against `SHA256SUMS.txt`:
```powershell
Get-FileHash transit-workbench-win64-v1.0.1.exe -Algorithm SHA256
```

---

## 本地复现构建 / Local Release Build

```powershell
.\.venv-release\Scripts\python.exe scripts/build_release.py --clean --with-wheel --with-desktop --with-onefile
```
