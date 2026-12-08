# 05 桌面专业工作台规格（Stage 4.5 / Desktop Workbench v2.0）

本规格面向 **Stage 4 本地桌面计算版（PySide6 + QtWebEngine + 独立 Python Worker）** 进行定位重塑与全面升级（对应 [CHANGELOG.md](CHANGELOG.md) CR-011）。桌面版与网页版沿用同一套核心可视化渲染引擎（D3/SVG、ECharts、Three.js）与统一底层 Schema，但在受众定位、壳层布局、参数颗粒度、求解范式与工程产物上明确分叉：

- **Web 版**：零门槛教学与直觉沙盒（保留既有三栏轻量布局、每题 3–5 项高频滑块与预计算参考）；
- **桌面版**：面向城市轨道交通行车规划从业者与运筹建模研究者的**专业运行图编制、受控多解优化与参数实验工作台**。

本规格同步废弃 CR-010 阶段在 316px 右侧窄栏中堆叠 P3 二元特例卡片以及「一键覆盖当前草稿」的破坏性求解流程。后续桌面端后端与前端界面实现须与本文档逐节同步。

---

## 1. Web 版与桌面版定位分界及能力矩阵

### 1.1 能力分界总表

| 维度 | Web 版（教学沙盒） | 桌面版（专业工作台） |
| --- | --- | --- |
| **目标用户与任务** | 路人、教学演示；拖动少数核心变量观察规律 F1–F6 | 规划从业者、行车工程师、运筹研究者；自定义线路/客流/约束、编制周期运行图、多方案比选与工程审计 |
| **壳层布局** | 居中轻量四区（场景库 + 主画布 + 右侧滑块读数 + 相图页签） | **全视口多停靠专业工作台（`100vw × 100vh`）**：顶部指令与遥测栏 + 左工程/变体树 + 全宽运行图主舞台 + 右检视/约束锁/求解室 + 底部宽幅停靠抽屉 Dock |
| **基建 / 客流 / 权重编辑** | 只读（仅支持整体导入 JSON）；行为层仅布尔开关 | **L2 全栈电子表格编辑器**：站表、区间正返运时与附加时分上限、外线表、换乘通道、OD 矩阵/分时到达曲线、延误分布表、广义权重、车底影子成本与 Overlay B 连续参数 |
| **多交路周期编排** | 简化频次与单一偏移（P3/P4/P7 各自独立滑块） | **统一多交路周期编排器（`CyclicDispatchTemplate`）**：同时覆盖 P3、P4（Y 形线）、P7（快慢车）；支持 ≤4 交路、6 种排布范式、3 档双向返程耦合、分数周期 `T / h₀ / TPH` 联动与区段标准自动枚举 |
| **求解作用域与变量锁** | 无锁机制；仅载入预计算参考解或筛选候选池 | **五层 × 三态自由度锁矩阵**（`pinned` / `bounded` / `free`）+ 4 项快捷作用域 + 不可行单锁松弛建议（1-Lock Relaxation） |
| **求解输出与提交方式** | 单一参考解直接套用 | **非破坏性多解候选池（Staging Pool）**：局部精调 / Top-K 多样化 / 多目标帕累托 / 全局探索；悬停叠影预览 + 变量与受损群体 Diff + 显式「采纳全部 / 仅采纳时刻 / 另存为变体」 |
| **方案管理与核查** | 单草稿 + 1 枚对比快照 | `.topt/` **多变体工程工作区**（`V0..Vk` 分支/对比矩阵/运行图叠图）、**车底周转链核查器**、**底部审计台**（点击告警居中定位运行图坐标） |
| **参数实验台** | 加载预计算相图与规则卡 | 自定义任意 1D/2D 扫描轴、What-If 稳健矩阵、Sobol 全局敏感度、规则卡重拟合（独立 `spawn` 进程池 + 内容哈希缓存 + JSONL 断点续算） |
| **输出产物** | 单个 `{scenario, draft}` JSON | `.topt/` 工程目录、逐站时刻表 CSV、站间间隔合规 CSV、换乘接续 CSV、车底周转链 CSV、矢量运行图 SVG/PDF、多变体比选报告 MD/HTML |

### 1.2 运行态能力协商（`system.getCapabilities` v2.0）

前端视图严格通过 `capabilities.features` 决定路由壳层与能力显隐（Web 端以下扩展开关均为 `false`）：

```json
{
  "runtime": "desktop",
  "protocol_version": "2.0",
  "version": "0.6.0",
  "features": {
    "workbench_layout": true,
    "schema_editors": true,
    "unified_cyclic_composer": true,
    "lock_matrix": true,
    "multi_solution_pool": true,
    "objective_profiles": true,
    "variant_manager": true,
    "rotation_inspector": true,
    "parametric_lab": true,
    "sobol_gsa": true,
    "rule_refit": true,
    "task_checkpoint_resume": true,
    "engineering_exports": true,
    "workspace_v2": true,
    "native_dialogs": true
  }
}
```

---

## 2. P0–P7 全场景三级精细参数与约束编辑清单

桌面端将全部可调参数按操作频率分为三级，避免侧栏信息爆炸：
- **L1（高频直操）**：运行图/节拍轨直接拖拽 + 右侧 `属性` 页签高频控件，60 FPS 联动；
- **L2（结构与数据编辑器）**：顶部切至「数据表」（`Ctrl+2`）进入高密度表格编辑器，支持 `Ctrl+V` 粘贴 Excel/CSV 与单元格即时校验；
- **L3（目标、行为与求解配置）**：右侧 `属性` 底部折叠区（目标配置档与 Overlay B 连续值）及 `约束锁` / `求解` 页签。

### 2.1 全场景通用横切参数

- **时钟与粒度 [L2/L3]**：`scale_profile`（`urban_metro` / `suburban_rail`）、`time_unit`、`granularity`（`1/6`、`1/4`、`1/2`、`1` min；所有时刻输入兼容 `mm:ss`、分数字符串与小数）、仿真基准时刻锚点（如 `07:00`、`23:00`）。
- **目标配置档 `ObjectiveProfile` [L3]**：基础四权重（$\alpha_w, \alpha_{\text{ride}}, \alpha_{\text{walk}}, \pi_{\text{xfer}}$）、分群倾斜权重 `group_weights`、车底影子成本 $\mu_{\text{fleet}}$、走行成本 $\mu_{\text{tkm}}$、均匀度惩罚 $\mu_{\text{cv}}$、尾部等待惩罚 $\mu_{\text{tail}}$（详见 §5.1）。
- **行为叠加层 B 连续参数 [L1/L3]**：`arrival.mode`、按时刻表到达比例 $q_{\text{aware}}\in[0,1]$、平均提前量 $\mu_{\text{lead}}$；`choice.realtime_info_share` $q_{\text{info}}\in[0,1]$、`tie_break`、`allow_branch_transfer`。
- **配车与共池口径 [L1/L3]**：`fleet.max_trains`、三档共池模式（`independent` / `endpoint_pool` / `pool_groups`，详见 §3.4）。

### 2.2 P0–P7 逐场景精细参数清单

| 场景 | A. 基建 / 运时 / 停时 / 折返 | B. 客流 / OD / 权重 | C. 交路 / 时刻 / 约束 |
| --- | --- | --- | --- |
| **P0 单站分时发车** | 时窗 `[0, horizon]`、步长 `step`（`0.25/0.5/1`m）、最小追踪 `min_headway` [L2] | 分段到达率表（增删时段与 $\lambda(t)$，柱图可拖）[L2]；离散组 `cohorts`（含择路场景）[L2]；$q_{\text{aware}}, \mu_{\text{lead}}$ [L3] | **逐班发车时刻 $t_1,\dots,t_K$ 画布拖动与表格直编** [L1/L2]；单班锁点 [L1]；分时段 $[h_{\min}(t), h_{\max}(t)]$ [L2]；班次预算 $K$ 与前沿区间 `[K_min, K_max]`、末班覆盖 `horizon` 硬约束（CR-007 保持默认强制；若桌面启用“提前收车敏感度分析”则显式统计并单列 `(t_last, horizon]` 未服务客流与滞留人数）[L1/L3] |
| **P1 全线分时发车与车底** | 站点表（增删站、`hub`、**逐站 `min_dwell`**）、区间正返 `min_run_fwd/bwd`、`min_headway`、两端 `min_turnback` 与计划折返（决定 $C$）、可选区间附加 [L2/L1] | 分站分时 OD 表（各站错峰波峰编辑 + 断面热力预览）[L2]；权重与 Overlay B [L3] | 逐班始发时刻编辑与单班锁点 [L1/L2]；车底上限 $N_{\max}$ 与 FIFO 循环核查（标出接续回库车底号）[L1/L3]；总班次 $K$、分时段 $[h_{\min}(t), h_{\max}(t)]$、前沿范围 `[N_min, N_max]` [L1/L3] |
| **P2 运行时分与多枢纽接续** | 2–4 座 `hub` 启闭、逐站 `min_dwell`、两端 `min_turnback`、逐区间正返运时与独立 `max_supplement_ratio`（`0–15%`）、**外线 `B/C/D` 表**（增删、间隔候选、正返枢纽到发偏移）、`walk_time / walk_spread` [L2] | 有向换乘流 `F1..Fk` 表（权重、`target_wait`、单股 `max_wait`）[L2]；各区间正返贯通客流 `through_loads` 与进站 `entry_weights` [L2] | 主线间隔（任意时钟面/分数候选）[L1]；主线相位 $\phi_A$、两端折返 $l_1, l_2$ [L1]；**逐区间逐方向运行附加时分 $s_e^+, s_e^-$**（支持双向对称联动或独立微调）[L1/L2]；**逐外线锁定/协同调相开关** [L1/L3]；车底上限与单股硬约束 [L3] |
| **P3 多交路大小交路与直径线** | 自由启闭中间 `turnback` 折返站、逐站 `min_turnback` 与 `turnback_max_tph`、逐站 `min_dwell`、区间正返运时、`min_headway`、**区段服务标准表 `corridor_rules`**、折返站中途换乘步行 [L2] | OD 矩阵表 + 核心/左外/右外/跨区一键缩放倍率 [L2]；换乘惩罚与 Overlay B 连续值 [L3] | 交路定义表（≤4 条：单端小交路、直径中心嵌套 `S4-S14`、错峰三交路 `S0-S18/S0-S14/S4-S18`）[L2]；**接入统一周期编排器**（§3）[L1/L2]；各交路两端折返独立编辑与双向耦合模式 [L1/L2]；车底/频次/共池规则 [L1/L3] |
| **P4 Y 形分叉线路调度** | **分叉站 $S_J$ 折返权限一键切换（模式 I ↔ 模式 II）** 与 `turnback_max_tph` [L1/L2]；干线中途折返站 $S_T$、三端点 `min_turnback`、分叉道岔 `junction_min_headway`（可扩展分拆发散/汇合）、四区段运时与 `corridor_rules`、$S_J$ 步行时间 [L2] | 五分区 OD 表（干线核心/干线远郊/干↔主支/干↔辅支/主↔辅支）+ $\beta$ 与 $\sigma_{\text{core}}$ 快捷缩放 [L2]；换乘惩罚与行为层 [L3] | 合法交路启闭与必开锁定（主支/辅支/干线核心小交路/分叉区间车/辅支穿梭车，≤4 条）[L1/L2]；**接入统一周期编排器**（干线主轨 + 辅支穿梭独立子轨与 $S_J$ 到站对齐）[L1/L2]；各交路终点折返（补偿支线周转差）[L1/L2]；车底/干线频次/共池分组 [L1/L3] |
| **P5 末班车接续协调** | 2–4 座 `hub` 启闭、逐站 `min_dwell`、区间正返运时、**外线末班到发表**（支持 `外线→A` 与 `A→外线` 双向接续）、`walk_time / walk_spread`、终点清客入库缓冲 [L2] | 末班换乘流表（人数、`mandatory` 必保标记、滞留分级权重）[L2]；主线既有车上客流 [L2]；可达/晚发/站停净效用权重 [L3] | 维修天窗 $T_{\text{curfew}}$（支持 `23:36` 时钟输入）[L1]；正返基准始发与窗口 `[max_earlier_shift, max_later_shift]`、对称发车开关 [L1/L2]；**逐枢纽逐方向**延长停站加时及 `max_station_hold[hub, dir]`、全线总加停上限 [L1/L2]；次末班参考线 [L3] |
| **P6 换乘站实时等候决策** | 接续线间隔 $h_B$、追踪下限 $h_{\min}$、步行 `walk_time`、下游站数与**逐站/汇总运行恢复能力** $R_{\text{rec}}$ [L1/L2] | 换乘来客 $n_T$、在站既有车上客流 $n_{\text{on}}$、下游逐站/汇总到达率 $\lambda_s$ [L1/L2]；$\alpha_w, \alpha_{\text{ride}}$ [L3] | **离散延误分布编辑器**（表格 + 直方图，增删 $(\Delta_m, p_m)$，支持分布模板采样并校验 $\sum p_m=1$）[L2]；计划相位 $p_B$（**锁相位仅求等候上限** vs **联合优化**）[L1/L3]；最大等候上限 $c$、$E[w]\le W_{\text{cap}}$、$P(\text{catch})\ge \theta_{\min}$ [L1/L3] |
| **P7 快慢车停站与越行** | 1–3 座 `overtaking` 越行站与 `hub` 启闭、待避股道数 `1/2`、`overtaking_clear_time`、逐站 `min_dwell`、区间正返运时与 `min_freq_tph`、全局或逐站跳站省时参数 [L2] | OD 矩阵表（按大↔大 / 大↔小 / 小↔小三群一键缩放）[L2]；越行站同台“慢换快/快换慢”步行与 Overlay B [L2/L3] | **快车停站集 $X_{\text{exp}}$ 勾选与必停/禁停掩码**（可扩展双级快车，总交路 ≤4）[L1/L2]；**接入统一周期编排器** [L1/L2]；**逐班慢车 × 逐越行站待避分配表**（指定待避站与精确加停时长）[L1/L2]；单向/双向开关、双端折返附加、全线小站 `max_local_wait`、车底/频次上限 [L1/L3] |

---

## 3. 统一多交路周期编排模型（`CyclicDispatchTemplate`，覆盖 P3 / P4 / P7）

为避免 P3、P4、P7 各自维护碎片化交路插序逻辑，在 Schema（`schema_version: "1.1"`，向后完全兼容 `1.0`）中定义统一对象 `CyclicDispatchTemplate`，以 **Cycle – Group – Slot** 三级结构同时涵盖大小交路、直径线错峰三交路、Y 形分叉（含独立穿梭车）与快慢车越行。

### 3.1 数据抽象与参考断面反算公式

```json
{
  "cycle_period": "25/2",
  "common_check_cycle": "25/2",
  "granularity": "1/4",
  "paradigm": "compromise_balanced",
  "quantize_to_granularity": false,
  "direction_return_mode": "coupled_per_pattern",
  "corridor_groups": [
    {
      "id": "core_trunk",
      "role": "shared_corridor",
      "group_cycle": "25/2",
      "anchor_station": "S4",
      "slots_fwd": [
        {
          "slot_id": "T1",
          "pattern_id": "A(S0-S18)",
          "nominal_time": 0,
          "delta_offset": 0,
          "layover_end": 4,
          "station_extra_dwell": {}
        }
      ],
      "slots_bwd": null
    },
    {
      "id": "branch_shuttle",
      "role": "feeder_shuttle",
      "group_cycle": 10,
      "anchor_station": "S10",
      "slots_fwd": [],
      "slots_bwd": null
    }
  ],
  "corridor_rules": [
    {
      "name": "干线核心段",
      "from_station": "S4",
      "to_station": "S10",
      "direction": "both",
      "min_headway": 2,
      "max_avg_headway": 3,
      "max_headway": 4
    }
  ]
}
```

**落盘与计算契约（按 review-5.md 锁定）**：
1. **组周期、方向槽位与公共校核周期**：每个 `corridor_group` 显式持有 `group_cycle`（默认继承全局 `cycle_period`；如 P4 独立辅支穿梭车可设独立周期 $T_{\text{sh}}$）；跨组接续校核周期取全部启用组周期的最小公倍数 `common_check_cycle = lcm(group_cycles)`。`direction_return_mode` 为 `coupled_per_pattern` / `coupled_per_slot` 时仅持久化 `slots_fwd`（`slots_bwd = null`，由物理耦合推导返程）；切为 `independent_return_matched` 时持久化 `slots_bwd` 独立返程槽位。
2. **锁态单一真源**：槽位 JSON 本身不单独持久化 `locked_pattern / locked_time` 副本，全部锁态以请求/变体中的 `VariableLockSpec`（§4.1）为唯一真源，编排台令牌上的锁徽从中派生。
3. **参考断面合法性与反算公式**：`anchor_station` $S_{\text{ref}}$ 必须属于该组内全部启用交路的公共停靠站（如 P4 干线核心段内所有交路均经过 `S4`）。第 $i$ 个槽位在 $S_{\text{ref}}$ 的实际发车时刻为 $t_i^{\text{ref}} = (\tau_i^{\text{nom}} + \delta_i) \bmod T_g$，其自身起点始发时刻唯一反算为：

$$t_i^{\text{orig}} = \big(t_i^{\text{ref}} - \Delta\tau_{p_i}(S_{\text{ref}})\big) \bmod T_g$$

4. **M1 步长无法整除计划粒度时的规则**：当 $T_g / M$ 无法落到 `granularity` 网格（例如 $T_g = 12.5\text{m}, M = 4 \Rightarrow 3.125\text{m}$ 无法落于 `0.25m` 网格）时：
   - 默认（`quantize_to_granularity: false`）：内部以精确有理数 `Fraction` 保持严格等距（`CV⁺ = 0.00`），界面在步长旁标注精确分数并提示非网格对齐；
   - 开启网格对齐（`quantize_to_granularity: true`）：各槽名义时刻向最近 `granularity` 整数倍取整（如 `0.00 / 3.25 / 6.25 / 9.50`），实时重算并如实展示实际 `CV⁺`（不再宣称 `0.00`）。

**三类子问题的统一表达**：
- **P3（单端 / 中心对称嵌套 / 错峰三交路 `1:1:1`）**：单组 `core_trunk`，`anchor_station` 取公共核心入口或中心站（单端取 `S0`，直径嵌套/错峰三交路取 `S4`），支持 2–4 条交路与任意槽数 $M$。
- **P4（Y 形分叉 Mode I / II + 穿梭车）**：组 1 `core_trunk`（`shared_corridor`，混排主支、辅支、干线核心小交路、分叉区间车，≤4 条）；若启用辅支穿梭车，归入组 2 `branch_shuttle`（`feeder_shuttle`，不计入干线核心均匀度统计，并在 $S_J$ 相对指定主支来车对齐换乘窗口）。
- **P7（快慢车越行）**：单组 `core_trunk`，`anchor_station = S0`，槽位附带逐班 `station_extra_dwell` 与越行配对标注（区分被越行慢车与直通慢车）。

### 3.2 六种真实运营排布范式（`paradigm`）

| 范式 | 名称 | 定义与工程用途 |
| --- | --- | --- |
| **M1 `core_uniform`** | 核心段严格等间隔 | 组内 $M$ 槽满足 $\tau_i^{\text{nom}} = i\cdot T/M,\ \delta_i=0$，核心正向 $\mathrm{CV}_+ = 0$。覆盖 `(大、大、小、大、小)`、错峰 `1:1:1`、Y 形核心等距；非整除配比下外段/支线必然不等距。 |
| **M2 `pattern_uniform`** | 各交路独立等间隔 | 每条交路内部严格按 $T/k_p$ 等距，仅调交路整体相位 $\phi_p$。适合强调外围/支线时钟面规律的市郊线。 |
| **M3 `compromise_balanced`** | 核心–外围折中平滑 | 保持槽位序列不变，在追踪下限与区段 `max_headway` 内优化各槽偏移 $\delta_i$，最小化全线加权广义等待（或 $\alpha\mathrm{CV}_{\text{core}}^2+(1-\alpha)\mathrm{CV}_{\text{outer}}^2$）。在非整除配比（如 `3:2`）下可显著改善外段最大等车，同时仅引入极小核心不均。 |
| **M4 `anchor_and_fill`** | 主干锚定 + 辅车填缝 | 指定一条主交路（如 P7 快车整点、P4 主支整点）等距锁定，其余交路在空隙中按最优偏移填缝或配对越行。 |
| **M5 `corridor_spec_enum`** | 区段标准驱动自动枚举 | 规划师录入 `corridor_rules[]`（各区段 `min_headway` / `max_avg_headway` / `max_headway`）与候选周期集合，后端自动枚举全部非同构可行交路配比与槽位序列，按次要区段均匀度、车底数与广义时间排序输出候选列表。 |
| **M6 `free_slots`** | 全自由单槽手排 | 解除模板约束，允许逐槽按计划粒度独立拖动 $\delta_i$ 与站停加时，实时校核全站安全事件。 |

### 3.3 双向返程耦合模式与分数周期联动

1. **三档双向返程耦合（`direction_return_mode`）**：
   - `coupled_per_pattern`（交路统一折返）：同交路共享 `layover_end`，支持“悬停预览增量 → 点击对齐返程”求最小可行折返；
   - `coupled_per_slot`（逐班差异折返）：同交路各槽允许独立 `layover_end`，可用少量折返余量拉齐返程不均或消解 Y 形下行汇合冲突；
   - `independent_return_matched`（反向独立排布 + 端点最小周转匹配）：正反向分别编排，由周期最小权二分匹配自动配对折返并核算精确车底与每端缓冲余量。
2. **分数周期三向联动**：全面取消整数分钟周期限制，支持精确有理数周期（如 `25/2 = 12.5m`）；周期 $T$、核心平均步长 $h_0 = T/M$、核心小时频次 $\mathrm{TPH} = 60M/T$ 三项输入框双向联动。

### 3.4 多端点车底共池规则（推广 CR-003）

- `independent`：各交路严格独立配车；
- `endpoint_pool`：在全部共享折返端点构建周期最小费用循环流，允许同端点兼容交路套跑（覆盖 P3 错峰三交路两端套跑与 P4 干线端点共池）；
- `pool_groups`：按用户指定车底池分组核算（如 P7 快慢车编组不同分池，P4 干线交路与辅支穿梭车分池）。

---

## 4. 可控求解作用域、变量锁矩阵与非破坏性多解引擎

彻底消除“点击求解无视用户参数调整并直接覆盖当前草稿”的缺陷。

### 4.1 三态变量锁与五层分层（`VariableLockSpec`）

每个可控变量 $v$ 具备三态自由度：
- **`pinned`（🔒 锁定）**：强制 $x_v = \bar x_v$，求解后断言误差严格为 `0`；
- **`bounded`（⇿ 范围/子集约束）**：限定 $x_v \in [L_v, U_v]$（含可选步长）或离散子集 / `must_include`、`must_exclude` 掩码；
- **`free`（○ 自由）**：在合法全定义域内寻优。

所有变量归入五层，并提供 4 项快捷作用域预设：
- **L1 结构层**（折返站、模式 I/II、启用交路集、快车停站集、越行站、外线联动开关、末班必保流）；
- **L2 频次与配比层**（周期 $T$、班次数 $K$、各交路节拍班次 $k_p$、目标车底数）；
- **L3 序列与越行层**（排布范式、周期槽位序列、干线插序、允许越行站与待避分配、返程耦合方式）；
- **L4 相位、折返与时刻层**（单班时刻 $t_k$、相位 $\phi_p$、槽位偏移 $\delta_i$、折返停留 $l$、运行附加时分 $s_e$、枢纽站停加时、等候上限 $c$）；
- **L5 约束边界与行为层**（车底上限、最高/最低频率、追踪间隔、小站最大候车、维修天窗、Overlay B；默认始终生效）。

| 快捷作用域预设 | 结构 | 频次 | 插序 | 时刻 | 边界 | 适用情形 |
| --- | --- | --- | --- | --- | --- | --- |
| `polish_timing`（仅精调时刻） | 🔒 | 🔒 | 🔒 | ○ | 🔒 | 锁定当前交路、周期与序列，仅求最优相位、折返、附加时分与待避（仍保留用户显式锁定的单班时刻） |
| `optimize_sequence`（定频优插序） | 🔒 | 🔒 | ○ | ○ | 🔒 | 锁定交路与各交路班次，优化发车插序与时刻 |
| `custom_locks`（自定义锁） | 按项 | 按项 | 按项 | 按项 | 🔒 | 严格按用户逐变量设置的三态锁矩阵执行 |
| `global_explore`（全局探索） | 挂起 | 挂起 | 挂起 | 保留单班🔒，其余○ | 🔒 | 临时挂起 L1–L3 锁探索跨结构方案，**保留 L4 中用户锁定的单班时刻**，并在结果中逐项列出 `suspended_locks[]` 与 `crosses_locks[]`；绝不覆盖工作区 |

**唯一求解真源与不可行冲突核（1-Lock Relaxation）**：
1. 全部求解与校验一律以 `VariableLockSpec` 字典为唯一真源（画布、槽位令牌与右栏徽章均从中派生）；
2. 求解状态严格区分 **`infeasible_proven`（已证实不可行）** 与 **`no_feasible_within_budget`（预算内未找到可行解）**；
3. 当前锁组合无可行解时严禁静默破锁，必须返回 `infeasibility_report` 与单锁松弛建议；**单锁松弛仅允许对可调整的计划边界与锁项（如 `fleet_max`、`cycle_period`、`max_local_wait`、`curfew`、某 L1–L3 锁）给出建议，物理安全下限（`min_headway`、`min_turnback`、`junction_min_headway`、`overtaking_clear_time`）始终作为不可逾越的硬校核底线**。

### 4.2 四种求解模式与两级结构多样性去重

| 求解模式 `solve_mode` | 算法实现（纯 Python + SciPy/HiGHS） | 产出内容 |
| --- | --- | --- |
| **`local_polish`** | 锁定 L1–L3 后对 L4 做细网格+临界断点精确搜索（MILP 退化为 LP/小规模 MILP） | 当前结构最优解 + 省车底 / 公平性折中对照 |
| **`diverse_topk`** | 枚举类按 `diversity_key` 分桶取优；MILP 类（P1/P5/P2-PESP）用**迭代 No-Good Cut** 排除已得结构；P0 DP 分 $K$ 班次与形态分桶 | 严格满足锁定的 Top-$K$（默认 5–10，可调至 30）结构互异优质方案（支持 `rel_gap_pct` 近优窗口） |
| **`pareto_frontier`** | 枚举类 Skyline 非支配过滤；DP/MILP 类采用**精确 $\varepsilon$-约束步进**捕获离散阶跃非凸前沿 | 2D/3D 非支配前沿方案集（每点均可预览与采纳） |
| **`global_explore`** | 挂起 L1–L3 锁执行全空间枚举/MILP + 分桶去重 + 帕累托标注 | 跨结构参考池（逐条标记跨过的锁定项） |

**两级多样性去重口径**（杜绝“Top-10 全是相位差 0.1m 的雷同解”）：
1. **一级·规范化结构签名（`struct_sig`）分桶**：
   - P3 / P4 的周期槽位序列做**循环同构规范化（Canonical Necklace）**，使 `(F,F,S,F,S)` 与 `(F,S,F,F,S)` 合并为同一结构桶；
   - P5 按 `(connected_flow_ids, active_hold_hubs)` 分桶；P6 按 `(regime_label, caught_scenario_indices, round(phase/0.5))` 分桶；P7 按 `(T, express_stops, k_exp, k_loc, overtake_counts, fleet, bidirectional)` 分桶；P2 按 `(h_A, fleet, regime, supp_edges_mask, layover_band)` 分桶；P0/P1 按 `(fleet, trips_K, regime, lead/gap_band)` 及时刻向量 $L_1$ 最小间距分桶。
2. **二级·高锁定退化策略（`timing_tradeoff`）**：当 L1–L3 全部锁死导致所有可行解共享同一 `struct_sig` 时，自动转为 L4 环面距离 $\ge \Delta_{\min}$ 且在 `(主目标, 最差群体等待, CV, 车底余量)` 上非支配的 3–5 个权衡解。

### 4.3 非破坏性求解、修订号校验与提交闭环（Staging Pool）

1. **绑定来源修订号**：每次 `solve.start` 携带 `source_variant_id` 与递增 `source_revision`，`task.completed` 严禁直接改写 `workingDraft`，结果携带来源标识落入 Staging Pool；
2. **键盘与悬停双通道预览**：鼠标悬停或键盘聚焦/按下 `预览叠影` 切换键 → 运行图与节拍轨叠加半透明虚线**叠影层（Ghost Layer）**；
3. **点击展开 Diff**：钉住叠影并展开两段式 Diff——`变动变量`（已锁变量标注 `🔒 0变动`）+ `分群损益表`（标出 `▲ 受损` 群体及增幅）；
4. **受控显式提交与滞后重校**：
   - 若后台求解期间用户已修改草稿或切换变体（`source_revision != current_revision` 或 `source_variant_id != active_variant_id`），点击采纳前必须基于当前目标草稿实时重评并提示差异；
   - **`仅采纳时刻`**：先校验槽位数量与交路归属一一对应，再对合并后的时刻表执行全站物理约束与当前变量锁复核（不兼容则禁用并明示原因）；
   - **跨锁候选（`crosses_locks.length > 0`）**：默认主操作按钮为 **`另存为变体`**，避免误破当前变体已定锁定承诺；
   - 仅当用户显式点击 **`采纳全部`**（压入 Undo 栈）、**`仅采纳时刻`** 或 **`另存为变体`** 时，才变更工作区数据。

---

## 5. 可配置目标函数与参数实验台（Parametric Lab）

### 5.1 目标配置档（`ObjectiveProfile`）

所有精确评价与求解统一支持复合目标表达式与 6 种主优化模式：

$$J_{\text{eff}}(s) = J_{\text{base}}(s; \alpha_w, \alpha_{\text{ride}}, \alpha_{\text{walk}}, \pi_{\text{xfer}}, \omega_g) + \mu_{\text{fleet}} N(s) + \mu_{\text{tkm}} \mathrm{TMH}(s) + \mu_{\text{cv}}(\mathrm{CV}_+^2 + \mathrm{CV}_-^2) + \mu_{\text{tail}} \Phi_{\text{tail}}(s)$$

- **6 种主目标 `primary_mode`**：`min_generalized_time`（默认）、`min_max_fairness`（最小化最差群体均值或最坏等待，P2-PESP 线性可解）、`min_fleet_under_los`（满足服务水平下最小车底）、`lexicographic_tiered`（2–3 级字典序含 $\epsilon_{\text{rel}}$ 容忍）、`p5_last_train_utility`（末班四项线性权重可调）、`p6_risk_aware`（期望成本 + 尾部 $\mathrm{CVaR}_\alpha$/最坏情景惩罚）。
- **车底影子成本 $\mu_{\text{fleet}}$**：直接映射为“每增 1 列车底须至少换取多少分钟人均广义时间下降”，解决无影子成本时求解器总是盲目顶满 `fleet_max` 的问题。
- **预置档位**：`passenger_efficiency`（效率默认）、`equity_protected`（公平保障）、`fleet_frugal`（车底经济）、`uniform_headway`（均匀节奏）、`custom`。

### 5.2 参数实验台（`transfer_phase/analysis/lab.py`）

废除 `worker.py` 硬编码的 2D 扫描分支，接入已实现的纯 `numpy + scipy.stats.qmc` 采样/Sobol/规则提取引擎：
- **动态参数注册表（`lab.listParameters`）**：自动列出当前场景全部可扫描参数，涵盖 `03-rule-extraction-spec.md` 无量纲主导参数、物理/运营参数（车底、周期、频率、天窗、晚点、步行）、行为层连续参数（$q_{\text{aware}}, q_{\text{info}}$）、目标权重/影子成本，以及路径式定向参数（如指定换乘流权重、指定区间运时）。
- **四类实验任务**：
  1. `what_if_matrix`：支持「重求解对比」与「固定多变体 × 多扰动情景稳健矩阵（计算各变体 Min-Max Regret）」；
  2. `sweep_1d` / `sweep_2d`：任意 1 轴敏感度或任意 2 轴分区相图（可选第 3 轴离散切片，预览 $11\times 11$ 至正式 $51\times 51$）；
  3. `sobol_gsa`：2–6 维 Saltelli-Sobol 主效应 $S_i$ 与总效应 $S_{Ti}$（含 Bootstrap 95% 置信区间与 $S_{Ti}-S_i>0.15$ 强耦合提示）；
  4. `rule_refit`：基于当前自定义底图与权重重新执行 LHS 外样本审计并拟合浅层规则卡，严格执行 `03-rule-extraction-spec.md` 质量门禁（未达最优样本 $>2\%$ 标为近似且禁止晋级推荐规则）。
- **Windows `spawn` 并行、内容哈希缓存与断点续算**：
  - 独立协调进程（`spawn`）在批量点数 $\ge 16$ 时拉起受控 `ProcessPoolExecutor`；取消时经 `mp.Event` 优雅刷盘并返回 `partial_result` + `checkpoint_path`；
  - 单点结果按 `sha256(canonical_json(mutated_scenario, locks, objective_profile, solver_version))` 命中缓存；长任务增量写入 `experiments/exp_<id>.ckpt.jsonl`，支持 `lab.resume` 续算与加密网格复用重叠点；
  - `task.progress` 限频 $\le 10\text{Hz}$ 回传新完成格点，前端 ECharts 渐进渲染相图。

---

## 6. 专业桌面工作台界面与交互展示规格（Pro Workbench Shell）

### 6.1 全视口多停靠空间布局（`1440×900` 基线）

桌面端采用 `100vw × 100vh` 零外层滚动固定视口，收拢旧版网页页头、独立状态卡与页签条为 `36px` 单行顶部指令栏（释放 ~115px 纵高），线路示意图默认折叠为 `26px` 顶条（`S` 键展开至 `124px` 紧凑带），把视觉重心完全让给全宽交互式时空运行图。

```text
+------------------------------------------------------------------------------------------------------------+
| [36px 顶部指令与遥测栏 #12372e]                                                                              |
|  工程: p4_y_takt.topt / V2_核心加密●  [保存] [↩][↪] │ 运行图 │ 数据表 │ 变体比选 │ 周转链 │ 实验台 │ 3D │  4.18m  18/22列  24.0/h  ●可行  [▶6×] |
+----+------------------+-----------------------------------------------------------+------------------------+
|44px| 216px 左工程导航   | [主舞台 Main Stage: 默认 840px，左栏收起后 1056px]          | 340px 右检视与求解室     |
|活动| (可拖 180–300px)  | +-------------------------------------------------------+ | [ 属性 | 约束锁 | 求解 ] |
|栏  | Ctrl+B 折叠       | | [折叠条 26px] 线路示意图 (S0–S20)  [展开 ▾ / S]       | |------------------------|
|    |                  | +-------------------------------------------------------+ | L1🔒 L2🔒 L3⇿ L4○ L5🔒 |
|[树]| 变体树 (.topt/)   | | 工具条 (28px): 方向[双|+|-] 图层[叠影|对比Δ|缓冲|越行] | | [局部][Top-K][前沿][全]|
|[库]| ├─ V0_Baseline Δ | |-------------------------------------------------------| | 时限[15s] K[5] [运行]  |
|[物]| ├─ V1_加密       | |                                                       | |------------------------|
|[池]| └─●V2_核心加密   | |             全宽交互式时空运行图 (SVG/D3)              | | 候选解池 (Staging · 3) |
|[导]|    [+分支][对比Δ]| |        (ResizeObserver 自适应填满 100% 剩高剩宽)        | | ┌ #1 4.04m (-0.14) ──┐ |
|    |                  | |        · 实线/虚线区分交路  · 悬停候选投射叠影          | | │ 18列(0) · 插序变化  │ |
|    | 对象速跳         | |        · 点击审计项居中绘制十字准星高亮                 | | │ [Diff] [采纳][另存] │ |
|    | ▸ 车站 / 交路    | |                               [100%|适配|0.25m|标尺]  | | └────────────────────┘ |
|    | ▸ 外线 / 区段标准 | +-------------------------------------------------------+ | ┌ #2 4.09m (-0.09) ──┐ |
|    |                  | +-------------------------------------------------------+ | │ 17列(-1) · 降一列   │ |
|    |                  | | [底部停靠抽屉 Dock: 默认 232px，可拖 160–460px, Ctrl+J] | | └────────────────────┘ |
|    |                  | | [周期编排] [时钟与间隔] [审计台 0错·1警] [分群] [任务] [⤢][▾] | |                        |
|    |                  | | ── 宽幅水平「节拍轨道编排台」（840–1896px 全宽）──       | |                        |
+----+------------------+-----------------------------------------------------------+------------------------+
| [22px 底部状态栏] Python Worker: 就绪 (8核) │ 粒度 0.25m │ 耦合: 物理双向           光标 S10 · 08:15 │ 已保存 |
+------------------------------------------------------------------------------------------------------------+
```

**响应式与分屏规则**：
- `1280×768`：左工程抽屉默认收起（点击活动栏图标滑出覆盖），右检视栏收窄至 `310px`（按需可折叠至 `0px`），确保主舞台宽度为 `926px`（占比 **72.3%**）；
- `1440×900`：左 `216px`（`Ctrl+B`）+ 右 `340px`（`Ctrl+I`）+ 底 `232px`（P3/P4/P7 默认展开，其余默认收起至 `28px`，`Ctrl+J` 显隐、`Shift+Ctrl+J` 临时放大至 70% 高），主舞台宽 `840px`（收起左栏 `1056px`）；
- **按主舞台可用宽度启用分屏**：当主舞台实际可用宽度 `>= 1120px`（保障双侧各 `>= 560px` 可读宽度，例如 `1920px` 全宽或 `1680px` 收起左/右栏时）激活 `[分屏]`，支持「运行图」常驻左侧、`50/50` 并排对照「数据表 / 变体比选 / 周转链 / 实验台」。

### 6.2 底部宽幅「节拍轨道编排台」（取代旧版窄侧栏卡片）

周期发车序列属于水平时间轴对象，迁移至主运行图正下方的底部 Dock（`840–1896px` 宽），与上方运行图共享水平时间方向与双向悬停高亮：

```text
┌─ [周期编排] [时钟与间隔] [审计台 0错·1警] [分群] [任务] ──────────────────────────────────── [模板▾] [⤢] [▾] ┐
│ 范式 [M1 核心严格等距 ▾] │ 基准断面 [S4 ▾]  │ T [ 20 ]m ⇄ h0 [ 5.00 ]m ⇄ [ 12.0 ]列/h │ 返程 [统一|逐班|独立] │ [M5枚举] │
├──────────────────────────┼─────────────────────────────────────────────────────────┼──────────────────────────┤
│ 交路配比 (4/4)           │ 节拍时间轨 [00:00 ────────────────────────── 20:00)      │ 区段服务标准 (3)         │
│ ━ [B1] S0-S15 [- 2 +] 6/h│  ├───────────┼───────────┼───────────┼───────────┤ + 正向│ S04-S10  5.0/5.0/5.0  ●  │
│ ╌ [B2] S0-S20 [- 1 +] 3/h│  [#1 B1 🔒] ─5.0─ [#2 B2 ○] ─5.0─ [#3 B1 ○] ─5.0─ [#4 C ○] ─5.0─┐│ S10-S15 10.0/10.0/10.0●  │
│ ┈ [C ] S4-S10 [- 1 +] 3/h│      00:00         05:00         10:00         15:00 (回绕)┘│ S10-S20 10.0/10.0/10.0●  │
│ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄ │  ├───────────┼───────────┼───────────┼───────────┤ - 返程│  (含 Sh 接续校核)       │
│ 独立组 · 辅支穿梭 (S10)   │  ▼1B1(01.5) ─4.5─ ▼2B2(06.0) ─5.5─ ▼3B1(11.5) ─5.0─ ▼4C(16.5) │                          │
│ ┄ [Sh] S10-S20 [- 2 +]6/h│  CV⁺ 0.00 │ CV⁻ 0.08  [预览对齐] [对齐返程]             │                          │
│   独立周期 T_sh [10]m  ○  │  ├─ 辅支穿梭独立轨 (对齐 S10 来车 ▼) ──────────────────┤│                          │
│                          │  ▼B1到    [Sh#1 02.5 ○] ───10.0─── ▼B1到 [Sh#2 12.5 ○] ││                          │
└──────────────────────────┴─────────────────────────────────────────────────────────┴──────────────────────────┘
```

- **三场景原生统一适配**：
  - **P3**：单端/嵌套 `(大、大、小、大、小)` 与错峰三交路 `1:1:1` 均在主轨按精确时间比例排布；常用配比收入顶部 `[模板▾]` 下拉；右侧实时显示核心与两端外围区段合规灯。
  - **P4（Y 形线）**：干线耦合交路 `B1/B2/C/J` 共享主轨；辅支穿梭车 `Sh` 自动落于下方独立子轨并投影干线在 `S10` 的到站刻度 `▼`，直接目视对齐同台换乘。
  - **P7（快慢车）**：主轨直接用配对弧连接待避慢车（`∥S06+4.0m`）与越行快车（`⚡S06`），点击标记切换越行站或锁定越行关系。
- **单令牌点击浮层与无障碍键盘**：左键点击任意令牌打开 `200px` 浮层（切交路、切三态锁、输精确时刻/偏移 $\delta_i$、设越行站、删槽位）；支持 `←/→` 选槽、`Alt+←/→` 按粒度步进微调、`L` 切锁、`Delete` 删除。
- **返程对齐先预览后提交（支持键盘与鼠标）**：鼠标悬停、键盘聚焦或点击 `[预览对齐]` 即在返程轨与运行图投射所需折返增量及目标 `CV⁻`，点击 `[对齐返程]` 才写入草稿。

### 6.3 右栏「约束锁」与「求解 / 候选解池」展示

- 右栏顶部常驻 5 枚微型层锁徽章 **`结构🔒 频次🔒 插序⇿ 时刻○ 边界🔒`**（使用清晰中文语义短标签，避免与参数编辑分级 `L1–L3` 重名；采用图形 + 色相 + 线框三重编码：`🔒` 实底实框 / `⇿` 浅蓝实框 / `○` 白底虚框），均支持键盘 `Tab`/`Enter` 切换并与运行图及节拍轨句柄锁态双向同步。
- **候选解池（Staging）**：支持按目标值、车底、最差等待、CV 排序；帕累托模式在列表上方附 `140px` ECharts 小前沿图联动选点；每张候选卡片提供键盘可操作的 `[叠影]` 切换键，展开后展示 `变动变量` + `分群损益（标出 ▲ 受损群体）` + 底部提交按钮 `[采纳全部]` `[仅采纳时刻]` `[另存为变体]`（跨锁候选默认高亮 `[另存为变体]`）。
- **1-Lock Relaxation 修复条**：无可行解时于候选池顶部展示冲突核与 1–3 条单锁松弛项，每项附预计目标与 `[松弛重算]` 按钮。

### 6.4 专业主舞台视图与视觉编码规范

1. **数据表（`Ctrl+2`）**：左 `156px` 表目录（仅显当前子问题适用表，带校验红/黄点）+ 右 `28px` 行高固定表头电子表格，支持方向键导航与 Excel/CSV 粘贴；L3 目标档与 Overlay B 连续参数收纳于右栏 `属性` 底部手风琴，不另占独立全屏页。
2. **变体比选（`Ctrl+3`）**：上半 2–5 变体横向 KPI/分群/结构矩阵（每行最优淡绿 `#e9f2ec`、违规淡红 `#fef2f2`）；下半支持双变体同图叠绘或 2×2 同步缩放对照。
3. **车底周转链（`Ctrl+4`）**：纵轴车底 `#01..#N`、横轴周转时间轴；载客段与斜纹折返段分色标注 `l / l_min`，紧凑余量（`<0.5m`）琥珀预警、违约砖红标错，顶部直报距减 1 列车底的周转缩减余量（F2 边际）。
4. **参数实验台（`Ctrl+5`）**：左 `280px` 实验配置与历史列表（4 类实验 + 自由选轴 + `[开始 / 暂停·存断点 / 续算 / 取消]`）；右 ECharts 渐进式画布，点击相图/What-If 任意单元弹出 `[叠影预览]` 或 `[另存为变体]`。
5. **双重编码与审计跳转**：
   - 交路沿用低饱和色板 + 线型 + 字母码三重区分：`F/L/B1`（`#124f40` 实线）、`S/B2`（`#1d5e8a` 长虚）、`C/E`（`#b45309` 短虚）、`J`（`#6d3b47` 点划）、`Sh`（`#b91c1c` 点划）；对比基准变体为岩灰 `#64748b` 50% 虚线，候选叠影为钢蓝 `#1d5e8a` 42% 点线；
   - 底部 `审计台` 按 `[严重度 ●/▲/■ | 编码 | 车站 | 时刻 | 事实陈述]` 列表，点击任意行切至运行图居中缩放至该 `(站, 时)` 并绘制静态十字准星与浅红聚焦带（严格遵循 `prefers-reduced-motion`）。

### 6.5 专业文案与去噪音红线（对照 `LEGACY/反例*`）

桌面工作台新增文案统一纳入 `web/src/locales/zh-CN.json`（命名空间 `workbench.* / orchestrator.* / locks.* / solver.* / editor.* / rotation.* / lab.* / audit.*`），必须遵守 6 条红线：
1. **零说明性废话段落**：禁止在控件卡内嵌解释自然段，公式/口径一律收进 `?` 悬停卡片；
2. **零抒情与营销模板**：禁用感叹号、`一键完美`、`不是 A 而是 B`、`心里更有数` 等句式；
3. **零无信息量括号后缀**：禁用 `（桌面高级）`、`（推荐入门）`、`（点击切换）`、`（按空格键播放）`；快捷键归 `title` 或快捷键表；
4. **按工程决策顺序排布**：槽位按时刻、区段按站序、审计按严重度→站序→时刻、Diff 仅列变动项并单列受损群体；
5. **只陈述可验证事实**：标注 `可行 / 不可行 / 精确解 / Gap 0.4% / 近似`，绝不将局部解包装为绝对最优；
6. **刚性数字与符号纪律**：数字/时刻/百分比强制 `tabular-nums` 等宽右对齐；严守纯符号实体命名（`A/B/C/D`、`S0..Sn`、`+ / -`、`F1..Fk`）。

| 否决旧文案 | 桌面工作台标准短标签 |
| --- | --- |
| `发车编排模式（桌面高级）` | `周期编排`（Dock 页签） / `范式`（控件） |
| `对齐双向等间隔折返停留` | `对齐返程`（悬停预览增量） |
| `本地 Python 精确求解（含当前约束）` | `运行求解`（配合模式切换与层锁徽标） |
| `一键套用最优方案` | `采纳全部` / `仅采纳时刻` / `另存为变体` |
| `单方向优化 (推荐入门)` / `双向协同优化` | `单向` / `双向耦合` |
| `方案可行 · 满足全部间隔与资源约束（按空格键…）` | `● 可行` / `■ 冲突 2`（点击跳审计台） |

---

## 7. RPC v2 通信契约、`.topt/` 工程工作区与工程交付物

### 7.1 JSON-RPC 2.0 扩展方法总表（协议 v2.0）

| 方法 | 核心入参 | 返回 / 事件流 | 说明 |
| --- | --- | --- | --- |
| `system.getCapabilities` | `{}` | v2.0 能力声明（§1.2） | 双端壳层与功能路由依据 |
| `eval.run` | `{scenario, draft, locks?, objective_profile?, compare_to_draft?, include_events?}` | `{feasible, violations[], lock_violations[], metrics, objective_breakdown, groups[], flows[], fleet, diff_vs_compare?, events?}` | 覆盖全 P0–P7 的 Python 精确真源评估 |
| `solve.start` | `SolveRequestV2`（`scenario, working_draft, scope, solve_mode, locks, objective_profile, pool_config, budget`） | `{task_id}` → 流式 `task.progress` → `task.completed`（`SolveResultV2`：候选池、帕累托集合、Diff、`infeasibility_report`） | 严格遵循 `locks`，非破坏性落入 Staging Pool |
| `plan.enumerate_corridor` | `{scenario, corridor_rules[], cycle_candidates[], max_patterns, locks?}` | `{task_id}` → 非同构可行交路与槽位序列列表 | M5 区段服务标准自动枚举器 |
| `rotation.inspect` | `{scenario, draft, pool_mode, pool_groups?}` | `{vehicles[], turnaround_chains[], min_buffer_warnings[], marginal_fleet_slack}` | 车底周转链甘特图与套跑审计数据源 |
| `lab.listParameters` | `{scenario}` | `{parameters: ParamDescriptor[], presets}` | 动态参数注册表 |
| `lab.start` / `lab.resume` | `{experiment_type, scenario, working_draft?, locks?, inherit_locks, objective_profile?, config, execution}` / `{experiment_id, checkpoint_path}` | `{task_id, experiment_id}` → 渐进格点进度 → 完整实验结果 | `sweep.start` 保留为 `lab.start` 兼容别名 |
| `task.cancel` | `{task_id}` | `{cancelled}` + 推送含 `partial_result` 与 `checkpoint_path` 的 `task.cancelled` | 优雅停机刷盘，不丢已算进度 |
| `project.create/open/save` | 目录 `.topt/` 或单文件 `.topt.json` / 旧版 `.json` | 工作区元数据与激活变体 | 自动向下兼容旧版 `{scenario, draft}` |
| `project.variant.*` | `upsert / list / archive` | 变体记录管理 | 软归档保护，遵循禁止未授权删除原则 |
| `project.solveRun.*` / `project.experiment.*` | `list / load` | 历史求解候选池与实验结果回溯 | 支持跨会话复现与继续采纳 |
| `export.deliverables` | `{workspace_dir?, variants[], formats[], output_dir}` | `{files[]}` | 导出 CSV / SVG / PDF / MD / HTML 交付包 |

### 7.2 `.topt/` 工程工作区目录规范

支持目录式 `.topt/` 为主（拆分大体积实验点云与缓存，保障原子保存与 Git 可读），并支持一键导入/导出便携单文件 `.topt.json` 及兼容读取既有单文件 `.json`：

```text
line_study.topt/
├── workspace.json            # schema_version="2.0", active_variant_id, objective_profiles[], default_locks, ui_layout
├── base_scenario.json        # 初始基准场景（Schema 1.0 / 1.1）
├── scenarios/
│   └── scen_<rev>.json       # 内容寻址的场景修订副本（当变体修改了基建/客流/外线时持久化，确保复开精确复现比选）
├── variants/
│   ├── var_baseline.json     # VariantRecord: {id, name, revision, scenario_ref, tags, notes, draft, locks, objective_profile_id, eval_snapshot, parent_id, created_at}
│   └── var_<id>.json
├── solve_runs/
│   └── run_<id>.json         # SolveRequestV2 + SolveResultV2（含 source_variant_id & source_revision、候选池与 Diff 快照）
├── experiments/
│   ├── exp_<id>.meta.json    # 轴定义、种子、求解器版本、质量门禁（exact / approximate）
│   ├── exp_<id>.result.json  # What-If / 1D / 2D / Sobol / 重拟合规则卡
│   └── exp_<id>.ckpt.jsonl   # 进行中或已取消任务的增量断点
└── cache/
    └── eval_cache.sqlite     # 本地内容寻址评估缓存（不随便携包导出）
```

### 7.3 标准化工程交付物清单

| 交付物 | 格式 | 核心字段 / 内容 |
| --- | --- | --- |
| 全线逐站时刻表 | `.csv` | `variant_id, trip_id, slot_id, pattern_id, dir, station_id, arr_mmss, dep_mmss, dwell_s, is_pass, overtake_hold_s, vehicle_id` |
| 站间间隔与区段合规表 | `.csv` | 逐站逐方向及每个 `corridor_rule` 的班次、TPH、min/mean/P90/max 间隔、CV、追踪余量与合规标记 |
| 换乘接续质量明细表 | `.csv` | 逐枢纽 × 逐换乘流 `F1..Fk`：来车/去车时刻、步行、平均/最坏等待、短等待命中率、末班可达性 |
| 车底周转链与套跑表 | `.csv` | 逐车底 `#01..#N` 每程起讫、到发时刻、折返停留、抗晚点缓冲与下一接续班次 |
| 矢量运行图与周转图 | `.svg` / `.pdf` | 含图例、时钟标尺、折返余量、冲突标记（可选叠画基准变体虚线） |
| 多变体比选审计报告 | `.md` / `.html` | 底图与约束摘要、多变体横向 KPI 表、受损群体与公平性诊断、车底前沿与安全审计清单 |

---

## 8. 分批次实施与文档–界面同步路线

后续编码实施须严格按本规格分三批推进，每批完成后同步核对规格文档与回归测试（含 Python–TS 数值一致性与 PySide6 实机端到端验证）：

- **Stage 4.5A（Python 计算内核与 RPC v2 底座）**：
  1. 在 Schema v1.1 与 `transfer_phase/eval/`、`solvers/` 落地 `CyclicDispatchTemplate`（锚点断面反算、6 范式 M1–M6、3 档返程耦合、多端点车底循环流与周转链生成）；
  2. 新增 `transfer_phase/solvers/constrained.py` 实现五层三态 `VariableLockSpec`、`ObjectiveProfile`、4 种求解模式（含 HiGHS No-Good Cut 与 $\varepsilon$-约束前沿）、循环同构去重 `canonical_necklace`、变量/分群 Diff 与 `1-Lock Relaxation`（同时修复当前 `worker.py` 调用 `optimize_p7` 的参数签名不匹配）；
  3. 接入 `transfer_phase/analysis/lab.py`（动态参数注册表、4 类实验、内容哈希缓存与 JSONL 断点续算）及 `.topt/` 工程读写与 CSV/MD 导出，全面解耦 `worker.py` 与 `export_web_bundles.py`。
- **Stage 4.5B（前端 Pro Workbench Shell 与统一「节拍轨道编排台」）**：
  1. 在 `App.tsx` 按 `capabilities.features.workbench_layout` 路由双态壳层（保持 Web 三栏沙盒零回退；旧版后端缺失该字段时默认回退 `false`），实现桌面 `100vw × 100vh` 顶栏/活动栏/变体树/主画布/右检视/底部 Dock/状态栏；
  2. 彻底移除右侧窄栏旧 P3 卡片，在底部宽幅 Dock 落地覆盖 P3/P4/P7 的「节拍轨道编排台」（含 M1–M6、分数周期三向联动、P4 独立穿梭轨、P7 越行配对弧、区段合规灯与返程键盘/悬停预览）；
  3. 扩展 `useAppStore.ts` 为 `lockSlice`、`objectiveSlice`、`stagingPoolSlice`、`workspaceVariantsSlice`、`parametricLabSlice`，移除 `task.completed` 破坏性覆盖逻辑。
- **Stage 4.5C（求解室 Diff/叠影、L2 电子表格、周转链与参数实验台）**：
  1. 实现右侧三页签（`属性` / `约束锁` / `求解`）、运行图键盘/悬停 Ghost 叠影、变量/受损群体 Diff、1-Lock Relaxation 修复条与底部 `审计台` 坐标跳转定位；
  2. 实现 L2 精细数据表格编辑器（含 CSV 粘贴与逐格校验）、多变体横向比选、车底周转链甘特图、自定义轴 Parametric Lab 渐进式 ECharts 画布与工程交付物导出；
  3. 同步更新 `web/src/locales/zh-CN.json`、跨语言黄金一致性测试、PySide6 桌面实机端到端验收（**黄金验收路径：打开 P3 算例 → 编排并锁住一个槽位 → 求解时继续编辑 → 审阅候选差异 → 另存为变体并重开工程**）与 `README.md`。
