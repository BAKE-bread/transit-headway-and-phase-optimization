# 规格文档索引与仓库目录树规范

本目录存放 `transit-headway-and-phase-optimization` 重构后的正式规格文档。所有实现（求解器、实验扫描、问题陈述文档、前端视图、桌面外壳）均以本目录为唯一设计基准；代码与规格出现分歧时，先审定并更新规格，再改代码。

## 1. 规格文档清单

| 文件 | 覆盖内容 | 状态 |
| --- | --- | --- |
| [00-master-spec.md](00-master-spec.md) | 项目总体规格 v1.0：现状评估、决策日志（D1–D11）、技术栈审定、范围边界与实施阶段 | 已定稿 |
| [01-data-model-and-schema.md](01-data-model-and-schema.md) | 统一“一条线的运营方案”数据模型、符号命名规范、JSON/YAML Schema、校验规则及旧算例等价迁移 | 已定稿 |
| [02-subproblems-spec.md](02-subproblems-spec.md) | P0–P7 与行为叠加层 B 的完整数学定义、物理耦合、求解策略、现实参数区间、基准核验与问题陈述模板 | 已定稿 |
| [03-rule-extraction-spec.md](03-rule-extraction-spec.md) | 无量纲参数实验设计、结构类别标签、全局敏感度分析、规则卡格式与覆盖率/遗憾值检验、F1–F6 检验计划 | 已定稿 |
| [04-software-and-ui-spec.md](04-software-and-ui-spec.md) | Web-first 双端基础架构、技术栈细化、统一通信桥、核心视图矩阵、网页沙盒交互与 i18n | 已更新（v1.8） |
| [05-desktop-workbench-spec.md](05-desktop-workbench-spec.md) | Stage 4.5 桌面专业工作台规格：Web/桌面定位分界、P0–P7 三级精细编辑、统一多交路周期编排器、三态变量锁、非破坏性多解池、参数实验台、多停靠 UI 线框与 `.topt/` 工程协议 | 已定稿（v1.8 / CR-011） |
| [CHANGELOG.md](CHANGELOG.md) | 规格变更日志（记录实施中全部边界修订与连锁评估，当前至 v1.8 / CR-011） | 持续维护 |

## 2. 决策日志摘要

完整理由见 [00-master-spec.md](00-master-spec.md#0-决策日志)。

| 编号 | 事项 | 决定 |
| --- | --- | --- |
| D1 | 受众定位 | 以建模学习者和规划从业者为主；路人将其作为轻松交互软件使用，不做闯关、星级或肉鸽机制 |
| D2 | 问题陈述 | 每个子问题对应一份 MCM/ICM 式 Markdown 题面文档 |
| D3 | 交付形态 | 轻量离线静态网页（零门槛教学沙盒）+ 本地桌面专业工作台（多变体/精细编辑/受控多解优化/实验台），共用核心视图引擎与数据 Schema，按能力开关路由双态壳层（见 `05-desktop-workbench-spec.md`） |
| D4 | 数据与命名 | 合成数据，量级按真实运营区间校准；全项目仅用纯符号命名（A、B、S0、S1 等），不指向真实或虚构地点 |
| D5 | 科学计算依赖 | 允许开源/非商业库（NumPy、SciPy/HiGHS、OR-Tools、SALib、scikit-learn、PySide6 等），不用商业求解器 |
| D6 | 子问题范围 | P0–P7 与行为叠加层 B 全部纳入，按阶段实施并在统一界面信息架构下展示 |
| D7 | 乘客行为 | 始发到达支持均匀与混合分布切换；择路支持按时刻与按频率（共线策略）混合；分开报告时刻表改进与改道效应 |
| D8 | 版本控制 | 本地 git 管理（`main` 分支，基线提交 `e3d2334`），仅本地提交，不配置远程、不 `push` |
| D9 | 语言与 i18n | 暂用中文，界面文案从一开始抽离为独立语言资源文件，为后续多语言留出接口 |
| D10 | 桌面与前端路线 | 选定 **PySide6 + QtWebEngine**，采用 **Web-first** 架构：Web UI 主导、Qt 提供系统能力、Python 负责计算 |
| D11 | 规格落盘与目录治理 | 规格存入 `docs/spec/` 随仓库版本演进，并长期维持清晰、可追溯的本地目录树 |

## 3. 本地仓库目录树长期维护规范

仓库目录树按“已有资产只读保留、新增模块按职责分目录、产物与源码分离”的原则长期维护。

### 3.1 目标目录结构

下表区分**当前已存在**与**后续实施阶段按需创建**的目录（未进入对应阶段前不预建空目录）：

```text
transit-headway-and-phase-optimization/
├── README.md                       # 项目入口说明（现状已存在，随阶段更新）
├── pyproject.toml                  # Python 包定义与可选依赖组（现状已存在）
├── .gitignore                      # 忽略构建产物、缓存、本地运行日志
├── docs/
│   ├── spec/                       # [现行] 正式规格文档（本目录）
│   │   ├── README.md
│   │   ├── 00-master-spec.md
│   │   ├── 01-data-model-and-schema.md
│   │   ├── 02-subproblems-spec.md
│   │   ├── 03-rule-extraction-spec.md
│   │   ├── 04-software-and-ui-spec.md
│   │   ├── 05-desktop-workbench-spec.md  # [现行] Stage 4.5 桌面专业工作台完整规格（CR-011）
│   │   └── CHANGELOG.md
│   ├── app_dist/                   # [现行] 离线单文件静态网页产物（index.html）
│   ├── problems/                   # [现行] P0-P7 的 MCM/ICM 题面与参考解要点
│   ├── figures/                    # [现状] 静态示意图与导出图表
│   ├── model.md / problems.md / corridor.md / accessibility.md / interactive.html  # [现状] v0.3 文档，归档对照
├── transfer_phase/                 # [现行] Python 核心包
│   ├── (v0.3 现有模块保留兼容入口)
│   ├── schema/                     # [阶段 1/4.5] 统一数据模型（Schema 1.0/1.1）、符号与物理校验、旧算例迁移器
│   ├── eval/                       # [阶段 1/4.5] 闭式评价器、周期模板展开、车底周转链与逐乘客事件模拟器
│   ├── solvers/                    # [阶段 1-4.5] P0-P7 精确/MILP 求解器与受控多解适配层（constrained.py）
│   ├── analysis/                   # [阶段 2/4.5] 批量扫描、Sobol 敏感度、规则拟合与参数实验台（lab.py）
│   └── desktop/                    # [阶段 4/4.5] PySide6 + QtWebEngine 薄外壳、app:// 协议、RPC v2 与 spawn Worker
├── web/                            # [阶段 3-4.5] React + TypeScript + Vite 前端（Web 沙盒 + Desktop Pro Workbench 双态壳层）
│   ├── src/
│   │   ├── evaluator/              # TypeScript 闭式评价器（与 Python 对照测试）
│   │   ├── bridge/                 # 统一通信适配层（Web Worker / QWebChannel）
│   │   ├── locales/                # 独立文案资源文件（zh-CN.json 起步）
│   │   ├── store/                  # Zustand 状态与快照对比
│   │   ├── views/                  # 线路图、运行图、时钟盘、间隔条带、规律面板、时空立方体
│   │   └── components/             # Tailwind + shadcn/ui 基础控件
├── scenarios/                      # [阶段 1] 符合新 Schema 的合成场景与迁移后的旧算例
│   ├── migrated/                   # 旧 examples/ 的等价迁移副本
│   └── benchmarks/                 # P0-P7 基准算例与预计算相图/规则卡包
├── examples/                       # [现状] v0.3 原有 JSON 示例，保留不删
├── tests/                          # [现状 -> 扩展] Python 单元测试、模拟对照、Python-TS 数值一致性测试
└── LEGACY/                         # [现状] 历史原稿归档，只读，不删除
```

### 3.2 目录维护纪律

1. **禁止未授权删除**：`LEGACY/`、`examples/` 及旧版文档在未经明确指令时不删除；如需废弃某旧文件，仅在文档中标明迁移路径，保留原件可对照。
2. **禁止根目录散落临时文件**：测试输出图表、批量扫描缓存、草稿脚本一律写入 `.gitignore` 覆盖的 `artifacts/` 或 `.cache/` 目录，不污染根目录或 `docs/`。
3. **单一真源**：
   - 场景 Schema 定义以 `docs/spec/01-data-model-and-schema.md` 及对应 JSON Schema 文件为真源；
   - 界面文案全部集中在 `web/src/locales/`，组件代码中不硬编码中文展示句；
   - 离线网页构建输出仅在发布前同步到指定静态目录，不把 `node_modules/` 或海量中间扫描 CSV 提交进 git。
4. **本地提交粒度**：每完成一个规格版本或一个独立子模块即做一次有意义的本地 commit，确保每次改动可通过 `git diff` 完整追溯与回滚。
