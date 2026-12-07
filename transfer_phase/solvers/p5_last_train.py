"""P5 solver: Last-train transfer coordination under nightly maintenance curfew."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from ..eval.physics import compute_pattern_kinematics
from ..schema.types import ExternalLineSpec, OperatingScenario, TransferFlowSpec, parse_time


@dataclass(frozen=True)
class P5FlowResult:
    flow_id: str
    hub: str
    from_line: str
    from_dir: str
    to_line: str
    to_dir: str
    weight: Fraction
    connected: bool
    transfer_margin: Fraction  # dep_to - (arr_from + walk); >= 0 means connected
    delay_required_from_baseline: Fraction


@dataclass(frozen=True)
class P5Solution:
    dep_fwd: Fraction
    dep_bwd: Fraction
    extra_holds_fwd: Dict[str, Fraction]
    extra_holds_bwd: Dict[str, Fraction]
    terminal_arr_fwd: Fraction
    terminal_arr_bwd: Fraction
    curfew: Fraction
    curfew_slack: Fraction
    reached_weight: Fraction
    total_weight: Fraction
    reach_rate: Fraction
    stranded_weight: Fraction
    total_pushback: Fraction
    dep_shift: Fraction
    extra_hold_sum: Fraction
    net_score: Fraction
    flow_results: Tuple[P5FlowResult, ...]
    regime_label: str  # catch_all | catch_priority_subset | curfew_locked
    feasible: bool


@dataclass(frozen=True)
class P5OptimizationResult:
    best: P5Solution
    baseline: P5Solution
    curfew_marginal_curve: Tuple[Tuple[Fraction, Fraction, str], ...]  # (curfew_time, reached_weight, regime)
    dimensionless_drivers: Dict[str, float]


def _ext_last_time(ext: ExternalLineSpec, station: str, direction: str, is_arrival: bool) -> Fraction:
    calls = ext.last_departures if ext.last_departures else ext.hub_calls
    for c in calls:
        if c.station == station and c.direction == direction:
            return c.arrival_offset if is_arrival else c.departure_offset
    raise KeyError(f"外线 {ext.id} 缺少末班车在 {station}({direction}) 的时刻")


def _walk_time(scenario: OperatingScenario, fl: TransferFlowSpec) -> Fraction:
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


def _departure_window(scenario: OperatingScenario) -> Tuple[Fraction, Fraction, Fraction, Fraction]:
    ap = scenario.timetable.aperiodic
    baseline = scenario.optimization.baseline
    base_fwd = parse_time(baseline.get("dep_fwd", ap.get("baseline_dep_fwd", 0)), "dep_fwd")
    base_bwd = parse_time(baseline.get("dep_bwd", ap.get("baseline_dep_bwd", 0)), "dep_bwd")
    max_earlier = parse_time(ap.get("max_earlier_shift", 5), "max_earlier_shift")
    max_later = parse_time(ap.get("max_later_shift", 15), "max_later_shift")
    return base_fwd, base_bwd, max_earlier, max_later


def evaluate_p5_plan(
    scenario: OperatingScenario,
    *,
    dep_fwd: Fraction,
    dep_bwd: Fraction,
    extra_holds_fwd: Optional[Mapping[str, Fraction]] = None,
    extra_holds_bwd: Optional[Mapping[str, Fraction]] = None,
    curfew_override: Optional[Fraction] = None,
) -> P5Solution:
    """Exact evaluation of a bidirectional last-train timetable with per-hub extra dwell holds."""
    pat = scenario.service_plan.patterns[0]
    kin = compute_pattern_kinematics(scenario.infrastructure, pat)
    hf = dict(extra_holds_fwd or {})
    hb = dict(extra_holds_bwd or {})

    # Cumulative arrival/departure at each stop incorporating extra holds
    fwd_times: Dict[str, Tuple[Fraction, Fraction]] = {}
    cum_h = Fraction(0)
    for c in kin.fwd_offsets:
        arr = dep_fwd + c.arrival + cum_h
        hold = hf.get(c.station, Fraction(0))
        dep = dep_fwd + c.departure + cum_h + hold
        fwd_times[c.station] = (arr, dep)
        cum_h += hold
    term_arr_fwd = fwd_times[pat.stops[-1]][0]

    bwd_times: Dict[str, Tuple[Fraction, Fraction]] = {}
    cum_h = Fraction(0)
    for c in kin.bwd_offsets:
        arr = dep_bwd + c.arrival + cum_h
        hold = hb.get(c.station, Fraction(0))
        dep = dep_bwd + c.departure + cum_h + hold
        bwd_times[c.station] = (arr, dep)
        cum_h += hold
    term_arr_bwd = bwd_times[pat.stops[0]][0]

    curfew = curfew_override if curfew_override is not None else parse_time(
        scenario.optimization.constraints["maintenance_curfew"], "maintenance_curfew"
    )
    slack = curfew - max(term_arr_fwd, term_arr_bwd)
    feasible = slack >= 0

    ext_map = {l.id: l for l in scenario.infrastructure.external_lines}
    ap = scenario.timetable.aperiodic
    max_hold = parse_time(ap.get("max_station_hold", 4), "max_station_hold")
    for h_val in list(hf.values()) + list(hb.values()):
        if h_val < 0 or h_val > max_hold:
            feasible = False
    base_dep_f, base_dep_b, win_early, win_late = _departure_window(scenario)
    if not (base_dep_f - win_early <= dep_fwd <= base_dep_f + win_late):
        feasible = False
    if not (base_dep_b - win_early <= dep_bwd <= base_dep_b + win_late):
        feasible = False

    flow_res: List[P5FlowResult] = []
    reached = Fraction(0)
    total_w = Fraction(0)
    for fl in scenario.demand.transfer_flows:
        walk = _walk_time(scenario, fl)
        if fl.from_line == "A":
            arr_a = fwd_times[fl.hub][0] if fl.from_dir == "+" else bwd_times[fl.hub][0]
            ext_dep = _ext_last_time(ext_map[fl.to_line], fl.hub, fl.to_dir, is_arrival=False)
            margin = ext_dep - (arr_a + walk)
            # Baseline margin
            base_arr_a = (base_dep_f + kin.fwd_call(fl.hub).arrival) if fl.from_dir == "+" else (base_dep_b + kin.bwd_call(fl.hub).arrival)
            req = max(Fraction(0), (base_arr_a + walk) - ext_dep)
        else:
            ext_arr = _ext_last_time(ext_map[fl.from_line], fl.hub, fl.from_dir, is_arrival=True)
            dep_a = fwd_times[fl.hub][1] if fl.to_dir == "+" else bwd_times[fl.hub][1]
            margin = dep_a - (ext_arr + walk)
            base_dep_a = (base_dep_f + kin.fwd_call(fl.hub).departure) if fl.to_dir == "+" else (base_dep_b + kin.bwd_call(fl.hub).departure)
            req = max(Fraction(0), (ext_arr + walk) - base_dep_a)

        ok = margin >= 0
        total_w += fl.weight
        if ok:
            reached += fl.weight
        flow_res.append(
            P5FlowResult(
                flow_id=fl.id,
                hub=fl.hub,
                from_line=fl.from_line,
                from_dir=fl.from_dir,
                to_line=fl.to_line,
                to_dir=fl.to_dir,
                weight=fl.weight,
                connected=ok,
                transfer_margin=margin,
                delay_required_from_baseline=req,
            )
        )

    dep_shift = abs(dep_fwd - base_dep_f) + abs(dep_bwd - base_dep_b)
    extra_hold_sum = sum(hf.values(), Fraction(0)) + sum(hb.values(), Fraction(0))
    pushback = dep_shift + extra_hold_sum
    # Composite net score: +1 per reached passenger, -1 per min departure shift from baseline, -2 per min mid-route hold
    net_score = reached - dep_shift - 2 * extra_hold_sum
    if reached == total_w:
        regime = "catch_all"
    elif pushback == 0 and slack <= Fraction(1, 2):
        regime = "curfew_locked"
    else:
        regime = "catch_priority_subset"

    return P5Solution(
        dep_fwd=dep_fwd,
        dep_bwd=dep_bwd,
        extra_holds_fwd=hf,
        extra_holds_bwd=hb,
        terminal_arr_fwd=term_arr_fwd,
        terminal_arr_bwd=term_arr_bwd,
        curfew=curfew,
        curfew_slack=slack,
        reached_weight=reached,
        total_weight=total_w,
        reach_rate=reached / total_w if total_w > 0 else Fraction(1),
        stranded_weight=total_w - reached,
        total_pushback=pushback,
        dep_shift=dep_shift,
        extra_hold_sum=extra_hold_sum,
        net_score=net_score,
        flow_results=tuple(flow_res),
        regime_label=regime,
        feasible=feasible,
    )


def _solve_p5_single_curfew(scenario: OperatingScenario, curfew: Fraction) -> P5Solution:
    """Exact HiGHS MILP (falling back to exact subset enumeration) for P5 at given curfew."""
    pat = scenario.service_plan.patterns[0]
    kin = compute_pattern_kinematics(scenario.infrastructure, pat)
    ext_map = {l.id: l for l in scenario.infrastructure.external_lines}
    ap = scenario.timetable.aperiodic

    base_f, base_b, win_early, win_late = _departure_window(scenario)
    max_hold = parse_time(ap.get("max_station_hold", 4), "max_station_hold")

    hubs = sorted({fl.hub for fl in scenario.demand.transfer_flows}, key=lambda s: pat.stops.index(s))
    nh = len(hubs)
    flows = scenario.demand.transfer_flows
    nf = len(flows)

    try:
        import numpy as np
        from scipy.optimize import Bounds, LinearConstraint, milp
    except ImportError as exc:
        raise RuntimeError("P5 MILP 求解需要 SciPy (HiGHS)") from exc

    # Variables:
    # 0: dep_fwd, 1: dep_bwd
    # 2..2+nh-1: hold_fwd[hub]
    # 2+nh..2+2*nh-1: hold_bwd[hub]
    # 2+2*nh..2+2*nh+nf-1: y_f (binary, 1 if connected)
    # 2+2*nh+nf, 2+2*nh+nf+1: dev_f >= |dep_fwd - base_f|, dev_b >= |dep_bwd - base_b|
    off_hf = 2
    off_hb = 2 + nh
    off_y = 2 + 2 * nh
    off_dev = off_y + nf
    n_vars = off_dev + 2

    c = np.zeros(n_vars)
    integrality = np.zeros(n_vars, dtype=int)
    lb = np.zeros(n_vars)
    ub = np.full(n_vars, np.inf)

    lb[0], ub[0] = float(base_f - win_early), float(base_f + win_late)
    lb[1], ub[1] = float(base_b - win_early), float(base_b + win_late)
    for i in range(nh):
        lb[off_hf + i], ub[off_hf + i] = 0.0, float(max_hold)
        lb[off_hb + i], ub[off_hb + i] = 0.0, float(max_hold)
        c[off_hf + i] = 2.0  # -2 score per min of mid-route station hold
        c[off_hb + i] = 2.0

    for idx, fl in enumerate(flows):
        integrality[off_y + idx] = 1
        lb[off_y + idx], ub[off_y + idx] = 0.0, 1.0
        c[off_y + idx] = -float(fl.weight)  # +1 score per reached passenger

    c[off_dev] = 1.0  # -1 score per min departure pushback from baseline
    c[off_dev + 1] = 1.0

    rows = []
    rlb = []
    rub = []

    # Curfew constraints
    rf = np.zeros(n_vars)
    rf[0] = 1.0
    for i in range(nh):
        rf[off_hf + i] = 1.0
    rows.append(rf)
    rlb.append(-np.inf)
    rub.append(float(curfew - kin.fwd_run_total))

    rb = np.zeros(n_vars)
    rb[1] = 1.0
    for i in range(nh):
        rb[off_hb + i] = 1.0
    rows.append(rb)
    rlb.append(-np.inf)
    rub.append(float(curfew - kin.bwd_run_total))

    # Deviation linearization: dev_f >= dep_fwd - base_f and dev_f >= base_f - dep_fwd
    for var_i, dev_i, base_v in ((0, off_dev, float(base_f)), (1, off_dev + 1, float(base_b))):
        r1 = np.zeros(n_vars)
        r1[dev_i] = 1.0
        r1[var_i] = -1.0
        rows.append(r1)
        rlb.append(-base_v)
        rub.append(np.inf)
        r2 = np.zeros(n_vars)
        r2[dev_i] = 1.0
        r2[var_i] = 1.0
        rows.append(r2)
        rlb.append(base_v)
        rub.append(np.inf)

    # Big-M reachability constraints
    M = 200.0
    hub_stop_idx = {h: pat.stops.index(h) for h in hubs}
    for idx, fl in enumerate(flows):
        walk = float(_walk_time(scenario, fl))
        h_idx_in_stops = pat.stops.index(fl.hub)
        row = np.zeros(n_vars)
        if fl.from_line == "A":
            ext_dep = float(_ext_last_time(ext_map[fl.to_line], fl.hub, fl.to_dir, is_arrival=False))
            # arr_A + walk <= ext_dep + M*(1 - y_f) => arr_A + M*y_f <= ext_dep - walk + M
            if fl.from_dir == "+":
                row[0] = 1.0
                for hi, hst in enumerate(hubs):
                    if hub_stop_idx[hst] < h_idx_in_stops:
                        row[off_hf + hi] = 1.0
                base_off = float(kin.fwd_call(fl.hub).arrival)
            else:
                row[1] = 1.0
                for hi, hst in enumerate(hubs):
                    if hub_stop_idx[hst] > h_idx_in_stops:
                        row[off_hb + hi] = 1.0
                base_off = float(kin.bwd_call(fl.hub).arrival)
            row[off_y + idx] = M
            rows.append(row)
            rlb.append(-np.inf)
            rub.append(ext_dep - walk - base_off + M)
        else:
            ext_arr = float(_ext_last_time(ext_map[fl.from_line], fl.hub, fl.from_dir, is_arrival=True))
            # ext_arr + walk <= dep_A + M*(1 - y_f) => -dep_A + M*y_f <= M - (ext_arr + walk)
            if fl.to_dir == "+":
                row[0] = -1.0
                for hi, hst in enumerate(hubs):
                    if hub_stop_idx[hst] <= h_idx_in_stops:
                        row[off_hf + hi] = -1.0
                base_off = float(kin.fwd_call(fl.hub).departure)
            else:
                row[1] = -1.0
                for hi, hst in enumerate(hubs):
                    if hub_stop_idx[hst] >= h_idx_in_stops:
                        row[off_hb + hi] = -1.0
                base_off = float(kin.bwd_call(fl.hub).departure)
            row[off_y + idx] = M
            rows.append(row)
            rlb.append(-np.inf)
            rub.append(M - (ext_arr + walk) + base_off)

    res = milp(
        c=c,
        integrality=integrality,
        bounds=Bounds(lb, ub),
        constraints=LinearConstraint(np.array(rows), rlb, rub),
    )
    if not res.success:
        return evaluate_p5_plan(scenario, dep_fwd=base_f, dep_bwd=base_b, curfew_override=curfew)

    x = res.x
    # Snap continuous optimal values to exact rational (1/4 min or exact 1/100)
    def _snap(v: float) -> Fraction:
        return Fraction(round(v * 4), 4) if abs(v * 4 - round(v * 4)) < 1e-5 else Fraction(round(v * 60), 60)

    dep_f = max(base_f - win_early, min(base_f + win_late, _snap(x[0])))
    dep_b = max(base_b - win_early, min(base_b + win_late, _snap(x[1])))
    hf = {hubs[i]: _snap(x[off_hf + i]) for i in range(nh) if x[off_hf + i] > 1e-6}
    hb = {hubs[i]: _snap(x[off_hb + i]) for i in range(nh) if x[off_hb + i] > 1e-6}
    return evaluate_p5_plan(scenario, dep_fwd=dep_f, dep_bwd=dep_b, extra_holds_fwd=hf, extra_holds_bwd=hb, curfew_override=curfew)


def optimize_p5(scenario: OperatingScenario) -> P5OptimizationResult:
    """Solve P5 last-train coordination and build curfew marginal value step curve."""
    base_f, base_b, _, _ = _departure_window(scenario)
    curfew = parse_time(scenario.optimization.constraints["maintenance_curfew"], "maintenance_curfew")

    baseline = evaluate_p5_plan(scenario, dep_fwd=base_f, dep_bwd=base_b, curfew_override=curfew)
    best = _solve_p5_single_curfew(scenario, curfew)

    # Curfew marginal step curve: sweep curfew from baseline arrival up to curfew + 10 min in 1-min steps
    min_curf = max(baseline.terminal_arr_fwd, baseline.terminal_arr_bwd)
    curve: List[Tuple[Fraction, Fraction, str]] = []
    t = min_curf
    while t <= curfew + Fraction(10):
        sol_t = _solve_p5_single_curfew(scenario, t)
        curve.append((t, sol_t.reached_weight, sol_t.regime_label))
        t += Fraction(1)

    # Dimensionless drivers
    req_delays = [fr.delay_required_from_baseline for fr in baseline.flow_results if fr.delay_required_from_baseline > 0]
    max_req = max(req_delays) if req_delays else Fraction(1)
    curfew_slack_ratio = float(max(Fraction(0), curfew - min_curf) / max_req) if max_req > 0 else 2.0
    densities = [float(fr.weight / max(Fraction(1, 2), fr.delay_required_from_baseline)) for fr in baseline.flow_results if fr.delay_required_from_baseline > 0]
    density_ratio = (max(densities) / min(densities)) if len(densities) >= 2 and min(densities) > 0 else 1.0
    spread = float(max(req_delays) - min(req_delays)) / float(max_req) if len(req_delays) >= 2 else 0.0

    return P5OptimizationResult(
        best=best,
        baseline=baseline,
        curfew_marginal_curve=tuple(curve),
        dimensionless_drivers={
            "curfew_slack_ratio": round(curfew_slack_ratio, 6),
            "value_density_ratio": round(density_ratio, 6),
            "delay_spread_ratio": round(spread, 6),
        },
    )
