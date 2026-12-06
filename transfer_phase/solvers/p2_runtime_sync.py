"""P2 solver: Run-time supplements, bidirectional layover coupling, and multi-hub sync.

Supports:
1. Exact piecewise-linear breakpoint / granularity optimization under physical direction coupling
   and integer fleet constraints (N_A = ceil(C_A / h_A) <= N_max).
2. Optional SciPy HiGHS MILP (PESP formulation) cross-verification when SciPy is installed.
"""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
import math
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from ..eval.periodic_transfer import TransferWaitMetrics, exact_two_line_transfer_wait, frac_gcd
from ..eval.physics import PatternKinematics, compute_pattern_kinematics
from ..schema.types import ExternalLineSpec, OperatingScenario, TransferFlowSpec, parse_time


@dataclass(frozen=True)
class P2FlowBreakdown:
    flow_id: str
    hub: str
    from_line: str
    from_dir: str
    to_line: str
    to_dir: str
    weight: Fraction
    mean_wait: Fraction
    p90_wait: Fraction
    max_wait: Fraction
    target_hit_rate: Optional[Fraction]


@dataclass(frozen=True)
class P2Solution:
    main_headway: Fraction
    main_phase: Fraction
    external_headways: Dict[str, Fraction]
    external_phases: Dict[str, Fraction]
    layover_end: Fraction
    layover_start: Fraction
    run_supplements: Dict[str, Fraction]
    turnaround_time: Fraction
    fleet_main: int
    fleet_slack: Fraction
    tph_per_dir: Fraction
    total_objective: Fraction
    weighted_transfer_wait: Fraction
    through_ride_penalty: Fraction
    entry_wait_cost: Fraction
    flow_breakdown: Tuple[P2FlowBreakdown, ...]
    regime_label: str
    feasible: bool


@dataclass(frozen=True)
class P2OptimizationResult:
    best: P2Solution
    baseline: P2Solution
    fleet_frontier: Tuple[P2Solution, ...]
    by_headway: Tuple[P2Solution, ...]
    dimensionless_drivers: Dict[str, float]


def _get_ext_call_offset(ext: ExternalLineSpec, station: str, direction: str, is_arrival: bool) -> Fraction:
    for c in ext.hub_calls:
        if c.station == station and c.direction == direction:
            return c.arrival_offset if is_arrival else c.departure_offset
    raise KeyError(f"外线 {ext.id} 缺少在 {station} 方向 {direction} 的停靠定义")


def _walk_for_flow(scenario: OperatingScenario, fl: TransferFlowSpec) -> Fraction:
    if fl.walk_time is not None:
        return fl.walk_time
    for tr in scenario.infrastructure.transfers:
        if (
            tr.hub == fl.hub
            and tr.from_line == fl.from_line
            and tr.from_dir == fl.from_dir
            and tr.to_line == fl.to_line
            and tr.to_dir == fl.to_dir
        ):
            return tr.walk_time
    return Fraction(0)


def _ceil_int(val: Fraction) -> int:
    return int(val.numerator) if val.denominator == 1 else math.ceil(val.numerator / val.denominator)


def _entry_wait_for_headway(h: Fraction, scenario: OperatingScenario) -> Fraction:
    base = h / 2
    arr = scenario.behavior.arrival
    if arr.mode == "mixture" and arr.aware_share > 0:
        return (Fraction(1) - arr.aware_share) * base + arr.aware_share * min(arr.aware_lead_mean, base)
    return base


def _classify_p2_regime(
    sol_supps: Mapping[str, Fraction],
    main_h: Fraction,
    flows: Sequence[P2FlowBreakdown],
    scenario: OperatingScenario,
) -> str:
    if main_h < Fraction(4):
        return "no_sync_gain"
    total_supp = sum(sol_supps.values(), Fraction(0))
    if total_supp > 0:
        return "add_supplement"
    if not flows:
        return "sync_all"
    # Check whether all flows achieve low wait relative to headway (<= h/4 + 0.5)
    thresh = main_h / 4 + Fraction(1, 2)
    high_waits = [f for f in flows if f.mean_wait > thresh]
    if not high_waits:
        return "sync_all"
    # Distinguish hub preference vs direction preference
    hubs = sorted({f.hub for f in flows})
    if len(hubs) >= 2:
        hub_avgs = {}
        for hb in hubs:
            hfs = [f for f in flows if f.hub == hb]
            hub_avgs[hb] = sum(f.mean_wait * f.weight for f in hfs) / max(Fraction(1), sum(f.weight for f in hfs))
        if max(hub_avgs.values()) - min(hub_avgs.values()) > main_h / 5:
            return "favor_major_hub"
    return "favor_major_dir"


def evaluate_p2_solution(
    scenario: OperatingScenario,
    *,
    main_headway: Fraction,
    main_phase: Fraction,
    external_headways: Mapping[str, Fraction],
    external_phases: Mapping[str, Fraction],
    layover_end: Fraction,
    layover_start: Optional[Fraction] = None,
    run_supplements: Optional[Mapping[str, Fraction]] = None,
) -> P2Solution:
    """Exact physically coupled evaluation of a P2 timetable."""
    pat = scenario.service_plan.patterns[0]
    supps = dict(run_supplements or {})
    kin = compute_pattern_kinematics(
        scenario.infrastructure,
        pat,
        run_supplements=supps,
        layover_start=layover_start,
        layover_end=layover_end,
    )
    fleet_main = _ceil_int(kin.turnaround_time / main_headway)
    fleet_slack = Fraction(fleet_main) * main_headway - kin.turnaround_time

    ext_map = {l.id: l for l in scenario.infrastructure.external_lines}
    weights = scenario.optimization.weights
    feasible = True
    max_fleet = scenario.service_plan.fleet.max_trains
    if max_fleet is not None and fleet_main > max_fleet:
        feasible = False

    breakdowns: List[P2FlowBreakdown] = []
    weighted_wait_sum = Fraction(0)
    total_flow_weight = Fraction(0)

    for fl in scenario.demand.transfer_flows:
        walk = _walk_for_flow(scenario, fl)
        fwd_st, bwd_st = kin.station_times(fl.hub, main_phase)
        if fl.from_line == "A":
            ext = ext_map[fl.to_line]
            arr_h = main_headway
            arr_off = fwd_st.arrival if fl.from_dir == "+" else bwd_st.arrival
            dep_h = external_headways[ext.id]
            dep_off = external_phases[ext.id] + _get_ext_call_offset(ext, fl.hub, fl.to_dir, is_arrival=False)
        else:
            ext = ext_map[fl.from_line]
            arr_h = external_headways[ext.id]
            arr_off = external_phases[ext.id] + _get_ext_call_offset(ext, fl.hub, fl.from_dir, is_arrival=True)
            dep_h = main_headway
            dep_off = fwd_st.departure if fl.to_dir == "+" else bwd_st.departure

        metrics = exact_two_line_transfer_wait(arr_h, arr_off, dep_h, dep_off, walk, fl.target_wait)
        if fl.max_wait is not None and metrics.max_wait > fl.max_wait:
            feasible = False
        weighted_wait_sum += fl.weight * metrics.mean_wait
        total_flow_weight += fl.weight
        breakdowns.append(
            P2FlowBreakdown(
                flow_id=fl.id,
                hub=fl.hub,
                from_line=fl.from_line,
                from_dir=fl.from_dir,
                to_line=fl.to_line,
                to_dir=fl.to_dir,
                weight=fl.weight,
                mean_wait=metrics.mean_wait,
                p90_wait=metrics.p90_wait,
                max_wait=metrics.max_wait,
                target_hit_rate=metrics.target_hit_rate,
            )
        )

    # Through-passenger ride time penalty for run supplements
    ride_pen = Fraction(0)
    for edge_key, s_val in supps.items():
        if s_val > 0:
            q_thru = scenario.demand.through_loads.get(edge_key, Fraction(0))
            ride_pen += weights.ride * q_thru * s_val

    # Entry wait for origin boarding passengers on main & external lines
    entry_cost = Fraction(0)
    q_main_entry = scenario.demand.entry_weights.get("A", Fraction(0))
    if q_main_entry > 0:
        entry_cost += weights.wait * q_main_entry * _entry_wait_for_headway(main_headway, scenario)
    for ext_id, ext_h in external_headways.items():
        q_ext = scenario.demand.entry_weights.get(ext_id, Fraction(0))
        if q_ext > 0:
            entry_cost += weights.wait * q_ext * _entry_wait_for_headway(ext_h, scenario)

    total_obj = weights.wait * weighted_wait_sum + ride_pen + entry_cost
    regime = _classify_p2_regime(supps, main_headway, breakdowns, scenario)

    return P2Solution(
        main_headway=main_headway,
        main_phase=main_phase % main_headway,
        external_headways=dict(external_headways),
        external_phases={k: v % external_headways[k] for k, v in external_phases.items()},
        layover_end=layover_end,
        layover_start=kin.layover_start,
        run_supplements=supps,
        turnaround_time=kin.turnaround_time,
        fleet_main=fleet_main,
        fleet_slack=fleet_slack,
        tph_per_dir=Fraction(60) / main_headway,
        total_objective=total_obj,
        weighted_transfer_wait=weighted_wait_sum / total_flow_weight if total_flow_weight > 0 else Fraction(0),
        through_ride_penalty=ride_pen,
        entry_wait_cost=entry_cost,
        flow_breakdown=tuple(breakdowns),
        regime_label=regime,
        feasible=feasible,
    )


def _best_phase_exact_1d(
    terms: Sequence[Tuple[Fraction, Fraction, int, Fraction, Optional[Fraction], Fraction]],
    period: Fraction,
) -> Optional[Tuple[Fraction, Fraction]]:
    """Minimize sum_i w_i * ((s_i * (phi - r_i)) mod g_i) over phi in [0, period).

    Each term is (weight w_i, align_ref r_i, sign s_i in {+1, -1}, g_i, max_u_i or None, const_wait_i).
    Exact breakpoint scan on [0, period) including feasibility interval endpoints.
    Returns (best_phi, best_weighted_wait) or None if infeasible.
    """
    candidates = {Fraction(0)}
    for _w, r, s, g, max_u, _c in terms:
        if max_u is not None and max_u < 0:
            return None
        # Add all alignment points r + k*g in [0, period)
        base = r % g
        k = 0
        while base + k * g < period:
            candidates.add((base + k * g) % period)
            if max_u is not None and max_u < g:
                edge = (base + k * g + s * max_u) % period
                candidates.add(edge)
            k += 1

    best_phi: Optional[Fraction] = None
    best_val: Optional[Fraction] = None
    for phi in sorted(candidates):
        total = Fraction(0)
        ok = True
        for w, r, s, g, max_u, const_w in terms:
            u = (s * (phi - r)) % g
            if max_u is not None and u > max_u:
                ok = False
                break
            total += w * (const_w + u)
        if not ok:
            continue
        if best_val is None or total < best_val or (total == best_val and (best_phi is None or phi < best_phi)):
            best_val = total
            best_phi = phi
    if best_phi is None or best_val is None:
        return None
    return best_phi, best_val


def _inter_hub_edges(scenario: OperatingScenario) -> List[str]:
    """Identify directed segment keys lying between the first and last hub on main pattern A."""
    pat = scenario.service_plan.patterns[0]
    hub_set = {fl.hub for fl in scenario.demand.transfer_flows}
    hub_indices = [i for i, s in enumerate(pat.stops) if s in hub_set]
    if len(hub_indices) < 2:
        return []
    lo, hi = min(hub_indices), max(hub_indices)
    edges: List[str] = []
    for i in range(lo, hi):
        edges.append(f"{pat.stops[i]}-{pat.stops[i+1]}")
    return edges


def _compute_p2_drivers(scenario: OperatingScenario, best: P2Solution) -> Dict[str, float]:
    """Compute dimensionless drivers specified in 02/03 specs."""
    pat = scenario.service_plan.patterns[0]
    kin0 = compute_pattern_kinematics(scenario.infrastructure, pat)
    hub_set = sorted({fl.hub for fl in scenario.demand.transfer_flows}, key=lambda s: pat.stops.index(s))
    h = best.main_headway
    rho = 0.0
    if len(hub_set) >= 2:
        tau_xy = kin0.fwd_call(hub_set[-1]).arrival - kin0.fwd_call(hub_set[0]).departure
        half_h = h / 2
        rem = tau_xy % half_h
        dist = min(rem, half_h - rem)
        rho = float(dist / (h / 4)) if h > 0 else 0.0

    total_xfer = sum((fl.weight for fl in scenario.demand.transfer_flows), Fraction(0))
    inter_edges = _inter_hub_edges(scenario)
    thru_avg = (
        sum((scenario.demand.through_loads.get(e, Fraction(0)) for e in inter_edges), Fraction(0)) / len(inter_edges)
        if inter_edges
        else Fraction(0)
    )
    gamma = float(thru_avg / total_xfer) if total_xfer > 0 else 0.0

    # Hub asymmetry ratio
    hub_weights = []
    for hb in hub_set:
        hub_weights.append(sum((fl.weight for fl in scenario.demand.transfer_flows if fl.hub == hb), Fraction(0)))
    hub_ratio = float(max(hub_weights) / min(hub_weights)) if len(hub_weights) >= 2 and min(hub_weights) > 0 else 1.0

    # Mean gcd / h_A
    ext_hs = list(best.external_headways.values())
    g_ratio = (
        sum(float(frac_gcd(h, eh) / h) for eh in ext_hs) / len(ext_hs)
        if ext_hs
        else 1.0
    )
    slack_ratio = float(best.fleet_slack / h) if h > 0 else 0.0
    return {
        "rho": round(rho, 6),
        "gamma": round(gamma, 6),
        "g_over_h": round(g_ratio, 6),
        "hub_weight_ratio": round(hub_ratio, 6),
        "fleet_slack_ratio": round(slack_ratio, 6),
    }


def optimize_p2(
    scenario: OperatingScenario,
    *,
    supplement_step: Optional[Fraction] = None,
    layover_step: Optional[Fraction] = None,
) -> P2OptimizationResult:
    """Exact physically coupled solver for P2 (headway, phase, layover, inter-hub run supplements)."""
    pat = scenario.service_plan.patterns[0]
    st_map = scenario.infrastructure.station_map()
    min_tb_end = st_map[pat.stops[-1]].min_turnback or Fraction(3)
    min_tb_start = st_map[pat.stops[0]].min_turnback or Fraction(3)
    ps = scenario.service_plan.periodic_structure
    assert ps is not None
    main_headways = ps.cycle_candidates if ps.cycle_candidates else ((ps.cycle_headway,) if ps.cycle_headway else (Fraction(10),))

    ext_lines = scenario.infrastructure.external_lines
    ext_base_h = {l.id: l.baseline_headway for l in ext_lines}
    ext_base_phi = {l.id: l.baseline_phase for l in ext_lines}

    # Baseline evaluation
    base_h = ps.cycle_headway or main_headways[0]
    base_phase = parse_time(scenario.timetable.periodic.get("main_phase", 0), "main_phase")
    base_layover_end = parse_time(scenario.timetable.periodic.get("layover_end", min_tb_end), "layover_end")
    base_supps = {
        k: parse_time(v, f"run_supplements.{k}")
        for k, v in scenario.timetable.periodic.get("run_supplements", {}).items()
    }
    baseline = evaluate_p2_solution(
        scenario,
        main_headway=base_h,
        main_phase=base_phase,
        external_headways=ext_base_h,
        external_phases=ext_base_phi,
        layover_end=base_layover_end,
        layover_start=min_tb_start,
        run_supplements=base_supps,
    )

    dec_vars = set(scenario.optimization.decision_vars)
    allow_supp = "run_supplements" in dec_vars
    allow_layover = "layovers" in dec_vars
    allow_ext_phase = "external_phases" in dec_vars
    gran = scenario.meta.granularity
    s_step = supplement_step or gran
    l_step = layover_step or gran

    inter_edges = _inter_hub_edges(scenario)
    seg_map = scenario.infrastructure.segment_map()

    # Build candidate supplement vectors (distributed symmetrically or on representative inter-hub edge)
    supp_candidates: List[Dict[str, Fraction]] = [{}]
    if allow_supp and inter_edges:
        # Aggregate inter-hub min run and max allowed supplement (<= max_supplement_ratio of inter-hub run)
        # Apply supplement on the first inter-hub edge (or evenly across inter-hub edges); in physical coupling,
        # only total supplement between S_x and S_y affects hub timestamps and through passengers on S_x..S_y.
        total_inter_fwd = sum((seg_map[(e.split("-")[0], e.split("-")[1])][0].min_run_fwd for e in inter_edges), Fraction(0))
        max_ratio = min(seg_map[(e.split("-")[0], e.split("-")[1])][0].max_supplement_ratio for e in inter_edges)
        max_s_total = total_inter_fwd * max_ratio
        # Represent supplement split equally on "+" and "-" directions or independently on "+" / "-"
        first_fwd = inter_edges[0]
        u0, v0 = first_fwd.split("-")
        first_bwd = f"{v0}-{u0}"
        s_grid: List[Fraction] = []
        v = Fraction(0)
        while v <= max_s_total:
            s_grid.append(v)
            v += s_step
        supp_candidates = []
        for sf in s_grid:
            for sb in s_grid:
                d: Dict[str, Fraction] = {}
                if sf > 0:
                    d[first_fwd] = sf
                if sb > 0:
                    d[first_bwd] = sb
                supp_candidates.append(d)

    all_feasible: List[P2Solution] = []
    best_by_headway: List[P2Solution] = []

    for h_main in main_headways:
        best_for_h: Optional[P2Solution] = None
        # Candidate layovers in [min_tb_end, min_tb_end + h_main)
        if allow_layover:
            l_cands: List[Fraction] = []
            lv = min_tb_end
            while lv < min_tb_end + h_main:
                l_cands.append(lv)
                lv += l_step
        else:
            l_cands = [base_layover_end]

        for supps in supp_candidates:
            for l_end in l_cands:
                kin = compute_pattern_kinematics(
                    scenario.infrastructure,
                    pat,
                    run_supplements=supps,
                    layover_start=min_tb_start,
                    layover_end=l_end,
                )
                n_main = _ceil_int(kin.turnaround_time / h_main)
                if scenario.service_plan.fleet.max_trains is not None and n_main > scenario.service_plan.fleet.max_trains:
                    continue

                if allow_ext_phase:
                    # Fix main_phase = 0 (translation invariance) and solve each external line phase exactly
                    main_phi = Fraction(0)
                    ext_phis: Dict[str, Fraction] = {}
                    ok_all = True
                    for ext in ext_lines:
                        eh = ext_base_h[ext.id]
                        g = frac_gcd(h_main, eh)
                        terms = []
                        for fl in scenario.demand.transfer_flows:
                            if fl.from_line != ext.id and fl.to_line != ext.id:
                                continue
                            walk = _walk_for_flow(scenario, fl)
                            fwd_st, bwd_st = kin.station_times(fl.hub, main_phi)
                            if fl.from_line == "A":
                                a = fwd_st.arrival if fl.from_dir == "+" else bwd_st.arrival
                                b = _get_ext_call_offset(ext, fl.hub, fl.to_dir, is_arrival=False)
                                r = a + walk - b
                                s_sign = +1
                                target_h = eh
                            else:
                                a = _get_ext_call_offset(ext, fl.hub, fl.from_dir, is_arrival=True)
                                b = fwd_st.departure if fl.to_dir == "+" else bwd_st.departure
                                r = b - a - walk
                                s_sign = -1
                                target_h = h_main
                            const_w = (target_h - g) / 2
                            max_u = (fl.max_wait - (target_h - g)) if fl.max_wait is not None else None
                            terms.append((fl.weight, r, s_sign, g, max_u, const_w))
                        if not terms:
                            ext_phis[ext.id] = ext.baseline_phase
                            continue
                        res_1d = _best_phase_exact_1d(terms, g)
                        if res_1d is None:
                            ok_all = False
                            break
                        ext_phis[ext.id] = res_1d[0]
                    if not ok_all:
                        continue
                    sol = evaluate_p2_solution(
                        scenario,
                        main_headway=h_main,
                        main_phase=main_phi,
                        external_headways=ext_base_h,
                        external_phases=ext_phis,
                        layover_end=l_end,
                        layover_start=min_tb_start,
                        run_supplements=supps,
                    )
                else:
                    # External phases fixed; solve main_phase exactly over [0, h_main)
                    terms = []
                    ext_map = {l.id: l for l in ext_lines}
                    for fl in scenario.demand.transfer_flows:
                        walk = _walk_for_flow(scenario, fl)
                        fwd0, bwd0 = kin.station_times(fl.hub, Fraction(0))
                        if fl.from_line == "A":
                            ext = ext_map[fl.to_line]
                            eh = ext_base_h[ext.id]
                            g = frac_gcd(h_main, eh)
                            a0 = fwd0.arrival if fl.from_dir == "+" else bwd0.arrival
                            b = ext_base_phi[ext.id] + _get_ext_call_offset(ext, fl.hub, fl.to_dir, is_arrival=False)
                            # wait u = (b - (phi_A + a0) - walk) mod g = (-1)*(phi_A - (b - a0 - walk)) mod g
                            r = b - a0 - walk
                            s_sign = -1
                            target_h = eh
                        else:
                            ext = ext_map[fl.from_line]
                            eh = ext_base_h[ext.id]
                            g = frac_gcd(h_main, eh)
                            a = ext_base_phi[ext.id] + _get_ext_call_offset(ext, fl.hub, fl.from_dir, is_arrival=True)
                            b0 = fwd0.departure if fl.to_dir == "+" else bwd0.departure
                            # wait u = ((phi_A + b0) - a - walk) mod g = (+1)*(phi_A - (a + walk - b0)) mod g
                            r = a + walk - b0
                            s_sign = +1
                            target_h = h_main
                        const_w = (target_h - g) / 2
                        max_u = (fl.max_wait - (target_h - g)) if fl.max_wait is not None else None
                        terms.append((fl.weight, r, s_sign, g, max_u, const_w))
                    res_1d = _best_phase_exact_1d(terms, h_main)
                    if res_1d is None:
                        continue
                    sol = evaluate_p2_solution(
                        scenario,
                        main_headway=h_main,
                        main_phase=res_1d[0],
                        external_headways=ext_base_h,
                        external_phases=ext_base_phi,
                        layover_end=l_end,
                        layover_start=min_tb_start,
                        run_supplements=supps,
                    )

                if not sol.feasible:
                    continue
                all_feasible.append(sol)
                if best_for_h is None or sol.total_objective < best_for_h.total_objective:
                    best_for_h = sol

        if best_for_h is not None:
            best_by_headway.append(best_for_h)

    if not all_feasible:
        raise ValueError("P2 在当前车底或最长等待约束下无可行解")

    # Build fleet Pareto frontier (lowest objective at each fleet level, keep strictly improving)
    by_fleet: Dict[int, P2Solution] = {}
    for sol in all_feasible:
        prev = by_fleet.get(sol.fleet_main)
        if prev is None or sol.total_objective < prev.total_objective:
            by_fleet[sol.fleet_main] = sol
    frontier: List[P2Solution] = []
    best_so_far: Optional[Fraction] = None
    for n in sorted(by_fleet):
        cand = by_fleet[n]
        if best_so_far is None or cand.total_objective < best_so_far:
            frontier.append(cand)
            best_so_far = cand.total_objective

    best = min(all_feasible, key=lambda s: (s.total_objective, s.fleet_main, s.main_headway))
    drivers = _compute_p2_drivers(scenario, best)
    return P2OptimizationResult(
        best=best,
        baseline=baseline,
        fleet_frontier=tuple(frontier),
        by_headway=tuple(best_by_headway),
        dimensionless_drivers=drivers,
    )


def solve_p2_pesp_milp(
    scenario: OperatingScenario,
    main_headway: Fraction,
    *,
    allow_supplement: bool = True,
    allow_layover: bool = True,
) -> Optional[Dict[str, float]]:
    """Cross-verification PESP MILP (SciPy HiGHS) for fixed headways and fixed external phases.

    Continuous decision variables:
        phi_A in [0, h_A), l_end in [l_min, l_min + h_A), s_fwd in [0, s_max], s_bwd in [0, s_max],
        u_f in [0, g_f) for each flow f.
    Integer decision variables:
        p_f in Z (modulo wrap counter per flow f), N_A in Z (fleet count).
    Returns None if SciPy is not installed.
    """
    try:
        import numpy as np
        from scipy.optimize import Bounds, LinearConstraint, milp
    except ImportError:
        return None

    pat = scenario.service_plan.patterns[0]
    st_map = scenario.infrastructure.station_map()
    kin0 = compute_pattern_kinematics(scenario.infrastructure, pat)
    min_tb_end = float(st_map[pat.stops[-1]].min_turnback or Fraction(3))
    min_tb_start = float(st_map[pat.stops[0]].min_turnback or Fraction(3))
    h_a = float(main_headway)

    inter_edges = _inter_hub_edges(scenario)
    seg_map = scenario.infrastructure.segment_map()
    s_max = 0.0
    q_thru_fwd = 0.0
    q_thru_bwd = 0.0
    hub_set = sorted({fl.hub for fl in scenario.demand.transfer_flows}, key=lambda s: pat.stops.index(s))
    first_hub_idx = pat.stops.index(hub_set[0]) if hub_set else 0
    last_hub_idx = pat.stops.index(hub_set[-1]) if hub_set else 0
    if allow_supplement and inter_edges:
        total_inter = sum(float(seg_map[(e.split("-")[0], e.split("-")[1])][0].min_run_fwd) for e in inter_edges)
        max_ratio = min(float(seg_map[(e.split("-")[0], e.split("-")[1])][0].max_supplement_ratio) for e in inter_edges)
        s_max = total_inter * max_ratio
        u0, v0 = inter_edges[0].split("-")
        q_thru_fwd = float(scenario.demand.through_loads.get(f"{u0}-{v0}", Fraction(0)))
        q_thru_bwd = float(scenario.demand.through_loads.get(f"{v0}-{u0}", Fraction(0)))

    flows = scenario.demand.transfer_flows
    nf = len(flows)
    # Variables: [0: phi_A, 1: l_end, 2: s_fwd, 3: s_bwd, 4..4+nf-1: u_f, 4+nf..4+2*nf-1: p_f, 4+2*nf: N_A]
    n_vars = 4 + 2 * nf + 1
    c = np.zeros(n_vars)
    integrality = np.zeros(n_vars, dtype=int)
    lb = np.zeros(n_vars)
    ub = np.full(n_vars, np.inf)

    lb[0], ub[0] = 0.0, h_a
    lb[1], ub[1] = min_tb_end, (min_tb_end + h_a) if allow_layover else min_tb_end
    lb[2], ub[2] = 0.0, s_max if allow_supplement else 0.0
    lb[3], ub[3] = 0.0, s_max if allow_supplement else 0.0

    w_wait = float(scenario.optimization.weights.wait)
    w_ride = float(scenario.optimization.weights.ride)
    c[2] = w_ride * q_thru_fwd
    c[3] = w_ride * q_thru_bwd

    ext_map = {l.id: l for l in scenario.infrastructure.external_lines}
    const_obj = 0.0
    # Entry wait constant for fixed headways
    q_main_entry = float(scenario.demand.entry_weights.get("A", Fraction(0)))
    if q_main_entry > 0:
        const_obj += w_wait * q_main_entry * float(_entry_wait_for_headway(main_headway, scenario))
    for ext in scenario.infrastructure.external_lines:
        qe = float(scenario.demand.entry_weights.get(ext.id, Fraction(0)))
        if qe > 0:
            const_obj += w_wait * qe * float(_entry_wait_for_headway(ext.baseline_headway, scenario))

    rows_A = []
    rows_lb = []
    rows_ub = []

    for idx, fl in enumerate(flows):
        u_col = 4 + idx
        p_col = 4 + nf + idx
        walk = float(_walk_for_flow(scenario, fl))
        ext = ext_map[fl.to_line if fl.from_line == "A" else fl.from_line]
        eh = float(ext.baseline_headway)
        g = float(frac_gcd(main_headway, ext.baseline_headway))
        target_h = eh if fl.from_line == "A" else h_a
        const_obj += w_wait * float(fl.weight) * (target_h - g) / 2.0

        c[u_col] = w_wait * float(fl.weight)
        lb[u_col] = 0.0
        max_u = (float(fl.max_wait) - (target_h - g)) if fl.max_wait is not None else g
        if max_u < 0:
            return None
        ub[u_col] = min(g - 1e-9, max_u)
        integrality[p_col] = 1
        lb[p_col], ub[p_col] = -100, 100

        # Station timestamp linear expression in (phi_A, l_end, s_fwd, s_bwd):
        # For hub at index h_idx:
        #   fwd(h_idx) = phi_A + fwd0(h_idx) + (s_fwd if h_idx > first_hub_idx else 0)
        #   bwd(h_idx) = phi_A + fwd_total0 + s_fwd + l_end + bwd0(h_idx) + (s_bwd if h_idx < last_hub_idx else 0)
        h_idx = pat.stops.index(fl.hub)
        row = np.zeros(n_vars)
        fwd_c = kin0.fwd_call(fl.hub)
        bwd_c = kin0.bwd_call(fl.hub)
        fwd_tot = float(kin0.fwd_run_total)

        if fl.from_line == "A":
            ext_dep = float(ext.baseline_phase + _get_ext_call_offset(ext, fl.hub, fl.to_dir, is_arrival=False))
            # u_f = ext_dep - (main_arr + walk) + g * p_f  =>  u_f + main_arr - g*p_f = ext_dep - walk
            row[u_col] = 1.0
            row[p_col] = -g
            row[0] = 1.0  # + phi_A
            if fl.from_dir == "+":
                base_main = float(fwd_c.arrival)
                if h_idx > first_hub_idx:
                    row[2] = 1.0
            else:
                base_main = fwd_tot + float(bwd_c.arrival)
                row[1] = 1.0
                row[2] = 1.0
                if h_idx < last_hub_idx:
                    row[3] = 1.0
            rhs = ext_dep - walk - base_main
            rows_A.append(row)
            rows_lb.append(rhs)
            rows_ub.append(rhs)
        else:
            ext_arr = float(ext.baseline_phase + _get_ext_call_offset(ext, fl.hub, fl.from_dir, is_arrival=True))
            # u_f = main_dep - (ext_arr + walk) + g * p_f  =>  u_f - main_dep - g*p_f = -(ext_arr + walk)
            row[u_col] = 1.0
            row[p_col] = -g
            row[0] = -1.0  # - phi_A
            if fl.to_dir == "+":
                base_main = float(fwd_c.departure)
                if h_idx > first_hub_idx:
                    row[2] = -1.0
            else:
                base_main = fwd_tot + float(bwd_c.departure)
                row[1] = -1.0
                row[2] = -1.0
                if h_idx < last_hub_idx:
                    row[3] = -1.0
            rhs = base_main - (ext_arr + walk)
            rows_A.append(row)
            rows_lb.append(rhs)
            rows_ub.append(rhs)

    # Fleet constraint: h_a * N_A - l_end - s_fwd - s_bwd >= fwd_tot + bwd_tot + min_tb_start
    n_col = 4 + 2 * nf
    integrality[n_col] = 1
    lb[n_col] = 1
    max_fl = scenario.service_plan.fleet.max_trains
    ub[n_col] = float(max_fl) if max_fl is not None else 200.0
    c[n_col] = 1e-6  # tie-breaker: prefer minimum fleet among equal-objective schedules
    row_fl = np.zeros(n_vars)
    row_fl[n_col] = h_a
    row_fl[1] = -1.0
    row_fl[2] = -1.0
    row_fl[3] = -1.0
    rows_A.append(row_fl)
    rows_lb.append(float(kin0.fwd_run_total + kin0.bwd_run_total) + min_tb_start)
    rows_ub.append(np.inf)

    res = milp(
        c=c,
        integrality=integrality,
        bounds=Bounds(lb, ub),
        constraints=LinearConstraint(np.array(rows_A), rows_lb, rows_ub),
    )
    if not res.success:
        return None
    x = res.x
    return {
        "objective": float(res.fun - 1e-6 * round(x[n_col]) + const_obj),
        "main_phase": float(x[0]),
        "layover_end": float(x[1]),
        "s_fwd": float(x[2]),
        "s_bwd": float(x[3]),
        "fleet_main": int(round(x[n_col])),
    }
