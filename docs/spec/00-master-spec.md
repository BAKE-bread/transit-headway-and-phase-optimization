# 项目总体规格 v1.0

> 本文档为项目重构的顶层规格（定稿自决策稿 v0.1–v0.3）。本文严格区分**已验证实现**、**设计规格**、**待检验假设**与**范围外事项**；当前处于规格阶段，尚未改写业务代码。

## 0. 决策日志

| 编号 | 事项 | 决定与依据 |
| --- | --- | --- |
| D1 | 受众定位 | 分端服务：**Web 离线版**面向路人与建模学习者，零门槛调参观察规律（不做闯关、星级或肉鸽）；**桌面专业版**面向行车规划从业者与运筹研究者，提供精细建模、变量锁、非破坏性多解与参数实验工作台 |
| D2 | 题目文档 | 每个子问题配一份 MCM/ICM 风格问题陈述 Markdown（背景、假设、符号、数据、任务、评价口径、参考解要点） |
| D3 | 交付形态 | 轻量离线静态网页版（面向路人/初学者的零门槛教学沙盒）+ 本地桌面专业工作台（面向规划从业者与运筹研究者的精细建模、受控多解求解与参数实验平台）；双端共用核心图表引擎与 Schema，按运行态路由独立壳层（详见 [05-desktop-workbench-spec.md](05-desktop-workbench-spec.md)） |
| D4 | 数据与命名 | 合成数据，参数量级按真实运营区间校准；全项目与界面仅采用符号命名（A、B、S0、S1 等），不指向任何真实或虚构地点 |
| D5 | 科学计算依赖 | 允许开源/非商业库（NumPy、SciPy/HiGHS、OR-Tools、SALib、scikit-learn、PySide6 等），不使用商业求解器 |
| D6 | 子问题范围 | P0–P7 与行为叠加层 B 全部纳入，按阶段实施并在统一界面信息架构下呈现 |
| D7 | 乘客行为 | 始发到达支持均匀与混合分布切换；择路支持按时刻与按频率（共线策略）混合；分开报告时刻表改进与改道效应 |
| D8 | 版本控制 | 项目目录已初始化本地 git（分支 `main`，基线提交 `e3d2334`）。仅本地提交，不配置远程、不 `push` |
| D9 | 语言与 i18n | 文档与界面暂用中文；界面文案从一开始放入独立资源文件，为后续多语言留出接口 |
| D10 | 桌面与前端架构 | 桌面外壳采用 **PySide6 + QtWebEngine**，贯彻 **Web-first** 架构：Web UI 主导、Qt 提供系统能力、Python 负责计算 |
| D11 | 规格落盘与目录治理 | 正式规格存入 `docs/spec/` 纳入本地 git，按 [README.md](README.md#3-本地仓库目录树长期维护规范) 长期维护目录树 |

---

## 1. 现状评估（基线提交 `e3d2334`）

### 1.1 已实现的边界

| 模块 | 决策变量 | 求解方式 | 现有算例规模与精度 |
| --- | --- | --- | --- |
| `dispatch` 单站分时发车 | 时窗内 A 的非周期发车时刻 | 累计量 $F,G$ + 按“班数、末班时刻”动态规划 | 60 分钟、6 班，精确 |
| `connection` 单站有限等候 | B 的相位、等候上限 | 情景加权，候选策略穷举 | 4 个延误情景 × 9 策略 |
| `network` 沿线多站接续 | A 与 B/C/D 的间隔与相位 | 固定间隔后相位分段线性扫描 + 班次数动态规划 | 4 线、8 股客流 |
| `choice` 两路径择路 | B 的发车时刻 | 乘客选择嵌入区间代价，复用动态规划 | 5 组乘客、3 班 |
| `solver` 固定顺序换乘链 | 各线相位 | 到达余数分支定界，输出最优差距 | 4 线 |

### 1.2 保留的核心价值

1. **结构性数学基准**：[model.md](../model.md) 中的公约数定理证明两周期线接续的平均等待下界为 $(T-g)/2$（$g=\gcd$），从数学上解释了时钟面间隔族（5/10/15/20/30 分钟）的工程价值。
2. **精确计算与交叉核验纪律**：有理数精确时钟、到达事件枚举证明，以及求解结果与独立逐班模拟或小规模穷举的对照测试，将继续作为所有新增子问题的底线。
3. **无障碍基线**：[accessibility.md](../accessibility.md) 确立的键盘操作、减少动效与无障碍语义将在新前端延续。

### 1.3 必须解决的八项不足

1. **分类口径混杂**：现有题目按“所用求解器”划分，横跨周期规划、时段过渡、实时处置和乘客行为四个层面；五套 JSON 结构互不相通，无法在同一条线上组合分析。
2. **缺少线路物理耦合**：[corridor.json](../../examples/corridor.json) 中上下行站台偏移彼此独立。实际线路中，同一站上下行时刻由区间运行时分、停站时分、终点折返停留和间隔共同约束，不能各自随意移动；同时缺少车底数这一核心开行成本。
3. **开行口径易误读**：“每 60 分钟至多 50 名义班次”系 4 线 × 2 方向合计，容易误解为单线 50 列/小时，且掩盖了车底数 $N=\lceil C/h\rceil$ 的整数阶跃特征。
4. **单站等候代价不完整**：[problems.md](../problems.md#L54) 仅计接续列车晚发时长，未计车上既有乘客延误和下游站随机到达乘客因间隔失衡增加的等待，模型系统性偏向多等。
5. **停留在单实例求解**：只输出单个实例的最优解，缺少参数空间扫描与主导变量识别，无法回答“什么条件下该选哪种结构”。
6. **未界定适用间隔区间**：2–3 分钟的高峰间隔下，随机到达换乘等待上限很低，相位协调收益微弱；接续类问题在 6–30 分钟的平峰、夜间及市郊场景才具代表性。
7. **可视化停留在只读阶段**：现有离线页只有静态拓扑和逐步事件表，没有运行图，无法在页面内改参数，路人缺少操作线索与即时反馈。
8. **归档与版本卫生**：`LEGACY/` 含无关文档（风电调度 docx、AI 问题手册）；重构前目录未纳入版本控制（现已通过 D8 解决本地 git，历史文件保留不删）。

---

## 2. 核心设计主线

项目围绕三条主线展开，分别对应三份子规格：

1. **统一对象与问题体系**（[01-data-model-and-schema.md](01-data-model-and-schema.md)、[02-subproblems-spec.md](02-subproblems-spec.md)）：
   - 所有子问题共享同一个“一条线的运营方案”数据模型，只通过放开不同的决策变量集合加以区分。
   - 按“拓扑（单站 / 线段 / 结构化线路）× 决策时间尺度（规划 / 时段过渡 / 实时）× 变量类型”组织 P0–P7 与行为叠加层 B。
   - 全部实例规模约束在真实轨道交通运营区间内（单方向峰值一般 15–30 列/小时，自动化线路上限 42 列/小时；单实例站点 ≤ 30、枢纽 ≤ 4、交路 ≤ 4、单周期干线合计班次 ≤ 40；详见 [CHANGELOG.md](CHANGELOG.md) CR-001）。

2. **高维共性特征与规则提炼**（[03-rule-extraction-spec.md](03-rule-extraction-spec.md)）：
   - 不满足于“100 个算例给 100 个数值解”。每个子问题定义一组无量纲主导参数，经网格或拉丁超立方采样批量精确求解，输出**结构相图**、**方差敏感度（Sobol 指标）**、**边际价值曲线**与**带覆盖率和遗憾值的规则卡**。
   - 跨子问题统一检验 6 条候选规律（F1–F6），严格标注哪些是已证明定理、哪些是待扫描检验的假设。

3. **Web-first 双端软件与平衡可视化**（[04-software-and-ui-spec.md](04-software-and-ui-spec.md)）：
   - 定位介于 Mini Metro（易懂但无时刻表）与 Rail Route / SBB Netzgrafik-Editor（专业但门槛高）之间，避开 Subway Builder 式重型三维建造。
   - 主分析视图为可拖动运行图 + 简化线路示意图，辅以对表时钟盘、共线段间隔条带、接续矩阵、车底阶跃计数器、相图规则面板，以及仅在多枢纽/分叉场景按需启用的三维时空立方体。

---

## 3. 技术栈审定（D10）

针对选定的 **Web-first + PySide6 + QtWebEngine** 路线，对建议技术栈逐层审定如下：

| 层级 | 选定技术 | 审定结论与工程注意点 |
| --- | --- | --- |
| 前端框架 | React + TypeScript + Vite | **采纳**。离线静态版需注意 `file://` 下 ES Module CORS 限制，网页分发提供 `vite-plugin-singlefile` 单文件产物或标准静态目录；桌面端走自定义 `app://` 协议，彻底规避 `file://` 限制 |
| UI 组件 | Tailwind CSS + shadcn/ui | **采纳**。底层 Radix UI 原生提供完整键盘导航与 ARIA 语义，契合既有无障碍要求；主题采用克制的高对比中性色板，避免套用默认模板渐变 |
| 状态管理 | Zustand | **采纳**。轻量，适合高频拖动运行线时的局部重绘、撤销/重做及快照并排对比 |
| 交互式运行图、线路图 | D3.js（比例尺/缩放/拖拽计算）+ React SVG（Canvas 按需兜底） | **采纳并细化**。在单实例 ≤ 30 站、≤ 40 班次的规模下，SVG 足够流畅且天然支持高 DPI 与无障碍聚焦；由 React 管 DOM、D3 只管数学映射，避免双控 DOM 冲突 |
| 科学数据可视化 | Apache ECharts | **采纳**。用于相图热力/分区图、帕累托前沿、敏感度柱图与边际价值阶梯图；点云量级大时可直接切 Canvas 渲染 |
| 三维时空立方体 | Three.js（原生模块化按需懒加载） | **采纳并细化**。不默认打入首屏包，仅当用户打开三维视图时动态加载；暂不引入过重的 React Three Fiber 生态以降低升级维护负担 |
| 桌面外壳 | PySide6 + QtWebEngine | **采纳**。严格保持“薄外壳”原则：仅承担主窗口、本地文件/工程对话框、系统级菜单、自定义资源协议与后台计算托管，不重复绘制业务图表 |
| 前后端通信 | QWebChannel + 统一 JSON-RPC 风格消息协议 | **采纳**。Web 端通过同一协议接口调用 TypeScript 评价器 / Web Worker，桌面端经 QWebChannel 转发到 Python；视图层不感知运行环境差异 |
| 科学计算核心 | Python 3.10+、标准库精确算术 + 可选 NumPy / SciPy (HiGHS) / OR-Tools / SALib / scikit-learn | **采纳**。核心精确算法尽量保持零重型依赖；MILP 统一首选 `scipy.optimize.milp`（内置 HiGHS），复杂 CP/组合约束按需用 OR-Tools CP-SAT；全部为开源非商业许可 |
| 后台计算 | 独立 Python Worker 进程（`multiprocessing` / `ProcessPoolExecutor`） | **采纳**。避免阻塞 Qt 主线程与 WebView 渲染，支持流式进度回报、中途取消与崩溃隔离 |

> [!IMPORTANT]
> **Python 版本说明（CR-002）**：统一面向 `Python >= 3.10`（本机开发与测试采用 `py -3.12`）。核心精确算法保持纯 Python 实现以利可复现与移植，SciPy/HiGHS MILP、PyYAML、分析与桌面外壳通过 `pyproject.toml` 的 optional-dependencies（`[milp]`、`[analysis]`、`[desktop]`）分组管理。

---

## 4. 明确的范围外事项

以下内容不在本项目建模与实现范围内，避免范围膨胀：

- **运能、拥挤、舒适度与站台疏散**：不建车厢满载率与留乘排队模型；运能需求仅抽象为“各区间最低开行频率”外部约束。
- **大型复杂线网全局同步**：不处理数十条线、数十个枢纽的全网 PESP；单实例枢纽数上限为 4。
- **微观信号与进路仿真**：不建闭塞分区、联锁进路与列车牵引动力学；道岔汇合、越行与折返统一抽象为最小安全间隔与最小折返时间。
- **牵引能耗与再生制动协同**：不纳入优化目标。

---

## 5. 分阶段实施路线（供进入编码后执行）

| 阶段 | 目标产物 | 核心验收标准 |
| --- | --- | --- |
| 阶段 1：底座与第一批求解器 | 统一 Schema、校验器、旧 5 算例迁移、闭式评价与事件模拟器；P0、P2、P3、P4 求解器与行为叠加层 B；对应 MCM/ICM 题面 | 迁移后旧算例数值与 v0.3 测试完全一致；每个新子问题闭式评价与事件模拟误差在容限内 |
| 阶段 2：第二/三批求解器与规律引擎 | P1、P5、P6、P7 求解器及题面；批量扫描、Sobol 敏感度、规则拟合与规则卡生成器；检验 F1–F6 | 每个子问题产出完整相图、敏感度排序与带覆盖率/遗憾值的规则卡 |
| 阶段 3：Web-first 前端与离线静态版 | TypeScript 评价器、统一通信桥、i18n 文案资源、6 类核心视图、离线构建 | Python 与 TS 评价器在基准算例集上逐项数值一致；离线单目录可直接打开运行 |
| 阶段 4：PySide6 桌面重型版（含 Stage 4.5 专业化重构，CR-011） | QtWebEngine 薄外壳、QWebChannel 协议 v2、`spawn` 独立求解与实验进程池、Pro Workbench 多停靠壳层、P0–P7 三级精细参数编辑、统一多交路周期编排器（P3/P4/P7）、五层三态变量锁、非破坏性 Top-K/帕累托候选池、车底周转链核查、自定义轴 Parametric Lab 与 `.topt/` 工程交付 | 桌面版与 Web 沙盒定位清晰分离；严格遵守用户变量锁且绝不破坏性覆盖草稿；支持 P3/P4/P7 统一周期编排、自定义 1D/2D/Sobol/规则重拟合与断点续算（详见 [05-desktop-workbench-spec.md](05-desktop-workbench-spec.md)） |

---

## 6. 参考文献（代表性问题定位）

- Wong, Yuen, Fung, Leung (2008). Optimizing timetable synchronization for rail mass transit. *Transportation Science* 42(1).
- Serafini, Ukovich (1989). A mathematical model for periodic scheduling problems. *SIAM J. Discrete Math.* 2(4).（PESP）
- Liebchen (2008). The first optimized railway timetable in practice. *Transportation Science* 42(4).
- Newell (1971). Dispatching policies for a transportation route. *Transportation Science* 5(1).
- Schöbel (2001). A model for the delay management problem based on mixed-integer programming. *ENTCS* 50(1).
- Daganzo (2009). A headway-based approach to eliminate bus bunching. *Transportation Research Part B* 43(10).
- Spiess, Florian (1989). Optimal strategies: a new assignment model for transit networks. *Transportation Research Part B* 23(2).
- Ingvardson et al. (2018). Passenger arrival and waiting time distributions dependent on train service frequency and station characteristics. *Transportation Research Part C* 90.
- Kroon et al. (2008). Stochastic improvement of cyclic railway timetables. *Transportation Research Part B* 42(6).
- Wardman (2004). Public transport values of time. *Transport Policy* 11(4).
- Ceder (2016). *Public Transit Planning and Operation*, 2nd ed.
- Vuchic (2005). *Urban Transit: Operations, Planning and Economics*.
- Kraak (2003). The space-time cube revisited from a geovisualization perspective.
- SBB / OpenRail Association, Netzgrafik-Editor（开源周期时刻表工具）.
- arXiv:1903.08617（自动化地铁线路规划与时刻表联合优化，含短交路与时变需求；检索所得，撰写题面时按原文复核具体参数）.
