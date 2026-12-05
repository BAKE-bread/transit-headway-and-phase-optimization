"""Exact departure times for one line and a finite demand window.

The last departure at time 0 anchors the headway but is outside the counted
trips. A departure at the window end serves all remaining arrivals. Arrival
density is constant within each demand block.

On a grid of N steps, dynamic programming uses (trip count, last departure)
states. Prefix integrals of demand and its first moment price each feasible
headway in constant time. With K trip layers and at most D feasible successor
ticks per state, the bounds are O(KND) time and O(KN) space, plus O(B + N)
preprocessing for B demand blocks. A work limit bounds grid and transition
enumeration.
"""

from dataclasses import dataclass
from fractions import Fraction
from math import ceil, floor
from typing import Optional

from .model import time_value
from .solver import CapacityError


@dataclass(frozen=True)
class DemandBlock:
    start: Fraction
    end: Fraction
    rate: Fraction


@dataclass(frozen=True)
class DispatchProblem:
    unit: str
    horizon: Fraction
    step: Fraction
    min_headway: Fraction
    max_headway: Fraction
    demand: tuple
    trip_budget: Optional[int] = None
    baseline_departures: Optional[tuple] = None

    @classmethod
    def from_dict(cls, data):
        window = _read_window(data, {"demand"}, "单线方案")
        return cls(demand=_read_demand(data["demand"], window["horizon"]), **window)


def _read_window(data, extra_fields, label):
    if not isinstance(data, dict):
        raise ValueError(f"{label}需要用 JSON 对象表示")
    required = {"horizon", "step", "min_headway", "max_headway"} | extra_fields
    missing = required - data.keys()
    if missing:
        raise ValueError(f"{label}缺少字段 {', '.join(sorted(missing))}")
    unknown = data.keys() - required - {"unit", "trip_budget", "baseline_departures"}
    if unknown:
        raise ValueError(f"{label}包含未知字段 {', '.join(sorted(unknown))}")
    unit = data.get("unit", "分钟")
    if not isinstance(unit, str) or not unit.strip():
        raise ValueError("unit 需要非空字符串")

    horizon = time_value(data["horizon"], "horizon")
    step = time_value(data["step"], "step")
    minimum = time_value(data["min_headway"], "min_headway")
    maximum = time_value(data["max_headway"], "max_headway")
    if horizon <= 0 or step <= 0 or horizon % step != 0:
        raise ValueError("horizon 和 step 必须为正，且 horizon 必须是 step 的整数倍")
    if minimum <= 0 or maximum < minimum:
        raise ValueError("发车间隔需要满足 0 < min_headway ≤ max_headway")

    trip_budget = data.get("trip_budget")
    if trip_budget is not None and (type(trip_budget) is not int or trip_budget < 1):
        raise ValueError("trip_budget 需要正整数")

    baseline = data.get("baseline_departures")
    if baseline is not None:
        baseline = _read_departures(baseline, horizon, step, minimum, maximum)
    return {
        "unit": unit.strip(),
        "horizon": horizon,
        "step": step,
        "min_headway": minimum,
        "max_headway": maximum,
        "trip_budget": trip_budget,
        "baseline_departures": baseline,
    }


def _read_demand(rows, horizon):
    if not isinstance(rows, list) or not rows:
        raise ValueError("demand 至少需要一个需求时段")
    start = Fraction(0)
    demand = []
    for index, row in enumerate(rows):
        label = f"demand[{index}]"
        if not isinstance(row, dict) or row.keys() != {"end", "rate"}:
            raise ValueError(f"{label} 需要提供 end 和 rate")
        end = time_value(row["end"], f"{label}.end")
        rate = time_value(row["rate"], f"{label}.rate")
        if not start < end <= horizon or rate < 0:
            raise ValueError(f"{label} 的结束时刻须严格递增且不超过 horizon，到达率须非负")
        demand.append(DemandBlock(start, end, rate))
        start = end
    if start != horizon:
        raise ValueError("demand 的最后一个时段须结束于 horizon")
    if not any(block.rate > 0 for block in demand):
        raise ValueError("demand 至少需要一个到达率大于零的时段")
    return tuple(demand)


def _read_departures(values, horizon, step, minimum, maximum):
    if not isinstance(values, (list, tuple)) or not values:
        raise ValueError("发车时刻需要非空列表，最后一班车在 horizon 发出")
    departures = tuple(time_value(value, f"departures[{index}]") for index, value in enumerate(values))
    if departures[-1] != horizon:
        raise ValueError("最后一班车必须在 horizon 发出")

    previous = Fraction(0)
    for departure in departures:
        if departure % step != 0:
            raise ValueError("每个发车时刻必须是 step 的整数倍")
        if not minimum <= departure - previous <= maximum:
            raise ValueError("各班次间隔须在 [min_headway, max_headway] 内，首班间隔从 0 计算")
        previous = departure
    return departures


@dataclass(frozen=True)
class DispatchPlan:
    departures: tuple
    passenger_arrivals: Fraction
    total_wait: Fraction

    @property
    def trips(self):
        return len(self.departures)

    @property
    def mean_wait(self):
        return self.total_wait / self.passenger_arrivals


@dataclass(frozen=True)
class DispatchOptimization:
    baseline: Optional[DispatchPlan]
    best: DispatchPlan
    by_trips: tuple
    frontier: tuple


def _moments(demand, times):
    """Yield cumulative passenger arrivals and their time-weighted integral."""
    blocks = iter(demand)
    block = next(blocks)
    arrivals, moment = Fraction(0), Fraction(0)
    for time in times:
        while time > block.end:
            mass = (block.end - block.start) * block.rate
            arrivals += mass
            moment += mass * (block.start + block.end) / 2
            block = next(blocks)
        added = (time - block.start) * block.rate
        yield arrivals + added, moment + added * (block.start + time) / 2


def _waiting(departure, left, right):
    return departure * (right[0] - left[0]) - (right[1] - left[1])


def evaluate_dispatch(problem, departures):
    """Measure a grid timetable, even if it exceeds the optimization trip cap."""
    departures = _read_departures(departures, problem.horizon, problem.step, problem.min_headway, problem.max_headway)
    waiting = Fraction(0)
    left = (Fraction(0), Fraction(0))
    for time, right in zip(departures, _moments(problem.demand, departures)):
        waiting += _waiting(time, left, right)
        left = right
    return DispatchPlan(departures, left[0], waiting)


@dataclass(frozen=True)
class _DepartureGrid:
    times: tuple
    minimum_ticks: int
    maximum_ticks: int
    trip_limit: int


def _departure_grid(problem, max_work):
    if type(max_work) is not int or max_work < 1:
        raise ValueError("max_work 需要正整数")
    n = int(problem.horizon / problem.step)
    lower = ceil(problem.min_headway / problem.step)
    upper = min(n, floor(problem.max_headway / problem.step))
    if lower > upper:
        raise ValueError("当前 step 和间隔范围内没有可行的发车间隔")
    least_trips = (n + upper - 1) // upper
    most_trips = n // lower
    if least_trips > most_trips:
        raise ValueError("发车间隔范围无法覆盖完整的 horizon")
    limit = most_trips if problem.trip_budget is None else min(most_trips, problem.trip_budget)
    if limit < least_trips:
        raise ValueError(f"满足最大间隔至少需要 {least_trips} 班车，请提高 trip_budget")

    if n + 1 > max_work:
        raise CapacityError("发车网格超过工作量限制，请增大 step 或提高 max_work")
    return _DepartureGrid(tuple(tick * problem.step for tick in range(n + 1)), lower, upper, limit)


def _recover(layers, last, times):
    departures = []
    for layer in reversed(layers[1:]):
        departures.append(times[last])
        last = layer[last][1]
    return tuple(reversed(departures))


def _optimize_grid(grid, edge_objective, max_work):
    """Solve the common timetable DAG with a problem-specific additive edge score."""
    work = len(grid.times)
    n = work - 1
    # Each label is (minimum prefix objective, predecessor tick).
    layers = [{0: (Fraction(0), None)}]
    solutions = []
    for trips in range(1, grid.trip_limit + 1):
        current = {}
        reachable_from = n - (grid.trip_limit - trips) * grid.maximum_ticks
        for left, (prefix, _) in layers[-1].items():
            first = max(left + grid.minimum_ticks, reachable_from)
            last = min(left + grid.maximum_ticks, n)
            work += max(0, last - first + 1)
            if work > max_work:
                raise CapacityError("动态规划超过工作量限制，请增大 step、缩小间隔范围或提高 max_work")
            for right in range(first, last + 1):
                score = prefix + edge_objective(left, right)
                incumbent = current.get(right)
                if incumbent is None or (score, left) < incumbent:
                    current[right] = (score, left)
        if not current:
            break
        layers.append(current)
        if n in current:
            solutions.append((_recover(layers, n, grid.times), current[n][0]))
    return tuple(solutions)


def _undominated_by_trips(plans, objective):
    frontier = []
    for plan in plans:
        if not frontier or objective(plan) < objective(frontier[-1]):
            frontier.append(plan)
    return tuple(frontier)


def optimize_dispatch(problem, *, max_work=250_000):
    """Find an exact timetable per feasible trip count and the efficient frontier."""
    grid = _departure_grid(problem, max_work)
    moments = tuple(_moments(problem.demand, grid.times))
    arrivals = moments[-1][0]

    def edge_wait(left, right):
        return _waiting(grid.times[right], moments[left], moments[right])

    by_trips = tuple(DispatchPlan(departures, arrivals, wait)
                     for departures, wait in _optimize_grid(grid, edge_wait, max_work))

    baseline = None
    if problem.baseline_departures is not None:
        baseline = evaluate_dispatch(problem, problem.baseline_departures)
    frontier = _undominated_by_trips(by_trips, lambda plan: plan.total_wait)
    return DispatchOptimization(baseline, frontier[-1], by_trips, frontier)
