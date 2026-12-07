"""P1 solver: Full-line time-dependent dispatching with rolling-window FIFO fleet constraints."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
import math
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from ..eval.physics import compute_pattern_kinematics
from ..schema.types import ODBlock, OperatingScenario, parse_time


@dataclass(frozen=True)
class P1Solution:
    departures: Tuple[Fraction, ...]
    trips: int
    fleet_used: int
    total_wait: Fraction
    mean_wait: Fraction
    total_passengers: Fraction
    peak_station: str
    peak_station_offset: Fraction
    effective_lead_shift: float
    regime_label: str  # lead_shift | fleet_pinched | flat_transition
    feasible: bool


@dataclass(frozen=True)
class P1OptimizationResult:
    best: P1Solution
    baseline: P1Solution
    newell_approx: P1Solution
    newell_regret_pct: float
    fleet_frontier: Tuple[P1Solution, ...]
    dimensionless_drivers: Dict[str, float]


def _station_blocks(scenario: OperatingScenario) -> Dict[str, List[Tuple[Fraction, Fraction, Fraction]]]:
    """Group forward OD arrival rates by origin station: st -> [(t_start, t_end, rate)]."""
    pat = scenario.service_plan.patterns[0]
    stops = pat.stops
    idx_map = {s: i for i, s in enumerate(stops)}
    raw: Dict[str, Dict[Tuple[Fraction, Fraction], Fraction]] = {s: {} for s in stops[:-1]}
    for blk in scenario.demand.od_blocks:
        if blk.origin in idx_map and blk.dest in idx_map and idx_map[blk.dest] > idx_map[blk.origin]:
            key = (blk.t_start, blk.t_end)
            raw[blk.origin][key] = raw[blk.origin].get(key, Fraction(0)) + blk.rate

    out: Dict[str, List[Tuple[Fraction, Fraction, Fraction]]] = {}
    for st, interval_map in raw.items():
        if not interval_map:
            continue
        pts = sorted({t for k in interval_map for t in k})
        merged: List[Tuple[Fraction, Fraction, Fraction]] = []
        for a, b in zip(pts, pts[1:]):
            r = sum((rate for (ta, tb), rate in interval_map.items() if ta <= a and tb >= b), Fraction(0))
            if r > 0:
                merged.append((a, b, r))
        if merged:
            out[st] = merged
    return out


def _interval_wait_piecewise(blocks: Sequence[Tuple[Fraction, Fraction, Fraction]], a: Fraction, b: Fraction) -> Tuple[Fraction, Fraction]:
    """Exact total waiting time and passenger count arriving in (a, b] and boarding at b."""
    if b <= a:
        return Fraction(0), Fraction(0)
    wait = Fraction(0)
    pax = Fraction(0)
    for ts, te, rate in blocks:
        lo = max(a, ts)
        hi = min(b, te)
        if hi > lo:
            dur = hi - lo
            cnt = rate * dur
            mid = (lo + hi) / 2
            wait += cnt * (b - mid)
            pax += cnt
    return wait, pax


def _fifo_fleet_used(departures: Sequence[Fraction], turnaround: Fraction) -> int:
    """Exact FIFO fleet needed for aperiodic departures with turnaround C: max count in any (t - C, t]."""
    if not departures:
        return 0
    ordered = sorted(departures)
    peak = 0
    left = 0
    for right, dep in enumerate(ordered):
        while ordered[left] <= dep - turnaround:
            left += 1
        peak = max(peak, right - left + 1)
    return peak


def _shifted_composite_rate(
    st_blocks: Mapping[str, Sequence[Tuple[Fraction, Fraction, Fraction]]],
    offsets: Mapping[str, Fraction],
    t_origin: Fraction,
) -> float:
    """Total arrival rate at origin departure time t_origin, shifted by each station's offset tau_s."""
    total = 0.0
    for st, blocks in st_blocks.items():
        t_st = t_origin + offsets[st]
        for ts, te, rate in blocks:
            if ts <= t_st < te:
                total += float(rate)
                break
    return total


def evaluate_p1_departures(
    scenario: OperatingScenario,
    departures: Sequence[Fraction],
    *,
    st_blocks: Optional[Mapping[str, Sequence[Tuple[Fraction, Fraction, Fraction]]]] = None,
    offsets: Optional[Mapping[str, Fraction]] = None,
    turnaround: Optional[Fraction] = None,
    unconstrained_fleet: Optional[int] = None,
) -> P1Solution:
    """Exact full-line evaluation of origin departure sequence (0 < t_1 < ... < t_K = horizon)."""
    pat = scenario.service_plan.patterns[0]
    kin = compute_pattern_kinematics(scenario.infrastructure, pat)
    off = dict(offsets) if offsets is not None else {s: kin.fwd_call(s).departure for s in pat.stops}
    C = turnaround if turnaround is not None else kin.turnaround_time
    blocks_map = dict(st_blocks) if st_blocks is not None else _station_blocks(scenario)

    ap = scenario.timetable.aperiodic
    h_min = parse_time(ap["min_headway"], "min_headway")
    h_max = parse_time(ap["max_headway"], "max_headway")

    deps = tuple(sorted(departures))
    horizon = scenario.meta.horizon
    prev = Fraction(0)
    feasible = True
    if horizon is not None and (not deps or deps[-1] != horizon):
        feasible = False
    total_w = Fraction(0)
    total_q = Fraction(0)
    for d in deps:
        gap = d - prev
        if gap < h_min or gap > h_max:
            feasible = False
        for st, blks in blocks_map.items():
            tau = off[st]
            w, q = _interval_wait_piecewise(blks, prev + tau, d + tau)
            total_w += w
            total_q += q
        prev = d

    fleet_used = _fifo_fleet_used(deps, C)
    max_fl = scenario.service_plan.fleet.max_trains
    if max_fl is not None and fleet_used > max_fl:
        feasible = False

    # Identify peak station by total volume
    st_vols = {st: sum((r * (te - ts) for ts, te, r in blks), Fraction(0)) for st, blks in blocks_map.items()}
    peak_st = max(st_vols, key=lambda s: st_vols[s]) if st_vols else pat.stops[0]
    peak_off = off[peak_st]

    # Measure effective lead shift: time of tightest headway vs peak station's peak demand midpoint
    gaps = [deps[0]] + [deps[i] - deps[i - 1] for i in range(1, len(deps))]
    min_gap = min(gaps) if gaps else Fraction(0)
    tight_mids = []
    p0 = Fraction(0)
    for d, g in zip(deps, gaps):
        if g <= min_gap + Fraction(1):
            tight_mids.append(float((p0 + d) / 2))
        p0 = d
    tight_center = sum(tight_mids) / len(tight_mids) if tight_mids else 0.0
    # Peak station demand center
    pk_blks = blocks_map.get(peak_st, ())
    if pk_blks:
        max_r = max(r for _, _, r in pk_blks)
        pk_mids = [float((ts + te) / 2) for ts, te, r in pk_blks if r == max_r]
        pk_demand_center = sum(pk_mids) / len(pk_mids)
    else:
        pk_demand_center = tight_center
    lead_shift = pk_demand_center - tight_center

    # Classify regime
    gap_ratio = float(max(gaps) / min(gaps)) if gaps and min(gaps) > 0 else 1.0
    if unconstrained_fleet is not None and max_fl is not None and max_fl < unconstrained_fleet:
        regime = "fleet_pinched"
    elif gap_ratio <= 1.35:
        regime = "flat_transition"
    else:
        regime = "lead_shift"

    mean_w = total_w / total_q if total_q > 0 else Fraction(0)
    return P1Solution(
        departures=deps,
        trips=len(deps),
        fleet_used=fleet_used,
        total_wait=total_w,
        mean_wait=mean_w,
        total_passengers=total_q,
        peak_station=peak_st,
        peak_station_offset=peak_off,
        effective_lead_shift=round(lead_shift, 3),
        regime_label=regime,
        feasible=feasible,
    )


def _solve_p1_dp_unconstrained(
    horizon: Fraction,
    step: Fraction,
    h_min: Fraction,
    h_max: Fraction,
    trip_budget: int,
    edge_cost: Mapping[Tuple[int, int], Fraction],
    times: Sequence[Fraction],
) -> Optional[Tuple[Fraction, ...]]:
    """Exact DP for fixed/bounded trip count without rolling fleet cap."""
    n = len(times) - 1
    inf = None
    # dp[k][j] = (best_wait, prev_idx)
    dp: List[Dict[int, Tuple[Fraction, int]]] = [{0: (Fraction(0), -1)}]
    for k in range(1, trip_budget + 1):
        cur: Dict[int, Tuple[Fraction, int]] = {}
        prev_layer = dp[-1]
        for i, (cost_i, _) in prev_layer.items():
            for j in range(i + 1, n + 1):
                w = edge_cost.get((i, j))
                if w is None:
                    continue
                cand = cost_i + w
                old = cur.get(j)
                if old is None or cand < old[0]:
                    cur[j] = (cand, i)
        dp.append(cur)

    # Best solution ending at n with <= trip_budget trips
    best_k = None
    best_cost = inf
    for k in range(1, trip_budget + 1):
        if n in dp[k]:
            c = dp[k][n][0]
            if best_cost is None or c < best_cost:
                best_cost = c
                best_k = k
    if best_k is None:
        return None
    idx = n
    out = []
    for k in range(best_k, 0, -1):
        out.append(times[idx])
        idx = dp[k][idx][1]
    out.reverse()
    return tuple(out)


def _solve_p1_milp(
    times: Sequence[Fraction],
    edge_cost: Mapping[Tuple[int, int], Fraction],
    turnaround: Fraction,
    *,
    trip_budget: Optional[int],
    fleet_cap: Optional[int],
) -> Optional[Tuple[Fraction, ...]]:
    """Exact HiGHS MILP for P1 with FIFO rolling-window fleet constraint sum_{u in (t-C, t]} y_u <= N."""
    try:
        import numpy as np
        from scipy.optimize import Bounds, LinearConstraint, milp
    except ImportError:
        return None

    n = len(times) - 1
    edges = sorted(edge_cost.keys())
    ne = len(edges)
    if ne == 0:
        return None

    # Variables: x_e for e in edges (binary)
    c = np.array([float(edge_cost[e]) for e in edges], dtype=float)
    integrality = np.ones(ne, dtype=int)
    lb = np.zeros(ne)
    ub = np.ones(ne)

    in_edges: Dict[int, List[int]] = {i: [] for i in range(n + 1)}
    out_edges: Dict[int, List[int]] = {i: [] for i in range(n + 1)}
    for idx, (i, j) in enumerate(edges):
        out_edges[i].append(idx)
        in_edges[j].append(idx)

    rows = []
    r_lb = []
    r_ub = []

    # Flow conservation: out(0) = 1, in(n) = 1, in(v) - out(v) = 0 for 0 < v < n
    row0 = np.zeros(ne)
    for idx in out_edges[0]:
        row0[idx] = 1.0
    rows.append(row0)
    r_lb.append(1.0)
    r_ub.append(1.0)

    rown = np.zeros(ne)
    for idx in in_edges[n]:
        rown[idx] = 1.0
    rows.append(rown)
    r_lb.append(1.0)
    r_ub.append(1.0)

    for v in range(1, n):
        row = np.zeros(ne)
        for idx in in_edges[v]:
            row[idx] = 1.0
        for idx in out_edges[v]:
            row[idx] -= 1.0
        rows.append(row)
        r_lb.append(0.0)
        r_ub.append(0.0)

    # Trip budget: sum x_e <= trip_budget
    if trip_budget is not None:
        rows.append(np.ones(ne))
        r_lb.append(1.0)
        r_ub.append(float(trip_budget))

    # Rolling FIFO fleet constraint: for every node t in 1..n, sum_{u in (t - C, t]} y_u <= fleet_cap
    # where y_u = sum_{i} x_{i, u} for u >= 1
    if fleet_cap is not None:
        for t_idx in range(1, n + 1):
            t_val = times[t_idx]
            row = np.zeros(ne)
            active = False
            for u_idx in range(1, t_idx + 1):
                if times[u_idx] > t_val - turnaround:
                    for e_idx in in_edges[u_idx]:
                        row[e_idx] = 1.0
                        active = True
            if active:
                rows.append(row)
                r_lb.append(0.0)
                r_ub.append(float(fleet_cap))

    res = milp(
        c=c,
        integrality=integrality,
        bounds=Bounds(lb, ub),
        constraints=LinearConstraint(np.array(rows), r_lb, r_ub),
    )
    if not res.success:
        return None

    chosen = [edges[idx] for idx, val in enumerate(res.x) if val > 0.5]
    nxt_map = {i: j for i, j in chosen}
    deps = []
    cur = 0
    while cur != n:
        cur = nxt_map[cur]
        deps.append(times[cur])
    return tuple(deps)


def _build_newell_approx(
    horizon: Fraction,
    step: Fraction,
    h_min: Fraction,
    h_max: Fraction,
    target_trips: int,
    st_blocks: Mapping[str, Sequence[Tuple[Fraction, Fraction, Fraction]]],
    offsets: Mapping[str, Fraction],
) -> Tuple[Fraction, ...]:
    """Construct Newell's square-root headway schedule scaled to `target_trips` on discrete grid."""
    # Integrate sqrt(lambda_shifted(t)) over [0, horizon] on fine subgrid
    n_sub = int(horizon / step)
    weights = []
    for k in range(n_sub):
        t_mid = (Fraction(k) + Fraction(1, 2)) * step
        lam = max(0.05, _shifted_composite_rate(st_blocks, offsets, t_mid))
        weights.append(math.sqrt(lam))
    total_w = sum(weights)
    if total_w <= 0:
        return tuple(Fraction(k) * horizon / target_trips for k in range(1, target_trips + 1))

    # Place target_trips departures at quantiles of sqrt(lambda), then project to [h_min, h_max] on grid
    cum = [0.0]
    for w in weights:
        cum.append(cum[-1] + w)
    raw_deps: List[Fraction] = []
    for m in range(1, target_trips):
        target = total_w * m / target_trips
        # Find grid step closest to target
        best_idx = min(range(1, n_sub), key=lambda idx: abs(cum[idx] - target))
        raw_deps.append(Fraction(best_idx) * step)
    raw_deps.append(horizon)

    # Project onto feasible [h_min, h_max] forward-backward pass
    deps = list(raw_deps)
    for _ in range(5):
        prev = Fraction(0)
        for i in range(len(deps) - 1):
            lo = prev + h_min
            hi = min(prev + h_max, horizon - (len(deps) - 1 - i) * h_min)
            deps[i] = max(lo, min(hi, deps[i]))
            # Snap to step
            deps[i] = round(deps[i] / step) * step
            deps[i] = max(lo, min(hi, deps[i]))
            prev = deps[i]
        # Backward check from horizon
        nxt = horizon
        for i in range(len(deps) - 2, -1, -1):
            lo = max(Fraction(i + 1) * h_min, nxt - h_max)
            hi = nxt - h_min
            deps[i] = max(lo, min(hi, deps[i]))
            nxt = deps[i]
    return tuple(deps)


def optimize_p1(scenario: OperatingScenario) -> P1OptimizationResult:
    """Solve P1 full-line time-dependent dispatching with fleet Pareto frontier & Newell F4 check."""
    if scenario.meta.horizon is None:
        raise ValueError("P1 场景必须提供 meta.horizon")
    horizon = scenario.meta.horizon
    ap = scenario.timetable.aperiodic
    step = parse_time(ap.get("step", scenario.meta.granularity), "step")
    h_min = parse_time(ap["min_headway"], "min_headway")
    h_max = parse_time(ap["max_headway"], "max_headway")
    trip_budget = int(ap.get("trip_budget", int(horizon / h_min)))

    pat = scenario.service_plan.patterns[0]
    kin = compute_pattern_kinematics(scenario.infrastructure, pat)
    offsets = {s: kin.fwd_call(s).departure for s in pat.stops}
    C = kin.turnaround_time
    st_blocks = _station_blocks(scenario)

    # Precompute discrete grid & edge costs
    n_steps = int(horizon / step)
    times = [Fraction(i) * step for i in range(n_steps + 1)]
    edge_cost: Dict[Tuple[int, int], Fraction] = {}
    for i in range(n_steps):
        for j in range(i + 1, n_steps + 1):
            gap = times[j] - times[i]
            if h_min <= gap <= h_max:
                w_tot = Fraction(0)
                for st, blks in st_blocks.items():
                    tau = offsets[st]
                    w, _ = _interval_wait_piecewise(blks, times[i] + tau, times[j] + tau)
                    w_tot += w
                edge_cost[(i, j)] = w_tot

    # Unconstrained fleet optimum (via exact DP)
    unc_deps = _solve_p1_dp_unconstrained(horizon, step, h_min, h_max, trip_budget, edge_cost, times)
    if unc_deps is None:
        raise ValueError("P1 在给定班次与间隔范围内无可行解")
    unc_sol = evaluate_p1_departures(scenario, unc_deps, st_blocks=st_blocks, offsets=offsets, turnaround=C)
    unc_fleet = unc_sol.fleet_used

    # Baseline evaluation
    if "departures" in scenario.optimization.baseline:
        base_deps = tuple(parse_time(v, "baseline.departures") for v in scenario.optimization.baseline["departures"])
    else:
        # Uniform baseline with same trip count as unconstrained optimum
        k0 = len(unc_deps)
        base_deps = tuple(round((Fraction(i) * horizon / k0) / step) * step for i in range(1, k0)) + (horizon,)
    baseline = evaluate_p1_departures(
        scenario, base_deps, st_blocks=st_blocks, offsets=offsets, turnaround=C, unconstrained_fleet=unc_fleet
    )

    # Build fleet Pareto frontier via HiGHS MILP (if fleet_cap constrained or frontier requested)
    max_fl = scenario.service_plan.fleet.max_trains
    min_possible_trips = math.ceil(float(horizon / h_max))
    min_fl = max(1, math.ceil(float(min(C, horizon) / h_max)))
    upper_fl = min(unc_fleet, max_fl) if max_fl is not None else unc_fleet

    frontier_map: Dict[int, P1Solution] = {}
    for nf in range(min_fl, upper_fl + 1):
        if nf == unc_fleet:
            sol = evaluate_p1_departures(
                scenario, unc_deps, st_blocks=st_blocks, offsets=offsets, turnaround=C, unconstrained_fleet=unc_fleet
            )
            frontier_map[sol.fleet_used] = sol
            continue
        milp_deps = _solve_p1_milp(times, edge_cost, C, trip_budget=trip_budget, fleet_cap=nf)
        if milp_deps is not None:
            sol = evaluate_p1_departures(
                scenario, milp_deps, st_blocks=st_blocks, offsets=offsets, turnaround=C, unconstrained_fleet=unc_fleet
            )
            prev = frontier_map.get(sol.fleet_used)
            if prev is None or sol.total_wait < prev.total_wait:
                frontier_map[sol.fleet_used] = sol

    frontier: List[P1Solution] = []
    best_w: Optional[Fraction] = None
    for nf in sorted(frontier_map):
        s = frontier_map[nf]
        if best_w is None or s.total_wait < best_w:
            frontier.append(s)
            best_w = s.total_wait

    if not frontier:
        raise ValueError("P1 在当前车底上限下无可行解")
    best = min(frontier, key=lambda s: (s.total_wait, s.fleet_used))

    # Newell square-root approximation (matched to best.trips)
    newell_deps = _build_newell_approx(horizon, step, h_min, h_max, best.trips, st_blocks, offsets)
    newell_sol = evaluate_p1_departures(
        scenario, newell_deps, st_blocks=st_blocks, offsets=offsets, turnaround=C, unconstrained_fleet=unc_fleet
    )
    regret_pct = (
        float((newell_sol.mean_wait - best.mean_wait) / best.mean_wait) * 100.0
        if best.mean_wait > 0
        else 0.0
    )

    # Dimensionless drivers
    rates_sample = [_shifted_composite_rate(st_blocks, offsets, Fraction(k) * step) for k in range(n_steps)]
    r_avg = sum(rates_sample) / len(rates_sample) if rates_sample else 1.0
    r_peak = max(rates_sample) / r_avg if r_avg > 0 else 1.0
    peak_duration = sum(1 for r in rates_sample if r >= 0.7 * max(rates_sample)) * float(step)
    ramp_len = max(float(step), float(horizon) * 0.25)
    drivers = {
        "tau_peak_over_ramp": round(float(best.peak_station_offset) / ramp_len, 6),
        "fleet_tightness": round(float(best.fleet_used) / max(1, unc_fleet), 6),
        "r_peak": round(r_peak, 6),
        "turnaround_over_peak_len": round(float(C) / max(1.0, peak_duration), 6),
    }

    return P1OptimizationResult(
        best=best,
        baseline=baseline,
        newell_approx=newell_sol,
        newell_regret_pct=round(regret_pct, 4),
        fleet_frontier=tuple(frontier),
        dimensionless_drivers=drivers,
    )
