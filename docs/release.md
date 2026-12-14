# 发布说明与分发策略

本项目面向不同使用习惯的用户同时提供四档分发产物：既提供免解压直接双击运行的单文件 `.exe`，也保留解压后启动更快的便携 `.zip`、零安装单文件网页版与轻量 Python 源码包。

## 四档分发产物对照

| Release 产物 | 文件名示例 | 适用人群与特点 |
| --- | --- | --- |
| **离线单文件网页版** | `transit-workbench-web-v1.0.0.html` | 约 2.3 MB；无需安装任何运行环境，任意浏览器双击瞬开，适合教学演示与快速体验 |
| **Windows 单文件版（`.exe`）** | `transit-workbench-win64-v1.0.0.exe` | 免解压直接双击运行；因内置 PySide6 与 Chromium 渲染内核，每次启动需约 5–12 秒解压临时运行库 |
| **Windows 便携压缩包（`.zip`）** | `transit-workbench-desktop-win64-v1.0.0.zip` | 采用精简 Qt 模块的 `--onedir` 打包；解压一次后双击 `transit-workbench.exe` 可秒开，适合高频本地深度使用 |
| **Python Wheel 与源码包** | `transit_headway_and_phase_optimization-1.0.0-py3-none-any.whl` | 体积最小（< 200 KB），适合 Windows/macOS/Linux 上已有 Python 环境的科研脚本与二次开发 |

所有发布产物均随附 `SHA256SUMS.txt` 校验文件，下载后可使用以下命令核对完整性：

```powershell
Get-FileHash transit-workbench-win64-v1.0.0.exe -Algorithm SHA256
Get-FileHash transit-workbench-desktop-win64-v1.0.0.zip -Algorithm SHA256
```

## 本地复现完整发布构建

### 1. 构建全部四档产物（单文件 HTML + Wheel/sdist + 便携 `.zip` + 单文件 `.exe`）

```powershell
py -3.12 -m venv .venv-release
.\.venv-release\Scripts\python.exe -m pip install -r requirements-desktop.txt
.\.venv-release\Scripts\python.exe -m pip install build "pyinstaller>=6.10,<7.0"
.\.venv-release\Scripts\python.exe -m pip install --no-deps -e .

# 一键清理并重建 release-dist/ 下全部发布产物与 SHA256SUMS.txt
.\.venv-release\Scripts\python.exe scripts/build_release.py --clean --with-wheel --with-desktop --with-onefile
```

### 2. 打包配置说明

- 独立顶层启动入口 [`packaging/desktop_entry.py`](../packaging/desktop_entry.py) 采用绝对导入与 `multiprocessing.freeze_support()`，确保冻结后的可执行文件可安全启动后台多进程求解器。
- [`packaging/desktop.spec`](../packaging/desktop.spec)（便携目录）与 [`packaging/desktop_onefile.spec`](../packaging/desktop_onefile.spec)（单文件 `.exe`）均自动剔除未使用的 Qt3D、QtMultimedia、QtCharts、QtQuick3D、QtPdf 等模块以减小体积，同时完整保留 `QtWebEngine`、`QtWebChannel`、`QtSvg` 与 SciPy HiGHS 线性规划后端。
- 可通过内置无头冒烟参数核验打包后的可执行文件：

```powershell
.\release-dist\transit-workbench-win64-v1.0.0.exe --smoke-test
```

## GitHub Actions 自动发版

推送符合 `v*` 格式的标签（如 `v1.0.0`）时，[`.github/workflows/release.yml`](../.github/workflows/release.yml) 会自动执行 Python 与前端回归测试、构建上述四档产物并生成 `SHA256SUMS.txt` 发布至 GitHub Release。

## 开源许可

所有源码与二进制分发产物均遵循 [GNU General Public License v3.0 (GPLv3)](../LICENSE)。
