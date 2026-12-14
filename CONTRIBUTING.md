# 参与贡献指南

欢迎提交缺陷报告、新合成算例、求解器优化或界面无障碍改进。提交前请阅读以下开发约定。

## 1. 环境准备

- **Python**：`3.10–3.13`（推荐 `3.12`），外部依赖版本范围见 [`pyproject.toml`](pyproject.toml) 与 [`requirements-desktop.txt`](requirements-desktop.txt)。
- **Node.js**：`20–24`（配合 `web/package-lock.json` 使用 `npm ci` 安装确定依赖）。

```powershell
# Python 本地环境
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-desktop.txt
.\.venv\Scripts\python.exe -m pip install --no-deps -e .

# Web 前端环境
cd web
npm ci
```

## 2. 提交前必跑核验

任何修改求解逻辑、评价公式或工作台状态流转的 PR，都应确保后端精确求解与前端 TypeScript 实时评价器保持数值一致：

```powershell
# 1. Python 单元测试（精确解、事件模拟对照与桌面后端协议）
.\.venv\Scripts\python.exe -m unittest discover -s tests -v

# 2. 前端类型检查与 Vitest 回归测试（含 Python-TS 数值一致性测试）
cd web
npx tsc --noEmit
npm test

# 3. 如改动前端界面，请同步重建离线单文件包
npm run build
npm run build:singlefile
```

## 3. 算例、代码与文案约定

- **纯符号命名**：内置算例与文档统一使用 `A/B/C/D` 线路编号、`S0..Sn` 车站编号与 `+ / -` 方向标识，不引入真实或虚构城市地名。
- **时间精度**：后端核心评价器使用 `fractions.Fraction` 保证周期最小公倍数与换乘等待计算无浮点误差；场景 JSON 允许整数、小数或精确分数字符串（如 `"13/2"`）。
- **界面与文档表达**：面向用户的标签、报错提示和文档说明应直接陈述事实与操作后果，避免暴露内部函数名、代码枚举值或无实义装饰语；涉及视觉改动时请同时检查常规屏与紧凑屏（约 `1050×710`）下的排版与断行。
- **单文件隔离**：请勿将本地缓存、临时脚本或构建输出目录提交至仓库（`.gitignore` 已覆盖 `release-dist/`、`web/dist/`、`.venv/` 等目录）。

## 4. 开源许可

本项目基于 [GNU General Public License v3.0 (GPLv3)](LICENSE) 发布。您提交的代码与文档将默认按 GPLv3 协议授权。
