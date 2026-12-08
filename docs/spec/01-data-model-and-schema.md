# 01 统一数据模型、符号规范与配置 Schema

本规格定义全项目共享的“一条线的运营方案”数据模型。P0–P7 与行为叠加层 B 不再各自维护互不相通的 JSON 结构，而是共享同一份配置 Schema，每个子问题仅声明哪些字段为决策变量、哪些字段固定。

---

## 1. 符号命名规范（D4）

全项目配置文件、求解器输出、问题陈述文档与前端界面一律采用纯符号命名，禁止出现任何真实或虚构的地理与线路名称。

| 实体 | 命名正则 | 示例 | 说明 |
| --- | --- | --- | --- |
| 线路 ID | `^[A-Z]$` | `A`, `B`, `C`, `D` | `A` 默认为主研究线路，`B/C/D` 为换乘衔接外线 |
| 车站 ID | `^S(0|[1-9][0-9]*)$` | `S0`, `S1`, `S24` | 沿主线正向顺序编号；Y 形第二支线延续编号（如主干 `S0..S10`，支线 1 为 `S11..S16`，支线 2 为 `S17..S22`） |
| 运行方向 | `^[+-]$` | `+`, `-` | `+` 为交路正向站序，`-` 为反向站序 |
| 交路 ID | `^[A-Z]\(S[0-9]+-S[0-9]+\)(_[a-z]+)?$` | `A(S0-S24)`, `A(S4-S15)`, `A(S0-S24)_exp` | 由线路名、起讫站与可选服务后缀（如 `_exp` 快车、`_loc` 慢车）构成 |
| 换乘客流 ID | `^F[1-9][0-9]*$` | `F1`, `F2` | 按场景顺序编号 |
| 相对时钟 | 数值或分数字符串，界面展示 `mm:ss` | `12.5`, `"25/2"`, `12:30` | 零点为研究时窗或周期参考起点 |

---

## 2. 时间表示与精度契约

1. **输入格式**：配置文件中的所有时间字段均接受整数、有限小数或精确有理数字符串（如 `"13/2"`、`"15/4"`），解析规则延续现有 `transfer_phase/model.py` 中的 `time_value`。
2. **时间单位**：顶层字段 `meta.time_unit` 支持 `"min"`（默认）与 `"s"`。展示层可按 `"min"` 或 `mm:ss` 格式化。
3. **计划粒度**：`meta.granularity` 默认城市轨道取 `0.25` min（15 秒），市郊线取 `1` min（60 秒）。
4. **内部精确时钟**：
   - Python 精确求解器对周期类问题将全部周期、运行时间、步行时间与相位通分至统一整数时钟（`Fraction` 与最小公倍数缩放），避免浮点取模误差；
   - MILP 与批量扫描在进入 SciPy/NumPy 前换算为双精度秒值，求解后对齐回计划粒度并由精确评价器复核；
   - TypeScript 前端评价器以整数秒（或指定整数子秒刻 `tick_per_min`，默认 60 或 240）运算，保证与 Python 精确评价的数值可比性（一致性契约见 [04-software-and-ui-spec.md](04-software-and-ui-spec.md)）。

---

## 3. 六层统一数据模型（Schema v1.0）

一份完整场景文件采用 JSON 或 YAML（语义等价，程序内部统一反序列化为只读不可变数据类），顶层包含 7 个块：

```json
{
  "schema_version": "1.0",
  "meta": { },
  "infrastructure": { },
  "service_plan": { },
  "timetable": { },
  "demand": { },
  "behavior": { },
  "optimization": { }
}
```

### 3.1 `meta` 元信息

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 是 | 场景唯一标识，如 `p4_y_branch_base` |
| `problem_type` | `enum` | 是 | `P0` \| `P1` \| `P2` \| `P3` \| `P4` \| `P5` \| `P6` \| `P7` \| `legacy_chain` |
| `scale_profile` | `enum` | 否 | `urban_metro`（默认）\| `suburban_rail`，决定合理性告警阈值 |
| `time_unit` | `enum` | 否 | `"min"`（默认）\| `"s"` |
| `granularity` | `Time` | 否 | 默认 `0.25`（urban）或 `1`（suburban） |
| `horizon` | `Time` | 条件 | 非周期与末班车问题必填（研究时窗长度） |
| `summary` | `string` | 否 | 纯符号的一句话场景说明，仅作元信息记录 |

### 3.2 `infrastructure` 基础设施层

描述站线拓扑与硬物理约束，所有子问题共享。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `topology_type` | `enum` | `single_station` \| `linear` \| `linear_turnback` \| `y_branch` \| `linear_overtaking` |
| `stations[]` | `list` | 车站列表，每项含：`id`（`S0`…）、`roles[]`（`terminal`、`turnback`、`hub`、`junction`、`overtaking`）、`min_dwell`（默认停站时分）、`min_turnback`（折返站必填）、`turnback_max_tph`（可选折返能力上限）、`junction_min_headway`（分叉站汇合最小安全间隔）、`overtaking_clear_time`（越行站最小待避/追踪间隔） |
| `segments[]` | `list` | 有向无环邻接边列表，每项含：`from`、`to`、`min_run_fwd`（正向最小区间运行时分）、`min_run_bwd`（反向最小区间运行时分）、`min_headway`（区间追踪最小安全间隔）、`max_supplement_ratio`（最大允许运行附加时分占比，默认 `0.10`）、`min_freq_tph_fwd` / `min_freq_tph_bwd`（区间最低开行频率，作为运能替代约束） |
| `external_lines[]` | `list` | 仅在换乘枢纽与主线相交的外部线路，每项含：`id`（`B/C/D`）、`mode`（`periodic` \| `last_train`）、`headway_candidates[]`、`baseline_headway`、`baseline_phase`、`hub_calls[]`（`station`, `direction`, `arrival_offset`, `departure_offset`）、`last_departures[]`（P5 专用） |
| `transfers[]` | `list` | 枢纽换乘通道物理属性：`hub`、`from_line`、`from_dir`、`to_line`、`to_dir`、`walk_time`、`walk_spread`（可选步行离散半宽，默认 `0`） |

### 3.3 `service_plan` 开行方案层

定义主线上的交路集合与车底资源边界。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `patterns[]` | `list` | 交路列表（硬上限 **4 条**，见 CR-001），每项含：`id`、`stops[]`（有序车站 ID 序列，支持 P7 跳站，首尾须具备 `terminal` 或 `turnback` 角色；Y 形分叉站 `junction` 仅在显式标有 `turnback` 角色时才允许作为交路起讫点）、`directions`（默认 `["+", "-"]`）、`service_class`（`full` \| `short_turn` \| `branch_primary` \| `branch_secondary` \| `trunk_core_short` \| `junction_turnback` \| `branch_shuttle` \| `express` \| `local`） |
| `periodic_structure` | `object` | 周期/节拍开行结构：`cycle_headway`（主节拍周期 $T_{\text{cycle}} \in [6, 60]$ min 或候选集合，Y 形常用 10/12/15/20/30/60 min）、`ratios`（各交路每节拍班次整数向量，如 `{"A(S0-S16)": 2, "A(S0-S22)": 1, "A(S0-S6)": 1}`）、`interleaving`（干线发车插序列表） |
| `fleet` | `object` | `max_trains`（车底数上限，可选）、`shared_pool`（`false` 默认各交路独立配车；`true` 启用始发端共池周期循环，见 CR-003）、`evaluate_frontier`（是否按车底数输出帕累托前沿，默认 `true`） |

### 3.4 `timetable` 时刻表与物理耦合层

本层消除旧版 `corridor.json` 中上下行完全脱节的缺陷。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `mode` | `enum` | `periodic` \| `aperiodic` \| `perturbation` |
| `direction_coupling` | `enum` | `"physical"`（默认，强制上下行由运行时分与折返联动）\| `"decoupled_legacy"`（仅限旧算例回归兼容） |
| `periodic` | `object` | `pattern_phases`（各交路正向始发相位 $\phi_p$）、`run_supplements`（各区间附加时分 $s_e \ge 0$）、`layovers`（各交路两端折返停留 $l_{\text{start}}, l_{\text{end}} \ge l_{\min}$） |
| `aperiodic` | `object` | `departures`（按交路列出的正向始发时刻序列）、`min_headway`、`max_headway`、`trip_budget`、`last_train_window`（P5 可调时窗） |
| `perturbation` | `object` | `delay_scenarios[]`（`delay`, `probability`）、`hold_caps[]`、`downstream_recovery_budget`（下游可用附加时分总量） |

**强制物理耦合方程（`direction_coupling = "physical"` 时生效）**：
对任意交路 $p$，记其正向由起点 $S_{\text{start}}$ 到终点 $S_{\text{end}}$ 的累计运行加停站时间为 $\tau_p^+$，反向为 $\tau_p^-$，两端折返停留为 $l_{p,\text{end}} \ge l_{\min}(S_{\text{end}})$、$l_{p,\text{start}} \ge l_{\min}(S_{\text{start}})$：
1. 交路单周转时间：
   $$C_p = \tau_p^+ + l_{p,\text{end}} + \tau_p^- + l_{p,\text{start}}$$
2. 周期模式下，交路 $p$ 在任意停靠站 $x$ 的正向到发时刻由始发相位 $\phi_p$ 与前方区间运行时分（含附加时分）及停站时分唯一累加得出；其反向始发相位满足：
   $$\phi_p^- \equiv \phi_p^+ + \tau_p^+ + l_{p,\text{end}} \pmod{h_p}$$
   反向在车站 $x$ 的到发时刻由 $\phi_p^-$ 沿反向站序累加得出。
3. 交路 $p$ 在节拍周期 $T_{\text{cycle}}$ 内开行 $k_p$ 班时，独立配车（`shared_pool = false`）所需车底数与共池循环（`shared_pool = true`）下界分别为：
   $$N_p^{\text{ind}} = \left\lceil \frac{k_p C_p}{T_{\text{cycle}}} \right\rceil,\quad N_{\text{ind}} = \sum_p N_p^{\text{ind}},\qquad N_{\text{pool}} = \left\lceil \frac{\sum_p k_p C_p}{T_{\text{cycle}}} \right\rceil$$
   共池模式下须同步通过周期端点接续（每班车到达始发端并完成最小折返后接续下一可用班次）核验精确车底数（见 CR-003）。

### 3.5 `demand` 客流需求层

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `od_blocks[]` | `list` | 分时分段恒定到达率 OD：`t_start`、`t_end`、`origin`、`dest`、`rate`（人/时间单位）。周期问题默认单时段覆盖 `[0, cycle]` |
| `cohorts[]` | `list` | 离散乘客组（可选，用于精确迁移 `choice` 或刻画特定接续来客）：`arrival`、`origin`、`dest`、`size` |
| `transfer_flows[]` | `list` | 换乘定向客流：`id`、`hub`、`from_line`、`from_dir`、`to_line`、`to_dir`、`weight`（人/周期或人/分钟）、`target_wait`（短等待统计阈值）、`max_wait`（可选硬约束上限）、`is_last_train`（P5 标识） |
| `onboard_and_downstream` | `object` | P6 实时等候专用：当前列车在站既有乘客数 $n_{\text{on}}$、下游各站平均随机到达率 $\lambda_s$ 与下游站距 |

### 3.6 `behavior` 乘客行为层（叠加层 B）

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `arrival.mode` | `enum` | `"uniform"` | `"uniform"`（随机均匀到达）\| `"mixture"`（随机 + 按时刻表提前到达混合） |
| `arrival.aware_share` | `float` | `0.0` | 按时刻表到达的乘客比例 $q_{\text{aware}} \in [0, 1]$（市郊/长间隔预设可设 `0.45`–`0.55`） |
| `arrival.aware_lead_mean` | `Time` | `1.5` | 按时刻表到达乘客的平均提前到站时间（截断于 $[0, h]$） |
| `choice.realtime_info_share` | `float` | `1.0` | 按实时时刻表择路的乘客比例 $q_{\text{info}} \in [0, 1]$；余下 $1 - q_{\text{info}}$ 按共线频率策略乘最先到达的可用车 |
| `choice.tie_break` | `enum` | `"stay"` | 预计到达时间相同时的选择策略（`"stay"` 保留在原车，兼容旧版 `choice`） |

### 3.7 `optimization` 目标、约束与决策范围层

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `decision_vars[]` | `list` | — | 显式列出当前子问题放开的变量类别，例如 `["phases", "run_supplements", "layovers"]` 或 `["turnback_station", "ratios", "offset"]` |
| `weights.wait` | `float` | `1.5` | 候车时间权重 $\alpha_w$ |
| `weights.ride` | `float` | `1.0` | 车上时间权重 $\alpha_{\text{ride}}$ |
| `weights.walk` | `float` | `1.5` | 换乘步行权重 $\alpha_{\text{walk}}$ |
| `weights.transfer_penalty` | `Time` | `3.0` | 单次换乘的等效时间惩罚（可设为 `0` 仅评纯时间） |
| `constraints` | `object` | `{}` | `max_fleet`、`max_tph_per_dir`、`maintenance_curfew`、`max_expected_hold` 等 |
| `baseline` | `object` | 可选 | 基准方案参数，用于计算改进幅度与可视化对比 |

### 3.8 Schema v1.1 桌面专业扩展（向后兼容 v1.0，CR-011）

桌面专业工作台在不破坏 Schema v1.0 全部基准算例与迁移算例的前提下，于 `service_plan` 与 `optimization` 中增设可选扩展字段（完整定义见 [05-desktop-workbench-spec.md](05-desktop-workbench-spec.md) §3 与 §7）：
- `service_plan.cyclic_template`：统一周期多交路编排对象 `CyclicDispatchTemplate`（含 `corridor_groups[]`、`group_cycle`、`slots_fwd / slots_bwd`、`paradigm`、`direction_return_mode` 与 `corridor_rules[]`）；
- `service_plan.fleet.pool_mode` 与 `pool_groups`：扩展至 `independent` / `endpoint_pool` / `pool_groups` 三档共池；
- **跨端兼容规则**：桌面端可直接无损打开全部 Schema v1.0 文件并按需升级为 v1.1；Web 端导入含桌面专属多交路独立返程或复杂 `corridor_rules` 的 v1.1 文件时，须在导入条给出非阻断提示（说明已降级为网页可表达参数视图，或建议在桌面专业工作台打开）。

---

## 4. 两级校验规则

加载任何配置（内置场景、用户沙盒编辑或批量扫描生成）前必须通过两级校验：

### 4.1 硬错误（Error，拒绝求解）
1. 符号 ID 不符合第 1 节正则，或同一类型内 ID 重复。
2. 拓扑不合法：`y_branch` 不恰好存在 1 个度为 3 的 `junction` 站；交路起讫站不具备 `terminal` 或 `turnback` 角色；`linear_overtaking` 的快慢车交路不存在具备 `overtaking` 角色的公共停靠站。
3. 物理参数非法：运行时分、停站时分或步行时间为负；间隔 $\le 0$ 或小于区间 `min_headway`；折返停留小于 `min_turnback`；概率之和不为 `1`（P6）；需求时段不连续或越界。
4. 规模越界：单实例车站数 $> 30$、枢纽数 $> 4$、交路数 $> 4$（CR-001）、单周期干线合计班次 $> 40$、或节拍周期不在 $[6, 60]$ min 区间（周期模式），拒绝进入在线求解。

### 4.2 合理性警告（Warning，允许求解但界面醒目标注）
1. 单区间单方向开行频率超过 `42` 列/小时（超出自动化地铁现实极限），或市郊配置超过 `16` 列/小时。
2. Y 形主干合计超过 `30` 列/小时，或中间折返站小交路折返超过 `24` 列/小时。
3. 任意区间运行附加时分超过最小运行时分的 `10%`（超过 `15%` 升为硬错误，避免求解器靠“无限慢跑”凑相位）。
4. 接续协调类问题（P2/P5/P6）中输入间隔 $< 4$ 分钟时，提示“短间隔下相位协调收益有限，主要价值位于 6–30 分钟区间”。

---

## 5. 现有 5 个算例的精确等价迁移映射

现有 `examples/` 中的全部原文件保持只读不删。实施阶段 1 将在 `scenarios/migrated/` 生成等价的新 Schema 副本，并要求回归测试验证目标值与最优决策完全一致：

| 旧文件 | 对应新 `problem_type` | 迁移映射要点 | 回归校验要求 |
| --- | --- | --- | --- |
| [dispatch.json](../../examples/dispatch.json) | `P0` | `topology_type = "single_station"`（单站 `S0`），`od_blocks` 填 5 段到达率，`aperiodic` 保留 `horizon=60, step=1, min_headway=4, max_headway=18, trip_budget=6` | 6 班最优发车 `[18, 27, 32, 38, 49, 60]`，平均候车 `595/123 -> 973/246` min |
| [connection.json](../../examples/connection.json) | `P6`（旧口径兼容模式） | 单枢纽 `S1`，`onboard_and_downstream` 设为 `0`（仅用 `max_expected_hold = 1/2` 约束），`delay_scenarios` 原样迁入 | 最优策略 `phase=3, hold_cap=1`，平均站台等待 `35/8 -> 7/4` min，接上率 `1/2 -> 7/8`；同时另建启用车上与下游代价的新 P6 基准算例 |
| [corridor.json](../../examples/corridor.json) | `P2`（兼容副本） | 迁为 5 站主线 `A` + 外线 `B/C/D`；兼容回归副本显式设置 `direction_coupling = "decoupled_legacy"` 与旧名义班次口径 `max_trips = 50` | 兼容副本复现基线 `4.923`、最少等待 `2.346`（A 间隔 12 min）及加流 3 约束后 `3.115`（A 间隔 8 min）；**正式 P2 基准算例**启用 `direction_coupling = "physical"` 并改用车底数与单方向列/小时口径 |
| [choice.json](../../examples/choice.json) | `P0` + `B`（择路测试例） | 两条平行路径 `A(S1-S2)` 与 `B(S1-S2)`，`cohorts` 迁入 5 组乘客，`behavior.choice.realtime_info_share = 1.0`, `tie_break = "stay"`，`weights = {wait: 1, ride: 1, walk: 1, transfer_penalty: 0}` | 3 班最优发车 `[7, 16, 30]`，平均剩余时间 `269/36 -> 20/3` min，换乘比例 `4/9 -> 7/9` |
| [four_lines.json](../../examples/four_lines.json) 与 [legacy_three_lines.json](../../examples/legacy_three_lines.json) | `legacy_chain` | 保留为四线/三线固定顺序换乘链附例，映射到 `external_lines` 串联结构，底层复用现有 `solver.py` 到达余数分支定界 | 四线平均总等待 `14.73 -> 13.69` min 精确复现 |
