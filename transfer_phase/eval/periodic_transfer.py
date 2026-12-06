"""Exact periodic transfer wait evaluation (gcd two-line & general Takt cycle)."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from math import gcd
from typing import List, Optional, Sequence, Tuple


def frac_gcd(a: Fraction, b: Fraction) -> Fraction:
    """Exact greatest common divisor of two positive Fractions."""
    den = a.denominator * b.denominator // gcd(a.denominator, b.denominator)
    ai = int(a * den)
    bi = int(b * den)
    return Fraction(gcd(ai, bi), den)


@dataclass(frozen=True)
class TransferWaitMetrics:
    mean_wait: Fraction
    max_wait: Fraction
    p90_wait: Fraction
    target_hit_rate: Optional[Fraction]
    waits_sample: Tuple[Fraction, ...]


def exact_two_line_transfer_wait(
    arr_headway: Fraction,
    arr_offset: Fraction,
    dep_headway: Fraction,
    dep_offset: Fraction,
    walk_time: Fraction,
    target_wait: Optional[Fraction] = None,
) -> TransferWaitMetrics:
    """Exact periodic transfer wait from line 1 (arr_headway, arr_offset) to line 2 (dep_headway, dep_offset).

    In the common cycle, waiting times are uniformly distributed over:
        {u, u + g, u + 2g, ..., u + dep_headway - g}
    where g = gcd(arr_headway, dep_headway) and u = (dep_offset - arr_offset - walk_time) mod g.
    """
    g = frac_gcd(arr_headway, dep_headway)
    u = (dep_offset - arr_offset - walk_time) % g
    steps = int(dep_headway / g)
    waits = tuple(u + k * g for k in range(steps))
    mean_w = u + (dep_headway - g) / 2
    max_w = u + dep_headway - g
    # Exact 90th percentile of discrete equal-weight waits
    p90_idx = min(steps - 1, int(Fraction(9, 10) * steps))
    # For discrete quantile: smallest value with CDF >= 0.9 -> ceil(0.9 * steps) - 1
    ceil_idx = (9 * steps + 9) // 10 - 1
    p90_w = waits[max(0, min(steps - 1, ceil_idx))]

    hit_rate: Optional[Fraction] = None
    if target_wait is not None:
        hits = sum(1 for w in waits if w <= target_wait)
        hit_rate = Fraction(hits, steps)

    return TransferWaitMetrics(
        mean_wait=mean_w,
        max_wait=max_w,
        p90_wait=p90_w,
        target_hit_rate=hit_rate,
        waits_sample=waits[: min(len(waits), 20)],
    )


def exact_cycle_transfer_wait(
    cycle_period: Fraction,
    arrivals: Sequence[Fraction],
    departures: Sequence[Fraction],
    walk_time: Fraction,
    target_wait: Optional[Fraction] = None,
) -> TransferWaitMetrics:
    """Exact transfer wait within a shared Takt cycle T_cycle between finite arrival & departure lists."""
    if not arrivals or not departures:
        z = Fraction(0)
        return TransferWaitMetrics(z, z, z, Fraction(0) if target_wait is not None else None, ())

    T = cycle_period
    deps = sorted(d % T for d in departures)
    waits: List[Fraction] = []
    for a in arrivals:
        ready = (a + walk_time) % T
        # First departure >= ready, else wrap to deps[0] + T
        best: Optional[Fraction] = None
        for d in deps:
            if d >= ready:
                best = d - ready
                break
        if best is None:
            best = deps[0] + T - ready
        waits.append(best)

    waits.sort()
    n = len(waits)
    mean_w = sum(waits, Fraction(0)) / n
    max_w = waits[-1]
    ceil_idx = (9 * n + 9) // 10 - 1
    p90_w = waits[max(0, min(n - 1, ceil_idx))]
    hit_rate = Fraction(sum(1 for w in waits if w <= target_wait), n) if target_wait is not None else None
    return TransferWaitMetrics(mean_w, max_w, p90_w, hit_rate, tuple(waits))
