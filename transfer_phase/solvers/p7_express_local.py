"""P7 solver: Express / local skip-stop planning with overtaking station constraints."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple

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
    regime_label: str  # all_local | exp_loc_1_1 | exp_loc_1_2 | exp_loc_macro_uneven | skip_hub_only
    fleet: FleetSummary
    mean_generalized: Fraction
    mean_generalized_no_choice: Fraction
    rerouting_gain: Fraction
    groups: Tuple[P7GroupMetrics, ...]
    feasible: bool
    local_departures: Tuple[Fraction, ...] = ()
    max_local_gap: Fraction = Fraction(0)
    overtake_counts: Tuple[Tuple[str, int], ...] = ()
    bidirectional: bool = False
    exp_turnback_extra: Fraction = Fraction(0)
    loc_turnback_extra: Fraction = Fraction(0)
    violations: Tuple[str, ...] = ()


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
    loc_fwds: Sequence[Mapping[str, Tuple[Fraction, Fraction]]],
    exp_fwd: Mapping[str, Tuple[Fraction, Fraction]],
    loc_deps: Sequence[Fraction],
    exp_deps: Sequence[Fraction],
    min_h: Fraction,
    clear_time: Fraction,
) -> Tuple[bool, bool, Dict[str, int]]:
    """Check that express & local trajectories never violate min_h on non-overtaking segments,
    and any crossing occurs cleanly inside an overtaking station with >= clear_time buffer.
    Returns (feasible, overtaking_occurred, overtake_counts_by_station).
    """
    T = cycle_period
    ov_set = set(overtaking_stations)
    overtook = False
    ov_counts: Dict[str, int] = {s: 0 for s in overtaking_stations}
    seen_ov: set[Tuple[int, int, str]] = set()
    for l_idx, (ld, loc_fwd) in enumerate(zip(loc_deps, loc_fwds)):
        for e_idx, ed in enumerate(exp_deps):
            for shift in (-T, Fraction(0), T):
                ed_s = ed + shift
                prev_gap = (ed_s + exp_fwd[full_stops[0]][1]) - (ld + loc_fwd[full_stops[0]][1])
                if abs(prev_gap) < min_h:
                    return False, False, ov_counts
                for i in range(1, len(full_stops)):
                    st = full_stops[i]
                    l_arr, l_dep = ld + loc_fwd[st][0], ld + loc_fwd[st][1]
                    e_arr, e_dep = ed_s + exp_fwd[st][0], ed_s + exp_fwd[st][1]
                    gap_arr = e_arr - l_arr
                    gap_dep = e_dep - l_dep
                    if (prev_gap > 0 and gap_arr < min_h) or (prev_gap < 0 and gap_arr > -min_h):
                        return False, False, ov_counts
                    if prev_gap > 0 and gap_dep < 0:
                        if st not in ov_set:
                            return False, False, ov_counts
                        if e_arr - l_arr < clear_time or l_dep - e_dep < clear_time:
                            return False, False, ov_counts
                        overtook = True
                        key = (l_idx, e_idx, st)
                        if key not in seen_ov:
                            seen_ov.add(key)
                            ov_counts[st] = ov_counts.get(st, 0) + 1
                    elif prev_gap < 0 and gap_dep > 0:
                        return False, False, ov_counts
                    else:
                        if abs(gap_dep) < min_h:
                            return False, False, ov_counts
                    prev_gap = gap_dep
    return True, overtook, ov_counts


def _validate_p7_final_events(
    cycle_period: Fraction,
    full_stops: Sequence[str],
    overtaking_stations: Sequence[str],
    loc_fwds: Sequence[Mapping[str, Tuple[Fraction, Fraction]]],
    loc_bwds: Sequence[Mapping[str, Tuple[Fraction, Fraction]]],
    loc_fwd_tots: Sequence[Fraction],
    exp_fwd: Mapping[str, Tuple[Fraction, Fraction]],
    exp_bwd: Mapping[str, Tuple[Fraction, Fraction]],
    exp_fwd_tot: Fraction,
    loc_deps: Sequence[Fraction],
    exp_deps: Sequence[Fraction],
    tb1_loc: Fraction,
    tb1_exp: Fraction,
    min_h: Fraction,
    clear_time: Fraction,
    max_wait_lim: Optional[Fraction],
    bidirectional: bool,
) -> Tuple[bool, Fraction, List[str]]:
    """Strictly check final periodic arrival/departure events at EVERY station in active direction(s)."""
    T = cycle_period
    violations: List[str] = []
    worst_loc_gap = Fraction(0)

    def _check_dir(
        dir_label: str,
        stops: Sequence[str],
        l_maps: Sequence[Mapping[str, Tuple[Fraction, Fraction]]],
        l_d0: Sequence[Fraction],
        e_map: Mapping[str, Tuple[Fraction, Fraction]],
        e_d0: Sequence[Fraction],
    ) -> None:
        nonlocal worst_loc_gap
        for idx, st in enumerate(stops):
            is_last = idx == len(stops) - 1
            loc_st_deps = [(d + m[st][1]) % T for d, m in zip(l_d0, l_maps)]
            exp_st_deps = [(d + e_map[st][1]) % T for d in e_d0]
            all_st_deps = loc_st_deps + exp_st_deps
            all_st_arrs = [(d + m[st][0]) % T for d, m in zip(l_d0, l_maps)] + [(d + e_map[st][0]) % T for d in e_d0]

            if len(all_st_deps) >= 2 and not is_last:
                g_all = evaluate_headway_stats(T, all_st_deps).gaps
                if g_all and min(g_all) < min_h:
                    violations.append(f"{dir_label} {st} 站同向发车最小间隔 {float(min(g_all)):.1f}m < {float(min_h):g}m")
            if len(all_st_arrs) >= 2 and idx > 0:
                g_arr = evaluate_headway_stats(T, all_st_arrs).gaps
                if g_arr and min(g_arr) < min_h:
                    violations.append(f"{dir_label} {st} 站同向到达最小间隔 {float(min(g_arr)):.1f}m < {float(min_h):g}m")
            if loc_st_deps and not is_last:
                g_loc = evaluate_headway_stats(T, loc_st_deps).gaps
                if g_loc:
                    mx = max(g_loc)
                    if mx > worst_loc_gap:
                        worst_loc_gap = mx
                    if max_wait_lim is not None and mx > max_wait_lim:
                        violations.append(f"{dir_label} {st} 站慢车最大间隔 {float(mx):.1f}m > 上限 {float(max_wait_lim):g}m")

    # Forward (+) check
    _check_dir("正向", full_stops, loc_fwds, loc_deps, exp_fwd, exp_deps)

    # Reverse (-) check using TRUE reverse kinematics (min_run_bwd) when bidirectional mode is enabled
    if bidirectional:
        rev_stops = list(reversed(full_stops))
        rev_loc_deps = [(ld + ltot + tb1_loc) % T for ld, ltot in zip(loc_deps, loc_fwd_tots)]
        rev_exp_deps = [(ed + exp_fwd_tot + tb1_exp) % T for ed in exp_deps]

        if rev_exp_deps and rev_loc_deps:
            ok_bwd, _, _ = _check_overtaking_feasibility(
                T, rev_stops, overtaking_stations, loc_bwds, exp_bwd, rev_loc_deps, rev_exp_deps, min_h, clear_time
            )
            if not ok_bwd:
                violations.append("返程快慢车在区间或越行站发生追踪/越行冲突")
        _check_dir("返程", rev_stops, loc_bwds, rev_loc_deps, exp_bwd, rev_exp_deps)

    return len(violations) == 0, worst_loc_gap, violations


def _pick_selective_local_maps(
    scenario: OperatingScenario,
    stops: Sequence[str],
    express_stops: Tuple[str, ...],
    skip_saving: Fraction,
    extra_d: Mapping[str, Fraction],
    ov_stations: Sequence[str],
    exp_map: Mapping[str, Tuple[Fraction, Fraction]],
    loc_deps: Sequence[Fraction],
    exp_deps: Sequence[Fraction],
    cycle_period: Fraction,
    min_h: Fraction,
    clear_t: Fraction,
    selective_overtake: bool,
) -> Tuple[List[Dict[str, Tuple[Fraction, Fraction]]], List[Fraction]]:
    """Choose minimum-dwell feasible local timetable per trip; if infeasible, dwell only where express actually closes/passes."""
    loc_base, _, tot_base, _ = _build_express_local_timetables(scenario, stops, express_stops, skip_saving, {})
    loc_ov, _, tot_ov, _ = _build_express_local_timetables(scenario, stops, express_stops, skip_saving, extra_d)
    single_maps: List[Tuple[str, Dict[str, Tuple[Fraction, Fraction]], Fraction]] = []
    for st_k, dw_v in extra_d.items():
        if dw_v > 0:
            m_s, _, tot_s, _ = _build_express_local_timetables(scenario, stops, express_stops, skip_saving, {st_k: dw_v})
            single_maps.append((st_k, m_s, tot_s))

    loc_maps: List[Dict[str, Tuple[Fraction, Fraction]]] = []
    loc_tots: List[Fraction] = []
    if extra_d and exp_deps and selective_overtake:
        cand_maps: List[Tuple[Dict[str, Tuple[Fraction, Fraction]], Fraction]] = [(loc_base, tot_base)]
        cand_maps.extend((m, t) for _, m, t in single_maps)
        if len(single_maps) != 1:
            cand_maps.append((loc_ov, tot_ov))

        for ld in loc_deps:
            found = False
            for cm, ctot in cand_maps:
                ok_c, _, _ = _check_overtaking_feasibility(
                    cycle_period, stops, ov_stations, [cm], exp_map, [ld], exp_deps, min_h, clear_t
                )
                if ok_c:
                    loc_maps.append(cm)
                    loc_tots.append(ctot)
                    found = True
                    break
            if not found:
                # Fallback when infeasible: apply extra dwell ONLY at overtaking stations where an express closes in on this local
                needed: Dict[str, Fraction] = {}
                for st_k, dw_v in extra_d.items():
                    if dw_v <= 0 or st_k not in stops:
                        continue
                    l_arr = ld + loc_base[st_k][0]
                    for ed in exp_deps:
                        for shift in (-cycle_period, Fraction(0), cycle_period):
                            e_arr = ed + shift + exp_map[st_k][0]
                            if -min_h <= e_arr - l_arr <= dw_v + clear_t + Fraction(1):
                                needed[st_k] = dw_v
                                break
                if needed:
                    mf, _, tf, _ = _build_express_local_timetables(scenario, stops, express_stops, skip_saving, needed)
                    loc_maps.append(mf)
                    loc_tots.append(tf)
                else:
                    loc_maps.append(loc_base)
                    loc_tots.append(tot_base)
    else:
        for _ in loc_deps:
            loc_maps.append(loc_ov if extra_d else loc_base)
            loc_tots.append(tot_ov if extra_d else tot_base)
    return loc_maps, loc_tots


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
    local_departures: Optional[Sequence[Fraction]] = None,
    selective_overtake: bool = True,
    bidirectional: bool = False,
    exp_turnback_extra: Fraction = Fraction(0),
    loc_turnback_extra: Fraction = Fraction(0),
    fast_reject: bool = False,
) -> P7Solution:
    """Exact evaluation of an express/local periodic schedule with true directional kinematics & final-event validation."""
    infra = scenario.infrastructure
    st_map = infra.station_map()
    skip_saving = parse_time(scenario.timetable.periodic.get("skip_saving_per_stop", 1), "skip_saving_per_stop")
    extra_d = dict(local_extra_dwell or {}) if k_express > 0 else {}
    rev_stops = tuple(reversed(full_stops))

    _, exp_fwd, _, exp_fwd_tot = _build_express_local_timetables(scenario, full_stops, express_stops, skip_saving, {})
    _, exp_bwd, _, exp_bwd_tot = _build_express_local_timetables(scenario, rev_stops, express_stops, skip_saving, {})

    if local_departures is not None and len(local_departures) == k_local:
        loc_deps = [d % cycle_period for d in local_departures]
    else:
        loc_deps = [i * cycle_period / k_local for i in range(k_local)] if k_local > 0 else []
    exp_deps = [(express_offset + i * cycle_period / k_express) % cycle_period for i in range(k_express)] if k_express > 0 else []

    min_h = max((s.min_headway for s in infra.segments), default=Fraction(2))
    ov_stations = [s.id for s in infra.stations if "overtaking" in s.roles]
    clear_t = max((st_map[s].overtaking_clear_time or min_h for s in ov_stations), default=min_h)

    tb0 = st_map[full_stops[0]].min_turnback or Fraction(4)
    tb1 = st_map[full_stops[-1]].min_turnback or Fraction(4)
    tb1_loc = tb1 + loc_turnback_extra
    tb1_exp = tb1 + exp_turnback_extra

    # Forward (+) selective local timetables
    loc_fwds, loc_fwd_tots = _pick_selective_local_maps(
        scenario, full_stops, express_stops, skip_saving, extra_d, ov_stations, exp_fwd, loc_deps, exp_deps, cycle_period, min_h, clear_t, selective_overtake
    )

    # Reverse (-) true directional local timetables using seg.min_run_bwd!
    rev_loc_deps = [(ld + ltot + tb1_loc) % cycle_period for ld, ltot in zip(loc_deps, loc_fwd_tots)]
    rev_exp_deps = [(ed + exp_fwd_tot + tb1_exp) % cycle_period for ed in exp_deps]
    loc_bwds, loc_bwd_tots = _pick_selective_local_maps(
        scenario, rev_stops, express_stops, skip_saving, extra_d if bidirectional else {}, ov_stations, exp_bwd, rev_loc_deps, rev_exp_deps, cycle_period, min_h, clear_t, selective_overtake
    )

    feasible = True
    overtook = False
    ov_counts: Dict[str, int] = {s: 0 for s in ov_stations}
    violations: List[str] = []
    if k_express > 0 and k_local > 0:
        ok_ov, overtook, ov_counts = _check_overtaking_feasibility(
            cycle_period, full_stops, ov_stations, loc_fwds, exp_fwd, loc_deps, exp_deps, min_h, clear_t
        )
        if not ok_ov:
            feasible = False
            violations.append("正向快慢车追踪或越行待避不足")

    max_wait_raw = scenario.optimization.constraints.get("max_local_wait") or scenario.timetable.periodic.get("max_local_wait")
    max_wait_lim = parse_time(max_wait_raw, "max_local_wait") if max_wait_raw is not None else None

    ok_events, max_loc_gap, ev_violations = _validate_p7_final_events(
        cycle_period,
        full_stops,
        ov_stations,
        loc_fwds,
        loc_bwds,
        loc_fwd_tots,
        exp_fwd,
        exp_bwd,
        exp_fwd_tot,
        loc_deps,
        exp_deps,
        tb1_loc,
        tb1_exp,
        min_h,
        clear_t,
        max_wait_lim,
        bidirectional,
    )
    if not ok_events:
        feasible = False
        violations.extend(ev_violations[:3])

    C_exp = exp_fwd_tot + tb1_exp + exp_bwd_tot + tb0

    from ..eval.physics import FleetSummary, exact_periodic_pooled_fleet
    trips_loc = [(d, ft + tb1_loc + bt + tb0) for d, ft, bt in zip(loc_deps, loc_fwd_tots, loc_bwd_tots)]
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
        turnarounds={"local": max((ft + tb1_loc + bt + tb0 for ft, bt in zip(loc_fwd_tots, loc_bwd_tots)), default=Fraction(0)), "express": C_exp},
        fleet_slack_by_pattern={},
    )
    if scenario.service_plan.fleet.max_trains is not None and active_fl > scenario.service_plan.fleet.max_trains:
        feasible = False

    # Check segment minimum frequency
    tot_tph = Fraction(60) * (k_local + k_express) / cycle_period
    for seg in infra.segments:
        if tot_tph < seg.min_freq_tph_fwd or tot_tph < seg.min_freq_tph_bwd:
            feasible = False

    if fast_reject and not feasible:
        return P7Solution(
            express_stops=express_stops,
            cycle_period=cycle_period,
            k_express=k_express,
            k_local=k_local,
            express_offset=express_offset % cycle_period if k_express > 0 else Fraction(0),
            local_overtake_dwell=extra_d,
            overtaking_occurred=overtook,
            regime_label="infeasible",
            fleet=fleet,
            mean_generalized=Fraction(999999),
            mean_generalized_no_choice=Fraction(999999),
            rerouting_gain=Fraction(0),
            groups=(),
            feasible=False,
            local_departures=tuple(loc_deps),
            max_local_gap=max_loc_gap,
            overtake_counts=tuple(sorted(ov_counts.items())),
            bidirectional=bidirectional,
            exp_turnback_extra=exp_turnback_extra,
            loc_turnback_extra=loc_turnback_extra,
            violations=tuple(violations),
        )

    # Evaluate OD blocks using TRUE direction (fwd for id_ > io, bwd for id_ < io!)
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
        is_fwd_od = id_ > io
        dir_stops = full_stops if is_fwd_od else rev_stops
        dir_l_maps = loc_fwds if is_fwd_od else loc_bwds
        dir_l_deps = loc_deps if is_fwd_od else rev_loc_deps
        dir_e_map = exp_fwd if is_fwd_od else exp_bwd
        dir_e_deps = exp_deps if is_fwd_od else rev_exp_deps
        o_st, d_st = blk.origin, blk.dest
        grp = "express_served" if (o_st in exp_set and d_st in exp_set and k_express > 0) else "local_only"

        direct_opts: List[ServiceOption] = []
        for ld, lf in zip(dir_l_deps, dir_l_maps):
            r_loc = lf[d_st][0] - lf[o_st][1]
            direct_opts.append(ServiceOption((ld + lf[o_st][1]) % cycle_period, weights.ride * r_loc, False, r_loc))

        if k_express > 0 and o_st in exp_set and d_st in exp_set:
            r_exp = dir_e_map[d_st][0] - dir_e_map[o_st][1]
            for ed in dir_e_deps:
                direct_opts.append(ServiceOption((ed + dir_e_map[o_st][1]) % cycle_period, weights.ride * r_exp, False, r_exp))

        xfer_opts: List[ServiceOption] = []
        if ch_beh.allow_branch_transfer and k_express > 0 and o_st not in exp_set and d_st in exp_set:
            i_o = dir_stops.index(o_st)
            i_d = dir_stops.index(d_st)
            for ov in ov_stations:
                if ov not in exp_set:
                    continue
                i_ov = dir_stops.index(ov)
                if not (i_o < i_ov < i_d):
                    continue
                r2 = dir_e_map[d_st][0] - dir_e_map[ov][1]
                exp_ov_deps = sorted((ed + dir_e_map[ov][1]) % cycle_period for ed in dir_e_deps)
                for ld, lf in zip(dir_l_deps, dir_l_maps):
                    r1 = lf[ov][0] - lf[o_st][1]
                    ready = (ld + lf[ov][0] + walk_ov) % cycle_period
                    w2 = None
                    for ed_ov in exp_ov_deps:
                        if ed_ov >= ready:
                            w2 = ed_ov - ready
                            break
                    if w2 is None:
                        w2 = exp_ov_deps[0] + cycle_period - ready
                    tot_r = r1 + r2
                    fc = weights.ride * tot_r + weights.walk * walk_ov + weights.transfer_penalty + weights.wait * w2
                    xfer_opts.append(ServiceOption((ld + lf[o_st][1]) % cycle_period, fc, True, tot_r, transfer_wait=w2, walk_time=walk_ov))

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
        local_departures=tuple(loc_deps),
        max_local_gap=max_loc_gap,
        overtake_counts=tuple(sorted(ov_counts.items())),
        bidirectional=bidirectional,
        exp_turnback_extra=exp_turnback_extra,
        loc_turnback_extra=loc_turnback_extra,
        violations=tuple(violations),
    )


def optimize_p7(
    scenario: OperatingScenario,
    *,
    bidirectional: bool = False,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> P7OptimizationResult:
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
        bidirectional=bidirectional,
    )

    candidates: List[P7Solution] = []
    total_combos = sum(len(stop_sets) * (2 if c >= 60 else 4) for c in cycles)
    done_combos = 0
    for cycle in cycles:
        if cancel_check and cancel_check():
            break
        # 1. All-local options
        kl_range = (6, 8, 9, 10) if cycle >= 60 else (1, 2, 3, 4)
        for kl in kl_range:
            if cancel_check and cancel_check():
                break
            sol = evaluate_p7_plan(
                scenario,
                full_stops=full_stops,
                express_stops=full_stops,
                cycle_period=cycle,
                k_express=0,
                k_local=kl,
                express_offset=Fraction(0),
                bidirectional=bidirectional,
            )
            if sol.feasible:
                candidates.append(sol)

        # 2. Express + local options (including 60m macro cycle with uniform 15m express + uneven locals)
        ratios = ((4, 4), (4, 6)) if cycle >= 60 else ((1, 1), (1, 2), (2, 2), (1, 3))
        for exp_stops in stop_sets:
            for ke, kl in ratios:
                if cancel_check and cancel_check():
                    break
                done_combos += 1
                if progress_cb:
                    progress_cb(
                        done_combos,
                        max(1, total_combos),
                        f"搜索 P7 周期 T={float(cycle):g}m · {ke}快{kl}慢 ({done_combos}/{max(1, total_combos)})…",
                    )
                step = Fraction(1) if cycle >= 60 else Fraction(1, 2)
                period_sym = cycle / ke
                # Overtaking dwell candidates (0 = no overtake; 4/5/6 = clean >= 2+0.5+2=4.5m total dwell)
                dwell_cands: List[Dict[str, Fraction]] = [{}]
                if cycle >= 60:
                    if len(ov_stations) >= 2:
                        dwell_cands.append({ov_stations[0]: Fraction(4), ov_stations[1]: Fraction(4)})
                        dwell_cands.append({ov_stations[0]: Fraction(5), ov_stations[1]: Fraction(5)})
                    elif ov_stations:
                        dwell_cands.append({ov_stations[0]: Fraction(5)})
                else:
                    for ov in ov_stations:
                        for dw in (Fraction(4), Fraction(5), Fraction(6)):
                            dwell_cands.append({ov: dw})
                    if len(ov_stations) >= 2:
                        dwell_cands.append({ov_stations[0]: Fraction(4), ov_stations[1]: Fraction(4)})
                        dwell_cands.append({ov_stations[0]: Fraction(5), ov_stations[1]: Fraction(5)})

                # Candidate local departure patterns (even + shifted uneven so downstream station gaps stay <= max_local_wait!)
                loc_dep_cands: List[Optional[List[Fraction]]] = [None]
                if cycle == 15 and ke == 1 and kl == 2:
                    loc_dep_cands.append([Fraction(0), Fraction(17, 2)])
                    loc_dep_cands.append([Fraction(0), Fraction(9)])
                elif cycle == 20 and ke == 1 and kl == 2:
                    loc_dep_cands.append([Fraction(0), Fraction(11)])
                    loc_dep_cands.append([Fraction(0), Fraction(12)])
                elif cycle == 30 and ke == 1 and kl == 3:
                    loc_dep_cands.append([Fraction(0), Fraction(11), Fraction(21)])

                best_local: Optional[P7Solution] = None
                for dw_map in dwell_cands:
                    for ld_cand in loc_dep_cands:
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
                                local_departures=ld_cand,
                                bidirectional=bidirectional,
                                fast_reject=True,
                            )
                            if sol.feasible and (best_local is None or sol.mean_generalized < best_local.mean_generalized):
                                best_local = sol
                            elif bidirectional and not sol.feasible and sol.violations and all(v.startswith("返程") for v in sol.violations):
                                # Forward is completely feasible — try mirror-aligned express turnback at S14 (exploits F2 slack)
                                for tb_ex in (Fraction(1), Fraction(2), Fraction(3), Fraction(4), Fraction(5), Fraction(6)):
                                    sol_b = evaluate_p7_plan(
                                        scenario,
                                        full_stops=full_stops,
                                        express_stops=exp_stops,
                                        cycle_period=cycle,
                                        k_express=ke,
                                        k_local=kl,
                                        express_offset=off,
                                        local_extra_dwell=dw_map,
                                        local_departures=ld_cand,
                                        bidirectional=True,
                                        exp_turnback_extra=tb_ex,
                                        fast_reject=True,
                                    )
                                    if sol_b.feasible and (best_local is None or sol_b.mean_generalized < best_local.mean_generalized):
                                        best_local = sol_b
                                        break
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
