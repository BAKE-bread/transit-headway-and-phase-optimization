"""P7 solver: Express / local skip-stop planning with overtaking station constraints."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from ..eval.corridor_headways import ServiceOption, evaluate_headway_stats, evaluate_od_with_choice
from ..eval.physics import FleetSummary, compute_pattern_kinematics, compute_periodic_fleet
from ..schema.types import OperatingScenario, ServicePatternSpec, parse_time


@dataclass(frozen=True)
class P7GroupMetrics:
    group_name: str  # "express_served" | "local_only"
    demand_share: float
    mean_wait: Fraction
    mean_ride: Fraction
    mean_generalized: Fraction
    reroute_share: Fraction


@dataclass(frozen=True)
class P7Solution:
    express_stops: Tuple[str, ...]
    cycle_period: Fraction
    k_express: int
    k_local: int
    express_offset: Fraction
    local_overtake_dwell: Dict[str, Fraction]
    overtaking_occurred: bool
    regime_label: str  # all_local | exp_loc_1_1 | exp_loc_1_2 | skip_hub_only
    fleet: FleetSummary
    mean_generalized: Fraction
    mean_generalized_no_choice: Fraction
    rerouting_gain: Fraction
    groups: Tuple[P7GroupMetrics, ...]
    feasible: bool


@dataclass(frozen=True)
class P7OptimizationResult:
    best: P7Solution
    baseline: P7Solution
    fleet_frontier: Tuple[P7Solution, ...]
    all_candidates: Tuple[P7Solution, ...]
    dimensionless_drivers: Dict[str, float]


def _build_express_local_timetables(
    scenario: OperatingScenario,
    full_stops: Sequence[str],
    express_stops: Tuple[str, ...],
    skip_saving: Fraction,
    local_extra_dwell: Mapping[str, Fraction],
) -> Tuple[Dict[str, Tuple[Fraction, Fraction]], Dict[str, Tuple[Fraction, Fraction]], Fraction, Fraction]:
    """Build forward station arrival/departure offsets (relative to S0 dep = 0) for local and express runs.
    Returns (local_fwd, exp_fwd, local_run_total, exp_run_total).
    """
    infra = scenario.infrastructure
    st_map = infra.station_map()
    seg_map = infra.segment_map()
    exp_set = set(express_stops)

    loc_fwd: Dict[str, Tuple[Fraction, Fraction]] = {full_stops[0]: (Fraction(0), Fraction(0))}
    t = Fraction(0)
    for i in range(len(full_stops) - 1):
        u, v = full_stops[i], full_stops[i + 1]
        seg, is_fwd = seg_map[(u, v)]
        t += seg.min_run_fwd if is_fwd else seg.min_run_bwd
        dwell = Fraction(0) if i + 1 == len(full_stops) - 1 else (st_map[v].min_dwell + local_extra_dwell.get(v, Fraction(0)))
        loc_fwd[v] = (t, t + dwell)
        t += dwell
    loc_tot = loc_fwd[full_stops[-1]][0]

    # Express train passes non-stop stations without dwell and saves `skip_saving` accel/decel time per skipped stop
    exp_fwd: Dict[str, Tuple[Fraction, Fraction]] = {full_stops[0]: (Fraction(0), Fraction(0))}
    t = Fraction(0)
    for i in range(len(full_stops) - 1):
        u, v = full_stops[i], full_stops[i + 1]
        seg, is_fwd = seg_map[(u, v)]
        run = seg.min_run_fwd if is_fwd else seg.min_run_bwd
        if v not in exp_set:
            # Passing v non-stop saves accel/decel overhead (clamped so segment time stays positive)
            run = max(Fraction(1, 2), run - skip_saving)
            t += run
            exp_fwd[v] = (t, t)
        else:
            t += run
            dwell = Fraction(0) if i + 1 == len(full_stops) - 1 else st_map[v].min_dwell
            exp_fwd[v] = (t, t + dwell)
            t += dwell
    exp_tot = exp_fwd[full_stops[-1]][0]
    return loc_fwd, exp_fwd, loc_tot, exp_tot


def _check_overtaking_feasibility(
    cycle_period: Fraction,
    full_stops: Sequence[str],
    overtaking_stations: Sequence[str],
    loc_fwd: Mapping[str, Tuple[Fraction, Fraction]],
    exp_fwd: Mapping[str, Tuple[Fraction, Fraction]],
    loc_deps: Sequence[Fraction],
    exp_deps: Sequence[Fraction],
    min_h: Fraction,
    clear_time: Fraction,
) -> Tuple[bool, bool]:
    """Check that express & local trajectories never violate min_h on non-overtaking segments,
    and any crossing occurs cleanly inside an overtaking station with >= clear_time buffer.
    Returns (feasible, overtaking_occurred).
    """
    T = cycle_period
    ov_set = set(overtaking_stations)
    overtook = False
    # Check each pair (local run, express run) shifted across adjacent cycles (-1, 0, +1)
    for ld in loc_deps:
        for ed in exp_deps:
            for shift in (-T, Fraction(0), T):
                ed_s = ed + shift
                # Relative gap (express - local) at S0 departure
                prev_gap = (ed_s + exp_fwd[full_stops[0]][1]) - (ld + loc_fwd[full_stops[0]][1])
                if abs(prev_gap) < min_h:
                    return False, False
                for i in range(1, len(full_stops)):
                    st = full_stops[i]
                    l_arr, l_dep = ld + loc_fwd[st][0], ld + loc_fwd[st][1]
                    e_arr, e_dep = ed_s + exp_fwd[st][0], ed_s + exp_fwd[st][1]
                    gap_arr = e_arr - l_arr
                    gap_dep = e_dep - l_dep
                    # Check segment crossing between i-1 departure and i arrival
                    if (prev_gap > 0 and gap_arr < min_h) or (prev_gap < 0 and gap_arr > -min_h):
                        return False, False
                    # At station st: can express overtake local while local dwells?
                    if prev_gap > 0 and gap_dep < 0:
                        if st not in ov_set:
                            return False, False
                        # Local arrived at l_arr <= e_arr - clear_time AND departs l_dep >= e_dep + clear_time
                        if e_arr - l_arr < clear_time or l_dep - e_dep < clear_time:
                            return False, False
                        overtook = True
                    elif prev_gap < 0 and gap_dep > 0:
                        return False, False  # Local cannot overtake express
                    else:
                        if abs(gap_dep) < min_h:
                            return False, False
                    prev_gap = gap_dep
    return True, overtook


def evaluate_p7_plan(
    scenario: OperatingScenario,
    *,
    full_stops: Tuple[str, ...],
    express_stops: Tuple[str, ...],
    cycle_period: Fraction,
    k_express: int,
    k_local: int,
    express_offset: Fraction,
    local_extra_dwell: Optional[Mapping[str, Fraction]] = None,
) -> P7Solution:
    """Exact evaluation of an express/local periodic schedule (symmetric bidirectional)."""
    infra = scenario.infrastructure
    st_map = infra.station_map()
    skip_saving = parse_time(scenario.timetable.periodic.get("skip_saving_per_stop", 1), "skip_saving_per_stop")
    extra_d = dict(local_extra_dwell or {})

    loc_fwd, exp_fwd, loc_tot, exp_tot = _build_express_local_timetables(
        scenario, full_stops, express_stops, skip_saving, extra_d
    )

    loc_deps = [i * cycle_period / k_local for i in range(k_local)] if k_local > 0 else []
    exp_deps = [(express_offset + i * cycle_period / k_express) % cycle_period for i in range(k_express)] if k_express > 0 else []

    min_h = max((s.min_headway for s in infra.segments), default=Fraction(2))
    ov_stations = [s.id for s in infra.stations if "overtaking" in s.roles]
    clear_t = max((st_map[s].overtaking_clear_time or min_h for s in ov_stations), default=min_h)

    feasible = True
    overtook = False
    if k_express > 0 and k_local > 0:
        ok_ov, overtook = _check_overtaking_feasibility(
            cycle_period, full_stops, ov_stations, loc_fwd, exp_fwd, loc_deps, exp_deps, min_h, clear_t
        )
        if not ok_ov:
            feasible = False
    elif k_local > 1 and cycle_period / k_local < min_h:
        feasible = False

    # Fleet calculation (symmetric turnaround using min_turnback at terminals)
    tb0 = st_map[full_stops[0]].min_turnback or Fraction(4)
    tb1 = st_map[full_stops[-1]].min_turnback or Fraction(4)
    C_loc = 2 * loc_tot + tb0 + tb1
    C_exp = 2 * exp_tot + tb0 + tb1

    # Construct kinematics-compatible objects via exact_periodic_pooled_fleet
    from ..eval.physics import FleetSummary, exact_periodic_pooled_fleet
    trips_loc = [(d, C_loc) for d in loc_deps]
    trips_exp = [(d, C_exp) for d in exp_deps]
    n_loc = exact_periodic_pooled_fleet(cycle_period, trips_loc) if k_local > 0 else 0
    n_exp = exact_periodic_pooled_fleet(cycle_period, trips_exp) if k_express > 0 else 0
    n_ind = n_loc + n_exp
    n_pool = exact_periodic_pooled_fleet(cycle_period, trips_loc + trips_exp)
    active_fl = n_pool if scenario.service_plan.fleet.shared_pool else n_ind
    fleet = FleetSummary(
        fleet_independent=n_ind,
        fleet_pooled=n_pool,
        active_fleet=active_fl,
        by_pattern={"local": n_loc, "express": n_exp},
        turnarounds={"local": C_loc, "express": C_exp},
        fleet_slack_by_pattern={},
    )
    if scenario.service_plan.fleet.max_trains is not None and active_fl > scenario.service_plan.fleet.max_trains:
        feasible = False

    # Check segment minimum frequency
    tot_tph = Fraction(60) * (k_local + k_express) / cycle_period
    for seg in infra.segments:
        if tot_tph < seg.min_freq_tph_fwd or tot_tph < seg.min_freq_tph_bwd:
            feasible = False

    # Evaluate OD blocks (forward direction; mirror backward symmetrically by index)
    exp_set = set(express_stops)
    weights = scenario.optimization.weights
    arr_beh = scenario.behavior.arrival
    ch_beh = scenario.behavior.choice
    walk_ov = Fraction(1, 2)

    acc: Dict[str, Dict[str, Fraction]] = {
        "express_served": {"q": Fraction(0), "gen": Fraction(0), "gen_nc": Fraction(0), "wait": Fraction(0), "ride": Fraction(0), "reroute": Fraction(0)},
        "local_only": {"q": Fraction(0), "gen": Fraction(0), "gen_nc": Fraction(0), "wait": Fraction(0), "ride": Fraction(0), "reroute": Fraction(0)},
    }

    for blk in scenario.demand.od_blocks:
        vol = blk.rate * (blk.t_end - blk.t_start)
        if vol <= 0 or blk.origin == blk.dest:
            continue
        io = full_stops.index(blk.origin)
        id_ = full_stops.index(blk.dest)
        # Handle both + and - symmetrically (since run times are symmetric or mirrored)
        o_st, d_st = (blk.origin, blk.dest) if id_ > io else (blk.dest, blk.origin)
        grp = "express_served" if (blk.origin in exp_set and blk.dest in exp_set and k_express > 0) else "local_only"

        direct_opts: List[ServiceOption] = []
        # Local serves every OD
        r_loc = loc_fwd[d_st][0] - loc_fwd[o_st][1]
        for ld in loc_deps:
            direct_opts.append(ServiceOption((ld + loc_fwd[o_st][1]) % cycle_period, weights.ride * r_loc, False, r_loc))

        # Express serves OD if both stops in express_stops
        if k_express > 0 and o_st in exp_set and d_st in exp_set:
            r_exp = exp_fwd[d_st][0] - exp_fwd[o_st][1]
            for ed in exp_deps:
                direct_opts.append(ServiceOption((ed + exp_fwd[o_st][1]) % cycle_period, weights.ride * r_exp, False, r_exp))

        # Overlay B: local -> express transfer at overtaking station strictly between o_st and d_st
        xfer_opts: List[ServiceOption] = []
        if ch_beh.allow_branch_transfer and k_express > 0 and o_st not in exp_set and d_st in exp_set:
            i_o = full_stops.index(o_st)
            i_d = full_stops.index(d_st)
            for ov in ov_stations:
                if ov not in exp_set:
                    continue
                i_ov = full_stops.index(ov)
                if not (i_o < i_ov < i_d):
                    continue
                r1 = loc_fwd[ov][0] - loc_fwd[o_st][1]
                r2 = exp_fwd[d_st][0] - exp_fwd[ov][1]
                exp_ov_deps = sorted((ed + exp_fwd[ov][1]) % cycle_period for ed in exp_deps)
                for ld in loc_deps:
                    ready = (ld + loc_fwd[ov][0] + walk_ov) % cycle_period
                    w2 = None
                    for ed_ov in exp_ov_deps:
                        if ed_ov >= ready:
                            w2 = ed_ov - ready
                            break
                    if w2 is None:
                        w2 = exp_ov_deps[0] + cycle_period - ready
                    tot_r = r1 + r2
                    fc = weights.ride * tot_r + weights.walk * walk_ov + weights.transfer_penalty + weights.wait * w2
                    xfer_opts.append(ServiceOption((ld + loc_fwd[o_st][1]) % cycle_period, fc, True, tot_r, transfer_wait=w2, walk_time=walk_ov))

        res = evaluate_od_with_choice(cycle_period, direct_opts, xfer_opts, weights, arr_beh, ch_beh)
        g = acc[grp]
        g["q"] += vol
        g["gen"] += vol * res.mean_generalized_cost
        g["gen_nc"] += vol * res.mean_generalized_no_choice
        g["wait"] += vol * res.mean_wait
        g["ride"] += vol * res.mean_ride
        g["reroute"] += vol * res.reroute_share

    tot_q = acc["express_served"]["q"] + acc["local_only"]["q"]
    groups_out = []
    for gname in ("express_served", "local_only"):
        g = acc[gname]
        if g["q"] > 0:
            groups_out.append(
                P7GroupMetrics(
                    group_name=gname,
                    demand_share=float(g["q"] / tot_q) if tot_q > 0 else 0.0,
                    mean_wait=g["wait"] / g["q"],
                    mean_ride=g["ride"] / g["q"],
                    mean_generalized=g["gen"] / g["q"],
                    reroute_share=g["reroute"] / g["q"],
                )
            )
    mean_gen = (acc["express_served"]["gen"] + acc["local_only"]["gen"]) / tot_q if tot_q > 0 else Fraction(0)
    mean_gen_nc = (acc["express_served"]["gen_nc"] + acc["local_only"]["gen_nc"]) / tot_q if tot_q > 0 else Fraction(0)

    if k_express == 0:
        regime = "all_local"
    elif len(express_stops) <= len(ov_stations) + 2:
        regime = "skip_hub_only"
    elif k_express == k_local:
        regime = "exp_loc_1_1"
    else:
        regime = "exp_loc_1_2"

    return P7Solution(
        express_stops=express_stops,
        cycle_period=cycle_period,
        k_express=k_express,
        k_local=k_local,
        express_offset=express_offset % cycle_period if k_express > 0 else Fraction(0),
        local_overtake_dwell=extra_d,
        overtaking_occurred=overtook,
        regime_label=regime,
        fleet=fleet,
        mean_generalized=mean_gen,
        mean_generalized_no_choice=mean_gen_nc,
        rerouting_gain=mean_gen_nc - mean_gen,
        groups=tuple(groups_out),
        feasible=feasible,
    )


def optimize_p7(scenario: OperatingScenario) -> P7OptimizationResult:
    """Optimize express stopping set, express/local ratio, offset, and overtaking dwell."""
    infra = scenario.infrastructure
    st_map = infra.station_map()
    local_pat = next(p for p in scenario.service_plan.patterns if p.service_class in ("local", "full"))
    full_stops = local_pat.stops
    exp_pats = [p for p in scenario.service_plan.patterns if p.service_class == "express"]
    ov_stations = [s.id for s in infra.stations if "overtaking" in s.roles]

    # Candidate express stopping patterns: explicit express patterns + minimal (terminals + hubs + overtaking)
    stop_sets: List[Tuple[str, ...]] = [p.stops for p in exp_pats]
    hub_ov = tuple(s for s in full_stops if any(r in st_map[s].roles for r in ("terminal", "hub", "overtaking")))
    if hub_ov not in stop_sets and len(hub_ov) < len(full_stops):
        stop_sets.append(hub_ov)
    min_ov = tuple(s for s in full_stops if any(r in st_map[s].roles for r in ("terminal", "overtaking")))
    if min_ov not in stop_sets and len(min_ov) < len(full_stops):
        stop_sets.append(min_ov)

    ps = scenario.service_plan.periodic_structure
    assert ps is not None
    cycles = ps.cycle_candidates if ps.cycle_candidates else ((ps.cycle_headway,) if ps.cycle_headway else (Fraction(15),))
    base_cycle = ps.cycle_headway or cycles[0]
    base_kl = int(scenario.optimization.baseline.get("k_local", 2))
    baseline = evaluate_p7_plan(
        scenario,
        full_stops=full_stops,
        express_stops=full_stops,
        cycle_period=base_cycle,
        k_express=0,
        k_local=base_kl,
        express_offset=Fraction(0),
    )

    candidates: List[P7Solution] = []
    for cycle in cycles:
        # 1. All-local options
        for kl in (1, 2, 3, 4):
            sol = evaluate_p7_plan(
                scenario,
                full_stops=full_stops,
                express_stops=full_stops,
                cycle_period=cycle,
                k_express=0,
                k_local=kl,
                express_offset=Fraction(0),
            )
            if sol.feasible:
                candidates.append(sol)

        # 2. Express + local options
        for exp_stops in stop_sets:
            for ke, kl in ((1, 1), (1, 2), (2, 2), (1, 3)):
                step = Fraction(1, 2)
                period_sym = cycle / max(ke, kl)
                # Overtaking dwell candidates at overtaking stations (0 = no overtake, 3/4/5 min = clean overtake)
                dwell_cands: List[Dict[str, Fraction]] = [{}]
                for ov in ov_stations:
                    for dw in (Fraction(3), Fraction(4), Fraction(5)):
                        dwell_cands.append({ov: dw})

                best_local: Optional[P7Solution] = None
                for dw_map in dwell_cands:
                    off = Fraction(0)
                    while off < period_sym:
                        sol = evaluate_p7_plan(
                            scenario,
                            full_stops=full_stops,
                            express_stops=exp_stops,
                            cycle_period=cycle,
                            k_express=ke,
                            k_local=kl,
                            express_offset=off,
                            local_extra_dwell=dw_map,
                        )
                        if sol.feasible and (best_local is None or sol.mean_generalized < best_local.mean_generalized):
                            best_local = sol
                        off += step
                if best_local is not None:
                    candidates.append(best_local)

    if not candidates:
        raise ValueError("P7 在当前车底与越行安全约束下无可行方案")

    by_fleet: Dict[int, P7Solution] = {}
    for sol in candidates:
        n = sol.fleet.active_fleet
        prev = by_fleet.get(n)
        if prev is None or sol.mean_generalized < prev.mean_generalized:
            by_fleet[n] = sol

    frontier: List[P7Solution] = []
    best_obj: Optional[Fraction] = None
    for n in sorted(by_fleet):
        cand = by_fleet[n]
        if best_obj is None or cand.mean_generalized < best_obj:
            frontier.append(cand)
            best_obj = cand.mean_generalized

    best = min(candidates, key=lambda s: (s.mean_generalized, s.fleet.active_fleet))

    # Dimensionless drivers
    n_seg = len(full_stops) - 1
    q_long = Fraction(0)
    q_tot = Fraction(0)
    for blk in scenario.demand.od_blocks:
        vol = blk.rate * (blk.t_end - blk.t_start)
        dist = abs(full_stops.index(blk.dest) - full_stops.index(blk.origin))
        q_tot += vol
        if dist >= n_seg / 2:
            q_long += vol
    skip_saving = parse_time(scenario.timetable.periodic.get("skip_saving_per_stop", 1), "skip_saving_per_stop")
    mid_idx = n_seg / 2.0
    ov_ecc = min(abs(full_stops.index(ov) - mid_idx) / mid_idx for ov in ov_stations) if ov_stations and mid_idx > 0 else 1.0
    drivers = {
        "long_od_share": round(float(q_long / q_tot) if q_tot > 0 else 0.0, 6),
        "skip_saving_over_cycle": round(float(skip_saving / best.cycle_period), 6),
        "overtaking_eccentricity": round(ov_ecc, 6),
    }

    return P7OptimizationResult(
        best=best,
        baseline=baseline,
        fleet_frontier=tuple(frontier),
        all_candidates=tuple(candidates),
        dimensionless_drivers=drivers,
    )
