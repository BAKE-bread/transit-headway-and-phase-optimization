"""P4 solver: Generalized Y-branch Takt timetable optimization (CR-001 & CR-003).

Handles:
- Primary / secondary asymmetric branches;
- Trunk core segment + trunk outer suburban segment (intermediate trunk turnback S_T);
- Infrastructure Mode I (junction turnback forbidden) vs Mode II (junction turnback allowed,
  unlocking junction_turnback and branch_shuttle patterns);
- 10-60 minute clock-face Takt cycle, <= 4 active patterns, <= 40 trunk trips/cycle;
- Bidirectional junction diverge/merge safety headway and synchronized branch-to-branch transfers;
- Independent vs pooled periodic fleet sizing (CR-003) and Overlay B arrival/choice.
"""

from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass
from fractions import Fraction
from typing import Dict, List, Mapping, Optional, Sequence, Set, Tuple

from ..eval.corridor_headways import ServiceOption, evaluate_headway_stats, evaluate_od_with_choice
from ..eval.periodic_transfer import exact_cycle_transfer_wait
from ..eval.physics import FleetSummary, PatternKinematics, compute_pattern_kinematics, compute_periodic_fleet
from ..schema.types import InfrastructureSpec, OperatingScenario, ServicePatternSpec


@dataclass(frozen=True)
class YTopologyParsed:
    trunk_terminal: str
    junction: str
    primary_terminal: str
    secondary_terminal: str
    trunk_stops: Tuple[str, ...]          # S0 .. S_J
    trunk_turnback: Optional[str]         # interior S_T on trunk if present
    primary_branch_stops: Tuple[str, ...]  # S_J .. S_M1
    secondary_branch_stops: Tuple[str, ...]  # S_J .. S_M2
    junction_allows_turnback: bool


@dataclass(frozen=True)
class P4GroupMetrics:
    group_name: str  # trunk_core | trunk_outer | primary_branch | secondary_branch | branch_to_branch
    demand_share: float
    mean_wait: Fraction
    p90_wait: Fraction
    max_wait: Fraction
    mean_ride: Fraction
    mean_generalized: Fraction
    transfer_share: Fraction


@dataclass(frozen=True)
class P4Solution:
    cycle_period: Fraction
    active_patterns: Tuple[str, ...]
    pattern_trips: Dict[str, int]
    trunk_interleaving: Tuple[str, ...]
    pattern_departures: Dict[str, Tuple[Fraction, ...]]
    branch_layovers: Dict[str, Fraction]
    regime_label: str  # even_branches | asym_branches | branches_plus_trunk_short | branches_plus_junction_short | main_plus_branch_shuttle
    fleet: FleetSummary
    trunk_core_tph: Fraction
    trunk_outer_tph: Fraction
    primary_tph: Fraction
    secondary_tph: Fraction
    trunk_core_cv_fwd: float
    trunk_core_cv_bwd: float
    min_junction_gap_fwd: Fraction
    min_junction_gap_bwd: Fraction
    mean_generalized: Fraction
    mean_generalized_no_choice: Fraction
    rerouting_gain: Fraction
    groups: Tuple[P4GroupMetrics, ...]
    junction_turnback_enabled: bool
    feasible: bool


@dataclass(frozen=True)
class P4OptimizationResult:
    best: P4Solution
    baseline: P4Solution
    fleet_frontier: Tuple[P4Solution, ...]
    all_candidates: Tuple[P4Solution, ...]
    topology: YTopologyParsed
    dimensionless_drivers: Dict[str, float]


def parse_y_topology(scenario: OperatingScenario) -> YTopologyParsed:
    """Parse a Y-branch infrastructure graph into trunk, core turnback, primary & secondary branches."""
    infra = scenario.infrastructure
    st_map = infra.station_map()
    adj: Dict[str, List[str]] = defaultdict(list)
    for seg in infra.segments:
        adj[seg.from_station].append(seg.to_station)
        adj[seg.to_station].append(seg.from_station)

    junction = next(s.id for s in infra.stations if "junction" in s.roles)
    terminals = [s.id for s in infra.stations if len(adj[s.id]) == 1]
    if len(terminals) != 3:
        raise ValueError(f"Y 形拓扑须有 3 个端点，当前为 {terminals}")

    def _path(start: str, end: str) -> Tuple[str, ...]:
        q = deque([(start, [start])])
        seen = {start}
        while q:
            cur, path = q.popleft()
            if cur == end:
                return tuple(path)
            for nxt in adj[cur]:
                if nxt not in seen:
                    seen.add(nxt)
                    q.append((nxt, path + [nxt]))
        raise ValueError(f"无法找到 {start} 到 {end} 的路径")

    # Trunk terminal is the one with smallest station index (S0 by convention) or matched by pattern[0].stops[0]
    if scenario.service_plan.patterns:
        first_origin = scenario.service_plan.patterns[0].stops[0]
        trunk_term = first_origin if first_origin in terminals else min(terminals, key=lambda s: int(s[1:]))
    else:
        trunk_term = min(terminals, key=lambda s: int(s[1:]))

    other_terms = [t for t in terminals if t != trunk_term]
    trunk_stops = _path(trunk_term, junction)
    b_paths = {t: _path(junction, t) for t in other_terms}

    # Rank branches by total OD volume touching each branch (strictly excluding junction) -> primary vs secondary
    b_vols: Dict[str, Fraction] = {t: Fraction(0) for t in other_terms}
    for t, bp in b_paths.items():
        b_nodes = set(bp[1:])
        for blk in scenario.demand.od_blocks:
            vol = blk.rate * (blk.t_end - blk.t_start)
            if blk.origin in b_nodes or blk.dest in b_nodes:
                b_vols[t] += vol
    other_terms.sort(key=lambda t: (-b_vols[t], int(t[1:])))
    primary_term, secondary_term = other_terms[0], other_terms[1]

    # Interior trunk turnback station (closest to midpoint / last interior turnback before junction)
    interior_tbs = [s for s in trunk_stops[1:-1] if "turnback" in st_map[s].roles]
    trunk_tb = interior_tbs[-1] if interior_tbs else None

    return YTopologyParsed(
        trunk_terminal=trunk_term,
        junction=junction,
        primary_terminal=primary_term,
        secondary_terminal=secondary_term,
        trunk_stops=trunk_stops,
        trunk_turnback=trunk_tb,
        primary_branch_stops=b_paths[primary_term],
        secondary_branch_stops=b_paths[secondary_term],
        junction_allows_turnback=("turnback" in st_map[junction].roles),
    )


def legal_y_patterns(topo: YTopologyParsed) -> Dict[str, ServicePatternSpec]:
    """Construct the exact set of legally permitted patterns given junction/trunk turnback roles."""
    p_primary = ServicePatternSpec(
        id=f"A({topo.trunk_terminal}-{topo.primary_terminal})",
        stops=topo.trunk_stops + topo.primary_branch_stops[1:],
        directions=("+", "-"),
        service_class="branch_primary",
    )
    p_secondary = ServicePatternSpec(
        id=f"A({topo.trunk_terminal}-{topo.secondary_terminal})",
        stops=topo.trunk_stops + topo.secondary_branch_stops[1:],
        directions=("+", "-"),
        service_class="branch_secondary",
    )
    out: Dict[str, ServicePatternSpec] = {
        "branch_primary": p_primary,
        "branch_secondary": p_secondary,
    }
    if topo.trunk_turnback is not None:
        tb_idx = topo.trunk_stops.index(topo.trunk_turnback)
        if topo.junction_allows_turnback:
            # Mode II: trunk core short-turn directly covers S4..S10 near junction
            out["trunk_core_short"] = ServicePatternSpec(
                id=f"A({topo.trunk_turnback}-{topo.junction})",
                stops=topo.trunk_stops[tb_idx:],
                directions=("+", "-"),
                service_class="trunk_core_short",
            )
        else:
            # Mode I (junction turnback forbidden): core + primary branch short-turn S4..S15
            out["trunk_core_short"] = ServicePatternSpec(
                id=f"A({topo.trunk_turnback}-{topo.primary_terminal})",
                stops=topo.trunk_stops[tb_idx:] + topo.primary_branch_stops[1:],
                directions=("+", "-"),
                service_class="trunk_core_short",
            )
    if topo.junction_allows_turnback:
        out["junction_turnback"] = ServicePatternSpec(
            id=f"A({topo.trunk_terminal}-{topo.junction})",
            stops=topo.trunk_stops,
            directions=("+", "-"),
            service_class="junction_turnback",
        )
        out["branch_shuttle"] = ServicePatternSpec(
            id=f"A({topo.junction}-{topo.secondary_terminal})",
            stops=topo.secondary_branch_stops,
            directions=("+", "-"),
            service_class="branch_shuttle",
        )
    return out


def _classify_p4_regime(counts: Mapping[str, int]) -> str:
    k1 = counts.get("branch_primary", 0)
    k2 = counts.get("branch_secondary", 0)
    ks = counts.get("trunk_core_short", 0)
    kj = counts.get("junction_turnback", 0)
    ksh = counts.get("branch_shuttle", 0)
    if ksh > 0 and k2 == 0:
        return "main_plus_branch_shuttle"
    if kj > 0:
        return "branches_plus_junction_short"
    if ks > 0:
        return "branches_plus_trunk_short"
    if k1 == k2:
        return "even_branches"
    return "asym_branches"


def _classify_y_od(topo: YTopologyParsed, origin: str, dest: str) -> str:
    core_set = set(topo.trunk_stops[topo.trunk_stops.index(topo.trunk_turnback) :]) if topo.trunk_turnback else set(topo.trunk_stops)
    trunk_set = set(topo.trunk_stops)
    b1_strict = set(topo.primary_branch_stops[1:])
    b2_strict = set(topo.secondary_branch_stops[1:])

    if (origin in b1_strict and dest in b2_strict) or (origin in b2_strict and dest in b1_strict):
        return "branch_to_branch"
    if origin in b1_strict or dest in b1_strict:
        return "primary_branch"
    if origin in b2_strict or dest in b2_strict:
        return "secondary_branch"
    if origin in core_set and dest in core_set:
        return "trunk_core"
    return "trunk_outer"


def _spread_interleaving(counts: Mapping[str, int], order_keys: Sequence[str]) -> Tuple[str, ...]:
    """Build well-spaced Bresenham-like cyclic interleaving of trunk patterns."""
    items = [(k, counts[k]) for k in order_keys if counts.get(k, 0) > 0]
    total = sum(c for _, c in items)
    if total == 0:
        return ()
    # Bjorklund / largest-remainder balanced spacing
    rem = {k: 0 for k, _ in items}
    seq: List[str] = []
    for _ in range(total):
        best_k = None
        best_val = -1
        for k, cnt in items:
            rem[k] += cnt
            if rem[k] > best_val:
                best_val = rem[k]
                best_k = k
        assert best_k is not None
        rem[best_k] -= total
        seq.append(best_k)
    return tuple(seq)


def evaluate_p4_plan(
    scenario: OperatingScenario,
    topo: YTopologyParsed,
    patterns_by_role: Mapping[str, ServicePatternSpec],
    *,
    cycle_period: Fraction,
    role_counts: Mapping[str, int],
    trunk_interleaving: Sequence[str],
    trunk_departures: Sequence[Fraction],
    shuttle_phase: Fraction = Fraction(0),
    branch_layovers: Optional[Mapping[str, Fraction]] = None,
) -> P4Solution:
    """Exact physically coupled evaluation of a Y-branch Takt timetable."""
    infra = scenario.infrastructure
    st_map = infra.station_map()
    layovers = dict(branch_layovers or {})

    active_roles = [r for r, c in role_counts.items() if c > 0]
    if len(active_roles) > 4:
        raise ValueError("违反 CR-001：单方案启用交路不得超过 4 条")

    # Build kinematics per active pattern
    kinematics: Dict[str, PatternKinematics] = {}
    role_to_pid: Dict[str, str] = {}
    for role in active_roles:
        pat = patterns_by_role[role]
        role_to_pid[role] = pat.id
        l_end = layovers.get(role)
        kinematics[pat.id] = compute_pattern_kinematics(infra, pat, layover_end=l_end)

    # Assign departures per pattern (align patterns starting at trunk_turnback S4 so S4/S10 core spacing is even)
    pat_deps: Dict[str, List[Fraction]] = {role_to_pid[r]: [] for r in active_roles}
    kin_ref = kinematics.get(role_to_pid.get("branch_primary", "")) or next(iter(kinematics.values()))
    s4_shift = kin_ref.fwd_call(topo.trunk_turnback).departure if (topo.trunk_turnback and topo.trunk_turnback in kin_ref.stops) else Fraction(0)
    for role, dep in zip(trunk_interleaving, trunk_departures):
        if role in role_to_pid:
            pid = role_to_pid[role]
            if patterns_by_role[role].stops[0] == topo.trunk_turnback:
                pat_deps[pid].append((dep + s4_shift) % cycle_period)
            else:
                pat_deps[pid].append(dep % cycle_period)
    if role_counts.get("branch_shuttle", 0) > 0:
        ksh = role_counts["branch_shuttle"]
        sh_pid = role_to_pid["branch_shuttle"]
        step = cycle_period / ksh
        pat_deps[sh_pid] = [(shuttle_phase + i * step) % cycle_period for i in range(ksh)]

    fleet = compute_periodic_fleet(
        cycle_period,
        pat_deps,
        kinematics,
        shared_pool=scenario.service_plan.fleet.shared_pool,
    )

    feasible = True
    if scenario.service_plan.fleet.max_trains is not None and fleet.active_fleet > scenario.service_plan.fleet.max_trains:
        feasible = False

    # Segment frequencies (tph)
    k1 = role_counts.get("branch_primary", 0)
    k2 = role_counts.get("branch_secondary", 0)
    ks = role_counts.get("trunk_core_short", 0)
    kj = role_counts.get("junction_turnback", 0)
    ksh = role_counts.get("branch_shuttle", 0)

    trunk_core_tph = Fraction(60) * (k1 + k2 + ks + kj) / cycle_period
    trunk_outer_tph = Fraction(60) * (k1 + k2 + kj) / cycle_period
    ks_serves_b1 = ks > 0 and "trunk_core_short" in patterns_by_role and topo.primary_terminal in patterns_by_role["trunk_core_short"].stops
    primary_tph = Fraction(60) * (k1 + (ks if ks_serves_b1 else 0)) / cycle_period
    secondary_tph = Fraction(60) * (k2 + ksh) / cycle_period

    # Require non-zero service on both branches
    if primary_tph == 0 or secondary_tph == 0:
        feasible = False

    # Check per-segment minimum frequencies & turnback capacity
    core_edges: Set[Tuple[str, str]] = set()
    if topo.trunk_turnback is not None:
        tb_idx = topo.trunk_stops.index(topo.trunk_turnback)
        for a, b in zip(topo.trunk_stops[tb_idx:], topo.trunk_stops[tb_idx + 1 :]):
            core_edges.add(tuple(sorted((a, b))))
    else:
        for a, b in zip(topo.trunk_stops, topo.trunk_stops[1:]):
            core_edges.add(tuple(sorted((a, b))))
    b1_edges = {tuple(sorted((a, b))) for a, b in zip(topo.primary_branch_stops, topo.primary_branch_stops[1:])}
    b2_edges = {tuple(sorted((a, b))) for a, b in zip(topo.secondary_branch_stops, topo.secondary_branch_stops[1:])}

    for seg in infra.segments:
        ekey = tuple(sorted((seg.from_station, seg.to_station)))
        if ekey in b1_edges:
            tph_here = primary_tph
        elif ekey in b2_edges:
            tph_here = secondary_tph
        elif ekey in core_edges:
            tph_here = trunk_core_tph
        else:
            tph_here = trunk_outer_tph
        if tph_here < seg.min_freq_tph_fwd or tph_here < seg.min_freq_tph_bwd:
            feasible = False

    if ks > 0 and topo.trunk_turnback is not None:
        cap = st_map[topo.trunk_turnback].turnback_max_tph
        if cap is not None and Fraction(60) * ks / cycle_period > cap:
            feasible = False
    if (kj > 0 or ksh > 0):
        if not topo.junction_allows_turnback:
            feasible = False
        cap_j = st_map[topo.junction].turnback_max_tph
        if cap_j is not None and Fraction(60) * (kj + ksh) / cycle_period > cap_j:
            feasible = False

    # Trunk core headway stats (at trunk core anchor S4 or S0) and junction diverge/merge safety headway
    core_anchor = topo.trunk_turnback or topo.trunk_terminal
    core_fwd_deps: List[Fraction] = []
    core_bwd_deps: List[Fraction] = []
    junc_fwd_deps: List[Fraction] = []
    junc_bwd_arrs: List[Fraction] = []
    for role in ("branch_primary", "branch_secondary", "trunk_core_short", "junction_turnback"):
        if role not in role_to_pid:
            continue
        pid = role_to_pid[role]
        kin = kinematics[pid]
        for d in pat_deps[pid]:
            if core_anchor in kin.stops:
                fc0, bc0 = kin.station_times(core_anchor, d)
                core_fwd_deps.append(fc0.departure % cycle_period)
                core_bwd_deps.append(bc0.arrival % cycle_period)
            if topo.junction in kin.stops:
                fcj, bcj = kin.station_times(topo.junction, d)
                junc_fwd_deps.append(fcj.departure % cycle_period)
                junc_bwd_arrs.append(bcj.arrival % cycle_period)

    st_core_fwd = evaluate_headway_stats(cycle_period, core_fwd_deps, scenario.behavior.arrival)
    st_core_bwd = evaluate_headway_stats(cycle_period, core_bwd_deps, scenario.behavior.arrival)
    st_junc_fwd = evaluate_headway_stats(cycle_period, junc_fwd_deps)
    st_junc_bwd = evaluate_headway_stats(cycle_period, junc_bwd_arrs)

    min_junc_req = st_map[topo.junction].junction_min_headway or Fraction(2)
    min_gap_f = min(st_junc_fwd.gaps) if st_junc_fwd.gaps else cycle_period
    min_gap_b = min(st_junc_bwd.gaps) if st_junc_bwd.gaps else cycle_period
    if min_gap_f < min_junc_req or min_gap_b < min_junc_req:
        feasible = False
    min_seg_h = max((s.min_headway for s in infra.segments), default=Fraction(2))
    if (st_core_fwd.gaps and min(st_core_fwd.gaps) < min_seg_h) or (st_core_bwd.gaps and min(st_core_bwd.gaps) < min_seg_h):
        feasible = False

    # Evaluate all OD blocks across the 5 groups
    weights = scenario.optimization.weights
    arr_beh = scenario.behavior.arrival
    ch_beh = scenario.behavior.choice
    # Transfer walk time at junction S_J (default 1 min if not explicitly listed)
    junc_walk = Fraction(1)
    for tr in infra.transfers:
        if tr.hub == topo.junction:
            junc_walk = tr.walk_time
            break

    # Precompute all station calls per active pattern trip: list of (role, direction, call_map)
    trip_records: List[Tuple[str, str, Dict[str, Tuple[Fraction, Fraction]]]] = []
    for role in active_roles:
        pid = role_to_pid[role]
        kin = kinematics[pid]
        for d in pat_deps[pid]:
            fwd_map: Dict[str, Tuple[Fraction, Fraction]] = {}
            bwd_map: Dict[str, Tuple[Fraction, Fraction]] = {}
            for st in kin.stops:
                fc, bc = kin.station_times(st, d)
                fwd_map[st] = (fc.arrival, fc.departure)
                bwd_map[st] = (bc.arrival, bc.departure)
            trip_records.append((role, "+", fwd_map))
            trip_records.append((role, "-", bwd_map))

    group_names = ("trunk_core", "trunk_outer", "primary_branch", "secondary_branch", "branch_to_branch")
    acc: Dict[str, Dict[str, Fraction]] = {
        g: {"q": Fraction(0), "gen": Fraction(0), "gen_nc": Fraction(0), "wait": Fraction(0), "ride": Fraction(0), "xfer": Fraction(0), "p90": Fraction(0), "max_w": Fraction(0)}
        for g in group_names
    }

    for blk in scenario.demand.od_blocks:
        vol = blk.rate * (blk.t_end - blk.t_start)
        if vol <= 0 or blk.origin == blk.dest:
            continue
        grp = _classify_y_od(topo, blk.origin, blk.dest)

        # Find direct options
        direct_opts: List[ServiceOption] = []
        leg1_trips: List[Tuple[Fraction, Fraction, Fraction]] = []  # (dep_o, arr_j, ride1)
        leg2_deps: List[Tuple[Fraction, Fraction]] = []  # (dep_j mod T, ride2)

        for _role, _dir, cmap in trip_records:
            has_o = blk.origin in cmap
            has_d = blk.dest in cmap
            has_j = topo.junction in cmap
            if has_o and has_d and cmap[blk.origin][1] < cmap[blk.dest][0]:
                dep_o = cmap[blk.origin][1]
                ride = cmap[blk.dest][0] - dep_o
                direct_opts.append(ServiceOption(dep_o % cycle_period, weights.ride * ride, False, ride))
            elif has_o and has_j and (not has_d) and cmap[blk.origin][1] < cmap[topo.junction][0]:
                dep_o = cmap[blk.origin][1]
                arr_j = cmap[topo.junction][0]
                leg1_trips.append((dep_o, arr_j, arr_j - dep_o))
            if has_j and has_d and cmap[topo.junction][1] < cmap[blk.dest][0]:
                dep_j = cmap[topo.junction][1]
                ride2 = cmap[blk.dest][0] - dep_j
                leg2_deps.append((dep_j % cycle_period, ride2))

        leg2_deps.sort(key=lambda x: x[0])
        transfer_opts: List[ServiceOption] = []
        if leg1_trips and leg2_deps:
            for dep_o, arr_j, ride1 in leg1_trips:
                ready = (arr_j + junc_walk) % cycle_period
                # Next leg2 departure at S_J
                chosen = None
                for dj, r2 in leg2_deps:
                    if dj >= ready:
                        chosen = (dj - ready, r2)
                        break
                if chosen is None:
                    dj, r2 = leg2_deps[0]
                    chosen = (dj + cycle_period - ready, r2)
                w2, ride2 = chosen
                tot_ride = ride1 + ride2
                fixed_c = (
                    weights.ride * tot_ride
                    + weights.walk * junc_walk
                    + weights.transfer_penalty
                    + weights.wait * w2
                )
                transfer_opts.append(
                    ServiceOption(
                        dep_time=dep_o % cycle_period,
                        fixed_cost=fixed_c,
                        is_transfer=True,
                        ride_time=tot_ride,
                        transfer_wait=w2,
                        walk_time=junc_walk,
                    )
                )

        if not direct_opts and not transfer_opts:
            feasible = False
            continue

        res = evaluate_od_with_choice(cycle_period, direct_opts, transfer_opts, weights, arr_beh, ch_beh)
        base_deps = [o.dep_time for o in (direct_opts if direct_opts else transfer_opts)]
        hs = evaluate_headway_stats(cycle_period, base_deps, arr_beh)
        extra_xfer_w = Fraction(0)
        if not direct_opts and transfer_opts:
            # Forced transfer (branch_to_branch or shuttle): add mean transfer wait at S_J to P90/max estimate
            tw_vals = [o.transfer_wait for o in transfer_opts]
            extra_xfer_w = max(tw_vals)

        gacc = acc[grp]
        gacc["q"] += vol
        gacc["gen"] += vol * res.mean_generalized_cost
        gacc["gen_nc"] += vol * res.mean_generalized_no_choice
        gacc["wait"] += vol * res.mean_wait
        gacc["ride"] += vol * res.mean_ride
        gacc["xfer"] += vol * res.reroute_share
        gacc["p90"] += vol * (hs.p90_wait_uniform + extra_xfer_w)
        if hs.max_wait + extra_xfer_w > gacc["max_w"]:
            gacc["max_w"] = hs.max_wait + extra_xfer_w

    total_q = sum((acc[g]["q"] for g in group_names), Fraction(0))
    groups_out: List[P4GroupMetrics] = []
    for g in group_names:
        q = acc[g]["q"]
        if q > 0:
            groups_out.append(
                P4GroupMetrics(
                    group_name=g,
                    demand_share=float(q / total_q) if total_q > 0 else 0.0,
                    mean_wait=acc[g]["wait"] / q,
                    p90_wait=acc[g]["p90"] / q,
                    max_wait=acc[g]["max_w"],
                    mean_ride=acc[g]["ride"] / q,
                    mean_generalized=acc[g]["gen"] / q,
                    transfer_share=acc[g]["xfer"] / q,
                )
            )

    mean_gen = sum((acc[g]["gen"] for g in group_names), Fraction(0)) / total_q if total_q > 0 else Fraction(0)
    mean_gen_nc = sum((acc[g]["gen_nc"] for g in group_names), Fraction(0)) / total_q if total_q > 0 else Fraction(0)

    return P4Solution(
        cycle_period=cycle_period,
        active_patterns=tuple(role_to_pid[r] for r in active_roles),
        pattern_trips={role_to_pid[r]: role_counts[r] for r in active_roles},
        trunk_interleaving=tuple(trunk_interleaving),
        pattern_departures={pid: tuple(sorted(ds)) for pid, ds in pat_deps.items()},
        branch_layovers={r: kinematics[role_to_pid[r]].layover_end for r in active_roles},
        regime_label=_classify_p4_regime(role_counts),
        fleet=fleet,
        trunk_core_tph=trunk_core_tph,
        trunk_outer_tph=trunk_outer_tph,
        primary_tph=primary_tph,
        secondary_tph=secondary_tph,
        trunk_core_cv_fwd=st_core_fwd.cv,
        trunk_core_cv_bwd=st_core_bwd.cv,
        min_junction_gap_fwd=min_gap_f,
        min_junction_gap_bwd=min_gap_b,
        mean_generalized=mean_gen,
        mean_generalized_no_choice=mean_gen_nc,
        rerouting_gain=mean_gen_nc - mean_gen,
        groups=tuple(groups_out),
        junction_turnback_enabled=topo.junction_allows_turnback,
        feasible=feasible,
    )


def _compute_p4_drivers(scenario: OperatingScenario, topo: YTopologyParsed, cycle: Fraction) -> Dict[str, float]:
    totals = {"trunk_core": Fraction(0), "trunk_outer": Fraction(0), "primary_branch": Fraction(0), "secondary_branch": Fraction(0), "branch_to_branch": Fraction(0)}
    for blk in scenario.demand.od_blocks:
        vol = blk.rate * (blk.t_end - blk.t_start)
        if vol > 0 and blk.origin != blk.dest:
            totals[_classify_y_od(topo, blk.origin, blk.dest)] += vol
    tot = sum(totals.values(), Fraction(0))
    sigma_core = float(totals["trunk_core"] / tot) if tot > 0 else 0.0
    sigma_outer = float(totals["trunk_outer"] / tot) if tot > 0 else 0.0
    sigma_12 = float(totals["branch_to_branch"] / tot) if tot > 0 else 0.0
    beta = float(totals["primary_branch"] / totals["secondary_branch"]) if totals["secondary_branch"] > 0 else 99.0

    pats = legal_y_patterns(topo)
    k1 = compute_pattern_kinematics(scenario.infrastructure, pats["branch_primary"])
    k2 = compute_pattern_kinematics(scenario.infrastructure, pats["branch_secondary"])
    dt_mod = float(((k1.turnaround_time - k2.turnaround_time) % cycle) / cycle) if cycle > 0 else 0.0
    return {
        "sigma_core": round(sigma_core, 6),
        "sigma_outer": round(sigma_outer, 6),
        "beta": round(beta, 6),
        "sigma_12": round(sigma_12, 6),
        "junction_turnback": 1.0 if topo.junction_allows_turnback else 0.0,
        "branch_turnaround_diff_mod": round(dt_mod, 6),
    }


def optimize_p4(
    scenario: OperatingScenario,
    *,
    max_total_trips_per_cycle: int = 12,
) -> P4OptimizationResult:
    """Optimize Y-branch Takt service patterns, trip counts, interleaving, and branch layovers."""
    topo = parse_y_topology(scenario)
    pats = legal_y_patterns(topo)
    ps = scenario.service_plan.periodic_structure
    assert ps is not None
    cycles = ps.cycle_candidates if ps.cycle_candidates else ((ps.cycle_headway,) if ps.cycle_headway else (Fraction(20),))

    st_map = scenario.infrastructure.station_map()
    kin_b1 = compute_pattern_kinematics(scenario.infrastructure, pats["branch_primary"])
    kin_b2 = compute_pattern_kinematics(scenario.infrastructure, pats["branch_secondary"])
    min_tb1 = st_map[topo.primary_terminal].min_turnback or Fraction(3)
    min_tb2 = st_map[topo.secondary_terminal].min_turnback or Fraction(3)

    # Baseline: 1:1 even branches at baseline cycle (with return-merge stagger if needed for feasibility)
    base_cycle = ps.cycle_headway or cycles[0]
    base_counts = {"branch_primary": int(scenario.optimization.baseline.get("branch_primary", 2)), "branch_secondary": int(scenario.optimization.baseline.get("branch_secondary", 2))}
    base_seq = _spread_interleaving(base_counts, ("branch_primary", "branch_secondary"))
    base_deps = [i * base_cycle / len(base_seq) for i in range(len(base_seq))]
    baseline = evaluate_p4_plan(
        scenario,
        topo,
        pats,
        cycle_period=base_cycle,
        role_counts=base_counts,
        trunk_interleaving=base_seq,
        trunk_departures=base_deps,
    )
    if not baseline.feasible and base_counts.get("branch_secondary", 0) > 0:
        slot = base_cycle / len(base_seq)
        j_b1_bwd = kin_b1.fwd_run_total + kin_b1.layover_end + kin_b1.bwd_call(topo.junction).arrival
        j_b2_bwd0 = kin_b2.fwd_run_total + min_tb2 + kin_b2.bwd_call(topo.junction).arrival
        delta_m = (j_b1_bwd - j_b2_bwd0) % slot
        for ex in sorted({(slot / 2 - delta_m) % slot, (delta_m + slot / 2) % slot, delta_m}):
            if ex <= 0:
                continue
            cand_base = evaluate_p4_plan(
                scenario,
                topo,
                pats,
                cycle_period=base_cycle,
                role_counts=base_counts,
                trunk_interleaving=base_seq,
                trunk_departures=base_deps,
                branch_layovers={"branch_secondary": min_tb2 + ex},
            )
            if cand_base.feasible:
                baseline = cand_base
                break

    # Candidate role count templates covering all 5 regimes within CR-001 (<= 4 active patterns)
    # Build templates parameterized by small Takt trip counts
    templates: List[Dict[str, int]] = []
    # 1. Pure branches (even & asymmetric)
    for k1 in range(1, 7):
        for k2 in range(1, k1 + 1):
            if k1 + k2 <= max_total_trips_per_cycle:
                templates.append({"branch_primary": k1, "branch_secondary": k2})
    # 2. Branches + trunk core short-turn (Mode I & II if trunk_turnback exists)
    if "trunk_core_short" in pats:
        for k1 in (1, 2, 3, 4):
            for k2 in range(1, k1 + 1):
                for ks in (1, 2, 3):
                    if k1 + k2 + ks <= max_total_trips_per_cycle:
                        templates.append({"branch_primary": k1, "branch_secondary": k2, "trunk_core_short": ks})
    # 3. Mode II only (junction turnback enabled)
    if topo.junction_allows_turnback:
        for k1 in (1, 2, 3):
            for k2 in range(1, k1 + 1):
                for kj in (1, 2):
                    if k1 + k2 + kj <= max_total_trips_per_cycle:
                        templates.append({"branch_primary": k1, "branch_secondary": k2, "junction_turnback": kj})
        # Primary full + secondary shuttle (+ optional trunk core short-turn)
        for k1 in (2, 3, 4, 5, 6):
            for ksh in (1, 2, 3):
                if k1 <= max_total_trips_per_cycle:
                    templates.append({"branch_primary": k1, "branch_shuttle": ksh})
                    if "trunk_core_short" in pats and k1 + 2 <= max_total_trips_per_cycle:
                        templates.append({"branch_primary": k1, "branch_shuttle": ksh, "trunk_core_short": 2})

    order_keys = ("branch_primary", "trunk_core_short", "branch_secondary", "junction_turnback")
    candidates: List[P4Solution] = []

    for cycle in cycles:
        # Branch 2 layover candidate that aligns backward arrival at junction with branch 1
        # so merging into trunk avoids collision at S_J
        j_b1_fwd = kin_b1.fwd_call(topo.junction).departure
        j_b1_bwd_off = kin_b1.fwd_run_total + kin_b1.layover_end + kin_b1.bwd_call(topo.junction).arrival
        j_b2_bwd_off0 = kin_b2.fwd_run_total + min_tb2 + kin_b2.bwd_call(topo.junction).arrival

        for counts in templates:
            trunk_n = sum(counts.get(k, 0) for k in order_keys)
            if trunk_n == 0 or trunk_n > 40:
                continue
            # Filter unrealistic > 36 tph on trunk right away
            if Fraction(60) * trunk_n / cycle > Fraction(36):
                continue

            seq = _spread_interleaving(counts, order_keys)
            # Option A: perfectly even trunk spacing
            even_deps = [i * cycle / trunk_n for i in range(trunk_n)]
            dep_options = [even_deps]

            # Option B for 2:1 asymmetric branches (no short-turn): allow slightly shifted branch_2
            # to balance branch_1 regularity vs trunk regularity
            if counts.get("branch_primary", 0) == 2 and counts.get("branch_secondary", 0) == 1 and trunk_n == 3:
                # Primary at 0 and cycle/2, secondary at cycle/4 (makes primary perfectly even!)
                dep_options.append([Fraction(0), cycle / 4, cycle / 2])

            # Layover adjustments on branch 2 to resolve backward junction merge conflicts
            # Always include half-slot stagger even when delta_merge == 0 (exact collision!)
            slot = cycle / trunk_n
            delta_merge = (j_b1_bwd_off - j_b2_bwd_off0) % slot
            layover_cands: List[Dict[str, Fraction]] = [{}]
            if counts.get("branch_secondary", 0) > 0:
                extra_set = {
                    delta_merge,
                    (slot / 2 - delta_merge) % slot,
                    (delta_merge + slot / 2) % slot,
                }
                for ex in sorted(extra_set):
                    if ex > 0:
                        layover_cands.append({"branch_secondary": min_tb2 + ex})

            # Shuttle phase candidates (aligned with trunk arrivals at S_J!)
            if counts.get("branch_shuttle", 0) > 0:
                junc_walk = Fraction(1)
                for tr in scenario.infrastructure.transfers:
                    if tr.hub == topo.junction:
                        junc_walk = tr.walk_time
                        break
                arr_j_first = (even_deps[0] + kin_b1.fwd_call(topo.junction).arrival + junc_walk) % cycle
                sh_step = cycle / counts["branch_shuttle"]
                shuttle_phases = [arr_j_first % sh_step, (arr_j_first + sh_step / 2) % sh_step]
            else:
                shuttle_phases = [Fraction(0)]

            best_local: Optional[P4Solution] = None
            for deps in dep_options:
                for l_map in layover_cands:
                    for sh_phi in shuttle_phases:
                        sol = evaluate_p4_plan(
                            scenario,
                            topo,
                            pats,
                            cycle_period=cycle,
                            role_counts=counts,
                            trunk_interleaving=seq,
                            trunk_departures=deps,
                            shuttle_phase=sh_phi,
                            branch_layovers=l_map,
                        )
                        if not sol.feasible:
                            continue
                        if best_local is None or sol.mean_generalized < best_local.mean_generalized:
                            best_local = sol
            if best_local is not None:
                candidates.append(best_local)

    if not candidates:
        raise ValueError("P4 在当前车底、汇合间隔或区间频率约束下无可行方案")

    by_fleet: Dict[int, P4Solution] = {}
    for sol in candidates:
        n = sol.fleet.active_fleet
        prev = by_fleet.get(n)
        if prev is None or sol.mean_generalized < prev.mean_generalized:
            by_fleet[n] = sol

    frontier: List[P4Solution] = []
    best_obj: Optional[Fraction] = None
    for n in sorted(by_fleet):
        cand = by_fleet[n]
        if best_obj is None or cand.mean_generalized < best_obj:
            frontier.append(cand)
            best_obj = cand.mean_generalized

    best = min(candidates, key=lambda s: (s.mean_generalized, s.fleet.active_fleet))
    drivers = _compute_p4_drivers(scenario, topo, best.cycle_period)
    return P4OptimizationResult(
        best=best,
        baseline=baseline,
        fleet_frontier=tuple(frontier),
        all_candidates=tuple(candidates),
        topology=topo,
        dimensionless_drivers=drivers,
    )
