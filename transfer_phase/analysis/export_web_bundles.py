"""Export golden Python-TS numerical parity fixtures and complete offline web catalog bundles."""

from __future__ import annotations

from fractions import Fraction
import json
from pathlib import Path
from typing import Any, Dict, List

from ..schema import OperatingScenario, format_time
from ..solvers import (
    optimize_p1,
    optimize_p2,
    optimize_p3,
    optimize_p4,
    optimize_p5,
    optimize_p6,
    optimize_p7,
    solve_p0_dispatch,
)


def _f(val: Any) -> float:
    return round(float(val), 8)


def _uniform_int_frontier(
    points: List[Dict[str, Any]],
    *,
    lower_is_better: bool = True,
    unit: str = "列",
) -> List[Dict[str, Any]]:
    """Expand sparse Pareto points to uniform 1-unit integer X steps (monotone achievable envelope)."""
    if not points:
        return []
    ordered = sorted(points, key=lambda p: p["x"])
    x_min = int(round(ordered[0]["x"]))
    x_max = int(round(ordered[-1]["x"]))
    by_x: Dict[int, Dict[str, Any]] = {}
    for p in ordered:
        xi = int(round(p["x"]))
        prev = by_x.get(xi)
        if prev is None or (p["y"] < prev["y"] if lower_is_better else p["y"] > prev["y"]):
            by_x[xi] = p
    out: List[Dict[str, Any]] = []
    cur_best: Dict[str, Any] | None = None
    for x in range(x_min, x_max + 1):
        cand = by_x.get(x)
        if cand is not None:
            if cur_best is None or (cand["y"] < cur_best["y"] if lower_is_better else cand["y"] > cur_best["y"]):
                cur_best = cand
                out.append({"x": x, "y": cand["y"], "label": cand["label"]})
            else:
                out.append({"x": x, "y": cur_best["y"], "label": f"{x} {unit}（沿用 {cur_best['x']} {unit} 最优）"})
        elif cur_best is not None:
            out.append({"x": x, "y": cur_best["y"], "label": f"{x} {unit}（沿用 {cur_best['x']} {unit} 最优）"})
    return out


def _export_p0(scen: OperatingScenario) -> Dict[str, Any]:
    res = solve_p0_dispatch(scen)
    return {
        "scenario": scen.to_dict(),
        "baseline": {
            "departures": [float(d) for d in res.baseline.departures],
            "trips": len(res.baseline.departures),
            "mean_wait": _f(res.baseline.mean_wait),
            "total_wait": _f(res.baseline.total_wait),
        },
        "optimal": {
            "departures": [float(d) for d in res.best.departures],
            "trips": len(res.best.departures),
            "mean_wait": _f(res.best.mean_wait),
            "total_wait": _f(res.best.total_wait),
            "regime_label": "peak_concentrated",
        },
        "frontier": _uniform_int_frontier(
            [{"x": len(p.departures), "y": _f(p.mean_wait), "label": f"{len(p.departures)} 班"} for p in res.frontier],
            unit="班",
        ),
        "frontier_axes": {"x": "发车班次 (K)", "y": "平均候车 (min)"},
        "drivers": {"r_peak": 2.13, "h_ratio": 4.0},
    }


def _export_p1(scen: OperatingScenario) -> Dict[str, Any]:
    res = optimize_p1(scen)
    return {
        "scenario": scen.to_dict(),
        "baseline": {
            "departures": [float(d) for d in res.baseline.departures],
            "trips": res.baseline.trips,
            "fleet": res.baseline.fleet_used,
            "mean_wait": _f(res.baseline.mean_wait),
            "total_wait": _f(res.baseline.total_wait),
        },
        "optimal": {
            "departures": [float(d) for d in res.best.departures],
            "trips": res.best.trips,
            "fleet": res.best.fleet_used,
            "mean_wait": _f(res.best.mean_wait),
            "total_wait": _f(res.best.total_wait),
            "lead_shift": res.best.effective_lead_shift,
            "peak_station": res.best.peak_station,
            "peak_offset": float(res.best.peak_station_offset),
            "newell_mean_wait": _f(res.newell_approx.mean_wait),
            "newell_regret_pct": res.newell_regret_pct,
            "regime_label": res.best.regime_label,
        },
        "frontier": _uniform_int_frontier(
            [{"x": s.fleet_used, "y": _f(s.mean_wait), "label": f"{s.fleet_used} 列 / {s.trips} 班"} for s in res.fleet_frontier],
            unit="列",
        ),
        "frontier_axes": {"x": "所需列车数 (列)", "y": "全线平均候车 (min)"},
        "drivers": res.dimensionless_drivers,
    }


def _export_p2(scen: OperatingScenario) -> Dict[str, Any]:
    res = optimize_p2(scen)
    def _ser(s: Any) -> Dict[str, Any]:
        return {
            "main_headway": float(s.main_headway),
            "main_phase": float(s.main_phase),
            "layover_end": float(s.layover_end),
            "run_supplements": {k: float(v) for k, v in s.run_supplements.items()},
            "turnaround_time": _f(s.turnaround_time),
            "fleet_main": s.fleet_main,
            "fleet_slack": _f(s.fleet_slack),
            "tph_per_dir": _f(s.tph_per_dir),
            "total_objective": _f(s.total_objective),
            "weighted_transfer_wait": _f(s.weighted_transfer_wait),
            "through_ride_penalty": _f(s.through_ride_penalty),
            "entry_wait_cost": _f(s.entry_wait_cost),
            "regime_label": s.regime_label,
            "flows": [
                {
                    "id": f.flow_id,
                    "hub": f.hub,
                    "from": f"{f.from_line}{f.from_dir}",
                    "to": f"{f.to_line}{f.to_dir}",
                    "weight": float(f.weight),
                    "mean_wait": _f(f.mean_wait),
                    "p90_wait": _f(f.p90_wait),
                    "max_wait": _f(f.max_wait),
                }
                for f in s.flow_breakdown
            ],
        }
    by_h: Dict[str, Any] = {}
    for cand in res.by_headway:
        hk = str(int(cand.main_headway)) if cand.main_headway.denominator == 1 else str(float(cand.main_headway))
        prev = by_h.get(hk)
        if prev is None or cand.total_objective < prev.total_objective:
            by_h[hk] = cand
    return {
        "scenario": scen.to_dict(),
        "baseline": _ser(res.baseline),
        "optimal": _ser(res.best),
        "optimal_by_headway": {hk: _ser(sol) for hk, sol in by_h.items()},
        "frontier": _uniform_int_frontier(
            [{"x": s.fleet_main, "y": _f(s.total_objective), "label": f"{s.fleet_main} 列 (h={float(s.main_headway):g})"} for s in res.fleet_frontier],
            unit="列",
        ),
        "frontier_axes": {"x": "占用车底数 (列)", "y": "换乘与出行总耗时"},
        "drivers": res.dimensionless_drivers,
    }


def _export_p3(scen: OperatingScenario) -> Dict[str, Any]:
    res = optimize_p3(scen)
    def _ser(s: Any) -> Dict[str, Any]:
        return {
            "turnback_station": s.turnback_station,
            "turnback_stations": list(s.turnback_stations),
            "cycle_period": float(s.cycle_period),
            "k_full": s.k_full,
            "k_short": s.k_short,
            "pattern_trips": dict(s.pattern_trips),
            "offset_short": float(s.offset_short),
            "layover_short_end": float(s.layover_short_end),
            "regime_label": s.regime_label,
            "fleet_independent": s.fleet.fleet_independent,
            "fleet_pooled": s.fleet.fleet_pooled,
            "fleet_active": s.fleet.active_fleet,
            "overlap_tph": _f(s.overlap_tph),
            "outer_tph": _f(s.outer_tph),
            "overlap_cv_fwd": round(s.overlap_cv_fwd, 6),
            "overlap_cv_bwd": round(s.overlap_cv_bwd, 6),
            "mean_generalized": _f(s.mean_generalized),
            "groups": [
                {
                    "name": g.group_name,
                    "share": round(g.demand_share, 4),
                    "mean_wait": _f(g.mean_wait),
                    "p90_wait": _f(g.p90_wait),
                    "max_wait": _f(g.max_wait),
                    "mean_ride": _f(g.mean_ride),
                    "mean_generalized": _f(g.mean_generalized),
                }
                for g in s.groups
            ],
        }
    return {
        "scenario": scen.to_dict(),
        "baseline": _ser(res.baseline),
        "optimal": _ser(res.best),
        "frontier": _uniform_int_frontier(
            [{"x": s.fleet.active_fleet, "y": _f(s.mean_generalized), "label": f"{s.fleet.active_fleet} 列 ({s.regime_label})"} for s in res.fleet_frontier],
            unit="列",
        ),
        "frontier_axes": {"x": "总车底数 (列)", "y": "平均广义时间 (min)"},
        "drivers": res.dimensionless_drivers,
    }


def _export_p4(scen: OperatingScenario) -> Dict[str, Any]:
    res = optimize_p4(scen)
    def _ser(s: Any) -> Dict[str, Any]:
        return {
            "cycle_period": float(s.cycle_period),
            "active_patterns": list(s.active_patterns),
            "pattern_trips": dict(s.pattern_trips),
            "trunk_interleaving": list(s.trunk_interleaving),
            "pattern_departures": {k: [float(v) for v in vs] for k, vs in s.pattern_departures.items()},
            "branch_layovers": {k: float(v) for k, v in s.branch_layovers.items()},
            "regime_label": s.regime_label,
            "fleet_independent": s.fleet.fleet_independent,
            "fleet_pooled": s.fleet.fleet_pooled,
            "fleet_active": s.fleet.active_fleet,
            "trunk_core_tph": _f(s.trunk_core_tph),
            "trunk_outer_tph": _f(s.trunk_outer_tph),
            "primary_tph": _f(s.primary_tph),
            "secondary_tph": _f(s.secondary_tph),
            "trunk_core_cv_fwd": round(s.trunk_core_cv_fwd, 6),
            "min_junction_gap_fwd": _f(s.min_junction_gap_fwd),
            "min_junction_gap_bwd": _f(s.min_junction_gap_bwd),
            "mean_generalized": _f(s.mean_generalized),
            "junction_turnback_enabled": s.junction_turnback_enabled,
            "groups": [
                {
                    "name": g.group_name,
                    "share": round(g.demand_share, 4),
                    "mean_wait": _f(g.mean_wait),
                    "p90_wait": _f(g.p90_wait),
                    "max_wait": _f(g.max_wait),
                    "mean_ride": _f(g.mean_ride),
                    "mean_generalized": _f(g.mean_generalized),
                    "transfer_share": _f(g.transfer_share),
                }
                for g in s.groups
            ],
        }
    cands_sorted = sorted(res.all_candidates, key=lambda s: (s.mean_generalized, s.fleet.active_fleet))
    # Keep best feasible candidate per (fleet_active, round(trunk_core_tph)) bucket so constraint tightening finds exact optima
    bucketed_p4: Dict[tuple, Any] = {}
    for s in cands_sorted:
        bk = (s.fleet.active_fleet, round(float(s.trunk_core_tph), 1))
        if bk not in bucketed_p4:
            bucketed_p4[bk] = _ser(s)
    return {
        "scenario": scen.to_dict(),
        "baseline": _ser(res.baseline),
        "optimal": _ser(res.best),
        "candidates": list(bucketed_p4.values()),
        "frontier": _uniform_int_frontier(
            [{"x": s.fleet.active_fleet, "y": _f(s.mean_generalized), "label": f"{s.fleet.active_fleet} 列 ({s.regime_label})"} for s in res.fleet_frontier],
            unit="列",
        ),
        "frontier_axes": {"x": "总车底数 (列)", "y": "平均广义时间 (min)"},
        "drivers": res.dimensionless_drivers,
    }


def _export_p5(scen: OperatingScenario) -> Dict[str, Any]:
    res = optimize_p5(scen)
    def _ser(s: Any) -> Dict[str, Any]:
        return {
            "dep_fwd": float(s.dep_fwd),
            "dep_bwd": float(s.dep_bwd),
            "extra_holds_fwd": {k: float(v) for k, v in s.extra_holds_fwd.items()},
            "extra_holds_bwd": {k: float(v) for k, v in s.extra_holds_bwd.items()},
            "terminal_arr_fwd": _f(s.terminal_arr_fwd),
            "terminal_arr_bwd": _f(s.terminal_arr_bwd),
            "curfew": float(s.curfew),
            "curfew_slack": _f(s.curfew_slack),
            "reached_weight": float(s.reached_weight),
            "total_weight": float(s.total_weight),
            "reach_rate": _f(s.reach_rate),
            "dep_shift": _f(s.dep_shift),
            "extra_hold_sum": _f(s.extra_hold_sum),
            "net_score": _f(s.net_score),
            "regime_label": s.regime_label,
            "flows": [
                {
                    "id": f.flow_id,
                    "hub": f.hub,
                    "from": f"{f.from_line}{f.from_dir}",
                    "to": f"{f.to_line}{f.to_dir}",
                    "weight": float(f.weight),
                    "connected": f.connected,
                    "margin": _f(f.transfer_margin),
                }
                for f in s.flow_results
            ],
        }
    by_curfew: Dict[str, Any] = {}
    for half_c in range(60, 89):  # 30.0 .. 44.0 step 0.5
        c_val = Fraction(half_c, 2)
        d_c = scen.to_dict()
        d_c["optimization"]["constraints"]["maintenance_curfew"] = float(c_val)
        try:
            r_c = optimize_p5(OperatingScenario.from_dict(d_c))
            by_curfew[f"{float(c_val):.1f}"] = _ser(r_c.best)
        except Exception:
            pass
    # Uniform 1-min integer curfew curve from 30..44 using net_score
    uniform_p5_curve = [
        {
            "x": c_int,
            "y": by_curfew[f"{float(c_int):.1f}"]["net_score"],
            "label": f"天窗 +{c_int}m · 可达 {int(by_curfew[f'{float(c_int):.1f}']['reached_weight'])} 人",
        }
        for c_int in range(30, 45)
        if f"{float(c_int):.1f}" in by_curfew
    ]
    return {
        "scenario": scen.to_dict(),
        "baseline": _ser(res.baseline),
        "optimal": _ser(res.best),
        "optimal_by_curfew": by_curfew,
        "frontier": uniform_p5_curve,
        "frontier_axes": {"x": "维修天窗截止时刻 (+min)", "y": "末班综合得分"},
        "drivers": res.dimensionless_drivers,
    }


def _export_p6(scen: OperatingScenario) -> Dict[str, Any]:
    res = optimize_p6(scen)
    def _ser(s: Any) -> Dict[str, Any]:
        return {
            "phase": float(s.phase),
            "hold_cap": float(s.hold_cap),
            "expected_total_cost": _f(s.expected_total_cost),
            "expected_transfer_wait": _f(s.expected_transfer_wait),
            "expected_transfer_cost": _f(s.expected_transfer_cost),
            "expected_onboard_cost": _f(s.expected_onboard_cost),
            "expected_downstream_cost": _f(s.expected_downstream_cost),
            "expected_hold": _f(s.expected_hold),
            "catch_probability": _f(s.catch_probability),
            "regime_label": s.regime_label,
        }
    return {
        "scenario": scen.to_dict(),
        "baseline": _ser(res.baseline),
        "optimal": _ser(res.best),
        "rule_f5_cap": float(res.rule_f5_cap),
        "rule_f5_regret_pct": res.rule_f5_regret_pct,
        "frontier": [
            {"x": _f(s.expected_hold), "y": _f(s.expected_transfer_wait), "label": f"ph={float(s.phase):g}, cap={float(s.hold_cap):g}"}
            for s in res.hold_frontier
        ],
        "frontier_axes": {"x": "期望晚发时长 (min)", "y": "换乘平均等待 (min)"},
        "drivers": res.dimensionless_drivers,
    }


def _export_p7(scen: OperatingScenario) -> Dict[str, Any]:
    res = optimize_p7(scen, bidirectional=False)
    res_bi = optimize_p7(scen, bidirectional=True)
    def _ser(s: Any) -> Dict[str, Any]:
        return {
            "express_stops": list(s.express_stops),
            "cycle_period": float(s.cycle_period),
            "k_express": s.k_express,
            "k_local": s.k_local,
            "express_offset": float(s.express_offset),
            "local_overtake_dwell": {k: float(v) for k, v in s.local_overtake_dwell.items()},
            "local_departures": [float(d) for d in s.local_departures],
            "max_local_gap": float(s.max_local_gap),
            "overtake_counts": dict(s.overtake_counts),
            "bidirectional": bool(s.bidirectional),
            "exp_turnback_extra": float(s.exp_turnback_extra),
            "loc_turnback_extra": float(s.loc_turnback_extra),
            "overtaking_occurred": s.overtaking_occurred,
            "regime_label": s.regime_label,
            "fleet_independent": s.fleet.fleet_independent,
            "fleet_pooled": s.fleet.fleet_pooled,
            "fleet_active": s.fleet.active_fleet,
            "mean_generalized": _f(s.mean_generalized),
            "groups": [
                {
                    "name": g.group_name,
                    "share": round(g.demand_share, 4),
                    "mean_wait": _f(g.mean_wait),
                    "mean_ride": _f(g.mean_ride),
                    "mean_generalized": _f(g.mean_generalized),
                }
                for g in s.groups
            ],
        }
    def _bucket_p7(cands: Any) -> List[Dict[str, Any]]:
        ordered = sorted(cands, key=lambda s: (s.mean_generalized, s.fleet.active_fleet))
        out_b: Dict[tuple, Dict[str, Any]] = {}
        for s in ordered:
            tph = round(float(60 * (s.k_express + s.k_local) / s.cycle_period), 1)
            bk = (s.fleet.active_fleet, tph, float(s.max_local_gap))
            if bk not in out_b:
                out_b[bk] = _ser(s)
        return list(out_b.values())

    return {
        "scenario": scen.to_dict(),
        "baseline": _ser(res.baseline),
        "optimal": _ser(res.best),
        "optimal_bidirectional": _ser(res_bi.best),
        "candidates": _bucket_p7(res.all_candidates),
        "candidates_bidirectional": _bucket_p7(res_bi.all_candidates),
        "frontier": _uniform_int_frontier(
            [{"x": s.fleet.active_fleet, "y": _f(s.mean_generalized), "label": f"{s.fleet.active_fleet} 列 ({s.regime_label})"} for s in res.fleet_frontier],
            unit="列",
        ),
        "frontier_axes": {"x": "总车底数 (列)", "y": "人均综合耗时 (min)"},
        "drivers": res.dimensionless_drivers,
    }


def export_all_web_bundles() -> Path:
    root = Path(__file__).resolve().parents[2]
    bdir = root / "scenarios" / "benchmarks"
    out_dir = bdir / "bundles"
    out_dir.mkdir(parents=True, exist_ok=True)

    specs = [
        ("p0_peak_ramp", "p0_peak_ramp.json", _export_p0),
        ("p1_line_ramp", "p1_line_ramp.json", _export_p1),
        ("p2_dual_hub_sync", "p2_dual_hub_sync.json", _export_p2),
        ("p3_short_turn", "p3_short_turn.json", _export_p3),
        ("p3_diametral_short_turn", "p3_diametral_short_turn.json", _export_p3),
        ("p4_y_branch_mode1", "p4_y_branch_mode1.json", _export_p4),
        ("p4_y_branch_mode2", "p4_y_branch_mode2.json", _export_p4),
        ("p5_last_train_curfew", "p5_last_train_curfew.json", _export_p5),
        ("p6_holding_full_cost", "p6_holding_full_cost.json", _export_p6),
        ("p7_express_local", "p7_express_local.json", _export_p7),
    ]

    catalog: Dict[str, Any] = {"scenarios": {}, "analyses": {}, "laws": {}}
    for sid, fname, fn in specs:
        scen = OperatingScenario.from_file(bdir / fname)
        catalog["scenarios"][sid] = fn(scen)

    # Attach precomputed analysis bundles if present
    for key, fname in (("P2", "p2_bundle.json"), ("P6", "p6_bundle.json")):
        p = out_dir / fname
        if p.exists():
            catalog["analyses"][key] = json.loads(p.read_text(encoding="utf-8"))
    laws_path = out_dir / "laws_f1_f6_verification.json"
    if laws_path.exists():
        raw_laws = json.loads(laws_path.read_text(encoding="utf-8"))
        plain_summaries = {
            "F1": "两条不同间隔线路在换乘站衔接时，无论怎样调整发车时刻，平均等车时间都存在无法消除的最小底线，由两线间隔的最大公约数决定。",
            "F2": "车底数按整数阶梯跳变：只要整圈周转时间未跨过下一档上限，增加折返停留或微调速度都不会多占车底；一旦越界就会突然多出 1 列。",
            "F3": "同样平均发车间隔下，发车越不均匀，乘客平均等车越长；交错排布大小交路与支线班次使共线段均匀，可明显缩短核心段候车。",
            "F4": "早高峰加密应按客流到达率的平方根比例调整发车密度，且始发站须按到达高峰大站的行车时间提前加车。",
            "F5": "列车晚点时，接驳车等候上限取决于换乘人数与车上、下游乘客的权衡；若能提前获知晚点时长再决定等或走，几乎不产生误判损失。",
            "F6": "Y 形分叉站若允许折返，可在车底紧张时改开辅支穿梭车，把省下的列车投入干线核心段，降低全线人均出行耗时。",
        }
        for lid, obj in raw_laws.items():
            if lid in plain_summaries:
                obj["summary"] = plain_summaries[lid]
        catalog["laws"] = raw_laws

    out_path = out_dir / "web_catalog.json"
    out_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return out_path


if __name__ == "__main__":
    p = export_all_web_bundles()
    print("Exported:", p, "size=", p.stat().st_size)
