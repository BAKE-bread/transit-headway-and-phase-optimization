"""Optimize one A-to-B connection with a finite delay distribution.

A arrives as scheduled at time zero, or later by a scenario's delay. B can
wait for the group after its scheduled departure, up to the chosen hold cap.
The policy responds to readiness as it happens. The next B trip stays on time.
All quantities use exact fractions.
"""

from bisect import bisect_right
from dataclasses import dataclass, replace
from fractions import Fraction
from itertools import product
from typing import Optional

from .model import time_value


def _fields(data, required, optional, label):
    if not isinstance(data, dict):
        raise ValueError(f"{label} 需要用 JSON 对象表示")
    missing = required - data.keys()
    if missing:
        raise ValueError(f"{label} 缺少字段 {', '.join(sorted(missing))}")
    unknown = data.keys() - required - optional
    if unknown:
        raise ValueError(f"{label} 包含未知字段 {', '.join(sorted(unknown))}")


def _menu(values, headway, label):
    if not isinstance(values, list) or not values:
        raise ValueError(f"{label} 需要非空数组")
    candidates = tuple(time_value(value, label) for value in values)
    if min(candidates) < 0 or max(candidates) >= headway or len(set(candidates)) != len(candidates):
        raise ValueError(f"{label} 需要互不重复，且每项满足 0 ≤ 值 < headway")
    return candidates


@dataclass(frozen=True)
class HoldPlan:
    phase: Fraction
    hold_cap: Fraction


@dataclass(frozen=True)
class DelayScenario:
    delay: Fraction
    probability: Fraction


@dataclass(frozen=True)
class Connection:
    unit: str
    headway: Fraction
    walk: Fraction
    phases: tuple
    hold_caps: tuple
    scenarios: tuple
    baseline: HoldPlan
    max_expected_hold: Optional[Fraction] = None

    @classmethod
    def from_dict(cls, data):
        _fields(data, {"headway", "phases", "hold_caps", "scenarios"},
                {"unit", "walk", "baseline", "max_expected_hold"}, "接续方案")
        unit = data.get("unit", "分钟")
        if not isinstance(unit, str) or not unit.strip():
            raise ValueError("unit 需要非空字符串")
        headway = time_value(data["headway"], "headway")
        walk = time_value(data.get("walk", 0), "walk")
        if headway <= 0 or walk < 0:
            raise ValueError("headway 需要为正数，walk 需要为非负数")
        phases = _menu(data["phases"], headway, "phases")
        hold_caps = _menu(data["hold_caps"], headway, "hold_caps")

        rows = data["scenarios"]
        if not isinstance(rows, list) or not rows:
            raise ValueError("scenarios 需要至少一个延误情景")
        scenarios = []
        for i, row in enumerate(rows):
            label = f"scenarios[{i}]"
            _fields(row, {"delay", "probability"}, set(), label)
            delay = time_value(row["delay"], f"{label}.delay")
            probability = time_value(row["probability"], f"{label}.probability")
            if delay < 0 or delay + walk > headway:
                raise ValueError(f"{label} 需要非负延误，且延误与步行之和须不超过 headway")
            if probability <= 0:
                raise ValueError(f"{label}.probability 需要大于 0")
            scenarios.append(DelayScenario(delay, probability))
        if sum(scenario.probability for scenario in scenarios) != 1:
            raise ValueError("scenarios 的概率之和需要恰好为 1")

        if "baseline" in data:
            entry = data["baseline"]
            _fields(entry, {"phase", "hold_cap"}, set(), "baseline")
            baseline = HoldPlan(time_value(entry["phase"], "baseline.phase"),
                                time_value(entry["hold_cap"], "baseline.hold_cap"))
        else:
            baseline = HoldPlan(phases[0], hold_caps[0])
        if baseline.phase not in phases or baseline.hold_cap not in hold_caps:
            raise ValueError("baseline 的相位与等车上限需要在各自的候选数组中")

        limit = data.get("max_expected_hold")
        if limit is not None:
            limit = time_value(limit, "max_expected_hold")
            if limit < 0:
                raise ValueError("max_expected_hold 需要为非负数")
        return cls(unit.strip(), headway, walk, phases, hold_caps, tuple(scenarios), baseline, limit)


@dataclass(frozen=True)
class ConnectionEvent:
    probability: Fraction
    arrival: Fraction
    ready: Fraction
    planned_departure: Fraction
    actual_departure: Fraction
    boarded: Fraction

    @property
    def caught(self):
        return self.boarded == self.actual_departure

    @property
    def wait(self):
        return self.boarded - self.ready

    @property
    def hold(self):
        return self.actual_departure - self.planned_departure


@dataclass(frozen=True)
class ConnectionEvaluation:
    plan: HoldPlan
    mean_wait: Fraction
    max_wait: Fraction
    catch_share: Fraction
    mean_hold: Fraction
    feasible: bool
    events: tuple = ()


@dataclass(frozen=True)
class ConnectionOptimization:
    baseline: ConnectionEvaluation
    best: ConnectionEvaluation
    frontier: tuple
    evaluated_count: int


@dataclass(frozen=True)
class _Readiness:
    times: tuple
    masses: tuple
    moments: tuple

    @classmethod
    def from_connection(cls, connection):
        rows = sorted((scenario.delay + connection.walk, scenario.probability)
                      for scenario in connection.scenarios)
        times = []
        masses = [Fraction(0)]
        moments = [Fraction(0)]
        for ready, probability in rows:
            times.append(ready)
            masses.append(masses[-1] + probability)
            moments.append(moments[-1] + ready * probability)
        return cls(tuple(times), tuple(masses), tuple(moments))

    def measure(self, connection, plan):
        phase, cap = plan.phase, plan.hold_cap
        early = bisect_right(self.times, phase)
        caught = bisect_right(self.times, phase + cap)
        early_mass, catch_share = self.masses[early], self.masses[caught]
        early_moment, caught_moment = self.moments[early], self.moments[caught]
        miss_mass = 1 - catch_share
        next_departure = phase + connection.headway

        # Before phase, wait for the designated trip. After phase plus cap,
        # wait for the next trip. In between, board the held trip when ready.
        mean_wait = phase * early_mass - early_moment + next_departure * miss_mass - (self.moments[-1] - caught_moment)
        mean_hold = (caught_moment - early_moment) - phase * (catch_share - early_mass) + cap * miss_mass
        max_wait = phase - self.times[0] if early else Fraction(0)
        if miss_mass:
            max_wait = max(max_wait, next_departure - self.times[caught])
        feasible = connection.max_expected_hold is None or mean_hold <= connection.max_expected_hold
        return ConnectionEvaluation(plan, mean_wait, max_wait, catch_share, mean_hold, feasible)


def _with_events(connection, evaluation):
    phase, cap = evaluation.plan.phase, evaluation.plan.hold_cap
    events = []
    for scenario in connection.scenarios:
        ready = scenario.delay + connection.walk
        actual_departure = min(phase + cap, max(phase, ready))
        boarded = actual_departure if ready <= actual_departure else phase + connection.headway
        events.append(ConnectionEvent(scenario.probability, scenario.delay, ready, phase, actual_departure, boarded))
    return replace(evaluation, events=tuple(events))


def evaluate_connection(connection, plan=None):
    """Evaluate a selected plan, using the baseline by default."""
    if plan is None:
        plan = connection.baseline
    else:
        plan = HoldPlan(time_value(plan.phase, "phase"), time_value(plan.hold_cap, "hold_cap"))
    if plan.phase not in connection.phases or plan.hold_cap not in connection.hold_caps:
        raise ValueError("发车相位与等车上限需要在各自的候选数组中")
    score = _Readiness.from_connection(connection).measure(connection, plan)
    return _with_events(connection, score)


def _tie_break(score):
    return (score.mean_wait, score.max_wait, -score.catch_share, score.plan.phase, score.plan.hold_cap)


def optimize_connection(connection):
    """Minimize mean wait subject to an optional mean actual hold limit.

    Sort S scenarios and build prefix masses and moments once. For N candidate
    plans, score each in O(log S) and sort at most N distinct mean holds to
    recover the nondominated wait/hold frontier. Only reported plans carry
    per-scenario events.
    """
    readiness = _Readiness.from_connection(connection)
    baseline = _with_events(connection, readiness.measure(connection, connection.baseline))
    by_hold = {}
    for phase, cap in product(connection.phases, connection.hold_caps):
        score = readiness.measure(connection, HoldPlan(phase, cap))
        prior = by_hold.get(score.mean_hold)
        if prior is None or _tie_break(score) < _tie_break(prior):
            by_hold[score.mean_hold] = score

    frontier = []
    best = None
    for _, score in sorted(by_hold.items()):
        if frontier and score.mean_wait >= frontier[-1].mean_wait:
            continue
        point = baseline if score.plan == baseline.plan else _with_events(connection, score)
        frontier.append(point)
        if point.feasible:
            best = point
    if best is None:
        raise ValueError("候选方案的实际平均等车时间均超过 max_expected_hold")
    return ConnectionOptimization(baseline, best, tuple(frontier), len(connection.phases) * len(connection.hold_caps))
