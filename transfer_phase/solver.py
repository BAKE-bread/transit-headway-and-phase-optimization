"""Evaluate periodic streams and search the continuous phase space by events."""

from bisect import bisect_right
from collections import Counter
from dataclasses import dataclass
from fractions import Fraction
from heapq import heappop, heappush
from itertools import count
from math import gcd


class CapacityError(ValueError):
    """An evaluation could not be completed within its work budget."""


@dataclass
class _Budget:
    limit: int
    used: int = 0

    def __post_init__(self):
        if type(self.limit) is not int or self.limit < 1:
            raise ValueError("工作预算需要使用正整数")

    def spend(self, units):
        if self.used + units > self.limit:
            return False
        self.used += units
        return True


@dataclass(frozen=True)
class StageWait:
    mean: Fraction
    upper_bound: Fraction


@dataclass(frozen=True)
class Evaluation:
    phases: tuple
    waiting: tuple
    cycle: Fraction
    first_departures: int

    @property
    def total_wait(self):
        return sum(stage.mean for stage in self.waiting)


@dataclass(frozen=True)
class Optimization:
    baseline: Evaluation
    best: Evaluation
    lower_bound: Fraction
    work: int

    @property
    def gap(self):
        return self.best.total_wait - self.lower_bound

    @property
    def optimal(self):
        return self.gap == 0


@dataclass(frozen=True)
class Boarding:
    cohort: int
    line: str
    ready: Fraction
    departure: Fraction

    @property
    def wait(self):
        return self.departure - self.ready


@dataclass(frozen=True)
class _Stage:
    previous_cycle: int
    period: int
    lag: int
    cycle: int

    @property
    def divisor(self):
        return gcd(self.previous_cycle, self.period)

    @property
    def unavoidable(self):
        return Fraction(self.period - self.divisor, 2)

    def residues(self, stream):
        weights = Counter()
        divisor = self.divisor
        for departure, weight in stream:
            weights[(departure + self.lag) % divisor] += weight
        return weights

    def measure(self, stream, phase):
        weights = self.residues(stream)
        divisor = self.divisor
        waits = [((phase - residue) % divisor, weight) for residue, weight in weights.items()]
        mean = Fraction(sum(wait * weight for wait, weight in waits), sum(weights.values()))
        return StageWait(self.unavoidable + mean, self.period - divisor + max(wait for wait, _ in waits))

    def events(self, stream):
        weights = self.residues(stream)
        divisor = self.divisor
        mass = sum(weights.values())
        wait_sum = sum((-residue % divisor) * weight for residue, weight in weights.items())
        previous = 0
        unavoidable = self.unavoidable
        for phase in sorted(weights):
            if phase:
                wait_sum += mass * (phase - previous) - divisor * weights[phase]
            yield phase, unavoidable + Fraction(wait_sum, mass)
            previous = phase

    def advance_cost(self, stream):
        expanded = len(stream) * (self.cycle // self.previous_cycle)
        departure_sweep = len(stream) + self.cycle // self.period
        return min(expanded, departure_sweep)

    def advance(self, stream, phase):
        repetitions = self.cycle // self.previous_cycle
        departures = self.cycle // self.period
        if len(stream) + departures < len(stream) * repetitions:
            return self._advance_by_departure(stream, phase, departures)

        weights = Counter()
        for time, weight in stream:
            ready = time + self.lag
            for _ in range(repetitions):
                board = ready + (phase - ready) % self.period
                weights[board % self.cycle] += weight
                ready += self.previous_cycle
        return tuple(sorted(weights.items()))

    def _advance_by_departure(self, stream, phase, departures):
        times = []
        prefix = [0]
        for time, weight in stream:
            times.append(time)
            prefix.append(prefix[-1] + weight)

        def cumulative(time):
            cycles, remainder = divmod(time, self.previous_cycle)
            return cycles * prefix[-1] + prefix[bisect_right(times, remainder)]

        previous = cumulative(phase - self.period - self.lag)
        output = []
        for i in range(departures):
            board = phase + i * self.period
            current = cumulative(board - self.lag)
            if current > previous:
                output.append((board, current - previous))
            previous = current
        return tuple(output)


def _stages(clock):
    return tuple(
        _Stage(clock.cycles[i - 1], clock.periods[i], clock.transfers[i], clock.cycles[i])
        for i in range(1, len(clock.periods))
    )


def _measure(clock, stages, phases, max_work):
    budget = _Budget(max_work)
    stream = ((phases[0], 1),)
    first = clock.in_units(Fraction(clock.periods[0], 2))
    waiting = [StageWait(first, clock.in_units(clock.periods[0]))]
    for i, (stage, phase) in enumerate(zip(stages, phases[1:])):
        propagate = i + 1 < len(stages)
        cost = len(stream) + (stage.advance_cost(stream) if propagate else 0)
        if not budget.spend(cost):
            raise CapacityError(f"评估第 {i + 2} 条线路需要至少 {budget.used + cost} 工作量，请提高 --max-work")
        stats = stage.measure(stream, phase)
        waiting.append(StageWait(clock.in_units(stats.mean), clock.in_units(stats.upper_bound)))
        if propagate:
            stream = stage.advance(stream, phase)
    cycle = clock.cycles[-1]
    return Evaluation(tuple(map(clock.in_units, phases)), tuple(waiting), clock.in_units(cycle), cycle // clock.periods[0])


def evaluate(schedule, phases=None, *, max_work=250_000):
    """Measure a fixed schedule over its complete common cycle."""
    clock = schedule.clock(phases)
    return _measure(clock, _stages(clock), clock.phases, max_work)


@dataclass(frozen=True)
class _Prefix:
    phases: tuple
    cost: Fraction
    stream: tuple  # Propagation of the most recent phase is deferred until the node is explored.


def optimize(schedule, *, max_work=250_000):
    """Return the best feasible schedule and a certified lower bound in input units."""
    clock = schedule.clock()
    stages = _stages(clock)
    baseline = _measure(clock, stages, clock.phases, max_work)
    budget = _Budget(max_work)
    first = Fraction(clock.periods[0], 2)
    suffix = [Fraction(0)] * (len(stages) + 1)
    for i in range(len(stages) - 1, -1, -1):
        suffix[i] = suffix[i + 1] + stages[i].unavoidable

    first_phase = clock.phases[0]
    best_cost = baseline.total_wait * clock.scale
    best_phases = clock.phases
    root = _Prefix((first_phase,), first, ((first_phase, 1),))
    order = count()
    queue = [(first + suffix[0], next(order), root)]
    lower = best_cost
    while queue:
        bound, _, prefix = heappop(queue)
        if bound >= best_cost:
            lower = best_cost
            break
        i = len(prefix.phases) - 1
        stream = prefix.stream
        if i:
            previous = stages[i - 1]
            if not budget.spend(previous.advance_cost(stream)):
                lower = bound
                break
            stream = previous.advance(stream, prefix.phases[-1])
        if not budget.spend(len(stream)):
            lower = bound
            break

        for phase, wait in stages[i].events(stream):
            cost = prefix.cost + wait
            child_bound = cost + suffix[i + 1]
            if child_bound >= best_cost:
                continue
            phases = prefix.phases + (phase,)
            if i + 1 == len(stages):
                best_cost, best_phases = cost, phases
            else:
                heappush(queue, (child_bound, next(order), _Prefix(phases, cost, stream)))
    else:
        lower = best_cost

    best = baseline if best_phases == clock.phases else _measure(clock, stages, best_phases, max_work)
    return Optimization(baseline, best, clock.in_units(lower), budget.used)


def trace(schedule, phases=None, *, limit=12):
    """Yield successive boarding events for the first cohorts in one common cycle."""
    if type(limit) is not int or limit < 1:
        raise ValueError("班次数量需要使用正整数")
    clock = schedule.clock(phases)
    for k in range(min(limit, clock.cycles[-1] // clock.periods[0])):
        departure = clock.phases[0] + k * clock.periods[0]
        for i in range(1, len(clock.periods)):
            ready = departure + clock.transfers[i]
            departure = ready + (clock.phases[i] - ready) % clock.periods[i]
            yield Boarding(k + 1, schedule.names[i], clock.in_units(ready), clock.in_units(departure))
