# 04 软件架构、通信协议与可视化交互规格

本规格落实 D1、D3、D6、D9、D10：采用 **Web-first 架构**（Web UI 主导、Qt 提供系统能力、Python 负责计算），同时交付**轻量离线静态网页版（教学沙盒）**与**本地 PySide6 + QtWebEngine 桌面专业工作台**。双端共用核心图表组件（D3/SVG、ECharts、Three.js）、数据 Schema 与 JSON-RPC 2.0 通信契约，并按 `system.getCapabilities()` 路由双态壳层：
- **网页运行态**：采用本规格第 5、7 节定义的轻量四区沙盒，面向零门槛体验；
- **桌面运行态**：启用 [05-desktop-workbench-spec.md](05-desktop-workbench-spec.md) 定义的 **Pro Workbench Shell**（全视口多停靠布局、P0–P7 三级精细表格编辑、覆盖 P3/P4/P7 的统一「节拍轨道编排台」、五层三态变量锁、非破坏性 Top-K/帕累托候选解池、车底周转链核查、自定义轴 Parametric Lab 与 `.topt/` 工程工作区）。

---

## 1. 总体架构

```mermaid
flowchart TB
  subgraph UI["共用 Web 前端（React + TypeScript + Vite）"]
    Views["核心视图：线路图 / 运行图 / 时钟盘 / 间隔条带 / 规律相图 / 三维时空立方体"]
    State["Zustand 状态与快照对比 + i18n 文案资源（zh-CN.json）"]
    Bridge["统一通信适配层 BridgeClient（JSON-RPC 2.0）"]
    Views <--> State <--> Bridge
  end

  subgraph WebRT["运行态 A：轻量离线网页版"]
    TSEval["TypeScript 闭式评价器（Web Worker）"]
    Precomp["预计算最优解 / 相图 / 规则卡包"]
    WebFile["浏览器文件导入导出 / URL 分享"]
  end

  subgraph DeskRT["运行态 B：本地桌面版（PySide6 + QtWebEngine）"]
    QtShell["Qt 薄外壳：主窗口 / 原生文件框 / app:// 静态协议 / QWebChannel"]
    PyCtrl["Python 调度层（RPC 路由与任务队列）"]
    PyPool["独立 Python Worker 进程池（Exact / HiGHS MILP / CP-SAT / SALib 扫描）"]
    QtShell <--> PyCtrl <--> PyPool
  end

  Bridge -- "网页环境" --> WebRT
  Bridge -- "桌面环境（QWebChannel）" --> DeskRT
```

### 1.1 职责红线

1. **Qt 不绘制业务图表**：PySide6 只负责窗口生命周期、本地工程目录与原生文件对话框、自定义静态资源协议（`app://`）及 QWebChannel 桥接，严禁在 Qt 侧重复实现运行图、线路图或相图。
2. **视图按能力声明分态**：前端组件只通过 `BridgeClient` 与运行态交互；网页端与桌面端共用运行图、线路图、时钟盘、ECharts 图表与 Three.js 三维渲染内核，壳层布局与专业功能面板严格由 `getCapabilities()` 返回的能力标记驱动（桌面专业版能力清单与 RPC v2 扩展详见 [05-desktop-workbench-spec.md](05-desktop-workbench-spec.md) §1.2 与 §7）。
3. **单一算法真源**：Python 计算核心是精确最优解、MILP 求解、事件模拟与大规模规律扫描的唯一真源；TypeScript 闭式评价器仅服务于 60 FPS 拖动时的即时反馈，且须通过跨语言数值一致性测试（第 4 节）。

---

## 2. 技术栈细化与工程约束

| 层级 | 技术选型 | 细化约束与避坑要点 |
| --- | --- | --- |
| 前端框架 | React + TypeScript + Vite | 桌面端通过 `QWebEngineUrlSchemeHandler` 注册 `app://local/` 加载构建产物，彻底规避 `file://` 下 ES Module 的 CORS 报错；离线网页分发同时提供标准静态目录与 `vite-plugin-singlefile` 单文件离线包 |
| UI 组件与样式 | Tailwind CSS + shadcn/ui（Radix UI） | 借用 Radix 原生焦点管理与 ARIA 语义；采用克制的浅色高对比工程色板（延续现有低饱和深绿/灰白基调），禁止套用默认蓝紫渐变；所有数字列强制 `tabular-nums` 等宽对齐 |
| 状态管理 | Zustand | 拆分 `scenarioSlice`（当前场景）、`draftSlice`（用户可编辑参数与撤销/重做栈）、`snapshotSlice`（钉住的对比基线）、`taskSlice`（后台计算进度） |
| 线路图与运行图 | D3.js（比例尺、缩放、拖拽数学）+ React SVG | 由 React 管 DOM 渲染、D3 仅做坐标映射与事件计算，避免双方争抢 DOM；在单实例 $\le 30$ 站、$\le 40$ 班次规模下 SVG 帧率充裕且清晰支持键盘聚焦；仅当渲染元素 $> 1000$ 时启用 Canvas 兜底 |
| 科学图表 | Apache ECharts | 负责相图分区热力图、Sobol 敏感度柱图、帕累托前沿与车底/天窗边际价值阶梯图；点云密集时启用 Canvas 渲染并支持点击相图点回填场景 |
| 三维时空立方体 | Three.js（原生按需动态导入） | 仅当用户在 P2 / P4 / P5 中主动切换到三维页签时经 `import()` 懒加载，不拖慢首屏加载；不引入额外 3D 框架层 |
| 桌面外壳 | PySide6 + QtWebEngine + QWebChannel | Python 依赖列入 `pyproject.toml` 的 `[project.optional-dependencies].desktop`；仅加载本地打包资源，禁止访问未授权外网 |
| 后台计算 | Python `multiprocessing`（`spawn` 模式） | Windows 下必须使用 `spawn`；Worker 进程接收独立任务并经队列流式回传进度，主进程支持随时终止（取消按钮）并在子进程异常退出时优雅报告错误，不导致界面卡死或闪退 |

---

## 3. 统一通信协议（`BridgeClient`）

网页版（基于 Web Worker / 本地函数）与桌面版（基于 QWebChannel 文本消息）共用同一套 JSON-RPC 2.0 风格消息契约。下表为基础协议 v1.0 摘要；桌面专业工作台的 **RPC v2.0 扩展**（含锁感知多模态 `SolveRequestV2`/`SolveResultV2`、`plan.enumerate_corridor`、`rotation.inspect`、`lab.*`、`project.variant.*` 与 `export.deliverables`）以 [05-desktop-workbench-spec.md](05-desktop-workbench-spec.md#7-rpc-v2-通信契约topt-工程工作区与工程交付物) 为准。

**向后兼容约定**：前端读取 `system.getCapabilities()` 时，任何缺失的 v2.0 `features.*` 布尔字段一律默认回退为 `false`（安全降级为轻量模式）；后端保留旧方法 `sweep.start({scenario, x_steps, y_steps, ...})` 作为 `lab.start` 的薄适配层（自动映射为当前场景默认 2D 轴的 `experiment_type: "sweep_2d"` 任务）。

### 3.1 请求方法（前端 → 运行态）

| 方法 | 参数摘要 | 返回 | 支持环境 |
| --- | --- | --- | --- |
| `system.getCapabilities` | `{}` | `{runtime: "web"\|"desktop", features: {live_milp, custom_sweep, project_dir, native_dialogs}, version}` | 双端 |
| `scenario.validate` | `{scenario}` | `{valid, errors[], warnings[]}`（两级校验） | 双端 |
| `eval.run` | `{scenario, draft_overrides, include_events?: bool}` | `{metrics, groups[], hurt_groups[], fleet, timetable_render_data, events?}` | 双端（拖动时秒级返回） |
| `solve.start` | `{scenario, mode: "exact"\|"frontier", budget?}` | `{task_id}`（异步任务，通过事件流回传） | 桌面全量 / 网页读取预计算或小实例 |
| `sweep.start` | `{scenario, axes[], sampling: "grid2d"\|"sobol"\|"lhs", n_samples, seed}` | `{task_id}` | 仅桌面端 |
| `task.cancel` | `{task_id}` | `{cancelled: bool}` | 双端 |
| `bundle.list` / `bundle.load` | `{scenario_id}` | 场景定义 + 预计算最优解 + 相图 + 规则卡 | 双端 |
| `project.open` / `project.save` | `{path?, payload}` | 本地工程目录读写（网页端回退为浏览器下载/上传） | 双端 |

### 3.2 服务端推送事件（运行态 → 前端）

- `task.progress`：`{task_id, completed, total, pct, elapsed_ms, best_objective?, mip_gap?}`
- `task.completed`：`{task_id, result}`
- `task.cancelled`：`{task_id, partial_result?}`
- `task.failed`：`{task_id, error_code, message, detail?}`

---

## 4. Python–TypeScript 数值一致性测试契约

为防止两套闭式评价器出现“网页拖动结果与桌面优化结果打架”，在实施阶段建立自动化跨语言对照测试：

1. 测试基准集覆盖 `scenarios/migrated/`（5 个旧算例）及 `scenarios/benchmarks/`（P0–P7 基准算例与每题 3 个扰动点）。
2. Python 侧导出标准输入与精确评价参考 JSON（golden fixtures）；Vitest 在 TypeScript 侧读取同一组输入并逐项断言：
   - 周期换乘平均等待、最坏等待、离散组择路结果、整数车底数：绝对误差 $< 10^{-9}$ min（使用整数刻钟对齐）；
   - 混合到达与分段积分近似项：绝对误差 $< 10^{-6}$ min；
   - 校验器的 Error / Warning 编号列表完全一致。

---

## 5. 界面信息架构与视图矩阵（D6）

> [!NOTE]
> 本节定义的固定四区布局与第 7.1 节轻量模式面向**离线静态网页版（教学沙盒）**；**桌面专业工作台**采用全视口多停靠壳层、底部宽幅「节拍轨道编排台」、三态变量锁矩阵与非破坏性候选解池，详见 [05-desktop-workbench-spec.md](05-desktop-workbench-spec.md#6-专业桌面工作台界面与交互展示规格pro-workbench-shell)。

网页版采用固定四区布局，确保 P0–P7 全部 8 个子问题有统一的认知入口，用户无需先懂算法名称即可上手：

- **左栏（场景库，可折叠）**：按拓扑分组（单站 / 线段 / 交路 / 分叉 / 越行），顶部提供按决策时间尺度（规划 / 时段过渡 / 实时）筛选。每个场景卡片只写两行：*能调什么*、*观察什么*。
- **中区（主画布）**：顶部页签按场景自动加载对应视图组合；默认首屏为“线路示意图 + 运行图”联动视图（单站 P0/P6 为“线路示意图 + 间隔/等候时序”）。
- **右栏（调控与读数）**：
  - 上半：当前场景放开的决策变量控件（滑块、比例选择器、行为层开关），与中区直接拖拽双向同步；
  - 下半：核心结果读数（广义时间、整数车底数、各区间最大列/小时、受损群体提示）及**距最优指示条**。
- **底栏（规律与相图面板，可展开/收起）**：左侧为二维结构相图（高亮用户当前参数所在坐标点），右侧为命中的规则卡（含条件、覆盖率、遗憾值）；点击相图任意点可将对应算例一键加载到主画布。

### 5.1 子问题 × 视图映射矩阵

| 视图 | P0 | P1 | P2 | P3 | P4 | P5 | P6 | P7 | 核心传达规律 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **V1 线路示意图**（列车按时刻运行、站台乘客点随等待变色） | ● | ● | ● | ● | ● | ● | ● | ● | 直观感知候车堆积与发车节奏 |
| **V2 交互式运行图**（时间-距离折线，可拖动相位与折返停留） | | ● | ● | ● | ● | ● | ● | ● | 物理耦合与周转约束（F2） |
| **V3 对表时钟盘**（周期圆盘，来车与发车标点，旋转即调相） | | | ● | ● | ● | | | | 公约数落点与整点对称（F1） |
| **V4 共线段间隔条带**（各交路合成间隔着色条，显示 $\mathrm{CV}$） | ● | ● | | ● | ● | | | ● | 间隔均匀性与平方等待惩罚（F3、F4） |
| **V5 接续矩阵 & 车底阶跃条**（来线 × 去线等待表 + $C/h$ 整数阈值条） | | ● | ● | ● | ● | ● | ● | ● | 受损方向识别、车底阶跃与等候阈值（F2、F5） |
| **V6 规律面板**（ECharts 相图 + Sobol 敏感度 + 规则卡） | ● | ● | ● | ● | ● | ● | ● | ● | 主导变量、相界切换与遗憾值审计 |
| **V7 三维时空立方体**（可选 Three.js：底面拓扑、竖轴时间） | | | ● | | ● | ● | | | 多枢纽/分叉线路的空间轨迹与接续窗口 |

---

## 6. 关键视图交互细则

1. **V1 线路示意图**：纯符号标注（`A+`, `S0..S24`，枢纽双圆环、折返站折返符号、分叉站三岔节点、越行站双股道示意）。站台乘客点数量与等待时长随仿真时钟实时变化，支持暂停、倍速（1×–20×）与时间轴拖动。
2. **V2 交互式运行图**：
   - 横轴时间、纵轴车站；不同交路以颜色 + 线型（实线/虚线/点划线）双重区分；
   - 鼠标直接左右拖动某交路运行线调整相位 $\phi_p$，拖动终点折返横段调整折返停留 $l$，拖动区间斜率调整运行附加时分 $s_e$；
   - 拖动越过车底数 $N$ 的整数阶跃线时，右侧车底计数器即时跳变并给温和边框提示（直观呈现 F2）；
   - 在 Y 形（P4）中，分叉站 $S_J$ 下方拆分为两条支线时间带并排对照，汇合冲突以红框警示。
3. **V3 对表时钟盘**：圆盘一圈为一个周期 $H$，主线与外线在选定枢纽的到发时刻作为刻度针标于盘面；直接拖动盘面外圈旋转相位，公约数 $g$ 对应的等间隔重合点以刻度虚线标出。
4. **V6 规律面板（从规律回到实例）**：
   - 桌面端允许自定义扫描轴、采样点数与行为层对比，点击“开始扫描”后显示进度条、已算点数与取消按钮；
   - 网页端加载预计算相图，点击相图任意区域立刻切换参数，右侧同步高亮适用的规则卡与该点对应的具体遗憾值。
5. **V7 三维时空立方体（按需启用）**：
   - $XY$ 平面放线路拓扑（直线或 Y 形展开），$Z$ 轴向上为时间；每班列车为一条空间折线，枢纽处的换乘等待表现为来车点与去车点之间的竖直连接带；
   - 仅作为空间辅助视角，所有精确读数与编辑均在二维视图完成。

---

## 7. 路人轻松体验、无障碍与 i18n

### 7.1 路人轻松模式（D1，不闯关、不肉鸽）

- **打开即运行**：首屏默认加载演示场景并处于温和播放状态，页面上方给出单句引导（例如“拖动下方发车相位，看看站台等车的人怎么变”），无需先读长文档。
- **零门槛探索**：P0–P7 所有场景与行为开关始终开放，不设锁定条件、关卡进度或随机惩罚。
- **即时反馈与成就感**：
  - 实时显示“当前方案 vs 预计算参考”差距条（如“距预计算参考还差 0.35 分钟”）；接近参考（差距 $\le 2\%$）时给出克制的绿色达标徽标，手调优于参考时显式标注领先比例；
  - 提供“钉住快照”按钮，可把当前手工方案留作对照，与新尝试或一键加载的“参考最优解”并排比较；
  - 提供“为什么这样更优？”按钮，直接弹出当前场景命中的规则卡，把直觉操作沉淀为规律理解；
  - 本机静默记录各场景的个人最优成绩（网页端存 `localStorage`，界面标明存储位置并提供一键清空按钮）。

### 7.2 无障碍（延续 POUR 基线）

- 线路与交路绝不仅靠颜色区分，必须同时具备字母标签、线型（实/虚/点）或图标形状，满足色觉异常用户识别；
- 所有滑块、场景切换、步进时间与规则卡均可纯键盘操作，具备清晰焦点轮廓；
- 响应系统 `prefers-reduced-motion`：关闭列车平滑动画，保留步进/静态事件表对照；
- 界面底部始终可展开当前方案的原生语义数据表（与现有 `interactive.html` 一致）。

### 7.3 国际化资源结构（D9）

- 现阶段仅编写中文文案，但所有界面展示文本统一存放在 `web/src/locales/zh-CN.json`，按模块分命名空间（`nav.*`、`scenario.*`、`controls.*`、`metrics.*`、`views.*`、`rules.*`、`validation.*`），组件代码通过 `t("key")` 调用，禁止硬编码中文文案。
- 未来补齐英文（`en-US.json`）及竞赛题面英文版时，只需新增翻译文件，不改动视图和协议代码。
