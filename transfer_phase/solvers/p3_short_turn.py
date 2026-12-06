"""P3 solver: Short-turn / full-length operating plan optimization."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from ..eval.corridor_headways import ServiceOption, evaluate_headway_stats, evaluate_od_with_choice
from ..eval.physics import FleetSummary, PatternKinematics, compute_pattern_kinematics, compute_periodic_fleet
from ..schema.types import OperatingScenario, ServicePatternSpec


@dataclass(frozen=True)
class P3GroupMetrics:
    group_name: str  # "overlap" | "outer"
    demand_share: float
    mean_wait: Fraction
    p90_wait: Fraction
    max_wait: Fraction
    mean_ride: Fraction
    mean_generalized: Fraction
    reroute_share: Fraction


@dataclass(frozen=True)
class P3Solution:
    turnback_station: Optional[str]
    cycle_period: Fraction
    k_full: int
    k_short: int
    offset_short: Fraction
    layover_short_end: Fraction
    regime_label: str  # full_only | short_1_1 | short_1_2 | short_2_1
    fleet: FleetSummary
    overlap_tph: Fraction
    outer_tph: Fraction
    overlap_cv_fwd: float
    overlap_cv_bwd: float
    train_minutes_per_hour: Fraction
    mean_generalized: Fraction
    mean_generalized_no_choice: Fraction
    rerouting_gain: Fraction
    groups: Tuple[P3GroupMetrics, ...]
    feasible: bool


@dataclass(frozen=True)
class P3OptimizationResult:
    best: P3Solution
    baseline: P3Solution
    fleet_frontier: Tuple[P3Solution, ...]
    all_candidates: Tuple[P3Solution, ...]
    dimensionless_drivers: Dict[str, float]


def _classify_p3_regime(k_full: int, k_short: int) -> str:
    if k_short == 0:
        return "full_only"
    if k_full == k_short:
        return "short_1_1"
    if k_full < k_short:
        return "short_1_2"
    return "short_2_1"


def _pattern_departures_in_cycle(cycle: Fraction, count: int, phase: Fraction) -> List[Fraction]:
    if count <= 0:
        return []
    step = cycle / count
    return [(phase + i * step) % cycle for i in range(count)]


def _od_direction_and_group(
    stops: Sequence[str],
    origin: str,
    dest: str,
    short_stops: Sequence[str],
) -> Tuple[str, str]:
    """Return (direction '+'|'-', group 'overlap'|'outer')."""
    idx_o = stops.index(origin)
    idx_d = stops.index(dest)
    direction = "+" if idx_d > idx_o else "-"
    short_set = set(short_stops)
    grp = "overlap" if (origin in short_set and dest in short_set) else "outer"
    return direction, grp


def evaluate_p3_plan(
    scenario: OperatingScenario,
    *,
    full_pattern: ServicePatternSpec,
    short_pattern: Optional[ServicePatternSpec],
    cycle_period: Fraction,
    k_full: int,
    k_short: int,
    offset_short: Fraction,
    layover_short_end: Optional[Fraction] = None,
) -> P3Solution:
    """Exact evaluation of a short-turn / full-length periodic plan with Overlay B."""
    infra = scenario.infrastructure
    st_map = infra.station_map()
    kin_full = compute_pattern_kinematics(infra, full_pattern)
    kinematics: Dict[str, PatternKinematics] = {full_pattern.id: kin_full}

    deps_full = _pattern_departures_in_cycle(cycle_period, k_full, Fraction(0))
    pat_deps: Dict[str, List[Fraction]] = {full_pattern.id: deps_full}

    kin_short: Optional[PatternKinematics] = None
    deps_short: List[Fraction] = []
    tb_station: Optional[str] = None
    l_short_end = Fraction(0)
    if short_pattern is not None and k_short > 0:
        tb_station = short_pattern.stops[-1] if short_pattern.stops[0] == full_pattern.stops[0] else short_pattern.stops[0]
        min_tb = st_map[short_pattern.stops[-1]].min_turnback or Fraction(3)
        l_short_end = min_tb if layover_short_end is None else layover_short_end
        kin_short = compute_pattern_kinematics(infra, short_pattern, layover_end=l_short_end)
        kinematics[short_pattern.id] = kin_short
        deps_short = _pattern_departures_in_cycle(cycle_period, k_short, offset_short)
        pat_deps[short_pattern.id] = deps_short

    fleet = compute_periodic_fleet(
        cycle_period,
        pat_deps,
        kinematics,
        shared_pool=scenario.service_plan.fleet.shared_pool,
    )

    # Check feasibility: fleet, min tracking headway, min segment freq, turnback capacity
    feasible = True
    if scenario.service_plan.fleet.max_trains is not None and fleet.active_fleet > scenario.service_plan.fleet.max_trains:
        feasible = False

    overlap_tph = Fraction(60) * (k_full + k_short) / cycle_period
    outer_tph = Fraction(60) * k_full / cycle_period

    # Check segment frequencies and min headway on overlap
    short_edges = set()
    if short_pattern is not None and k_short > 0:
        for a, b in zip(short_pattern.stops, short_pattern.stops[1:]):
            short_edges.add(tuple(sorted((a, b))))
        if tb_station is not None:
            tb_cap = st_map[tb_station].turnback_max_tph
            if tb_cap is not None and Fraction(60) * k_short / cycle_period > tb_cap:
                feasible = False

    for seg in infra.segments:
        ekey = tuple(sorted((seg.from_station, seg.to_station)))
        tph_here = overlap_tph if ekey in short_edges else outer_tph
        if tph_here < seg.min_freq_tph_fwd or tph_here < seg.min_freq_tph_bwd:
            feasible = False

    # Forward & backward overlap departure schedules at shared anchor station
    anchor = short_pattern.stops[0] if (short_pattern is not None and k_short > 0) else full_pattern.stops[0]
    fwd_all: List[Fraction] = []
    bwd_all: List[Fraction] = []
    for d in deps_full:
        fc, bc = kin_full.station_times(anchor, d)
        fwd_all.append(fc.departure % cycle_period)
        bwd_all.append(bc.departure % cycle_period)
    if kin_short is not None:
        for d in deps_short:
            fc, bc = kin_short.station_times(anchor, d)
            fwd_all.append(fc.departure % cycle_period)
            bwd_all.append(bc.departure % cycle_period)

    st_fwd = evaluate_headway_stats(cycle_period, fwd_all, scenario.behavior.arrival)
    st_bwd = evaluate_headway_stats(cycle_period, bwd_all, scenario.behavior.arrival)

    min_h_req = max((s.min_headway for s in infra.segments), default=Fraction(2))
    if (st_fwd.gaps and min(st_fwd.gaps) < min_h_req) or (st_bwd.gaps and min(st_bwd.gaps) < min_h_req):
        feasible = False

    # Evaluate OD blocks with Overlay B
    weights = scenario.optimization.weights
    arr_beh = scenario.behavior.arrival
    ch_beh = scenario.behavior.choice
    short_stops_tuple = short_pattern.stops if (short_pattern is not None and k_short > 0) else ()
    full_stops = full_pattern.stops

    # Pre-cache station departures per pattern and direction
    grp_totals: Dict[str, Dict[str, Fraction]] = {
        "overlap": {"q": Fraction(0), "gen": Fraction(0), "gen_nc": Fraction(0), "wait": Fraction(0), "ride": Fraction(0), "reroute": Fraction(0), "p90": Fraction(0), "max_w": Fraction(0)},
        "outer": {"q": Fraction(0), "gen": Fraction(0), "gen_nc": Fraction(0), "wait": Fraction(0), "ride": Fraction(0), "reroute": Fraction(0), "p90": Fraction(0), "max_w": Fraction(0)},
    }

    for blk in scenario.demand.od_blocks:
        vol = blk.rate * (blk.t_end - blk.t_start)
        if vol <= 0 or blk.origin == blk.dest:
            continue
        direction, grp = _od_direction_and_group(full_stops, blk.origin, blk.dest, short_stops_tuple)

        # Build direct ServiceOptions
        direct_opts: List[ServiceOption] = []
        for d in deps_full:
            fo, bo = kin_full.station_times(blk.origin, d)
            fd, bd = kin_full.station_times(blk.dest, d)
            dep_t = fo.departure if direction == "+" else bo.departure
            arr_t = fd.arrival if direction == "+" else bd.arrival
            ride = arr_t - dep_t
            direct_opts.append(ServiceOption(dep_t % cycle_period, weights.ride * ride, False, ride))

        transfer_opts: List[ServiceOption] = []
        if kin_short is not None and short_pattern is not None:
            s_set = set(short_pattern.stops)
            if blk.origin in s_set and blk.dest in s_set:
                for d in deps_short:
                    fo, bo = kin_short.station_times(blk.origin, d)
                    fd, bd = kin_short.station_times(blk.dest, d)
                    dep_t = fo.departure if direction == "+" else bo.departure
                    arr_t = fd.arrival if direction == "+" else bd.arrival
                    ride = arr_t - dep_t
                    direct_opts.append(ServiceOption(dep_t % cycle_period, weights.ride * ride, False, ride))
            elif blk.origin in s_set and blk.dest not in s_set and tb_station is not None and tb_station in s_set:
                # Possible Overlay B transfer: board short-turn to tb_station, wait for next full train to dest
                # Only meaningful if moving toward tb_station
                idx_o = full_stops.index(blk.origin)
                idx_d = full_stops.index(blk.dest)
                idx_tb = full_stops.index(tb_station)
                if (idx_o < idx_tb < idx_d) or (idx_d < idx_tb < idx_o):
                    # Next full-train departures at tb_station in same direction
                    full_tb_deps = sorted(
                        (
                            (kin_full.station_times(tb_station, df)[0 if direction == "+" else 1].departure % cycle_period)
                            for df in deps_full
                        )
                    )
                    # Full train ride tb -> dest
                    tb_call = kin_full.station_times(tb_station, Fraction(0))[0 if direction == "+" else 1]
                    dst_call = kin_full.station_times(blk.dest, Fraction(0))[0 if direction == "+" else 1]
                    ride_leg2 = dst_call.arrival - tb_call.departure
                    walk_tb = Fraction(1, 2)  # same-platform transfer at turnback station
                    for d in deps_short:
                        o_call = kin_short.station_times(blk.origin, d)[0 if direction == "+" else 1]
                        x_call = kin_short.station_times(tb_station, d)[0 if direction == "+" else 1]
                        ride_leg1 = x_call.arrival - o_call.departure
                        ready = (x_call.arrival + walk_tb) % cycle_period
                        # Next full train at tb_station
                        nxt_w = None
                        for ft in full_tb_deps:
                            if ft >= ready:
                                nxt_w = ft - ready
                                break
                        if nxt_w is None:
                            nxt_w = full_tb_deps[0] + cycle_period - ready
                        tot_ride = ride_leg1 + ride_leg2
                        fixed_c = (
                            weights.ride * tot_ride
                            + weights.walk * walk_tb
                            + weights.transfer_penalty
                            + weights.wait * nxt_w
                        )
                        transfer_opts.append(
                            ServiceOption(
                                dep_time=o_call.departure % cycle_period,
                                fixed_cost=fixed_c,
                                is_transfer=True,
                                ride_time=tot_ride,
                                transfer_wait=nxt_w,
                                walk_time=walk_tb,
                            )
                        )

        res = evaluate_od_with_choice(cycle_period, direct_opts, transfer_opts, weights, arr_beh, ch_beh)
        h_stats = evaluate_headway_stats(cycle_period, [o.dep_time for o in direct_opts], arr_beh)

        acc = grp_totals[grp]
        acc["q"] += vol
        acc["gen"] += vol * res.mean_generalized_cost
        acc["gen_nc"] += vol * res.mean_generalized_no_choice
        acc["wait"] += vol * res.mean_wait
        acc["ride"] += vol * res.mean_ride
        acc["reroute"] += vol * res.reroute_share
        acc["p90"] += vol * h_stats.p90_wait_uniform
        if h_stats.max_wait > acc["max_w"]:
            acc["max_w"] = h_stats.max_wait

    total_q = grp_totals["overlap"]["q"] + grp_totals["outer"]["q"]
    group_list: List[P3GroupMetrics] = []
    for gname in ("overlap", "outer"):
        acc = grp_totals[gname]
        q = acc["q"]
        if q > 0:
            group_list.append(
                P3GroupMetrics(
                    group_name=gname,
                    demand_share=float(q / total_q) if total_q > 0 else 0.0,
                    mean_wait=acc["wait"] / q,
                    p90_wait=acc["p90"] / q,
                    max_wait=acc["max_w"],
                    mean_ride=acc["ride"] / q,
                    mean_generalized=acc["gen"] / q,
                    reroute_share=acc["reroute"] / q,
                )
            )

    mean_gen = (grp_totals["overlap"]["gen"] + grp_totals["outer"]["gen"]) / total_q if total_q > 0 else Fraction(0)
    mean_gen_nc = (grp_totals["overlap"]["gen_nc"] + grp_totals["outer"]["gen_nc"]) / total_q if total_q > 0 else Fraction(0)

    # Train-minutes per hour (proxy for train-km proportional to operating time)
    t_min_hr = Fraction(60) * (
        k_full * (kin_full.fwd_run_total + kin_full.bwd_run_total)
        + (k_short * (kin_short.fwd_run_total + kin_short.bwd_run_total) if kin_short is not None else Fraction(0))
    ) / cycle_period

    return P3Solution(
        turnback_station=tb_station,
        cycle_period=cycle_period,
        k_full=k_full,
        k_short=k_short,
        offset_short=offset_short % cycle_period if k_short > 0 else Fraction(0),
        layover_short_end=l_short_end,
        regime_label=_classify_p3_regime(k_full, k_short),
        fleet=fleet,
        overlap_tph=overlap_tph,
        outer_tph=outer_tph,
        overlap_cv_fwd=st_fwd.cv,
        overlap_cv_bwd=st_bwd.cv,
        train_minutes_per_hour=t_min_hr,
        mean_generalized=mean_gen,
        mean_generalized_no_choice=mean_gen_nc,
        rerouting_gain=mean_gen_nc - mean_gen,
        groups=tuple(group_list),
        feasible=feasible,
    )


def optimize_p3(
    scenario: OperatingScenario,
    *,
    ratio_candidates: Sequence[Tuple[int, int]] = ((1, 0), (1, 1), (1, 2), (2, 1)),
    offset_step: Optional[Fraction] = None,
) -> P3OptimizationResult:
    """Exact optimization over turnback station, ratio, cycle headway, offset, and short layover."""
    infra = scenario.infrastructure
    full_pat = next(p for p in scenario.service_plan.patterns if p.service_class == "full")
    short_pats = [p for p in scenario.service_plan.patterns if p.service_class == "short_turn"]
    # Also auto-discover interior turnback stations if not explicitly listed as short_turn patterns
    if not short_pats:
        st_map = infra.station_map()
        for idx, s in enumerate(full_pat.stops):
            if 0 < idx < len(full_pat.stops) - 1 and "turnback" in st_map[s].roles:
                short_pats.append(
                    ServicePatternSpec(
                        id=f"A({full_pat.stops[0]}-{s})",
                        stops=full_pat.stops[: idx + 1],
                        directions=("+", "-"),
                        service_class="short_turn",
                    )
                )

    ps = scenario.service_plan.periodic_structure
    assert ps is not None
    cycles = ps.cycle_candidates if ps.cycle_candidates else ((ps.cycle_headway,) if ps.cycle_headway else (Fraction(12),))
    step = offset_step or Fraction(1, 2)

    # Baseline: single full-length pattern at baseline cycle_headway
    base_cycle = ps.cycle_headway or cycles[0]
    base_kf = int(scenario.optimization.baseline.get("k_full", 1))
    base_ks = int(scenario.optimization.baseline.get("k_short", 0))
    baseline = evaluate_p3_plan(
        scenario,
        full_pattern=full_pat,
        short_pattern=short_pats[0] if (base_ks > 0 and short_pats) else None,
        cycle_period=base_cycle,
        k_full=base_kf,
        k_short=base_ks,
        offset_short=base_cycle / 2 if base_ks > 0 else Fraction(0),
    )

    candidates: List[P3Solution] = []
    for cycle in cycles:
        # 1. Full-only options (k_short = 0)
        for kf in (1, 2, 3, 4):
            if (kf, 0) in ratio_candidates or kf <= 2:
                sol = evaluate_p3_plan(
                    scenario,
                    full_pattern=full_pat,
                    short_pattern=None,
                    cycle_period=cycle,
                    k_full=kf,
                    k_short=0,
                    offset_short=Fraction(0),
                )
                if sol.feasible:
                    candidates.append(sol)

        # 2. Short-turn combinations
        for sp in short_pats:
            st_map = infra.station_map()
            min_tb = st_map[sp.stops[-1]].min_turnback or Fraction(3)
            kin_f = compute_pattern_kinematics(infra, full_pat)
            kin_s0 = compute_pattern_kinematics(infra, sp)
            for kf, ks in ratio_candidates:
                if ks == 0 or kf == 0:
                    continue
                if kf + ks > 40:
                    continue
                # Symmetrized analytical offset + fine grid over [0, cycle / max(kf, ks))
                period_sym = cycle / max(kf, ks)
                offsets = {cycle / (kf + ks)}
                v = Fraction(0)
                while v < period_sym:
                    offsets.add(v)
                    v += step
                # Candidate short layovers: min_tb and layover that aligns backward offset with forward offset
                delta_fwd = kin_f.fwd_run_total - kin_s0.fwd_run_total
                # Backward relative shift is (kin_s.fwd + l_s) - (kin_f.fwd + l_f) mod period_sym
                target_l = min_tb + ((kin_f.fwd_run_total + kin_f.layover_end - kin_s0.fwd_run_total - min_tb) % period_sym)
                layover_cands = sorted({min_tb, target_l})

                best_local: Optional[P3Solution] = None
                for l_s in layover_cands:
                    for off in sorted(offsets):
                        sol = evaluate_p3_plan(
                            scenario,
                            full_pattern=full_pat,
                            short_pattern=sp,
                            cycle_period=cycle,
                            k_full=kf,
                            k_short=ks,
                            offset_short=off,
                            layover_short_end=l_s,
                        )
                        if not sol.feasible:
                            continue
                        if best_local is None or sol.mean_generalized < best_local.mean_generalized:
                            best_local = sol
                if best_local is not None:
                    candidates.append(best_local)

    if not candidates:
        raise ValueError("P3 在当前车底与区间频率约束下无可行方案")

    by_fleet: Dict[int, P3Solution] = {}
    for sol in candidates:
        n = sol.fleet.active_fleet
        prev = by_fleet.get(n)
        if prev is None or sol.mean_generalized < prev.mean_generalized:
            by_fleet[n] = sol

    frontier: List[P3Solution] = []
    best_obj: Optional[Fraction] = None
    for n in sorted(by_fleet):
        cand = by_fleet[n]
        if best_obj is None or cand.mean_generalized < best_obj:
            frontier.append(cand)
            best_obj = cand.mean_generalized

    best = min(candidates, key=lambda s: (s.mean_generalized, s.fleet.active_fleet))

    # Dimensionless drivers (eta_q, eta_L, turnaround_diff_ratio)
    ref_sp = short_pats[0] if short_pats else None
    eta_q = 0.0
    eta_L = 0.0
    dt_mod = 0.0
    if ref_sp is not None:
        kin_f = compute_pattern_kinematics(infra, full_pat)
        kin_s = compute_pattern_kinematics(infra, ref_sp)
        eta_L = float((kin_f.fwd_run_total - kin_s.fwd_run_total) / kin_f.fwd_run_total) if kin_f.fwd_run_total > 0 else 0.0
        dt_mod = float(((kin_f.turnaround_time - kin_s.turnaround_time) % best.cycle_period) / best.cycle_period)
        s_set = set(ref_sp.stops)
        q_in = Fraction(0)
        q_out = Fraction(0)
        for blk in scenario.demand.od_blocks:
            vol = blk.rate * (blk.t_end - blk.t_start)
            if blk.origin in s_set and blk.dest in s_set:
                q_in += vol
            else:
                q_out += vol
        eta_q = float(q_out / q_in) if q_in > 0 else 0.0

    return P3OptimizationResult(
        best=best,
        baseline=baseline,
        fleet_frontier=tuple(frontier),
        all_candidates=tuple(candidates),
        dimensionless_drivers={
            "eta_q": round(eta_q, 6),
            "eta_L": round(eta_L, 6),
            "turnaround_diff_mod_ratio": round(dt_mod, 6),
        },
    )
