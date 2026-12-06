"""Independent discrete-event passenger simulator for dual-path verification."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from ..schema.types import ArrivalBehavior, ChoiceBehavior, ObjectiveWeights


@dataclass(frozen=True)
class SimulatedTrip:
    pattern_id: str
    direction: str
    # station_id -> (arrival_time, departure_time)
    calls: Mapping[str, Tuple[Fraction, Fraction]]


@dataclass(frozen=True)
class SimResult:
    mean_generalized_cost: float
    mean_wait: float
    mean_ride: float
    p90_wait: float
    max_wait: float
    reroute_share: float
    sample_count: int


def simulate_periodic_od_events(
    cycle_period: Fraction,
    trips_in_cycle: Sequence[SimulatedTrip],
    origin: str,
    dest: str,
    weights: ObjectiveWeights,
    *,
    transfer_station: Optional[str] = None,
    walk_time: Fraction = Fraction(0),
    arrival: Optional[ArrivalBehavior] = None,
    choice: Optional[ChoiceBehavior] = None,
    samples_per_cycle: int = 1200,
) -> SimResult:
    """Independent event-driven simulation of passengers traveling origin -> dest.

    Uses deterministic stratified arrival times across one full periodic cycle [0, T),
    unrolling physical train runs across 3 consecutive cycles [0, 3T) so every passenger
    boards an actual physical train run without touching any closed-form gap formulas.
    """
    T = float(cycle_period)
    arr_beh = arrival or ArrivalBehavior()
    ch_beh = choice or ChoiceBehavior()

    # Unroll train runs over steady-state periodic cycles covering [0, 2T) at every station
    all_times = [float(v) for tr in trips_in_cycle for pair in tr.calls.values() for v in pair]
    max_t = max(all_times) if all_times else T
    min_t = min(all_times) if all_times else 0.0
    c_min = -int(max_t // T) - 2
    c_max = int(-min_t // T) + 4
    runs: List[Dict[str, Tuple[float, float]]] = []
    for c_idx in range(c_min, c_max):
        shift = c_idx * T
        for tr in trips_in_cycle:
            runs.append({st: (float(a) + shift, float(d) + shift) for st, (a, d) in tr.calls.items()})

    # Filter runs that visit origin and then dest in order (direct), or origin -> xfer / xfer -> dest
    direct_runs = [r for r in runs if origin in r and dest in r and r[origin][1] < r[dest][0]]
    direct_runs.sort(key=lambda r: r[origin][1])

    leg1_runs: List[Dict[str, Tuple[float, float]]] = []
    leg2_runs: List[Dict[str, Tuple[float, float]]] = []
    if transfer_station is not None:
        leg1_runs = [
            r for r in runs
            if origin in r and transfer_station in r and r[origin][1] < r[transfer_station][0]
            and dest not in r  # strictly non-direct first leg
        ]
        leg1_runs.sort(key=lambda r: r[origin][1])
        leg2_runs = [
            r for r in runs
            if transfer_station in r and dest in r and r[transfer_station][1] < r[dest][0]
        ]
        leg2_runs.sort(key=lambda r: r[transfer_station][1])

    w_wait = float(weights.wait)
    w_ride = float(weights.ride)
    w_walk = float(weights.walk)
    xfer_pen = float(weights.transfer_penalty)
    walk = float(walk_time)

    def _next_direct(t_arr: float) -> Optional[Tuple[float, float, float]]:
        """Return (wait, ride, gen_cost) for first direct run departing >= t_arr."""
        for r in direct_runs:
            dep = r[origin][1]
            if dep >= t_arr - 1e-12:
                wait = max(0.0, dep - t_arr)
                ride = r[dest][0] - dep
                return wait, ride, w_wait * wait + w_ride * ride
        return None

    def _next_transfer(t_arr: float) -> Optional[Tuple[float, float, float]]:
        """Return (total_wait, total_ride, gen_cost) via transfer_station."""
        if not leg1_runs or not leg2_runs or transfer_station is None:
            return None
        for r1 in leg1_runs:
            dep1 = r1[origin][1]
            if dep1 >= t_arr - 1e-12:
                wait1 = max(0.0, dep1 - t_arr)
                arr_x = r1[transfer_station][0]
                ready = arr_x + walk
                for r2 in leg2_runs:
                    dep2 = r2[transfer_station][1]
                    if dep2 >= ready - 1e-12:
                        wait2 = max(0.0, dep2 - ready)
                        ride = (arr_x - dep1) + (r2[dest][0] - dep2)
                        gen = w_wait * (wait1 + wait2) + w_ride * ride + w_walk * walk + xfer_pen
                        return wait1 + wait2, ride, gen
                return None
        return None

    # Pre-check frequency strategy: compare direct-only vs first-of-(direct U leg1)
    use_xfer_for_freq = False
    if ch_beh.allow_branch_transfer and direct_runs and leg1_runs and leg2_runs:
        dir_sum = 0.0
        comb_sum = 0.0
        for k in range(samples_per_cycle):
            t = (k + 0.5) * T / samples_per_cycle
            d_res = _next_direct(t)
            x_res = _next_transfer(t)
            assert d_res is not None
            dir_sum += d_res[2]
            # First departing between direct and leg1
            d_dep = next(r[origin][1] for r in direct_runs if r[origin][1] >= t - 1e-12)
            x_dep = next(r[origin][1] for r in leg1_runs if r[origin][1] >= t - 1e-12)
            if x_dep < d_dep and x_res is not None:
                comb_sum += x_res[2]
            else:
                comb_sum += d_res[2]
        use_xfer_for_freq = comb_sum < dir_sum - 1e-12

    q_info = float(ch_beh.realtime_info_share)
    q_aware = float(arr_beh.aware_share) if arr_beh.mode == "mixture" else 0.0
    lead = float(arr_beh.aware_lead_mean)

    waits: List[float] = []
    rides: List[float] = []
    gens: List[float] = []
    reroutes = 0.0

    for k in range(samples_per_cycle):
        t = (k + 0.5) * T / samples_per_cycle
        d_res = _next_direct(t)
        x_res = _next_transfer(t) if (ch_beh.allow_branch_transfer or not direct_runs) else None

        if d_res is None and x_res is None:
            continue

        # Realtime decision
        if d_res is not None and (x_res is None or not ch_beh.allow_branch_transfer):
            rt_w, rt_r, rt_g, rt_x = d_res[0], d_res[1], d_res[2], 0.0
        elif d_res is None and x_res is not None:
            rt_w, rt_r, rt_g, rt_x = x_res[0], x_res[1], x_res[2], 1.0
        else:
            assert d_res is not None and x_res is not None
            if x_res[2] < d_res[2] - 1e-12:
                rt_w, rt_r, rt_g, rt_x = x_res[0], x_res[1], x_res[2], 1.0
            else:
                rt_w, rt_r, rt_g, rt_x = d_res[0], d_res[1], d_res[2], 0.0

        # Frequency decision
        if d_res is None and x_res is not None:
            fq_w, fq_r, fq_g, fq_x = x_res[0], x_res[1], x_res[2], 1.0
        elif not use_xfer_for_freq or x_res is None:
            assert d_res is not None
            fq_w, fq_r, fq_g, fq_x = d_res[0], d_res[1], d_res[2], 0.0
        else:
            assert d_res is not None
            d_dep = next(r[origin][1] for r in direct_runs if r[origin][1] >= t - 1e-12)
            x_dep = next(r[origin][1] for r in leg1_runs if r[origin][1] >= t - 1e-12)
            if x_dep < d_dep:
                fq_w, fq_r, fq_g, fq_x = x_res[0], x_res[1], x_res[2], 1.0
            else:
                fq_w, fq_r, fq_g, fq_x = d_res[0], d_res[1], d_res[2], 0.0

        w = q_info * rt_w + (1.0 - q_info) * fq_w
        r = q_info * rt_r + (1.0 - q_info) * fq_r
        g = q_info * rt_g + (1.0 - q_info) * fq_g
        xr = q_info * rt_x + (1.0 - q_info) * fq_x

        if q_aware > 0.0 and xr == 0.0 and direct_runs:
            # Adjust origin wait for mixture arrival (first-leg wait reduction)
            # Find gap containing t
            dep = next(rn[origin][1] for rn in direct_runs if rn[origin][1] >= t - 1e-12)
            prev_deps = [rn[origin][1] for rn in direct_runs if rn[origin][1] < t - 1e-12]
            prev_d = prev_deps[-1] if prev_deps else dep - T
            gap = dep - prev_d
            w_eff = (1.0 - q_aware) * w + q_aware * min(lead, gap / 2.0)
            g = g - w_wait * (w - w_eff)
            w = w_eff

        waits.append(w)
        rides.append(r)
        gens.append(g)
        reroutes += xr

    n = len(gens)
    if n == 0:
        return SimResult(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0)
    waits_sorted = sorted(waits)
    p90 = waits_sorted[min(n - 1, int(0.9 * n))]
    return SimResult(
        mean_generalized_cost=sum(gens) / n,
        mean_wait=sum(waits) / n,
        mean_ride=sum(rides) / n,
        p90_wait=p90,
        max_wait=waits_sorted[-1],
        reroute_share=reroutes / n,
        sample_count=n,
    )


def simulate_transfer_events(
    arr_headway: Fraction,
    arr_offset: Fraction,
    dep_headway: Fraction,
    dep_offset: Fraction,
    walk_time: Fraction,
    *,
    num_arrivals: int = 200,
) -> Tuple[float, float]:
    """Independent trip-by-trip event simulation of periodic line-to-line transfers.
    Returns (mean_wait, max_wait).
    """
    h1 = float(arr_headway)
    o1 = float(arr_offset)
    h2 = float(dep_headway)
    o2 = float(dep_offset)
    wk = float(walk_time)

    # Exact LCM integer arrivals when rational, else num_arrivals
    waits: List[float] = []
    for k in range(num_arrivals):
        ready = o1 + k * h1 + wk
        # Smallest integer m such that o2 + m * h2 >= ready
        m = int((ready - o2) // h2)
        dep = o2 + m * h2
        if dep < ready - 1e-12:
            dep += h2
        waits.append(max(0.0, dep - ready))
    return sum(waits) / len(waits), max(waits)
