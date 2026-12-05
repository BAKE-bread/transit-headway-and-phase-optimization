"""One known-timetable route choice at S1 for trips to a common S2.

A cohorts choose between staying on A and transferring once to B. The B
timetable is optimized on the same finite departure grid as single-line
dispatch, with the schedule at A held fixed.
"""

from bisect import bisect_right
from dataclasses import dataclass, field
from fractions import Fraction
from functools import cached_property
from typing import Optional

from .dispatch import (
    _departure_grid,
    _optimize_grid,
    _read_departures,
    _read_window,
    _undominated_by_trips,
)
from .model import time_value


@dataclass(frozen=True)
class Cohort:
    arrival: Fraction
    size: Fraction


@dataclass(frozen=True)
class ChoiceProblem:
    unit: str
    horizon: Fraction
    step: Fraction
    min_headway: Fraction
    max_headway: Fraction
    walk: Fraction
    ride_a: Fraction
    ride_b: Fraction
    cohorts: tuple
    trip_budget: Optional[int] = None
    baseline_departures: Optional[tuple] = None

    @classmethod
    def from_dict(cls, data):
        window = _read_window(data, {"walk", "ride_a", "ride_b", "cohorts"}, "择路方案")
        walk = time_value(data["walk"], "walk")
        ride_a = time_value(data["ride_a"], "ride_a")
        ride_b = time_value(data["ride_b"], "ride_b")
        if min(walk, ride_a, ride_b) < 0:
            raise ValueError("walk、ride_a 和 ride_b 需要为非负数")
        cohorts = _read_cohorts(data["cohorts"], walk, window["horizon"])
        return cls(walk=walk, ride_a=ride_a, ride_b=ride_b, cohorts=cohorts, **window)


def _read_cohorts(rows, walk, horizon):
    if not isinstance(rows, list) or not rows:
        raise ValueError("cohorts 至少需要一组到达客流")
    cohorts = []
    for index, row in enumerate(rows):
        label = f"cohorts[{index}]"
        if not isinstance(row, dict) or row.keys() != {"arrival", "size"}:
            raise ValueError(f"{label} 需要提供 arrival 和 size")
        arrival = time_value(row["arrival"], f"{label}.arrival")
        size = time_value(row["size"], f"{label}.size")
        if arrival < 0 or not 0 < arrival + walk <= horizon:
            raise ValueError(f"{label} 的到达时刻须非负，到达 B 站台时刻须在 (0, horizon] 内")
        if size <= 0:
            raise ValueError(f"{label}.size 需要为正")
        cohorts.append(Cohort(arrival, size))
    return tuple(sorted(cohorts, key=lambda cohort: cohort.arrival))


@dataclass(frozen=True)
class ChoiceDecision:
    arrival: Fraction
    size: Fraction
    ready: Fraction
    b_departure: Fraction
    stay_duration: Fraction
    transfer_duration: Fraction

    @property
    def takes_b(self):
        return self.transfer_duration < self.stay_duration

    @property
    def duration(self):
        return min(self.stay_duration, self.transfer_duration)


def _decisions(problem, departures):
    next_departure = 0
    for cohort in problem.cohorts:
        ready = cohort.arrival + problem.walk
        while departures[next_departure] < ready:
            next_departure += 1
        board = departures[next_departure]
        yield ChoiceDecision(cohort.arrival, cohort.size, ready, board, problem.ride_a,
                             board - cohort.arrival + problem.ride_b)


@dataclass(frozen=True)
class ChoicePlan:
    departures: tuple
    passenger_arrivals: Fraction
    total_duration: Fraction
    _problem: ChoiceProblem = field(repr=False)

    @property
    def trips(self):
        return len(self.departures)

    @property
    def mean_duration(self):
        return self.total_duration / self.passenger_arrivals

    @cached_property
    def decisions(self):
        return tuple(_decisions(self._problem, self.departures))

    @cached_property
    def transfer_passengers(self):
        return sum((row.size for row in self.decisions if row.takes_b), Fraction(0))

    @property
    def transfer_share(self):
        return self.transfer_passengers / self.passenger_arrivals


@dataclass(frozen=True)
class ChoiceOptimization:
    baseline: Optional[ChoicePlan]
    best: ChoicePlan
    by_trips: tuple
    frontier: tuple


def evaluate_choice(problem, departures):
    """Measure passenger decisions for a timetable on the configured grid."""
    departures = _read_departures(departures, problem.horizon, problem.step, problem.min_headway, problem.max_headway)
    total = sum(row.size * row.duration for row in _decisions(problem, departures))
    passengers = sum(cohort.size for cohort in problem.cohorts)
    return ChoicePlan(departures, passengers, total, problem)


def _choice_edge_objective(problem, times):
    arrivals = [cohort.arrival for cohort in problem.cohorts]
    masses, moments = [Fraction(0)], [Fraction(0)]
    for cohort in problem.cohorts:
        masses.append(masses[-1] + cohort.size)
        moments.append(moments[-1] + cohort.size * cohort.arrival)

    # The endpoint b assigns all cohorts ready by b, and those at or before
    # b + ride_b - ride_a prefer to stay on A. Ties also stay on A.
    covered = [bisect_right(arrivals, t - problem.walk) for t in times]
    stay_through = [bisect_right(arrivals, t + problem.ride_b - problem.ride_a) for t in times]

    def edge_objective(left, right):
        start, end = covered[left], covered[right]
        divide = max(start, min(end, stay_through[right]))
        stay_duration = problem.ride_a * (masses[divide] - masses[start])
        transfer_duration = (times[right] + problem.ride_b) * (masses[end] - masses[divide])
        return stay_duration + transfer_duration - (moments[end] - moments[divide])

    return edge_objective


def optimize_choice(problem, *, max_work=250_000):
    """Find exact B timetables and passenger travel-time/trip tradeoffs."""
    grid = _departure_grid(problem, max_work)
    edge_objective = _choice_edge_objective(problem, grid.times)
    passengers = sum(cohort.size for cohort in problem.cohorts)
    by_trips = tuple(ChoicePlan(departures, passengers, total, problem)
                     for departures, total in _optimize_grid(grid, edge_objective, max_work))
    frontier = _undominated_by_trips(by_trips, lambda plan: plan.total_duration)
    baseline = None if problem.baseline_departures is None else evaluate_choice(problem, problem.baseline_departures)
    return ChoiceOptimization(baseline, frontier[-1], by_trips, frontier)
