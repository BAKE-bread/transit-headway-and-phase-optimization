"""Physical kinematics, bidirectional turnaround coupling, and exact periodic fleet sizing."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
import math
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from ..schema.types import InfrastructureSpec, ServicePatternSpec


@dataclass(frozen=True)
class StationOffset:
    station: str
    arrival: Fraction
    departure: Fraction


@dataclass(frozen=True)
class PatternKinematics:
    pattern_id: str
    stops: Tuple[str, ...]
    fwd_offsets: Tuple[StationOffset, ...]  # relative to forward departure at stops[0] = 0
    bwd_offsets: Tuple[StationOffset, ...]  # relative to backward departure at stops[-1] = 0
    fwd_run_total: Fraction  # stops[0] dep -> stops[-1] arr
    bwd_run_total: Fraction  # stops[-1] dep -> stops[0] arr
    layover_end: Fraction    # turnaround dwell at stops[-1]
    layover_start: Fraction  # turnaround dwell at stops[0]
    turnaround_time: Fraction  # C_p = fwd + layover_end + bwd + layover_start

    def fwd_call(self, station: str) -> StationOffset:
        for c in self.fwd_offsets:
            if c.station == station:
                return c
        raise KeyError(f"交路 {self.pattern_id} 正向不停靠 {station}")

    def bwd_call(self, station: str) -> StationOffset:
        for c in self.bwd_offsets:
            if c.station == station:
                return c
        raise KeyError(f"交路 {self.pattern_id} 反向不停靠 {station}")

    def station_times(self, station: str, fwd_origin_dep: Fraction) -> Tuple[StationOffset, StationOffset]:
        """Return physically coupled (+, -) arrival/departure at station given forward origin departure."""
        fc = self.fwd_call(station)
        bc = self.bwd_call(station)
        bwd_origin_dep = fwd_origin_dep + self.fwd_run_total + self.layover_end
        fwd = StationOffset(station, fwd_origin_dep + fc.arrival, fwd_origin_dep + fc.departure)
        bwd = StationOffset(station, bwd_origin_dep + bc.arrival, bwd_origin_dep + bc.departure)
        return fwd, bwd


def _segment_run_time(
    infra: InfrastructureSpec,
    u: str,
    v: str,
    run_supplements: Optional[Mapping[str, Fraction]] = None,
) -> Fraction:
    seg_map = infra.segment_map()
    if (u, v) not in seg_map:
        raise ValueError(f"基础设施缺少区间 {u}-{v}")
    seg, is_fwd = seg_map[(u, v)]
    base = seg.min_run_fwd if is_fwd else seg.min_run_bwd
    supp = Fraction(0)
    if run_supplements:
        if f"{u}-{v}" in run_supplements:
            supp = run_supplements[f"{u}-{v}"]
        elif f"{v}-{u}" in run_supplements and not is_fwd:
            supp = Fraction(0)
    return base + supp


def compute_pattern_kinematics(
    infra: InfrastructureSpec,
    pattern: ServicePatternSpec,
    *,
    run_supplements: Optional[Mapping[str, Fraction]] = None,
    layover_start: Optional[Fraction] = None,
    layover_end: Optional[Fraction] = None,
) -> PatternKinematics:
    """Compute exact forward/backward station offsets and turnaround cycle time C_p."""
    st_map = infra.station_map()
    stops = pattern.stops
    if len(stops) < 2:
        zero = Fraction(0)
        only = (StationOffset(stops[0], zero, zero),) if stops else ()
        return PatternKinematics(pattern.id, stops, only, only, zero, zero, zero, zero, zero)

    # Forward pass: stops[0] -> stops[-1]
    fwd: List[StationOffset] = [StationOffset(stops[0], Fraction(0), Fraction(0))]
    t = Fraction(0)
    for i in range(len(stops) - 1):
        u, v = stops[i], stops[i + 1]
        t += _segment_run_time(infra, u, v, run_supplements)
        dwell = Fraction(0) if i + 1 == len(stops) - 1 else st_map[v].min_dwell
        fwd.append(StationOffset(v, t, t + dwell))
        t += dwell
    fwd_total = fwd[-1].arrival

    # Backward pass: stops[-1] -> stops[0]
    rev_stops = list(reversed(stops))
    bwd: List[StationOffset] = [StationOffset(rev_stops[0], Fraction(0), Fraction(0))]
    t = Fraction(0)
    for i in range(len(rev_stops) - 1):
        u, v = rev_stops[i], rev_stops[i + 1]
        t += _segment_run_time(infra, u, v, run_supplements)
        dwell = Fraction(0) if i + 1 == len(rev_stops) - 1 else st_map[v].min_dwell
        bwd.append(StationOffset(v, t, t + dwell))
        t += dwell
    bwd_total = bwd[-1].arrival

    min_tb_end = st_map[stops[-1]].min_turnback or Fraction(3)
    min_tb_start = st_map[stops[0]].min_turnback or Fraction(3)
    l_end = min_tb_end if layover_end is None else layover_end
    l_start = min_tb_start if layover_start is None else layover_start
    if l_end < min_tb_end:
        raise ValueError(f"终点 {stops[-1]} 折返停留 {l_end} 小于最小折返时间 {min_tb_end}")
    if l_start < min_tb_start:
        raise ValueError(f"起点 {stops[0]} 折返停留 {l_start} 小于最小折返时间 {min_tb_start}")

    turnaround = fwd_total + l_end + bwd_total + l_start
    return PatternKinematics(
        pattern_id=pattern.id,
        stops=stops,
        fwd_offsets=tuple(fwd),
        bwd_offsets=tuple(bwd),
        fwd_run_total=fwd_total,
        bwd_run_total=bwd_total,
        layover_end=l_end,
        layover_start=l_start,
        turnaround_time=turnaround,
    )


def _ceil_div(num: Fraction, den: Fraction) -> int:
    q = num / den
    return math.ceil(q.numerator / q.denominator) if q.denominator != 1 else int(q.numerator)


@dataclass(frozen=True)
class FleetSummary:
    fleet_independent: int
    fleet_pooled: int
    active_fleet: int  # equals pooled if shared_pool else independent
    by_pattern: Dict[str, int]
    turnarounds: Dict[str, Fraction]
    fleet_slack_by_pattern: Dict[str, Fraction]  # remaining time before next integer fleet jump


def exact_periodic_pooled_fleet(
    cycle_period: Fraction,
    trip_intervals: Sequence[Tuple[Fraction, Fraction]],
) -> int:
    """Exact minimum periodic fleet for trips sharing one origin terminal.

    Each item is (departure_in_cycle, turnaround_time C_i).
    By Bartlett / Orlin periodic fleet sizing, the exact minimum fleet equals
    max_{t in [0, T)} active(t) where each trip occupies [d_i, d_i + C_i) mod T.
    """
    if not trip_intervals:
        return 0
    T = cycle_period
    base_wraps = 0
    events: List[Tuple[Fraction, int]] = []
    # Sweep-line on [0, T): interval [a, b) with 0 <= a < T, length rem in [0, T)
    for dep, dur in trip_intervals:
        if dur <= 0:
            continue
        full = int(dur // T)
        rem = dur - full * T
        base_wraps += full
        if rem == 0:
            continue
        a = dep % T
        b = a + rem
        if b <= T:
            events.append((a, +1))
            events.append((b, -1))
        else:
            # wraps around T: [a, T) and [0, b - T)
            base_wraps += 1
            events.append((b - T, -1))
            events.append((a, +1))

    if not events:
        return base_wraps

    # At coincident timestamps, process departures (-1) before arrivals (+1) for half-open [a, b)
    events.sort(key=lambda x: (x[0], x[1]))
    cur = base_wraps
    peak = cur
    i = 0
    n = len(events)
    while i < n:
        t = events[i][0]
        while i < n and events[i][0] == t:
            cur += events[i][1]
            i += 1
        if cur > peak:
            peak = cur
    return peak


def compute_periodic_fleet(
    cycle_period: Fraction,
    pattern_departures: Mapping[str, Sequence[Fraction]],
    kinematics: Mapping[str, PatternKinematics],
    *,
    shared_pool: bool = False,
) -> FleetSummary:
    """Compute both independent and pooled exact periodic fleet counts (CR-003)."""
    by_pattern: Dict[str, int] = {}
    turnarounds: Dict[str, Fraction] = {}
    slack_by_pattern: Dict[str, Fraction] = {}

    # Group trips by shared origin terminal for pooled calculation
    by_origin: Dict[str, List[Tuple[Fraction, Fraction]]] = {}
    for pid, deps in pattern_departures.items():
        if not deps:
            continue
        kin = kinematics[pid]
        turnarounds[pid] = kin.turnaround_time
        trips_per_pat = [(d, kin.turnaround_time) for d in deps]
        n_ind = exact_periodic_pooled_fleet(cycle_period, trips_per_pat)
        # Note: for evenly spaced k trips of same pattern, exact_periodic_pooled_fleet == ceil(k * C / T)
        by_pattern[pid] = n_ind
        load_ratio = Fraction(len(deps)) * kin.turnaround_time / cycle_period
        slack_by_pattern[pid] = (Fraction(n_ind) - load_ratio) * cycle_period / Fraction(len(deps))

        origin_st = kin.stops[0]
        by_origin.setdefault(origin_st, []).extend(trips_per_pat)

    fleet_ind = sum(by_pattern.values())
    fleet_pooled = sum(exact_periodic_pooled_fleet(cycle_period, trips) for trips in by_origin.values())
    return FleetSummary(
        fleet_independent=fleet_ind,
        fleet_pooled=fleet_pooled,
        active_fleet=fleet_pooled if shared_pool else fleet_ind,
        by_pattern=by_pattern,
        turnarounds=turnarounds,
        fleet_slack_by_pattern=slack_by_pattern,
    )
