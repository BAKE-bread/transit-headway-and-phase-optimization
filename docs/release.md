# 发布说明与分发策略

本项目面向两类典型用户群体：希望零门槛打开即用的教学/演示读者，以及需要本地精确求解、多变体管理与参数实验台的排班/运筹研究者。因此，GitHub Release 每次发版提供三种互补产物，而不是仅打包单个体积庞大的可执行文件。

## 为什么不只分发单一 `.exe` 文件

桌面专业工作台使用 PySide6 与 QtWebEngine（内置 Chromium 渲染引擎）实现原生桌面壳层与高精度可视化图表。若用 PyInstaller `--onefile` 打包为单个 `.exe`：

1. **启动等待明显**：单文件可执行程序在每次双击启动时，都必须将 120 MB 以上的 Qt/Chromium 运行库完整解压至系统临时目录（`%TEMP%`），冷启动延迟通常达 5–15 秒。
2. **杀毒误报与磁盘冗余**：自解压单文件容易触发 Windows Defender 启发式扫描，且异常退出时可能残留临时目录。

基于上述实际体验权衡，本项目采用**三档分级分发**：

| Release 产物 | 文件名示例 | 适用场景 | 说明 |
| --- | --- | --- | --- |
| **离线单文件网页版** | `transit-workbench-web-v1.0.0.html` | 快速体验、课堂演示、低带宽环境 | 约 2.4 MB，单文件离线双击即开，无需安装任何运行环境 |
| **Windows 桌面便携包** | `transit-workbench-desktop-win64-v1.0.0.zip` | 无 Python 环境的桌面深度使用 | 采用精简 Qt 模块的 `--onedir` 目录打包后压缩；解压一次即可秒开，内置本地求解与 `.topt` 工程支持 |
| **Python 源码与 Wheel 包** | `transit_headway_and_phase_optimization-1.0.0-py3-none-any.whl` | 已有 Python 环境的 Windows/macOS/Linux 用户与科研脚本 | 体积最小，可通过 `pip` 与 `requirements-desktop.txt` 复现一致的依赖版本 |

所有发布产物均随附 `SHA256SUMS.txt` 校验文件，下载后可使用以下命令核对完整性：

```powershell
Get-FileHash transit-workbench-desktop-win64-v1.0.0.zip -Algorithm SHA256
```

## 本地复现发布构建

### 1. 构建离线单文件网页版与 Python 分发包

```powershell
py -3.12 -m pip install build
py -3.12 scripts/build_release.py --with-wheel
```

产物输出至 `release-dist/`，包含单文件 HTML、`.whl`、`.tar.gz` 与 `SHA256SUMS.txt`。

### 2. 构建 Windows 桌面便携包（`--onedir` Zip）

```powershell
py -3.12 -m venv .venv-release
.\.venv-release\Scripts\python.exe -m pip install -r requirements-desktop.txt
.\.venv-release\Scripts\python.exe -m pip install -e ".[release]"
.\.venv-release\Scripts\python.exe scripts/build_release.py --with-desktop
```

[`packaging/desktop.spec`](../packaging/desktop.spec) 已自动剔除未使用的 Qt3D、QtMultimedia、QtCharts、QtQuick3D、QtPdf 等模块以压缩包体，同时保留 `QtWebEngine`、`QtWebChannel`、`QtSvg` 与 HiGHS 线性规划后端。

## GitHub Actions 自动发版

仓库内已配置 [`.github/workflows/release.yml`](../.github/workflows/release.yml)。推送符合 `v*` 格式的标签（如 `v1.0.0`）时，流水线会自动执行：

1. 运行全部 Python 单元测试与前端 Vitest 回归测试；
2. 构建离线单文件网页版与 Python wheel/sdist；
3. 在 Windows Runner 上构建精简后的桌面便携压缩包；
4. 汇总生成 `SHA256SUMS.txt` 并发布至 GitHub Release。

## 开源许可说明

所有源码与二进制分发产物均遵循 [GNU General Public License v3.0 (GPLv3)](../LICENSE)。便携压缩包根目录随附 `LICENSE` 全文。
