"""Two-level validator (Error vs Warning) for Schema v1.0 / v1.1 (CR-001..CR-003)."""

from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass
from fractions import Fraction
import re
from typing import Any, Dict, List, Set, Tuple

from .types import OperatingScenario, parse_time

LINE_ID_RE = re.compile(r"^[A-Z]$")
STATION_ID_RE = re.compile(r"^S(0|[1-9][0-9]*)$")
DIRECTION_RE = re.compile(r"^[+-]$")
PATTERN_ID_RE = re.compile(r"^[A-Z]\(S[0-9]+-S[0-9]+\)(_[a-z0-9]+)?$")
FLOW_ID_RE = re.compile(r"^F[1-9][0-9]*$")

VALID_PROBLEM_TYPES = frozenset({"P0", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "legacy_chain"})
VALID_TOPOLOGIES = frozenset({"single_station", "linear", "linear_turnback", "y_branch", "linear_overtaking"})
VALID_ROLES = frozenset({"terminal", "turnback", "hub", "junction", "overtaking"})
VALID_SERVICE_CLASSES = frozenset({
    "full",
    "short_turn",
    "branch_primary",
    "branch_secondary",
    "trunk_core_short",
    "junction_turnback",
    "branch_shuttle",
    "express",
    "local",
})
VALID_MODES = frozenset({"periodic", "aperiodic", "perturbation"})
VALID_COUPLINGS = frozenset({"physical", "decoupled_legacy"})

MAX_STATIONS = 30
MAX_HUBS = 4
MAX_PATTERNS = 4  # CR-001 locked boundary
MAX_TRUNK_TRIPS_PER_CYCLE = 40
MIN_CYCLE_PERIOD = Fraction(6)
MAX_CYCLE_PERIOD = Fraction(60)
HARD_MAX_SUPPLEMENT_RATIO = Fraction(3, 20)  # 15%
WARN_MAX_TPH_URBAN = Fraction(42)
WARN_MAX_TPH_SUBURBAN = Fraction(16)
WARN_MAX_Y_TRUNK_TPH = Fraction(30)
WARN_MAX_TURNBACK_TPH = Fraction(24)


@dataclass(frozen=True)
class ValidationIssue:
    severity: str  # "error" | "warning"
    code: str
    path: str
    message: str

    def to_dict(self) -> Dict[str, str]:
        return {
            "severity": self.severity,
            "code": self.code,
            "path": self.path,
            "message": self.message,
        }


@dataclass(frozen=True)
class ValidationReport:
    issues: Tuple[ValidationIssue, ...]

    @property
    def errors(self) -> Tuple[ValidationIssue, ...]:
        return tuple(i for i in self.issues if i.severity == "error")

    @property
    def warnings(self) -> Tuple[ValidationIssue, ...]:
        return tuple(i for i in self.issues if i.severity == "warning")

    @property
    def valid(self) -> bool:
        return len(self.errors) == 0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "valid": self.valid,
            "errors": [e.to_dict() for e in self.errors],
            "warnings": [w.to_dict() for w in self.warnings],
        }


def _check_connected_and_degrees(
    station_ids: Set[str],
    edges: List[Tuple[str, str]],
) -> Tuple[bool, bool, Dict[str, int]]:
    """Return (is_connected, has_cycle, degrees)."""
    adj: Dict[str, List[str]] = defaultdict(list)
    for u, v in edges:
        adj[u].append(v)
        adj[v].append(u)
    degrees = {s: len(adj[s]) for s in station_ids}
    if not station_ids:
        return True, False, degrees
    start = next(iter(station_ids))
    visited: Set[str] = {start}
    queue: deque[str] = deque([start])
    while queue:
        cur = queue.popleft()
        for nxt in adj[cur]:
            if nxt not in visited:
                visited.add(nxt)
                queue.append(nxt)
    is_connected = len(visited) == len(station_ids)
    has_cycle = len(edges) > len(station_ids) - 1 if is_connected else False
    return is_connected, has_cycle, degrees


def validate_scenario(scenario: OperatingScenario) -> ValidationReport:
    issues: List[ValidationIssue] = []

    def err(code: str, path: str, msg: str) -> None:
        issues.append(ValidationIssue("error", code, path, msg))

    def warn(code: str, path: str, msg: str) -> None:
        issues.append(ValidationIssue("warning", code, path, msg))

    # 1. Meta checks
    if scenario.meta.problem_type not in VALID_PROBLEM_TYPES:
        err("E_PROBLEM_TYPE", "meta.problem_type", f"未知子问题类型: {scenario.meta.problem_type}")
    if scenario.meta.granularity <= 0:
        err("E_GRANULARITY", "meta.granularity", "时间粒度必须大于 0")
    if scenario.timetable.mode not in VALID_MODES:
        err("E_TIMETABLE_MODE", "timetable.mode", f"未知时刻表模式: {scenario.timetable.mode}")
    if scenario.timetable.direction_coupling not in VALID_COUPLINGS:
        err("E_COUPLING_MODE", "timetable.direction_coupling", f"未知上下行耦合模式: {scenario.timetable.direction_coupling}")

    # 2. Infrastructure & symbolic naming
    infra = scenario.infrastructure
    if infra.topology_type not in VALID_TOPOLOGIES:
        err("E_TOPOLOGY_TYPE", "infrastructure.topology_type", f"未知拓扑类型: {infra.topology_type}")

    station_map = {}
    hub_count = 0
    for idx, st in enumerate(infra.stations):
        p = f"infrastructure.stations[{idx}]"
        if not STATION_ID_RE.match(st.id):
            err("E_SYMBOL_STATION", f"{p}.id", f"车站 ID 不符合符号规范 S0..Sn: {st.id!r}")
        if st.id in station_map:
            err("E_DUP_STATION", f"{p}.id", f"重复的车站 ID: {st.id}")
        station_map[st.id] = st
        for r in st.roles:
            if r not in VALID_ROLES:
                err("E_STATION_ROLE", f"{p}.roles", f"未知车站角色: {r!r}")
        if "hub" in st.roles:
            hub_count += 1
        if st.min_dwell < 0:
            err("E_NEG_DWELL", f"{p}.min_dwell", "最小停站时分不能为负")
        if st.min_turnback is not None and st.min_turnback < 0:
            err("E_NEG_TURNBACK", f"{p}.min_turnback", "最小折返时间不能为负")
        if ("turnback" in st.roles or "terminal" in st.roles) and infra.topology_type != "single_station":
            if st.min_turnback is not None and st.min_turnback == 0 and scenario.timetable.direction_coupling == "physical":
                warn("W_ZERO_TURNBACK", f"{p}.min_turnback", f"车站 {st.id} 最小折返时间为 0，请确认是否符合实际")

    if len(infra.stations) > MAX_STATIONS:
        err("E_SCALE_STATIONS", "infrastructure.stations", f"站点数 {len(infra.stations)} 超过上限 {MAX_STATIONS}")
    if hub_count > MAX_HUBS:
        err("E_SCALE_HUBS", "infrastructure.stations", f"枢纽数 {hub_count} 超过上限 {MAX_HUBS}")

    # Segment checks
    edges: List[Tuple[str, str]] = []
    seen_edges: Set[Tuple[str, str]] = set()
    seg_lookup = {}
    for idx, seg in enumerate(infra.segments):
        p = f"infrastructure.segments[{idx}]"
        if seg.from_station not in station_map:
            err("E_SEG_STATION", f"{p}.from", f"未知车站: {seg.from_station}")
        if seg.to_station not in station_map:
            err("E_SEG_STATION", f"{p}.to", f"未知车站: {seg.to_station}")
        if seg.from_station == seg.to_station:
            err("E_SEG_SELF", p, "区间起讫站不能相同")
        key = tuple(sorted((seg.from_station, seg.to_station)))
        if key in seen_edges:
            err("E_DUP_SEG", p, f"重复区间边: {seg.from_station}-{seg.to_station}")
        seen_edges.add(key)
        edges.append((seg.from_station, seg.to_station))
        seg_lookup[(seg.from_station, seg.to_station)] = seg
        seg_lookup[(seg.to_station, seg.from_station)] = seg

        if seg.min_run_fwd <= 0 or seg.min_run_bwd <= 0:
            err("E_NONPOS_RUN", p, "区间最小运行时分必须大于 0")
        if seg.min_headway <= 0:
            err("E_NONPOS_HEADWAY", f"{p}.min_headway", "区间最小追踪间隔必须大于 0")
        if seg.max_supplement_ratio < 0 or seg.max_supplement_ratio > HARD_MAX_SUPPLEMENT_RATIO:
            err(
                "E_SUPP_RATIO",
                f"{p}.max_supplement_ratio",
                f"允许运行附加时分占比须在 [0, 0.15] 内，当前为 {float(seg.max_supplement_ratio):.3f}",
            )

    # Topology graph checks
    if infra.topology_type != "single_station" and infra.stations and scenario.meta.problem_type != "legacy_chain":
        is_conn, has_cycle, degs = _check_connected_and_degrees(set(station_map.keys()), edges)
        if not is_conn:
            err("E_DISCONNECTED", "infrastructure.segments", "车站拓扑图不连通")
        if has_cycle:
            err("E_HAS_CYCLE", "infrastructure.segments", "单线/Y 形基础设施拓扑不允许存在环路")

        if infra.topology_type in ("linear", "linear_turnback", "linear_overtaking"):
            high_deg = [s for s, d in degs.items() if d > 2]
            if high_deg:
                err("E_LINEAR_BRANCH", "infrastructure.segments", f"线性拓扑出现分叉节点: {', '.join(sorted(high_deg))}")
            if infra.topology_type == "linear_turnback":
                interior_tb = [s for s, st in station_map.items() if "turnback" in st.roles and degs.get(s, 0) == 2]
                if not interior_tb:
                    err("E_NO_INTERIOR_TURNBACK", "infrastructure.stations", "大小交路拓扑至少需要 1 座中间折返站（role=turnback）")
            if infra.topology_type == "linear_overtaking":
                overtake_st = [s for s, st in station_map.items() if "overtaking" in st.roles]
                if not overtake_st:
                    err("E_NO_OVERTAKING", "infrastructure.stations", "快慢车拓扑至少需要 1 座越行站（role=overtaking）")
        elif infra.topology_type == "y_branch":
            deg3 = [s for s, d in degs.items() if d == 3]
            deg_gt3 = [s for s, d in degs.items() if d > 3]
            deg1 = [s for s, d in degs.items() if d == 1]
            if deg_gt3 or len(deg3) != 1 or len(deg1) != 3:
                err(
                    "E_Y_TOPOLOGY",
                    "infrastructure.segments",
                    f"Y 形拓扑须恰有 1 座度为 3 的分叉站与 3 座端点站（当前度3={deg3}，端点={deg1}）",
                )
            elif "junction" not in station_map[deg3[0]].roles:
                err("E_JUNCTION_ROLE", f"infrastructure.stations[{deg3[0]}]", f"分叉站 {deg3[0]} 必须声明 junction 角色")

    # External lines & transfers
    ext_ids: Set[str] = set()
    for idx, line in enumerate(infra.external_lines):
        p = f"infrastructure.external_lines[{idx}]"
        if not LINE_ID_RE.match(line.id):
            err("E_SYMBOL_LINE", f"{p}.id", f"外部线路 ID 须为单个大写字母: {line.id!r}")
        if line.id in ext_ids:
            err("E_DUP_LINE", f"{p}.id", f"重复外部线路 ID: {line.id}")
        ext_ids.add(line.id)
        for h in line.headway_candidates:
            if h <= 0:
                err("E_NONPOS_HEADWAY", f"{p}.headway_candidates", "外线发车间隔须大于 0")
        for c_idx, call in enumerate(line.hub_calls):
            if call.station not in station_map and scenario.meta.problem_type != "legacy_chain":
                err("E_CALL_STATION", f"{p}.hub_calls[{c_idx}]", f"外线停靠站未知: {call.station}")
            if not DIRECTION_RE.match(call.direction):
                err("E_DIR", f"{p}.hub_calls[{c_idx}].direction", f"方向须为 + 或 -: {call.direction!r}")

    for idx, tr in enumerate(infra.transfers):
        p = f"infrastructure.transfers[{idx}]"
        if tr.walk_time < 0 or tr.walk_spread < 0:
            err("E_NEG_WALK", p, "换乘步行时间与离散宽度不能为负")
        if not LINE_ID_RE.match(tr.from_line) or not LINE_ID_RE.match(tr.to_line):
            err("E_SYMBOL_LINE", p, "换乘通道线路 ID 须为单个大写字母")
        if not DIRECTION_RE.match(tr.from_dir) or not DIRECTION_RE.match(tr.to_dir):
            err("E_DIR", p, "换乘通道方向须为 + 或 -")

    # 3. Service plan & patterns (CR-001)
    sp = scenario.service_plan
    if len(sp.patterns) > MAX_PATTERNS:
        err("E_SCALE_PATTERNS", "service_plan.patterns", f"交路数 {len(sp.patterns)} 超过上限 {MAX_PATTERNS}（CR-001）")

    pat_ids: Set[str] = set()
    for idx, pat in enumerate(sp.patterns):
        p = f"service_plan.patterns[{idx}]"
        if not PATTERN_ID_RE.match(pat.id):
            err("E_SYMBOL_PATTERN", f"{p}.id", f"交路 ID 不符合规范 A(S0-Sn): {pat.id!r}")
        if pat.id in pat_ids:
            err("E_DUP_PATTERN", f"{p}.id", f"重复交路 ID: {pat.id}")
        pat_ids.add(pat.id)
        if pat.service_class not in VALID_SERVICE_CLASSES:
            err("E_SERVICE_CLASS", f"{p}.service_class", f"未知交路类别: {pat.service_class!r}")
        for d in pat.directions:
            if not DIRECTION_RE.match(d):
                err("E_DIR", f"{p}.directions", f"无效运行方向: {d!r}")
        if not pat.stops:
            err("E_EMPTY_STOPS", f"{p}.stops", "交路停靠站序列不能为空")
            continue
        for s in pat.stops:
            if s not in station_map:
                err("E_PAT_STATION", f"{p}.stops", f"交路引用未知车站: {s}")

        # Turnback endpoint legality (CR-001 core check)
        if infra.topology_type != "single_station" and pat.stops[0] in station_map and pat.stops[-1] in station_map:
            for end_label, end_st_id in (("起点", pat.stops[0]), ("终点", pat.stops[-1])):
                roles = set(station_map[end_st_id].roles)
                if "terminal" not in roles and "turnback" not in roles:
                    err(
                        "E_TURNBACK_FORBIDDEN",
                        f"{p}.stops",
                        f"交路 {pat.id} 的{end_label} {end_st_id} 不具备 terminal 或 turnback 折返权限",
                    )

        # Adjacency check along segments (unless overtaking skip-stop)
        if infra.topology_type != "single_station" and infra.topology_type != "linear_overtaking":
            for a, b in zip(pat.stops, pat.stops[1:]):
                if (a, b) not in seg_lookup:
                    err("E_PAT_EDGE", f"{p}.stops", f"交路 {pat.id} 中相邻停靠站 {a}->{b} 无直接区间连接")

    # Periodic cycle & frequency realism checks
    if scenario.timetable.mode == "periodic" and sp.periodic_structure is not None:
        ps = sp.periodic_structure
        cycle = ps.cycle_headway
        is_legacy = scenario.timetable.direction_coupling == "decoupled_legacy" or scenario.meta.problem_type == "legacy_chain"
        if cycle is not None:
            if cycle <= 0:
                err("E_NONPOS_CYCLE", "service_plan.periodic_structure.cycle_headway", "节拍周期须大于 0")
            elif not is_legacy and (cycle < MIN_CYCLE_PERIOD or cycle > MAX_CYCLE_PERIOD):
                err(
                    "E_SCALE_CYCLE",
                    "service_plan.periodic_structure.cycle_headway",
                    f"周期模式节拍周期 {float(cycle):g} min 超出合理边界 [{int(MIN_CYCLE_PERIOD)}, {int(MAX_CYCLE_PERIOD)}] min",
                )
            total_trips = sum(max(0, k) for k in ps.ratios.values())
            if total_trips > MAX_TRUNK_TRIPS_PER_CYCLE:
                err(
                    "E_SCALE_CYCLE_TRIPS",
                    "service_plan.periodic_structure.ratios",
                    f"单周期合计班次 {total_trips} 超过上限 {MAX_TRUNK_TRIPS_PER_CYCLE}",
                )
            if cycle > 0 and total_trips > 0:
                tph_limit = WARN_MAX_TPH_SUBURBAN if scenario.meta.scale_profile == "suburban_rail" else WARN_MAX_TPH_URBAN
                # Compute per-segment max tph across patterns
                seg_trips: Dict[Tuple[str, str], int] = defaultdict(int)
                turnback_trips: Dict[str, int] = defaultdict(int)
                for pat in sp.patterns:
                    k = ps.ratios.get(pat.id, 0)
                    if k <= 0:
                        continue
                    for a, b in zip(pat.stops, pat.stops[1:]):
                        seg_trips[tuple(sorted((a, b)))] += k
                    for end_st in (pat.stops[0], pat.stops[-1]):
                        if "turnback" in station_map.get(end_st, object).__dict__.get("roles", ()) and "terminal" not in station_map[end_st].roles:
                            turnback_trips[end_st] += k
                for edge_key, cnt in seg_trips.items():
                    tph = Fraction(60) * cnt / cycle
                    if tph > tph_limit:
                        warn(
                            "W_HIGH_TPH",
                            "service_plan.periodic_structure",
                            f"区间 {edge_key[0]}-{edge_key[1]} 单方向 {float(tph):.1f} 列/小时，超过 {scenario.meta.scale_profile} 合理阈值 {int(tph_limit)}",
                        )
                    if infra.topology_type == "y_branch" and tph > WARN_MAX_Y_TRUNK_TPH:
                        warn(
                            "W_HIGH_TRUNK_TPH",
                            "service_plan.periodic_structure",
                            f"Y 形区间 {edge_key[0]}-{edge_key[1]} 单方向 {float(tph):.1f} 列/小时，超过推荐主干上限 {int(WARN_MAX_Y_TRUNK_TPH)}",
                        )
                for st_id, cnt in turnback_trips.items():
                    tph = Fraction(60) * cnt / cycle
                    cap = station_map[st_id].turnback_max_tph or WARN_MAX_TURNBACK_TPH
                    if tph > cap:
                        warn(
                            "W_HIGH_TURNBACK_TPH",
                            f"infrastructure.stations[{st_id}]",
                            f"中间折返站 {st_id} 折返频率 {float(tph):.1f} 列/小时，超过折返能力 {float(cap):.1f}",
                        )
            if scenario.meta.problem_type in ("P2", "P5", "P6") and cycle is not None and cycle < Fraction(4):
                warn(
                    "W_SHORT_HEADWAY_SYNC",
                    "service_plan.periodic_structure.cycle_headway",
                    f"发车间隔 {float(cycle):g} min 较短，相位接续协调收益有限（主要价值在 6–30 min）",
                )

    # 4. Run supplement checks in timetable.periodic
    if scenario.timetable.periodic:
        supps = scenario.timetable.periodic.get("run_supplements", {})
        if isinstance(supps, dict):
            for edge_label, raw_val in supps.items():
                val = parse_time(raw_val, f"timetable.periodic.run_supplements.{edge_label}")
                if val < 0:
                    err("E_NEG_SUPP", f"timetable.periodic.run_supplements.{edge_label}", "运行附加时分不能为负")
                parts = edge_label.split("-")
                if len(parts) == 2 and (parts[0], parts[1]) in seg_lookup:
                    seg = seg_lookup[(parts[0], parts[1])]
                    base_run = seg.min_run_fwd if seg.from_station == parts[0] else seg.min_run_bwd
                    if base_run > 0:
                        ratio = val / base_run
                        if ratio > HARD_MAX_SUPPLEMENT_RATIO:
                            err(
                                "E_SUPP_EXCEEDS_HARD",
                                f"timetable.periodic.run_supplements.{edge_label}",
                                f"附加时分占比 {float(ratio)*100:.1f}% 超过硬上限 15%",
                            )
                        elif ratio > seg.max_supplement_ratio:
                            warn(
                                "W_SUPP_HIGH",
                                f"timetable.periodic.run_supplements.{edge_label}",
                                f"附加时分占比 {float(ratio)*100:.1f}% 超过建议上限 {float(seg.max_supplement_ratio)*100:.1f}%",
                            )

    # 5. Perturbation probability sum check
    if scenario.timetable.mode == "perturbation":
        scens = scenario.timetable.perturbation.get("delay_scenarios", [])
        if not scens:
            err("E_NO_SCENARIOS", "timetable.perturbation.delay_scenarios", "扰动模式必须提供至少一个延误情景")
        else:
            prob_sum = Fraction(0)
            for idx, sc in enumerate(scens):
                prob = parse_time(sc["probability"], f"delay_scenarios[{idx}].probability")
                delay = parse_time(sc["delay"], f"delay_scenarios[{idx}].delay")
                if prob <= 0 or delay < 0:
                    err("E_BAD_SCENARIO", f"delay_scenarios[{idx}]", "情景概率须大于 0 且延误非负")
                prob_sum += prob
            if prob_sum != Fraction(1):
                err("E_PROB_SUM", "timetable.perturbation.delay_scenarios", f"延误情景概率之和须为 1，当前为 {prob_sum}")

    # 6. Demand & transfer flow checks
    flow_ids: Set[str] = set()
    for idx, fl in enumerate(scenario.demand.transfer_flows):
        p = f"demand.transfer_flows[{idx}]"
        if not FLOW_ID_RE.match(fl.id):
            err("E_SYMBOL_FLOW", f"{p}.id", f"换乘客流 ID 须符合 F1..Fn: {fl.id!r}")
        if fl.id in flow_ids:
            err("E_DUP_FLOW", f"{p}.id", f"重复客流 ID: {fl.id}")
        flow_ids.add(fl.id)
        if fl.weight < 0:
            err("E_NEG_WEIGHT", f"{p}.weight", "客流权重不能为负")
        if fl.walk_time is not None and fl.walk_time < 0:
            err("E_NEG_WALK", f"{p}.walk_time", "步行时间不能为负")
        if not DIRECTION_RE.match(fl.from_dir) or not DIRECTION_RE.match(fl.to_dir):
            err("E_DIR", p, "客流方向须为 + 或 -")

    for idx, blk in enumerate(scenario.demand.od_blocks):
        p = f"demand.od_blocks[{idx}]"
        if blk.t_end <= blk.t_start:
            err("E_OD_WINDOW", p, "OD 时段终点必须大于起点")
        if blk.rate < 0:
            err("E_NEG_RATE", f"{p}.rate", "到达率不能为负")

    # 7. Behavior bounds
    if not (Fraction(0) <= scenario.behavior.arrival.aware_share <= Fraction(1)):
        err("E_AWARE_SHARE", "behavior.arrival.aware_share", "按时刻表到达比例须在 [0, 1] 内")
    if scenario.behavior.arrival.aware_lead_mean < 0:
        err("E_NEG_LEAD", "behavior.arrival.aware_lead_mean", "提前到达均值不能为负")
    if not (Fraction(0) <= scenario.behavior.choice.realtime_info_share <= Fraction(1)):
        err("E_INFO_SHARE", "behavior.choice.realtime_info_share", "实时信息择路比例须在 [0, 1] 内")

    return ValidationReport(tuple(issues))
