"""Shared composite-headway regularity & Overlay B arrival/choice kernel (P3, P4, P7)."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
import math
from typing import Dict, List, Optional, Sequence, Tuple

from ..schema.types import ArrivalBehavior, ChoiceBehavior, ObjectiveWeights


@dataclass(frozen=True)
class HeadwayStats:
    count: int
    cycle_period: Fraction
    gaps: Tuple[Fraction, ...]
    mean_headway: Fraction
    cv: float
    mean_wait_uniform: Fraction
    mean_wait_effective: Fraction
    p90_wait_uniform: Fraction
    max_wait: Fraction


def cyclic_gaps(cycle_period: Fraction, departures: Sequence[Fraction]) -> Tuple[Fraction, ...]:
    """Compute ordered positive cyclic headway gaps summing to cycle_period."""
    if not departures:
        return ()
    norm = sorted(d % cycle_period for d in departures)
    gaps: List[Fraction] = []
    for i in range(len(norm) - 1):
        gaps.append(norm[i + 1] - norm[i])
    gaps.append(norm[0] + cycle_period - norm[-1])
    return tuple(gaps)


def exact_uniform_wait_quantile(cycle_period: Fraction, gaps: Sequence[Fraction], q: Fraction) -> Fraction:
    """Exact quantile of wait time W under uniform arrival over cyclic gaps.

    CDF: F(w) = (1 / T) * sum_i min(w, h_i), piecewise linear increasing on [0, max(h_i)].
    """
    if not gaps:
        return Fraction(0)
    target = q * cycle_period
    sorted_g = sorted(gaps)
    n = len(sorted_g)
    cum_area = Fraction(0)
    prev = Fraction(0)
    for idx, g in enumerate(sorted_g):
        active = n - idx
        delta = g - prev
        step_area = delta * active
        if cum_area + step_area >= target:
            return prev + (target - cum_area) / active
        cum_area += step_area
        prev = g
    return sorted_g[-1]


def evaluate_headway_stats(
    cycle_period: Fraction,
    departures: Sequence[Fraction],
    arrival: Optional[ArrivalBehavior] = None,
) -> HeadwayStats:
    """Evaluate exact headway regularity, uniform wait, P90, max, and Overlay B mixture wait."""
    gaps = cyclic_gaps(cycle_period, departures)
    if not gaps:
        z = Fraction(0)
        return HeadwayStats(0, cycle_period, (), z, 0.0, z, z, z, z)

    m = len(gaps)
    mean_h = cycle_period / m
    sum_sq = sum(g * g for g in gaps)
    mean_unif = sum_sq / (2 * cycle_period)
    var_h = sum((g - mean_h) ** 2 for g in gaps) / m
    cv = math.sqrt(float(var_h)) / float(mean_h) if mean_h > 0 else 0.0
    p90 = exact_uniform_wait_quantile(cycle_period, gaps, Fraction(9, 10))
    max_w = max(gaps)

    # Overlay B: mixture arrival (uniform + timetable-aware)
    eff_wait = mean_unif
    if arrival is not None and arrival.mode == "mixture" and arrival.aware_share > 0:
        q_aware = arrival.aware_share
        lead = arrival.aware_lead_mean
        aware_wait = sum(g * min(lead, g / 2) for g in gaps) / cycle_period
        eff_wait = (Fraction(1) - q_aware) * mean_unif + q_aware * aware_wait

    return HeadwayStats(
        count=m,
        cycle_period=cycle_period,
        gaps=gaps,
        mean_headway=mean_h,
        cv=cv,
        mean_wait_uniform=mean_unif,
        mean_wait_effective=eff_wait,
        p90_wait_uniform=p90,
        max_wait=max_w,
    )


@dataclass(frozen=True)
class ServiceOption:
    """One periodic departure event at an origin station for an OD pair."""

    dep_time: Fraction          # departure time in [0, T)
    fixed_cost: Fraction        # generalized cost AFTER boarding: alpha_ride*ride + alpha_walk*walk + xfer_pen + alpha_w*xfer_wait
    is_transfer: bool           # True if this option requires an intermediate transfer
    ride_time: Fraction
    transfer_wait: Fraction = Fraction(0)
    walk_time: Fraction = Fraction(0)


@dataclass(frozen=True)
class ChoiceEvalResult:
    mean_generalized_cost: Fraction
    mean_generalized_no_choice: Fraction
    rerouting_gain: Fraction
    reroute_share: Fraction
    mean_wait: Fraction
    mean_ride: Fraction


def evaluate_od_with_choice(
    cycle_period: Fraction,
    direct_options: Sequence[ServiceOption],
    transfer_options: Sequence[ServiceOption],
    weights: ObjectiveWeights,
    behavior_arrival: ArrivalBehavior,
    behavior_choice: ChoiceBehavior,
) -> ChoiceEvalResult:
    """Exact closed-form evaluation of an OD pair with optional transfer choice (Overlay B).

    - Direct-only baseline uses only `direct_options`.
    - Realtime-informed passengers (share q_info) inspect exact departure times and pick
      the option minimizing alpha_w * wait(t) + fixed_cost at arrival instant t in [0, T).
    - Frequency/common-lines passengers (share 1 - q_info) follow Spiess-Florian optimal strategy:
      either board direct-only or board the first arriving train across direct U transfer,
      whichever yields lower expected generalized cost.
    """
    T = cycle_period
    all_direct = sorted(direct_options, key=lambda o: o.dep_time % T)
    if not all_direct and not transfer_options:
        z = Fraction(0)
        return ChoiceEvalResult(z, z, z, z, z, z)

    def _eval_subset_first_arrival(opts: Sequence[ServiceOption]) -> Tuple[Fraction, Fraction, Fraction, Fraction]:
        """Exact cost if passenger boards first arriving train in `opts`.
        Returns (mean_gen_cost, mean_wait, mean_ride, xfer_share).
        """
        ordered = sorted(opts, key=lambda o: o.dep_time % T)
        n = len(ordered)
        total_gen = Fraction(0)
        total_wait = Fraction(0)
        total_ride = Fraction(0)
        total_xfer = Fraction(0)
        for i in range(n):
            prev_t = ordered[i - 1].dep_time % T
            cur_t = ordered[i].dep_time % T
            gap = (cur_t - prev_t) % T
            if gap == 0 and n == 1:
                gap = T
            if gap == 0:
                continue
            opt = ordered[i]
            # Wait under uniform or mixture arrival
            w_unif = gap / 2
            if behavior_arrival.mode == "mixture" and behavior_arrival.aware_share > 0:
                q_a = behavior_arrival.aware_share
                w_eff = (Fraction(1) - q_a) * w_unif + q_a * min(behavior_arrival.aware_lead_mean, gap / 2)
            else:
                w_eff = w_unif
            gen = weights.wait * w_eff + opt.fixed_cost
            total_gen += gap * gen
            total_wait += gap * (w_eff + opt.transfer_wait)
            total_ride += gap * opt.ride_time
            if opt.is_transfer:
                total_xfer += gap
        return total_gen / T, total_wait / T, total_ride / T, total_xfer / T

    # Direct-only benchmark (or forced transfer if no direct exists)
    if all_direct:
        base_gen, base_wait, base_ride, base_xfer = _eval_subset_first_arrival(all_direct)
    else:
        base_gen, base_wait, base_ride, base_xfer = _eval_subset_first_arrival(transfer_options)

    if not transfer_options or not all_direct or not behavior_choice.allow_branch_transfer:
        return ChoiceEvalResult(
            mean_generalized_cost=base_gen,
            mean_generalized_no_choice=base_gen,
            rerouting_gain=Fraction(0),
            reroute_share=base_xfer,
            mean_wait=base_wait,
            mean_ride=base_ride,
        )

    # 1. Frequency / common-lines passenger strategy (Spiess-Florian on 2 service sets)
    combined = list(all_direct) + list(transfer_options)
    comb_gen, comb_wait, comb_ride, comb_xfer = _eval_subset_first_arrival(combined)
    if comb_gen < base_gen:
        freq_gen, freq_wait, freq_ride, freq_xfer = comb_gen, comb_wait, comb_ride, comb_xfer
    else:
        freq_gen, freq_wait, freq_ride, freq_xfer = base_gen, base_wait, base_ride, base_xfer

    # 2. Realtime-informed passenger exact integration over t in [0, T)
    # Partition [0, T) by all unique departure instants. Within each elementary interval (t_a, t_b],
    # for any option o, wait(t) = ((dep - t) mod T), which is linear in t with identical slope -1
    # for ALL options! Therefore the relative ranking of options is CONSTANT on (t_a, t_b]!
    pts = sorted({o.dep_time % T for o in combined})
    rt_gen = Fraction(0)
    rt_wait = Fraction(0)
    rt_ride = Fraction(0)
    rt_xfer = Fraction(0)
    n_pts = len(pts)
    for idx in range(n_pts):
        t_a = pts[idx]
        t_b = pts[idx + 1] if idx + 1 < n_pts else pts[0] + T
        gap = t_b - t_a
        if gap == 0:
            continue
        # Evaluate at midpoint t_mid (constant winner across (t_a, t_b))
        t_mid = (t_a + t_b) / 2
        best_opt: Optional[ServiceOption] = None
        best_score: Optional[Fraction] = None
        for opt in combined:
            w_mid = (opt.dep_time - t_mid) % T
            score = weights.wait * w_mid + opt.fixed_cost
            if best_score is None or score < best_score:
                best_score = score
                best_opt = opt
            elif score == best_score and best_opt is not None:
                # Tie-break: prefer direct ("stay") over transfer
                if behavior_choice.tie_break == "stay" and best_opt.is_transfer and not opt.is_transfer:
                    best_opt = opt
        assert best_opt is not None
        # Mean wait on (t_a, t_b] to best_opt:
        w_left = (best_opt.dep_time - t_a) % T
        if w_left == 0:
            w_left = T
        w_right = w_left - gap
        w_mean_unif = (w_left + w_right) / 2
        if behavior_arrival.mode == "mixture" and behavior_arrival.aware_share > 0:
            q_a = behavior_arrival.aware_share
            w_eff = (Fraction(1) - q_a) * w_mean_unif + q_a * min(behavior_arrival.aware_lead_mean, w_mean_unif)
        else:
            w_eff = w_mean_unif
        rt_gen += gap * (weights.wait * w_eff + best_opt.fixed_cost)
        rt_wait += gap * (w_eff + best_opt.transfer_wait)
        rt_ride += gap * best_opt.ride_time
        if best_opt.is_transfer:
            rt_xfer += gap

    rt_gen /= T
    rt_wait /= T
    rt_ride /= T
    rt_xfer /= T

    q_info = behavior_choice.realtime_info_share
    final_gen = q_info * rt_gen + (Fraction(1) - q_info) * freq_gen
    final_wait = q_info * rt_wait + (Fraction(1) - q_info) * freq_wait
    final_ride = q_info * rt_ride + (Fraction(1) - q_info) * freq_ride
    final_xfer = q_info * rt_xfer + (Fraction(1) - q_info) * freq_xfer

    return ChoiceEvalResult(
        mean_generalized_cost=final_gen,
        mean_generalized_no_choice=base_gen,
        rerouting_gain=base_gen - final_gen,
        reroute_share=final_xfer,
        mean_wait=final_wait,
        mean_ride=final_ride,
    )
