"""Unified Cycle-Group-Slot dispatch template, M5 corridor enumerator, and vehicle rotation inspector (CR-011)."""

from __future__ import annotations

from dataclasses import dataclass, field
from fractions import Fraction
import itertools
import math
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from ..schema import OperatingScenario, ServicePatternSpec, parse_time
from .corridor_headways import evaluate_headway_stats
from .physics import PatternKinematics, compute_pattern_kinematics, exact_periodic_pooled_fleet


def canonical_necklace(seq: Sequence[str]) -> Tuple[str, ...]:
    """Return the lexicographically minimal cyclic rotation (necklace) of a periodic sequence."""
    items = tuple(str(x) for x in seq)
    n = len(items)
    if n <= 1:
        return items
    rotations = [items[i:] + items[:i] for i in range(n)]
    return min(rotations)


def _lcm_fraction(values: Sequence[Fraction]) -> Fraction:
    """Exact LCM of positive rational numbers."""
    pos = [v for v in values if v > 0]
    if not pos:
        return Fraction(12)
    cur = pos[0]
    for nxt in pos[1:]:
        num = math.lcm(cur.numerator, nxt.numerator)
        den = math.gcd(cur.denominator, nxt.denominator)
        cur = Fraction(num, den)
    return cur


def _quantize_fraction(val: Fraction, step: Fraction) -> Fraction:
    if step <= 0:
        return val
    q = val / step
    rounded = int(q + Fraction(1, 2)) if q >= 0 else -int(-q + Fraction(1, 2))
    return rounded * step


@dataclass(frozen=True)
class DispatchSlot:
    slot_id: str
    pattern_id: str
    nominal_time: Fraction
    delta_offset: Fraction = Fraction(0)
    layover_end: Optional[Fraction] = None
    station_extra_dwell: Dict[str, Fraction] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any], idx: int = 0) -> "DispatchSlot":
        extra_raw = raw.get("station_extra_dwell") or {}
        extra = {str(k): parse_time(v, f"extra_dwell[{k}]") for k, v in extra_raw.items()}
        lay = raw.get("layover_end")
        return cls(
            slot_id=str(raw.get("slot_id") or f"T{idx + 1}"),
            pattern_id=str(raw["pattern_id"]),
            nominal_time=parse_time(raw.get("nominal_time", 0), "nominal_time"),
            delta_offset=parse_time(raw.get("delta_offset", 0), "delta_offset"),
            layover_end=parse_time(lay, "layover_end") if lay is not None else None,
            station_extra_dwell=extra,
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "slot_id": self.slot_id,
            "pattern_id": self.pattern_id,
            "nominal_time": float(self.nominal_time),
            "delta_offset": float(self.delta_offset),
            "layover_end": float(self.layover_end) if self.layover_end is not None else None,
            "station_extra_dwell": {k: float(v) for k, v in self.station_extra_dwell.items()},
        }


@dataclass(frozen=True)
class CorridorGroup:
    id: str
    role: str  # "shared_corridor" | "feeder_shuttle"
    group_cycle: Fraction
    anchor_station: str
    slots_fwd: Tuple[DispatchSlot, ...]
    slots_bwd: Optional[Tuple[DispatchSlot, ...]] = None

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any], default_cycle: Fraction) -> "CorridorGroup":
        gc = parse_time(raw.get("group_cycle", default_cycle), "group_cycle")
        fwd_raw = raw.get("slots_fwd") if "slots_fwd" in raw else raw.get("slots", [])
        bwd_raw = raw.get("slots_bwd")
        return cls(
            id=str(raw.get("id") or "core_trunk"),
            role=str(raw.get("role") or "shared_corridor"),
            group_cycle=gc,
            anchor_station=str(raw["anchor_station"]),
            slots_fwd=tuple(DispatchSlot.from_dict(s, i) for i, s in enumerate(fwd_raw or [])),
            slots_bwd=tuple(DispatchSlot.from_dict(s, i) for i, s in enumerate(bwd_raw)) if bwd_raw else None,
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "role": self.role,
            "group_cycle": float(self.group_cycle),
            "anchor_station": self.anchor_station,
            "slots_fwd": [s.to_dict() for s in self.slots_fwd],
            "slots_bwd": [s.to_dict() for s in self.slots_bwd] if self.slots_bwd is not None else None,
        }


@dataclass(frozen=True)
class CorridorRule:
    name: str
    from_station: str
    to_station: str
    direction: str = "both"  # "both" | "+" | "-"
    min_headway: Fraction = Fraction(2)
    max_avg_headway: Optional[Fraction] = None
    max_headway: Optional[Fraction] = None
    hard: bool = True

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any]) -> "CorridorRule":
        return cls(
            name=str(raw.get("name") or f"{raw['from_station']}-{raw['to_station']}"),
            from_station=str(raw["from_station"]),
            to_station=str(raw["to_station"]),
            direction=str(raw.get("direction") or "both"),
            min_headway=parse_time(raw.get("min_headway", 2), "min_headway"),
            max_avg_headway=parse_time(raw["max_avg_headway"], "max_avg_headway")
            if raw.get("max_avg_headway") is not None
            else None,
            max_headway=parse_time(raw["max_headway"], "max_headway")
            if raw.get("max_headway") is not None
            else None,
            hard=bool(raw.get("hard", True)),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "from_station": self.from_station,
            "to_station": self.to_station,
            "direction": self.direction,
            "min_headway": float(self.min_headway),
            "max_avg_headway": float(self.max_avg_headway) if self.max_avg_headway is not None else None,
            "max_headway": float(self.max_headway) if self.max_headway is not None else None,
            "hard": self.hard,
        }


@dataclass(frozen=True)
class CyclicDispatchTemplate:
    cycle_period: Fraction
    common_check_cycle: Fraction
    granularity: Fraction
    paradigm: str  # core_uniform | pattern_uniform | compromise_balanced | anchor_and_fill | corridor_spec_enum | free_slots
    quantize_to_granularity: bool
    direction_return_mode: str  # coupled_per_pattern | coupled_per_slot | independent_return_matched
    corridor_groups: Tuple[CorridorGroup, ...]
    corridor_rules: Tuple[CorridorRule, ...]

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any]) -> "CyclicDispatchTemplate":
        cp = parse_time(raw.get("cycle_period", 12), "cycle_period")
        gran = parse_time(raw.get("granularity", Fraction(1, 4)), "granularity")
        groups = tuple(CorridorGroup.from_dict(g, cp) for g in (raw.get("corridor_groups") or []))
        rules = tuple(CorridorRule.from_dict(r) for r in (raw.get("corridor_rules") or []))
        common = (
            parse_time(raw["common_check_cycle"], "common_check_cycle")
            if raw.get("common_check_cycle") is not None
            else _lcm_fraction([cp, *(g.group_cycle for g in groups)])
        )
        return cls(
            cycle_period=cp,
            common_check_cycle=common,
            granularity=gran,
            paradigm=str(raw.get("paradigm") or "core_uniform"),
            quantize_to_granularity=bool(raw.get("quantize_to_granularity", False)),
            direction_return_mode=str(raw.get("direction_return_mode") or "coupled_per_pattern"),
            corridor_groups=groups,
            corridor_rules=rules,
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "cycle_period": float(self.cycle_period),
            "common_check_cycle": float(self.common_check_cycle),
            "granularity": float(self.granularity),
            "paradigm": self.paradigm,
            "quantize_to_granularity": self.quantize_to_granularity,
            "direction_return_mode": self.direction_return_mode,
            "corridor_groups": [g.to_dict() for g in self.corridor_groups],
            "corridor_rules": [r.to_dict() for r in self.corridor_rules],
        }


def expand_cyclic_template(
    scenario: OperatingScenario,
    template: CyclicDispatchTemplate,
) -> Dict[str, Any]:
    """Expand a CyclicDispatchTemplate into origin departures, anchor metrics, and corridor compliance."""
    infra = scenario.infrastructure
    pat_map: Dict[str, ServicePatternSpec] = {p.id: p for p in scenario.service_plan.patterns}
    kin_cache: Dict[Tuple[str, Optional[Fraction]], PatternKinematics] = {}

    def _kin(pid: str, lay: Optional[Fraction]) -> PatternKinematics:
        key = (pid, lay)
        if key not in kin_cache:
            kin_cache[key] = compute_pattern_kinematics(infra, pat_map[pid], layover_end=lay)
        return kin_cache[key]

    pattern_deps_fwd: Dict[str, List[Fraction]] = {}
    pattern_deps_bwd: Dict[str, List[Fraction]] = {}
    group_summaries: List[Dict[str, Any]] = []
    warnings: List[str] = []

    for grp in template.corridor_groups:
        t_g = grp.group_cycle
        m = len(grp.slots_fwd)
        if m == 0:
            continue
        # Validate anchor_station belongs to all active patterns in this group
        for sl in grp.slots_fwd:
            if sl.pattern_id not in pat_map:
                raise ValueError(f"未知交路 ID: {sl.pattern_id}")
            if grp.anchor_station not in pat_map[sl.pattern_id].stops:
                raise ValueError(f"交路 {sl.pattern_id} 不经过组 {grp.id} 的参考断面 {grp.anchor_station}")

        exact_step = t_g / m
        non_grid = (exact_step / template.granularity).denominator != 1 if template.granularity > 0 else False
        if template.paradigm == "core_uniform" and non_grid and not template.quantize_to_granularity:
            warnings.append(
                f"组 {grp.id} 严格等距步长 {float(exact_step):.3f}m 无法落于 {float(template.granularity):g}m 网格（内部保留精确分数）"
            )

        fwd_anchor_times: List[Fraction] = []
        bwd_anchor_times: List[Fraction] = []
        slot_details: List[Dict[str, Any]] = []

        for idx, sl in enumerate(grp.slots_fwd):
            if template.paradigm == "core_uniform":
                nom = idx * exact_step
                if template.quantize_to_granularity:
                    nom = _quantize_fraction(nom, template.granularity)
                t_ref = (nom + sl.delta_offset) % t_g
            else:
                t_ref = (sl.nominal_time + sl.delta_offset) % t_g

            kin = _kin(sl.pattern_id, sl.layover_end)
            delta_to_ref = kin.fwd_call(grp.anchor_station).departure
            t_orig = (t_ref - delta_to_ref) % t_g
            pattern_deps_fwd.setdefault(sl.pattern_id, []).append(t_orig)

            fc, bc = kin.station_times(grp.anchor_station, t_orig)
            fwd_anchor_times.append(fc.departure % t_g)
            if template.direction_return_mode != "independent_return_matched" or grp.slots_bwd is None:
                bwd_anchor_times.append(bc.departure % t_g)
                bwd_orig = (t_orig + kin.fwd_run_total + kin.layover_end) % t_g
                pattern_deps_bwd.setdefault(sl.pattern_id, []).append(bwd_orig)

            slot_details.append(
                {
                    "slot_id": sl.slot_id,
                    "pattern_id": sl.pattern_id,
                    "anchor_dep_fwd": float(fc.departure % t_g),
                    "origin_dep_fwd": float(t_orig),
                    "anchor_dep_bwd": float(bc.departure % t_g),
                    "layover_end": float(kin.layover_end),
                }
            )

        if template.direction_return_mode == "independent_return_matched" and grp.slots_bwd:
            for sl in grp.slots_bwd:
                t_ref_b = (sl.nominal_time + sl.delta_offset) % t_g
                kin = _kin(sl.pattern_id, sl.layover_end)
                delta_b = kin.bwd_call(grp.anchor_station).departure
                b_orig = (t_ref_b - delta_b) % t_g
                bwd_anchor_times.append(t_ref_b)
                pattern_deps_bwd.setdefault(sl.pattern_id, []).append(b_orig)

        st_f = evaluate_headway_stats(t_g, fwd_anchor_times, scenario.behavior.arrival)
        st_b = evaluate_headway_stats(t_g, bwd_anchor_times, scenario.behavior.arrival)
        group_summaries.append(
            {
                "id": grp.id,
                "role": grp.role,
                "group_cycle": float(t_g),
                "anchor_station": grp.anchor_station,
                "slot_count": m,
                "tph": round(float(Fraction(60) * m / t_g), 3),
                "cv_fwd": round(st_f.cv, 6),
                "cv_bwd": round(st_b.cv, 6),
                "min_gap_fwd": float(min(st_f.gaps)) if st_f.gaps else float(t_g),
                "max_gap_fwd": float(max(st_f.gaps)) if st_f.gaps else float(t_g),
                "min_gap_bwd": float(min(st_b.gaps)) if st_b.gaps else float(t_g),
                "max_gap_bwd": float(max(st_b.gaps)) if st_b.gaps else float(t_g),
                "slots": slot_details,
            }
        )

    # Evaluate corridor rules over common_check_cycle
    t_common = template.common_check_cycle
    rule_reports: List[Dict[str, Any]] = []
    for rule in template.corridor_rules:
        fwd_events: List[Fraction] = []
        bwd_events: List[Fraction] = []
        for grp in template.corridor_groups:
            reps = max(1, int(t_common / grp.group_cycle))
            for sl in grp.slots_fwd:
                pat = pat_map[sl.pattern_id]
                if rule.from_station in pat.stops and rule.to_station in pat.stops:
                    kin = _kin(sl.pattern_id, sl.layover_end)
                    delta_ref = kin.fwd_call(grp.anchor_station).departure
                    t_ref = (
                        (
                            _quantize_fraction(
                                grp.slots_fwd.index(sl) * (grp.group_cycle / len(grp.slots_fwd)), template.granularity
                            )
                            if template.quantize_to_granularity
                            else grp.slots_fwd.index(sl) * (grp.group_cycle / len(grp.slots_fwd))
                        )
                        if template.paradigm == "core_uniform"
                        else sl.nominal_time
                    )
                    t_orig = (t_ref + sl.delta_offset - delta_ref) % grp.group_cycle
                    i_f = pat.stops.index(rule.from_station)
                    i_t = pat.stops.index(rule.to_station)
                    probe_st = rule.from_station if i_f < i_t else rule.to_station
                    fc, bc = kin.station_times(probe_st, t_orig)
                    for r in range(reps):
                        fwd_events.append((fc.departure + r * grp.group_cycle) % t_common)
                        bwd_events.append((bc.departure + r * grp.group_cycle) % t_common)

        sf = evaluate_headway_stats(t_common, fwd_events, scenario.behavior.arrival)
        sb = evaluate_headway_stats(t_common, bwd_events, scenario.behavior.arrival)
        min_f = float(min(sf.gaps)) if sf.gaps else float(t_common)
        max_f = float(max(sf.gaps)) if sf.gaps else float(t_common)
        avg_f = float(t_common / len(sf.gaps)) if sf.gaps else float(t_common)
        min_b = float(min(sb.gaps)) if sb.gaps else float(t_common)
        max_b = float(max(sb.gaps)) if sb.gaps else float(t_common)
        avg_b = float(t_common / len(sb.gaps)) if sb.gaps else float(t_common)

        ok = True
        reasons: List[str] = []
        check_dirs = ["+", "-"] if rule.direction == "both" else [rule.direction]
        for d_lbl, mn, av, mx in (("+", min_f, avg_f, max_f), ("-", min_b, avg_b, max_b)):
            if d_lbl not in check_dirs:
                continue
            if mn < float(rule.min_headway) - 1e-6:
                ok = False
                reasons.append(f"{d_lbl} 最小间隔 {mn:.2f}m < {float(rule.min_headway):g}m")
            if rule.max_avg_headway is not None and av > float(rule.max_avg_headway) + 1e-6:
                ok = False
                reasons.append(f"{d_lbl} 平均间隔 {av:.2f}m > {float(rule.max_avg_headway):g}m")
            if rule.max_headway is not None and mx > float(rule.max_headway) + 1e-6:
                ok = False
                reasons.append(f"{d_lbl} 最大间隔 {mx:.2f}m > {float(rule.max_headway):g}m")

        rule_reports.append(
            {
                "name": rule.name,
                "from_station": rule.from_station,
                "to_station": rule.to_station,
                "compliant": ok,
                "hard": rule.hard,
                "min_fwd": round(min_f, 2),
                "avg_fwd": round(avg_f, 2),
                "max_fwd": round(max_f, 2),
                "min_bwd": round(min_b, 2),
                "avg_bwd": round(avg_b, 2),
                "max_bwd": round(max_b, 2),
                "cv_fwd": round(sf.cv, 4),
                "cv_bwd": round(sb.cv, 4),
                "reasons": reasons,
            }
        )

    return {
        "common_check_cycle": float(t_common),
        "pattern_departures_fwd": {k: [float(v) for v in sorted(vs)] for k, vs in pattern_deps_fwd.items()},
        "pattern_departures_bwd": {k: [float(v) for v in sorted(vs)] for k, vs in pattern_deps_bwd.items()},
        "groups": group_summaries,
        "corridor_rules": rule_reports,
        "warnings": warnings,
        "all_hard_compliant": all(r["compliant"] or not r["hard"] for r in rule_reports),
    }


def enumerate_corridor_plans(
    scenario: OperatingScenario,
    *,
    corridor_rules: Sequence[Mapping[str, Any]],
    cycle_candidates: Sequence[Any] = (12, 15, 18, 20, 24, 30),
    max_patterns: int = 4,
    max_slots: int = 8,
    max_results: int = 16,
) -> Dict[str, Any]:
    """M5: Enumerate non-isomorphic cyclic slot sequences satisfying corridor_rules (P3 / P4 / P7)."""
    infra = scenario.infrastructure
    pats = list(scenario.service_plan.patterns)[: max(1, min(4, max_patterns))]
    rules = [CorridorRule.from_dict(r) for r in corridor_rules]
    cycles = [parse_time(c, "cycle") for c in cycle_candidates]

    # Pick common anchor across main corridor patterns (exclude branch_shuttle)
    trunk_pats = [p for p in pats if p.service_class != "branch_shuttle"]
    if not trunk_pats:
        trunk_pats = pats
    common_stops = set(trunk_pats[0].stops)
    for p in trunk_pats[1:]:
        common_stops &= set(p.stops)
    anchor = next((s for s in trunk_pats[0].stops if s in common_stops), trunk_pats[0].stops[0])

    pat_ids = [p.id for p in trunk_pats]
    seen_necklaces: set = set()
    found: List[Dict[str, Any]] = []

    for cyc in cycles:
        min_h_global = max((r.min_headway for r in rules), default=Fraction(2))
        upper_m = min(max_slots, int(cyc / min_h_global)) if min_h_global > 0 else max_slots
        for m in range(2, max(2, upper_m + 1)):
            step = cyc / m
            if step < min_h_global:
                continue
            for seq in itertools.product(pat_ids, repeat=m):
                # Skip degenerate single-pattern repeats when m > 2 unless needed
                if len(set(seq)) == 1 and m > 4:
                    continue
                neck = canonical_necklace(seq)
                key = (cyc, neck)
                if key in seen_necklaces:
                    continue
                seen_necklaces.add(key)

                slots = tuple(
                    DispatchSlot(slot_id=f"T{i+1}", pattern_id=pid, nominal_time=i * step)
                    for i, pid in enumerate(neck)
                )
                tpl = CyclicDispatchTemplate(
                    cycle_period=cyc,
                    common_check_cycle=cyc,
                    granularity=Fraction(1, 4),
                    paradigm="core_uniform",
                    quantize_to_granularity=False,
                    direction_return_mode="coupled_per_pattern",
                    corridor_groups=(
                        CorridorGroup(
                            id="core_trunk",
                            role="shared_corridor",
                            group_cycle=cyc,
                            anchor_station=anchor,
                            slots_fwd=slots,
                        ),
                    ),
                    corridor_rules=tuple(rules),
                )
                exp = expand_cyclic_template(scenario, tpl)
                if not exp["all_hard_compliant"]:
                    continue

                # Compute secondary-corridor evenness score & exact fleet
                trips_by_pat: Dict[str, int] = {}
                for pid in neck:
                    trips_by_pat[pid] = trips_by_pat.get(pid, 0) + 1
                max_cv = max((r["cv_fwd"] for r in exp["corridor_rules"]), default=0.0)
                worst_gap = max((r["max_fwd"] for r in exp["corridor_rules"]), default=float(cyc))
                # Quick periodic fleet estimate
                fleet_est = 0
                for p in trunk_pats:
                    cnt = trips_by_pat.get(p.id, 0)
                    if cnt <= 0:
                        continue
                    kin = compute_pattern_kinematics(infra, p)
                    deps = [parse_time(d) for d in exp["pattern_departures_fwd"].get(p.id, [])]
                    fleet_est += exact_periodic_pooled_fleet(cyc, [(d, kin.turnaround_time) for d in deps])

                found.append(
                    {
                        "cycle_period": float(cyc),
                        "slot_count": m,
                        "step_headway": round(float(step), 3),
                        "anchor_station": anchor,
                        "sequence": list(neck),
                        "pattern_trips": trips_by_pat,
                        "fleet_estimate": fleet_est,
                        "max_corridor_cv": round(max_cv, 4),
                        "worst_corridor_gap": round(worst_gap, 2),
                        "corridor_rules": exp["corridor_rules"],
                    }
                )

    found.sort(key=lambda item: (item["max_corridor_cv"], item["worst_corridor_gap"], item["fleet_estimate"], item["cycle_period"]))
    return {
        "anchor_station": anchor,
        "total_feasible": len(found),
        "plans": found[:max_results],
    }


def inspect_rotations(
    scenario: OperatingScenario,
    draft: Mapping[str, Any],
    *,
    pool_mode: str = "independent",
) -> Dict[str, Any]:
    """Build exact vehicle-by-vehicle turnaround chains, event rows, and F2 marginal fleet slack (CR-011 / C05)."""
    infra = scenario.infrastructure
    st_map = infra.station_map()
    pt = scenario.meta.problem_type
    max_fl = int(draft["fleetMaxOverride"]) if draft.get("fleetMaxOverride") is not None else scenario.service_plan.fleet.max_trains

    # 1. Non-periodic / special scenarios handled with exact problem semantics (C05!)
    if pt == "P0":
        deps_raw = draft.get("departures")
        deps = [parse_time(v) for v in deps_raw] if isinstance(deps_raw, list) and deps_raw else [Fraction(6 * (i + 1)) for i in range(15)]
        st0 = infra.stations[0].id if infra.stations else "S0"
        horizon = float(scenario.meta.horizon or (max(deps) if deps else Fraction(90)))
        tt_rows = [
            {
                "vehicle_id": f"T{i + 1:02d}",
                "pattern_id": "A(S0)",
                "dir": "+",
                "origin": st0,
                "terminus": st0,
                "dep_min": round(float(d), 2),
                "arr_min": round(float(d), 2),
                "note": "单站发车（无区间折返）",
            }
            for i, d in enumerate(sorted(deps))
        ]
        return {
            "cycle_period": horizon,
            "pool_mode": "aperiodic_single_station",
            "applicable": False,
            "note": "P0 为单站非周期发车（无区间折返周转），共导出全部发车班次。",
            "total_fleet": len(deps),
            "fleet_max": max_fl,
            "marginal_fleet_slack": {"reduction_to_save_one_min": 0.0, "by_pool": []},
            "vehicles": [],
            "timetable_rows": tt_rows,
            "min_buffer_warnings": [],
        }

    if pt == "P1":
        pat = scenario.service_plan.patterns[0]
        deps_raw = draft.get("departures")
        deps = sorted(parse_time(v) for v in deps_raw) if isinstance(deps_raw, list) and deps_raw else [Fraction(6 * (i + 1)) for i in range(15)]
        min_end = st_map[pat.stops[-1]].min_turnback or Fraction(3)
        min_start = st_map[pat.stops[0]].min_turnback or Fraction(3)
        kin = compute_pattern_kinematics(infra, pat, layover_start=min_start, layover_end=min_end)
        # Exact FIFO turnaround assignment across ALL departures (no [:12] truncation!)
        ready_at: List[Tuple[Fraction, int]] = []  # (ready_time, vehicle_index)
        veh_legs: List[List[Dict[str, Any]]] = []
        tt_rows: List[Dict[str, Any]] = []
        for d in deps:
            ready_at.sort(key=lambda x: x[0])
            if ready_at and ready_at[0][0] <= d:
                _, vi = ready_at.pop(0)
            else:
                vi = len(veh_legs)
                veh_legs.append([])
            t0 = d
            t1 = t0 + kin.fwd_run_total
            t2 = t1 + kin.layover_end
            t3 = t2 + kin.bwd_run_total
            t4 = t3 + kin.layover_start
            ready_at.append((t4, vi))
            vid = f"#{vi + 1:02d}"
            leg = {
                "pattern_id": pat.id,
                "origin": pat.stops[0],
                "terminus": pat.stops[-1],
                "fwd_start": round(float(t0), 2),
                "fwd_end": round(float(t1), 2),
                "tb_end_duration": round(float(kin.layover_end), 2),
                "tb_end_min": round(float(min_end), 2),
                "tb_end_buffer": round(float(kin.layover_end - min_end), 2),
                "bwd_start": round(float(t2), 2),
                "bwd_end": round(float(t3), 2),
                "tb_start_duration": round(float(kin.layover_start), 2),
                "tb_start_min": round(float(min_start), 2),
                "tb_start_buffer": round(float(kin.layover_start - min_start), 2),
                "cycle_end": round(float(t4), 2),
            }
            veh_legs[vi].append(leg)
            tt_rows.append({"vehicle_id": vid, "pattern_id": pat.id, "dir": "+", "origin": pat.stops[0], "terminus": pat.stops[-1], "dep_min": leg["fwd_start"], "arr_min": leg["fwd_end"]})
            tt_rows.append({"vehicle_id": vid, "pattern_id": pat.id, "dir": "-", "origin": pat.stops[-1], "terminus": pat.stops[0], "dep_min": leg["bwd_start"], "arr_min": leg["bwd_end"]})
        vehicles_p1 = [{"vehicle_id": f"#{i + 1:02d}", "pool": f"fifo:{pat.stops[0]}", "legs": legs} for i, legs in enumerate(veh_legs)]
        horizon = float(scenario.meta.horizon or (max(deps) if deps else Fraction(90)))
        return {
            "cycle_period": horizon,
            "pool_mode": "aperiodic_fifo",
            "applicable": True,
            "total_fleet": len(vehicles_p1),
            "fleet_max": max_fl,
            "marginal_fleet_slack": {"reduction_to_save_one_min": 0.0, "by_pool": [{"pool": f"fifo:{pat.stops[0]}", "fleet": len(vehicles_p1), "slack_before_add_one": 0.0, "reduction_to_save_one": 0.0}]},
            "vehicles": vehicles_p1,
            "timetable_rows": tt_rows,
            "min_buffer_warnings": [],
        }

    if pt == "P5":
        pat = scenario.service_plan.patterns[0]
        dep_fwd = parse_time(draft.get("depFwd", 5), "depFwd")
        dep_bwd = parse_time(draft.get("depBwd", 5), "depBwd")
        curfew = parse_time(draft.get("curfew", scenario.optimization.constraints.get("maintenance_curfew", 36)), "curfew")
        extra_f = {k: parse_time(v) for k, v in (draft.get("extraHoldsFwd") or {}).items()}
        extra_b = {k: parse_time(v) for k, v in (draft.get("extraHoldsBwd") or {}).items()}
        kin = compute_pattern_kinematics(infra, pat)
        fwd_dur = kin.fwd_run_total + sum(extra_f.values(), Fraction(0))
        bwd_dur = kin.bwd_run_total + sum(extra_b.values(), Fraction(0))
        arr_fwd = dep_fwd + fwd_dur
        arr_bwd = dep_bwd + bwd_dur
        p5_warns: List[Dict[str, Any]] = []
        if arr_fwd > curfew:
            p5_warns.append({"severity": "error", "code": "ERR-CURFEW", "station": pat.stops[-1], "pattern_id": pat.id, "message": f"上行末班终到 +{float(arr_fwd):.1f}m 超过天窗 +{float(curfew):.1f}m"})
        if arr_bwd > curfew:
            p5_warns.append({"severity": "error", "code": "ERR-CURFEW", "station": pat.stops[0], "pattern_id": pat.id, "message": f"下行末班终到 +{float(arr_bwd):.1f}m 超过天窗 +{float(curfew):.1f}m"})
        tt_rows_p5 = [
            {"vehicle_id": "#01(+)", "pattern_id": pat.id, "dir": "+", "origin": pat.stops[0], "terminus": pat.stops[-1], "dep_min": round(float(dep_fwd), 2), "arr_min": round(float(arr_fwd), 2), "note": f"天窗 +{float(curfew):.1f}m"},
            {"vehicle_id": "#02(-)", "pattern_id": pat.id, "dir": "-", "origin": pat.stops[-1], "terminus": pat.stops[0], "dep_min": round(float(dep_bwd), 2), "arr_min": round(float(arr_bwd), 2), "note": f"天窗 +{float(curfew):.1f}m"},
        ]
        # Represent each directional last train cleanly without fabricating reverse turnaround loops
        vehicles_p5 = [
            {
                "vehicle_id": "#01(+)",
                "pool": "last_train_fwd",
                "legs": [{
                    "pattern_id": pat.id,
                    "origin": pat.stops[0],
                    "terminus": pat.stops[-1],
                    "fwd_start": round(float(dep_fwd), 2),
                    "fwd_end": round(float(arr_fwd), 2),
                    "tb_end_duration": 0.0,
                    "tb_end_min": 0.0,
                    "tb_end_buffer": round(float(curfew - arr_fwd), 2),
                    "bwd_start": round(float(arr_fwd), 2),
                    "bwd_end": round(float(arr_fwd), 2),
                    "tb_start_duration": 0.0,
                    "tb_start_min": 0.0,
                    "tb_start_buffer": 0.0,
                    "cycle_end": round(float(arr_fwd), 2),
                }],
            },
            {
                "vehicle_id": "#02(-)",
                "pool": "last_train_bwd",
                "legs": [{
                    "pattern_id": pat.id,
                    "origin": pat.stops[-1],
                    "terminus": pat.stops[0],
                    "fwd_start": round(float(dep_bwd), 2),
                    "fwd_end": round(float(arr_bwd), 2),
                    "tb_end_duration": 0.0,
                    "tb_end_min": 0.0,
                    "tb_end_buffer": round(float(curfew - arr_bwd), 2),
                    "bwd_start": round(float(arr_bwd), 2),
                    "bwd_end": round(float(arr_bwd), 2),
                    "tb_start_duration": 0.0,
                    "tb_start_min": 0.0,
                    "tb_start_buffer": 0.0,
                    "cycle_end": round(float(arr_bwd), 2),
                }],
            },
        ]
        return {
            "cycle_period": float(max(curfew, arr_fwd, arr_bwd)),
            "pool_mode": "last_train_single_trip",
            "applicable": True,
            "note": "P5 双向末班车各开行 1 班（相对 23:00 偏移分钟），折返余量列表示距维修天窗余量。",
            "total_fleet": 2,
            "fleet_max": max_fl,
            "marginal_fleet_slack": {"reduction_to_save_one_min": 0.0, "by_pool": []},
            "vehicles": vehicles_p5,
            "timetable_rows": tt_rows_p5,
            "min_buffer_warnings": p5_warns,
        }

    if pt == "P6":
        pert = scenario.timetable.perturbation or {}
        phase = parse_time(draft.get("plannedPhase", 2), "plannedPhase")
        hold_cap = parse_time(draft.get("holdCap", 2), "holdCap")
        walk = parse_time(pert.get("walk", 1.5), "walk")
        headway = parse_time(pert.get("headway", 10), "headway")
        scens = pert.get("delay_scenarios") or [{"delay": 0, "prob": 1}]
        tt_rows_p6: List[Dict[str, Any]] = []
        for idx_s, sc in enumerate(scens):
            d_a = parse_time(sc.get("delay", 0))
            ready = d_a + walk
            needed_hold = max(Fraction(0), ready - phase)
            caught = needed_hold <= hold_cap
            actual_hold = needed_hold if caught else (hold_cap if needed_hold > 0 else Fraction(0))
            b1_dep = phase + actual_hold
            tt_rows_p6.append(
                {
                    "vehicle_id": f"B1(S{idx_s + 1})",
                    "pattern_id": f"delay+{float(d_a):g}m",
                    "dir": "+",
                    "origin": "S1",
                    "terminus": "S4",
                    "dep_min": round(float(b1_dep), 2),
                    "arr_min": round(float(b1_dep + headway), 2),
                    "note": "接上" if caught else f"错过(改乘B2 +{float(phase + headway):g}m)",
                }
            )
        return {
            "cycle_period": float(headway),
            "pool_mode": "hub_holding_policy",
            "applicable": False,
            "note": "P6 为 S1 枢纽实时等候决策（非周期车底周转），时刻表记录各晚点情景下 B1 实际发车。",
            "total_fleet": 1,
            "fleet_max": max_fl,
            "marginal_fleet_slack": {"reduction_to_save_one_min": 0.0, "by_pool": []},
            "vehicles": [],
            "timetable_rows": tt_rows_p6,
            "min_buffer_warnings": [],
        }

    # 2. Periodic scenarios (P2 / P3 / P4 / P7)
    cycle = parse_time(
        draft.get("cyclePeriod")
        or draft.get("mainHeadway")
        or (scenario.service_plan.periodic_structure.cycle_headway if scenario.service_plan.periodic_structure else 12),
        "cycle",
    )
    if cycle <= 0:
        cycle = Fraction(12)

    pat_specs: List[Tuple[ServicePatternSpec, List[Fraction], Optional[Fraction], Optional[Fraction]]] = []
    if pt == "P2":
        pat = scenario.service_plan.patterns[0]
        h = parse_time(draft.get("mainHeadway", cycle), "mainHeadway")
        phi = parse_time(draft.get("mainPhase", 0), "mainPhase") % h
        lay = parse_time(draft.get("layoverEnd", st_map[pat.stops[-1]].min_turnback or 4), "layoverEnd")
        cycle = h
        pat_specs.append((pat, [phi], None, lay))
    elif pt == "P3":
        full_pat = next(p for p in scenario.service_plan.patterns if p.service_class == "full")
        short_pats = [p for p in scenario.service_plan.patterns if p.service_class == "short_turn"]
        sp = next((p for p in short_pats if p.id == draft.get("shortPatternId")), short_pats[0] if short_pats else None)
        lay_f = parse_time(draft.get("layoverFullEnd", st_map[full_pat.stops[-1]].min_turnback or 4), "layoverFullEnd")
        lay_s = parse_time(draft.get("layoverShortEnd", 4), "layoverShortEnd")
        if draft.get("p3InterleavingMode") == "core_uniform" and draft.get("p3InterleavingSeq") and sp:
            seq = list(draft["p3InterleavingSeq"])
            m = max(1, len(seq))
            kin_f = compute_pattern_kinematics(infra, full_pat, layover_end=lay_f)
            f_at_s = kin_f.fwd_call(sp.stops[0]).departure
            shift = parse_time(draft.get("p3CoreShift", 0), "p3CoreShift")
            deps_f = [(i * cycle / m) % cycle for i, s in enumerate(seq) if s == "full"]
            deps_s = [(f_at_s + i * cycle / m + shift) % cycle for i, s in enumerate(seq) if s == "short"]
            if deps_f:
                pat_specs.append((full_pat, deps_f, None, lay_f))
            if deps_s:
                pat_specs.append((sp, deps_s, None, lay_s))
        else:
            kf = max(1, int(draft.get("kFull", 2)))
            ks = max(0, int(draft.get("kShort", 0)))
            off = parse_time(draft.get("offsetShort", float(cycle) / 2), "offsetShort")
            pat_specs.append((full_pat, [(i * cycle / kf) % cycle for i in range(kf)], None, lay_f))
            if sp and ks > 0:
                pat_specs.append((sp, [(off + i * cycle / ks) % cycle for i in range(ks)], None, lay_s))
    elif pt == "P4":
        trips_map = draft.get("p4PatternTrips") or {}
        deps_map = draft.get("p4PatternDepartures") or {}
        lays_map = draft.get("p4BranchLayovers") or {}
        for p in scenario.service_plan.patterns:
            k = int(trips_map.get(p.id, 0))
            if k <= 0:
                continue
            raw_d = deps_map.get(p.id)
            deps = [parse_time(v) % cycle for v in raw_d] if raw_d else [(i * cycle / k) % cycle for i in range(k)]
            lay = parse_time(lays_map[p.service_class]) if p.service_class in lays_map else None
            pat_specs.append((p, deps, None, lay))
    elif pt == "P7":
        loc_pat = next(p for p in scenario.service_plan.patterns if p.service_class in ("local", "full"))
        exp_pat = next((p for p in scenario.service_plan.patterns if p.service_class == "express"), None)
        kl = max(1, int(draft.get("kLocal", 2)))
        ke = max(0, int(draft.get("kExpress", 0)))
        loc_raw = draft.get("localDepartures")
        deps_l = [parse_time(v) % cycle for v in loc_raw] if loc_raw and len(loc_raw) == kl else [(i * cycle / kl) % cycle for i in range(kl)]
        tb_l = (st_map[loc_pat.stops[-1]].min_turnback or Fraction(3)) + parse_time(draft.get("p7LocTurnbackExtra", 0))
        pat_specs.append((loc_pat, deps_l, None, tb_l))
        if exp_pat and ke > 0:
            off_e = parse_time(draft.get("expressOffset", 0))
            tb_e = (st_map[exp_pat.stops[-1]].min_turnback or Fraction(3)) + parse_time(draft.get("p7ExpTurnbackExtra", 0))
            pat_specs.append((exp_pat, [(off_e + i * cycle / ke) % cycle for i in range(ke)], None, tb_e))

    vehicles: List[Dict[str, Any]] = []
    warnings: List[Dict[str, Any]] = []
    slacks: List[Dict[str, Any]] = []
    tt_rows_periodic: List[Dict[str, Any]] = []
    veh_idx = 1

    # Group by pool_mode
    groups_for_pool: Dict[str, List[Tuple[ServicePatternSpec, List[Fraction], PatternKinematics]]] = {}
    for pat, deps, l_start, l_end in pat_specs:
        min_end = st_map[pat.stops[-1]].min_turnback or Fraction(3)
        safe_end = max(min_end, l_end) if l_end is not None else min_end
        kin = compute_pattern_kinematics(infra, pat, layover_start=l_start, layover_end=safe_end)
        if l_end is not None and l_end < min_end:
            warnings.append(
                {
                    "severity": "error",
                    "code": "ERR-TURNBACK",
                    "station": pat.stops[-1],
                    "pattern_id": pat.id,
                    "message": f"终点 {pat.stops[-1]} 折返 {float(l_end):.2f}m < 最小要求 {float(min_end):.2f}m",
                }
            )
        buf_end = kin.layover_end - min_end
        if Fraction(0) <= buf_end < Fraction(1, 2):
            warnings.append(
                {
                    "severity": "warning",
                    "code": "WARN-TIGHT-TB",
                    "station": pat.stops[-1],
                    "pattern_id": pat.id,
                    "message": f"交路 {pat.id} 终点 {pat.stops[-1]} 折返余量仅 {float(buf_end):.2f}m（< 0.50m）",
                }
            )
        pool_key = f"origin:{pat.stops[0]}" if pool_mode in ("endpoint_pool", "shared_pool") else f"pat:{pat.id}"
        groups_for_pool.setdefault(pool_key, []).append((pat, sorted(deps), kin))

    total_fleet = 0
    for pkey, entries in groups_for_pool.items():
        intervals: List[Tuple[Fraction, Fraction, str, PatternKinematics]] = []
        for pat, deps, kin in entries:
            for d in deps:
                intervals.append((d, kin.turnaround_time, pat.id, kin))
        n_grp = exact_periodic_pooled_fleet(cycle, [(d, c) for d, c, _, _ in intervals]) if intervals else 0
        total_fleet += n_grp

        sum_c = sum((c for _, c, _, _ in intervals), Fraction(0))
        min_red = float(sum_c - (n_grp - 1) * cycle) if n_grp > 1 else 0.0
        max_add = float(n_grp * cycle - sum_c) if n_grp >= 1 else 0.0
        slacks.append(
            {
                "pool": pkey,
                "fleet": n_grp,
                "slack_before_add_one": round(max(0.0, max_add), 2),
                "reduction_to_save_one": round(max(0.0, min_red), 2),
            }
        )

        # True FIFO periodic rotation matching over multi-cycle unfolding (verifiable turnaround chaining!)
        intervals.sort(key=lambda x: x[0])
        if intervals and n_grp > 0:
            max_c = max(c for _, c, _, _ in intervals)
            horizon_cycles = max(2, int((max_c + cycle - 1) // cycle) + 1)
            expanded = [
                (d + k_c * cycle, c, pid, kin)
                for k_c in range(horizon_cycles)
                for d, c, pid, kin in intervals
            ]
            expanded.sort(key=lambda x: x[0])
            veh_ready: List[Tuple[Fraction, int]] = []
            pool_legs: List[List[Tuple[Fraction, Fraction, str, PatternKinematics]]] = []
            for d, c, pid, kin in expanded:
                veh_ready.sort(key=lambda x: x[0])
                if veh_ready and veh_ready[0][0] <= d:
                    _, vi = veh_ready.pop(0)
                    pool_legs[vi].append((d, c, pid, kin))
                    veh_ready.append((d + c, vi))
                elif len(pool_legs) < n_grp:
                    vi = len(pool_legs)
                    pool_legs.append([(d, c, pid, kin)])
                    veh_ready.append((d + c, vi))
                else:
                    # Earliest finishing vehicle
                    _, vi = veh_ready.pop(0)
                    pool_legs[vi].append((d, c, pid, kin))
                    veh_ready.append((max(d, d + c), vi))

            # Emit 1 representative cycle (first leg of each of the n_grp vehicles) for clean Gantt + timetable
            for vi in range(len(pool_legs)):
                vid = f"#{veh_idx:02d}"
                legs_out: List[Dict[str, Any]] = []
                for d, _c, pid, kin in pool_legs[vi][:2]:
                    st_end = kin.stops[-1]
                    st_start = kin.stops[0]
                    min_tb_end = float(st_map[st_end].min_turnback or Fraction(3))
                    min_tb_start = float(st_map[st_start].min_turnback or Fraction(3))
                    t0 = float(d)
                    t1 = t0 + float(kin.fwd_run_total)
                    t2 = t1 + float(kin.layover_end)
                    t3 = t2 + float(kin.bwd_run_total)
                    t4 = t3 + float(kin.layover_start)
                    leg_d = {
                        "pattern_id": pid,
                        "origin": st_start,
                        "terminus": st_end,
                        "fwd_start": round(t0, 2),
                        "fwd_end": round(t1, 2),
                        "tb_end_duration": round(float(kin.layover_end), 2),
                        "tb_end_min": round(min_tb_end, 2),
                        "tb_end_buffer": round(float(kin.layover_end) - min_tb_end, 2),
                        "bwd_start": round(t2, 2),
                        "bwd_end": round(t3, 2),
                        "tb_start_duration": round(float(kin.layover_start), 2),
                        "tb_start_min": round(min_tb_start, 2),
                        "tb_start_buffer": round(float(kin.layover_start) - min_tb_start, 2),
                        "cycle_end": round(t4, 2),
                    }
                    legs_out.append(leg_d)
                vehicles.append({"vehicle_id": vid, "pool": pkey, "legs": legs_out})
                # For timetable export, record the trips starting in the base cycle [0, T)
                for leg_d in legs_out:
                    if leg_d["fwd_start"] < float(cycle) - 1e-6:
                        tt_rows_periodic.append({"vehicle_id": vid, "pattern_id": leg_d["pattern_id"], "dir": "+", "origin": leg_d["origin"], "terminus": leg_d["terminus"], "dep_min": leg_d["fwd_start"], "arr_min": leg_d["fwd_end"]})
                        tt_rows_periodic.append({"vehicle_id": vid, "pattern_id": leg_d["pattern_id"], "dir": "-", "origin": leg_d["terminus"], "terminus": leg_d["origin"], "dep_min": leg_d["bwd_start"], "arr_min": leg_d["bwd_end"]})
                veh_idx += 1

    min_save = min((s["reduction_to_save_one"] for s in slacks if s["reduction_to_save_one"] > 0), default=0.0)
    return {
        "cycle_period": float(cycle),
        "pool_mode": pool_mode,
        "applicable": True,
        "total_fleet": total_fleet,
        "fleet_max": max_fl,
        "marginal_fleet_slack": {
            "reduction_to_save_one_min": round(min_save, 2),
            "by_pool": slacks,
        },
        "vehicles": vehicles,
        "timetable_rows": sorted(tt_rows_periodic, key=lambda r: (r["dir"], r["dep_min"])),
        "min_buffer_warnings": warnings,
    }
