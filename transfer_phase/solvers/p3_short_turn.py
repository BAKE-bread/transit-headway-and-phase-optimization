"""P3 solver: Short-turn / full-length operating plan optimization (radial + diametral nested & staggered, CR-004)."""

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
    turnback_station: Optional[str]          # primary turnback label ("S12" or "S4-S14" for nested/staggered)
    turnback_stations: Tuple[str, ...]       # all interior turnback stations used
    cycle_period: Fraction
    k_full: int
    k_short: int
    pattern_trips: Dict[str, int]
    offset_short: Fraction
    layover_short_end: Fraction
    regime_label: str  # full_only | short_1_1 | short_1_2 | short_2_1 | staggered_1_1_1 | core_uniform_*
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
    interleaving_sequence: Optional[Tuple[str, ...]] = None


@dataclass(frozen=True)
class P3OptimizationResult:
    best: P3Solution
    baseline: P3Solution
    fleet_frontier: Tuple[P3Solution, ...]
    all_candidates: Tuple[P3Solution, ...]
    dimensionless_drivers: Dict[str, float]


def _classify_p3_regime(k_full: int, k_short: int, *, is_staggered: bool = False) -> str:
    if is_staggered:
        return "staggered_1_1_1"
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


def build_p3_interleaving_departures(
    scenario: OperatingScenario,
    *,
    full_pattern: ServicePatternSpec,
    short_pattern: ServicePatternSpec,
    cycle_period: Fraction,
    interleaving_sequence: Sequence[str],
    short_phase_shift: Fraction = Fraction(0),
    layover_full_end: Optional[Fraction] = None,
) -> Tuple[List[Fraction], List[Fraction], Fraction]:
    """Compute exact full & short origin departures for a core-uniform interleaving sequence.

    For a sequence such as ("full", "full", "short", "full", "short") of length M,
    the M slots depart the core entry station S_L at strictly uniform times
    `(f_at_start + i * T / M) % T`. Also returns the smallest short-turn layover
    `>= min_turnback` that aligns the reverse core departures with zero headway CV.
    """
    seq = tuple(str(x) for x in interleaving_sequence)
    if not seq:
        raise ValueError("interleaving_sequence must be non-empty")
    for item in seq:
        if item not in ("full", "short"):
            raise ValueError(f"Unsupported interleaving slot {item!r}; expected 'full' or 'short'")

    infra = scenario.infrastructure
    st_map = infra.station_map()
    kin_f = compute_pattern_kinematics(infra, full_pattern, layover_end=layover_full_end)
    kin_s = compute_pattern_kinematics(infra, short_pattern)
    m = len(seq)
    slot_step = cycle_period / m
    f_at_start = kin_f.fwd_call(short_pattern.stops[0]).departure

    deps_full: List[Fraction] = []
    deps_short: List[Fraction] = []
    full_slots: List[int] = []
    short_slots: List[int] = []
    for idx, kind in enumerate(seq):
        if kind == "full":
            deps_full.append((idx * slot_step) % cycle_period)
            full_slots.append(idx)
        else:
            deps_short.append((f_at_start + idx * slot_step + short_phase_shift) % cycle_period)
            short_slots.append(idx)

    # Find smallest layover_short_end >= min_tb achieving uniform reverse core headways (CV_bwd == 0)
    min_tb = st_map[short_pattern.stops[-1]].min_turnback or Fraction(3)
    c_full_bwd = kin_f.fwd_run_total + kin_f.layover_end + kin_f.bwd_call(short_pattern.stops[-1]).departure
    c_short_bwd0 = f_at_start + short_phase_shift + kin_s.fwd_run_total + min_tb
    full_set = set(full_slots)
    valid_shifts = [k for k in range(m) if all(((s + k) % m) not in full_set for s in short_slots)]
    if not valid_shifts:
        valid_shifts = [0]
    candidate_lays = [
        min_tb + ((c_full_bwd + k * slot_step - c_short_bwd0) % cycle_period)
        for k in valid_shifts
    ]
    ideal_layover = min(candidate_lays)
    return deps_full, deps_short, ideal_layover


def evaluate_p3_multi_plan(
    scenario: OperatingScenario,
    *,
    full_pattern: ServicePatternSpec,
    active_patterns: Sequence[Tuple[ServicePatternSpec, int, Fraction, Optional[Fraction]]],
    cycle_period: Fraction,
    regime_override: Optional[str] = None,
    explicit_departures: Optional[Mapping[str, Sequence[Fraction]]] = None,
    interleaving_sequence: Optional[Sequence[str]] = None,
) -> P3Solution:
    """Exact generalized P3 evaluator supporting radial, diametral nested (S4-S14), staggered (1:1:1),
    and core-uniform custom interleaving sequences such as (F, F, S, F, S).

    Each item in `active_patterns` is (pattern, trips_in_cycle, origin_phase, layover_end_override).
    """
    infra = scenario.infrastructure
    st_map = infra.station_map()
    full_stops = full_pattern.stops
    full_ends = {full_stops[0], full_stops[-1]}

    kinematics: Dict[str, PatternKinematics] = {}
    pat_deps: Dict[str, List[Fraction]] = {}
    pat_trips: Dict[str, int] = {}
    used_patterns: List[ServicePatternSpec] = []
    tb_set: List[str] = []

    k_full = 0
    k_short = 0
    offset_short = Fraction(0)
    layover_short_end = Fraction(0)

    for pat, k, phase, l_end in active_patterns:
        explicit = explicit_departures.get(pat.id) if explicit_departures is not None else None
        effective_k = len(explicit) if explicit is not None else k
        if effective_k <= 0:
            continue
        kin = compute_pattern_kinematics(infra, pat, layover_end=l_end)
        kinematics[pat.id] = kin
        if explicit is not None:
            pat_deps[pat.id] = [d % cycle_period for d in explicit]
        else:
            pat_deps[pat.id] = _pattern_departures_in_cycle(cycle_period, effective_k, phase)
        pat_trips[pat.id] = effective_k
        used_patterns.append(pat)
        if pat.id == full_pattern.id:
            k_full = effective_k
        else:
            k_short += effective_k
            offset_short = (pat_deps[pat.id][0] if pat_deps[pat.id] else phase) % cycle_period
            layover_short_end = kin.layover_end
            for end_st in (pat.stops[0], pat.stops[-1]):
                if end_st not in full_ends and end_st not in tb_set:
                    tb_set.append(end_st)

    fleet = compute_periodic_fleet(
        cycle_period,
        pat_deps,
        kinematics,
        shared_pool=scenario.service_plan.fleet.shared_pool,
    )

    feasible = True
    if scenario.service_plan.fleet.max_trains is not None and fleet.active_fleet > scenario.service_plan.fleet.max_trains:
        feasible = False

    # Segment frequencies and interior turnback capacities (checks BOTH endpoints for diametral nested!)
    seg_trips: Dict[Tuple[str, str], int] = {}
    tb_trips: Dict[str, int] = {}
    for pat in used_patterns:
        k = pat_trips[pat.id]
        for a, b in zip(pat.stops, pat.stops[1:]):
            ek = tuple(sorted((a, b)))
            seg_trips[ek] = seg_trips.get(ek, 0) + k
        for end_st in (pat.stops[0], pat.stops[-1]):
            if end_st not in full_ends:
                tb_trips[end_st] = tb_trips.get(end_st, 0) + k

    for st_id, cnt in tb_trips.items():
        if "turnback" not in st_map[st_id].roles:
            feasible = False
        cap = st_map[st_id].turnback_max_tph
        if cap is not None and Fraction(60) * cnt / cycle_period > cap:
            feasible = False

    max_seg_k = 0
    min_seg_k = 10**9
    for seg in infra.segments:
        ek = tuple(sorted((seg.from_station, seg.to_station)))
        cnt = seg_trips.get(ek, 0)
        max_seg_k = max(max_seg_k, cnt)
        min_seg_k = min(min_seg_k, cnt)
        tph_here = Fraction(60) * cnt / cycle_period
        if tph_here < seg.min_freq_tph_fwd or tph_here < seg.min_freq_tph_bwd:
            feasible = False

    overlap_tph = Fraction(60) * max_seg_k / cycle_period
    outer_tph = Fraction(60) * (min_seg_k if min_seg_k < 10**9 else k_full) / cycle_period

    # Common core station set: intersection of all active patterns' stop sets
    core_set = set(full_stops)
    for pat in used_patterns:
        core_set &= set(pat.stops)
    core_ordered = [s for s in full_stops if s in core_set]
    anchor = core_ordered[len(core_ordered) // 2] if core_ordered else full_stops[0]

    fwd_all: List[Fraction] = []
    bwd_all: List[Fraction] = []
    for pat in used_patterns:
        kin = kinematics[pat.id]
        if anchor not in kin.stops:
            continue
        for d in pat_deps[pat.id]:
            fc, bc = kin.station_times(anchor, d)
            fwd_all.append(fc.departure % cycle_period)
            bwd_all.append(bc.departure % cycle_period)

    st_fwd = evaluate_headway_stats(cycle_period, fwd_all, scenario.behavior.arrival)
    st_bwd = evaluate_headway_stats(cycle_period, bwd_all, scenario.behavior.arrival)
    min_h_req = max((s.min_headway for s in infra.segments), default=Fraction(2))
    if (st_fwd.gaps and min(st_fwd.gaps) < min_h_req) or (st_bwd.gaps and min(st_bwd.gaps) < min_h_req):
        feasible = False

    # Precompute all physical train runs in cycle
    trip_records: List[Tuple[str, str, Dict[str, Tuple[Fraction, Fraction]]]] = []
    for pat in used_patterns:
        kin = kinematics[pat.id]
        for d in pat_deps[pat.id]:
            fwd_map: Dict[str, Tuple[Fraction, Fraction]] = {}
            bwd_map: Dict[str, Tuple[Fraction, Fraction]] = {}
            for st in kin.stops:
                fc, bc = kin.station_times(st, d)
                fwd_map[st] = (fc.arrival, fc.departure)
                bwd_map[st] = (bc.arrival, bc.departure)
            trip_records.append((pat.id, "+", fwd_map))
            trip_records.append((pat.id, "-", bwd_map))

    weights = scenario.optimization.weights
    arr_beh = scenario.behavior.arrival
    ch_beh = scenario.behavior.choice
    walk_tb = Fraction(1, 2)  # same-platform transfer at interior turnback

    grp_totals: Dict[str, Dict[str, Fraction]] = {
        "overlap": {"q": Fraction(0), "gen": Fraction(0), "gen_nc": Fraction(0), "wait": Fraction(0), "ride": Fraction(0), "reroute": Fraction(0), "p90": Fraction(0), "max_w": Fraction(0)},
        "outer": {"q": Fraction(0), "gen": Fraction(0), "gen_nc": Fraction(0), "wait": Fraction(0), "ride": Fraction(0), "reroute": Fraction(0), "p90": Fraction(0), "max_w": Fraction(0)},
    }

    for blk in scenario.demand.od_blocks:
        vol = blk.rate * (blk.t_end - blk.t_start)
        if vol <= 0 or blk.origin == blk.dest:
            continue
        grp = "overlap" if (blk.origin in core_set and blk.dest in core_set) else "outer"
        idx_o = full_stops.index(blk.origin)
        idx_d = full_stops.index(blk.dest)

        direct_opts: List[ServiceOption] = []
        for _pid, _dir, cmap in trip_records:
            if blk.origin in cmap and blk.dest in cmap and cmap[blk.origin][1] < cmap[blk.dest][0]:
                dep_o = cmap[blk.origin][1]
                ride = cmap[blk.dest][0] - dep_o
                direct_opts.append(ServiceOption(dep_o % cycle_period, weights.ride * ride, False, ride))

        # Overlay B: transfer at ANY interior turnback lying strictly between origin and dest
        transfer_opts: List[ServiceOption] = []
        if ch_beh.allow_branch_transfer and tb_set:
            for x_st in tb_set:
                idx_x = full_stops.index(x_st)
                if not ((idx_o < idx_x < idx_d) or (idx_d < idx_x < idx_o)):
                    continue
                leg2_deps: List[Tuple[Fraction, Fraction]] = []
                leg1_runs: List[Tuple[Fraction, Fraction, Fraction]] = []
                for _pid, _dir, cmap in trip_records:
                    if blk.origin in cmap and x_st in cmap and blk.dest not in cmap and cmap[blk.origin][1] < cmap[x_st][0]:
                        leg1_runs.append((cmap[blk.origin][1], cmap[x_st][0], cmap[x_st][0] - cmap[blk.origin][1]))
                    if x_st in cmap and blk.dest in cmap and cmap[x_st][1] < cmap[blk.dest][0]:
                        leg2_deps.append((cmap[x_st][1] % cycle_period, cmap[blk.dest][0] - cmap[x_st][1]))
                if not leg1_runs or not leg2_deps:
                    continue
                leg2_deps.sort(key=lambda x: x[0])
                for dep_o, arr_x, ride1 in leg1_runs:
                    ready = (arr_x + walk_tb) % cycle_period
                    chosen = None
                    for dx, r2 in leg2_deps:
                        if dx >= ready:
                            chosen = (dx - ready, r2)
                            break
                    if chosen is None:
                        dx, r2 = leg2_deps[0]
                        chosen = (dx + cycle_period - ready, r2)
                    w2, ride2 = chosen
                    tot_ride = ride1 + ride2
                    fixed_c = weights.ride * tot_ride + weights.walk * walk_tb + weights.transfer_penalty + weights.wait * w2
                    transfer_opts.append(
                        ServiceOption(dep_o % cycle_period, fixed_c, True, tot_ride, transfer_wait=w2, walk_time=walk_tb)
                    )

        if not direct_opts and not transfer_opts:
            feasible = False
            continue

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

    t_min_hr = Fraction(60) * sum(
        (pat_trips[p.id] * (kinematics[p.id].fwd_run_total + kinematics[p.id].bwd_run_total) for p in used_patterns),
        Fraction(0),
    ) / cycle_period

    tb_label = "-".join(tb_set) if tb_set else None
    regime = regime_override or _classify_p3_regime(k_full, k_short, is_staggered=(len(used_patterns) >= 3))

    return P3Solution(
        turnback_station=tb_label,
        turnback_stations=tuple(tb_set),
        cycle_period=cycle_period,
        k_full=k_full,
        k_short=k_short,
        pattern_trips=pat_trips,
        offset_short=offset_short,
        layover_short_end=layover_short_end,
        regime_label=regime,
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
        interleaving_sequence=tuple(interleaving_sequence) if interleaving_sequence else None,
    )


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
    layover_full_end: Optional[Fraction] = None,
    interleaving_sequence: Optional[Sequence[str]] = None,
    short_phase_shift: Fraction = Fraction(0),
) -> P3Solution:
    """Backward-compatible single short-turn wrapper around `evaluate_p3_multi_plan`."""
    if interleaving_sequence and short_pattern is not None:
        deps_f, deps_s, ideal_lay = build_p3_interleaving_departures(
            scenario,
            full_pattern=full_pattern,
            short_pattern=short_pattern,
            cycle_period=cycle_period,
            interleaving_sequence=interleaving_sequence,
            short_phase_shift=short_phase_shift,
            layover_full_end=layover_full_end,
        )
        eff_short_lay = layover_short_end if layover_short_end is not None else ideal_lay
        active_il: List[Tuple[ServicePatternSpec, int, Fraction, Optional[Fraction]]] = [
            (full_pattern, len(deps_f), Fraction(0), layover_full_end)
        ]
        explicit: Dict[str, List[Fraction]] = {full_pattern.id: deps_f}
        if deps_s:
            active_il.append((short_pattern, len(deps_s), deps_s[0], eff_short_lay))
            explicit[short_pattern.id] = deps_s
        return evaluate_p3_multi_plan(
            scenario,
            full_pattern=full_pattern,
            active_patterns=active_il,
            cycle_period=cycle_period,
            regime_override=f"core_uniform_{len(deps_f)}_{len(deps_s)}" if deps_s else "full_only",
            explicit_departures=explicit,
            interleaving_sequence=tuple(interleaving_sequence),
        )

    active: List[Tuple[ServicePatternSpec, int, Fraction, Optional[Fraction]]] = [
        (full_pattern, k_full, Fraction(0), layover_full_end)
    ]
    if short_pattern is not None and k_short > 0:
        active.append((short_pattern, k_short, offset_short, layover_short_end))
    return evaluate_p3_multi_plan(
        scenario,
        full_pattern=full_pattern,
        active_patterns=active,
        cycle_period=cycle_period,
    )


DEFAULT_CORE_UNIFORM_SEQUENCES: Tuple[Tuple[str, ...], ...] = (
    ("full", "short"),
    ("full", "full", "short"),
    ("full", "short", "short"),
    ("full", "full", "short", "full", "short"),  # (大、大、小、大、小) 3:2 core-uniform!
    ("full", "short", "full", "short", "short"),  # (大、小、大、小、小) 2:3 core-uniform!
    ("full", "full", "full", "short"),            # (大、大、大、小) 3:1 core-uniform!
)


def optimize_p3(
    scenario: OperatingScenario,
    *,
    ratio_candidates: Sequence[Tuple[int, int]] = ((1, 0), (1, 1), (1, 2), (2, 1), (3, 2)),
    offset_step: Optional[Fraction] = None,
    include_staggered: bool = True,
    include_core_uniform_interleaving: bool = False,
    interleaving_candidates: Sequence[Sequence[str]] = DEFAULT_CORE_UNIFORM_SEQUENCES,
) -> P3OptimizationResult:
    """Exact optimization over radial, diametral nested (S4-S14), and staggered (1:1:1) short-turn plans."""
    infra = scenario.infrastructure
    st_map = infra.station_map()
    full_pat = next(p for p in scenario.service_plan.patterns if p.service_class == "full")
    short_pats = [p for p in scenario.service_plan.patterns if p.service_class == "short_turn"]

    # Auto-discover interior turnback patterns if none explicitly supplied
    if not short_pats:
        interior_tbs = [s for s in full_pat.stops[1:-1] if "turnback" in st_map[s].roles]
        for s in interior_tbs:
            idx = full_pat.stops.index(s)
            short_pats.append(
                ServicePatternSpec(
                    id=f"A({full_pat.stops[0]}-{s})",
                    stops=full_pat.stops[: idx + 1],
                    directions=("+", "-"),
                    service_class="short_turn",
                )
            )
        if len(interior_tbs) >= 2:
            i_l = full_pat.stops.index(interior_tbs[0])
            i_r = full_pat.stops.index(interior_tbs[-1])
            if i_r > i_l:
                short_pats.append(
                    ServicePatternSpec(
                        id=f"A({interior_tbs[0]}-{interior_tbs[-1]})",
                        stops=full_pat.stops[i_l : i_r + 1],
                        directions=("+", "-"),
                        service_class="short_turn",
                    )
                )

    ps = scenario.service_plan.periodic_structure
    assert ps is not None
    cycles = ps.cycle_candidates if ps.cycle_candidates else ((ps.cycle_headway,) if ps.cycle_headway else (Fraction(12),))
    step = offset_step or Fraction(1, 2)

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
    kin_f = compute_pattern_kinematics(infra, full_pat)

    for cycle in cycles:
        # 1. Full-only options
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

        # 2. Single short-turn (radial OR diametral nested S_L-S_R)
        for sp in short_pats:
            min_tb = st_map[sp.stops[-1]].min_turnback or Fraction(3)
            kin_s0 = compute_pattern_kinematics(infra, sp)
            # Offset of full train at short pattern's start station S_L
            f_at_start = kin_f.fwd_call(sp.stops[0]).departure
            # Right-tail turnaround coupling at sp.stops[-1]
            f_at_end_bwd = kin_f.fwd_run_total + kin_f.layover_end + kin_f.bwd_call(sp.stops[-1]).departure
            s_at_end_bwd0 = f_at_start + kin_s0.fwd_run_total + min_tb

            for kf, ks in ratio_candidates:
                if ks == 0 or kf == 0 or kf + ks > 40:
                    continue
                period_sym = cycle / max(kf, ks)
                # Anchor offsets relative to full train passing sp.stops[0]
                offsets = {(f_at_start + cycle / (kf + ks)) % period_sym}
                v = Fraction(0)
                while v < period_sym:
                    offsets.add(v)
                    v += step
                target_l = min_tb + ((f_at_end_bwd - s_at_end_bwd0) % period_sym)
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

        # 3. Diametral staggered overlapping 1:1:1 (A-E : A-D : B-E), inspired by LEGACY/交路测试.txt (CR-004)
        if include_staggered:
            nested = [sp for sp in short_pats if sp.stops[0] != full_pat.stops[0] and sp.stops[-1] != full_pat.stops[-1]]
            for sp in nested:
                s_left, s_right = sp.stops[0], sp.stops[-1]
                idx_l = full_pat.stops.index(s_left)
                idx_r = full_pat.stops.index(s_right)
                pat_left = ServicePatternSpec(
                    id=f"A({full_pat.stops[0]}-{s_right})",
                    stops=full_pat.stops[: idx_r + 1],
                    directions=("+", "-"),
                    service_class="short_turn",
                )
                pat_right = ServicePatternSpec(
                    id=f"A({s_left}-{full_pat.stops[-1]})",
                    stops=full_pat.stops[idx_l:],
                    directions=("+", "-"),
                    service_class="short_turn",
                )
                f_at_l = kin_f.fwd_call(s_left).departure
                # Space 3 departures evenly in core: full at 0, pat_left at T/3, pat_right aligned at (f_at_l + 2T/3)
                for p1, p2 in ((cycle / 3, (f_at_l + 2 * cycle / 3) % cycle), (2 * cycle / 3, (f_at_l + cycle / 3) % cycle)):
                    sol = evaluate_p3_multi_plan(
                        scenario,
                        full_pattern=full_pat,
                        active_patterns=[
                            (full_pat, 1, Fraction(0), None),
                            (pat_left, 1, p1, None),
                            (pat_right, 1, p2, None),
                        ],
                        cycle_period=cycle,
                        regime_override="staggered_1_1_1",
                    )
                    if sol.feasible:
                        candidates.append(sol)

        # 4. Core-uniform mixed-ratio interleaving sequences such as (F, F, S, F, S) (CR-010 Desktop)
        if include_core_uniform_interleaving:
            for sp in short_pats:
                min_tb = st_map[sp.stops[-1]].min_turnback or Fraction(3)
                for seq in interleaving_candidates:
                    if not seq or "full" not in seq or "short" not in seq:
                        continue
                    _, _, ideal_lay = build_p3_interleaving_departures(
                        scenario,
                        full_pattern=full_pat,
                        short_pattern=sp,
                        cycle_period=cycle,
                        interleaving_sequence=seq,
                    )
                    best_seq_sol: Optional[P3Solution] = None
                    for l_cand in sorted({min_tb, ideal_lay}):
                        sol = evaluate_p3_plan(
                            scenario,
                            full_pattern=full_pat,
                            short_pattern=sp,
                            cycle_period=cycle,
                            k_full=sum(1 for x in seq if x == "full"),
                            k_short=sum(1 for x in seq if x == "short"),
                            offset_short=Fraction(0),
                            layover_short_end=l_cand,
                            interleaving_sequence=seq,
                        )
                        if sol.feasible and (best_seq_sol is None or sol.mean_generalized < best_seq_sol.mean_generalized):
                            best_seq_sol = sol
                    if best_seq_sol is not None:
                        candidates.append(best_seq_sol)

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

    ref_sp = short_pats[0] if short_pats else None
    eta_q = 0.0
    eta_L = 0.0
    dt_mod = 0.0
    if ref_sp is not None:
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
