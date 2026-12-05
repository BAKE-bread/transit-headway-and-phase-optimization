import json
import random
import unittest
from fractions import Fraction as F
from itertools import combinations
from pathlib import Path

from transfer_phase.dispatch import DispatchProblem, evaluate_dispatch, optimize_dispatch
from transfer_phase.solver import CapacityError


def make_problem(**changes):
    data = {
        "unit": "min",
        "horizon": 6,
        "step": 1,
        "min_headway": 1,
        "max_headway": 6,
        "trip_budget": 3,
        "demand": [{"end": 6, "rate": 1}],
    }
    data.update(changes)
    return DispatchProblem.from_dict(data)


def independent_wait(problem, departures):
    total = F(0)
    for previous, departure in zip((F(0),) + departures, departures):
        for block in problem.demand:
            left = max(block.start, previous)
            right = min(block.end, departure)
            if right > left:
                total += (right - left) * block.rate * (departure - (left + right) / 2)
    return total


def enumerate_timetables(problem):
    n = int(problem.horizon / problem.step)
    grid = [j * problem.step for j in range(1, n)]
    wait_by_trips = {}
    for count in range(1, min(problem.trip_budget, n) + 1):
        for interior in combinations(grid, count - 1):
            times = interior + (problem.horizon,)
            gaps = [end - start for start, end in zip((F(0),) + times, times)]
            if min(gaps) < problem.min_headway or max(gaps) > problem.max_headway:
                continue
            wait = independent_wait(problem, times)
            wait_by_trips[count] = min(wait, wait_by_trips.get(count, wait))
    return wait_by_trips


class DispatchTests(unittest.TestCase):
    def test_sample_comparison_uses_equal_trip_counts(self):
        path = Path(__file__).resolve().parent.parent / "examples" / "dispatch.json"
        problem = DispatchProblem.from_dict(json.loads(path.read_text(encoding="utf-8")))
        result = optimize_dispatch(problem)
        self.assertEqual(result.baseline.trips, result.best.trips)
        self.assertEqual(result.best.passenger_arrivals, 246)
        self.assertEqual(result.baseline.mean_wait, F(595, 123))
        self.assertEqual(result.best.mean_wait, F(973, 246))
        self.assertEqual(result.best.departures, (18, 27, 32, 38, 49, 60))
        self.assertEqual([point.trips for point in result.frontier], [4, 5, 6])

    def test_constant_arrivals_favor_equal_spacing(self):
        result = optimize_dispatch(make_problem(step="1/2"))
        self.assertEqual(result.best.departures, (2, 4, 6))
        self.assertEqual([plan.mean_wait for plan in result.by_trips], [3, F(3, 2), 1])

    def test_ties_drop_dominated_extra_trips_and_baseline_remains_comparable(self):
        problem = make_problem(
            trip_budget=4,
            demand=[{"end": 1, "rate": 1}, {"end": 6, "rate": 0}],
            baseline_departures=[1, 2, 3, 4, 6],
        )
        result = optimize_dispatch(problem)
        self.assertEqual(result.baseline.trips, 5)
        self.assertEqual([plan.trips for plan in result.by_trips], [1, 2, 3, 4])
        self.assertEqual([plan.trips for plan in result.frontier], [1, 2])
        self.assertEqual(result.best.departures, (1, 6))
        self.assertEqual(result.best.mean_wait, result.baseline.mean_wait)

    def test_matches_exhaustive_search_under_fractional_nonuniform_demands(self):
        rng = random.Random(3921)
        for case in range(28):
            n = rng.randrange(4, 10)
            step = rng.choice([F(1), F(1, 2)])
            horizon = step * n
            min_ticks = rng.randrange(1, 4)
            max_ticks = rng.randrange(min_ticks, n + 1)
            problem = make_problem(
                horizon=horizon,
                step=step,
                min_headway=step * (min_ticks - F(1, 3)),
                max_headway=step * (max_ticks + F(1, 4)),
                trip_budget=rng.randrange(1, n + 1),
                demand=[
                    {"end": horizon / 3, "rate": rng.randrange(4)},
                    {"end": horizon * 2 / 3, "rate": F(rng.randrange(1, 6), 3)},
                    {"end": horizon, "rate": rng.randrange(4)},
                ],
            )
            expected = enumerate_timetables(problem)
            with self.subTest(case=case):
                if not expected:
                    with self.assertRaises(ValueError):
                        optimize_dispatch(problem)
                    continue
                result = optimize_dispatch(problem)
                self.assertEqual({plan.trips: plan.total_wait for plan in result.by_trips}, expected)
                self.assertEqual(result.best.total_wait, min(expected.values()))
                for plan in result.by_trips:
                    self.assertEqual(independent_wait(problem, plan.departures), plan.total_wait)
                    self.assertEqual(evaluate_dispatch(problem, plan.departures), plan)

    def test_invalid_windows_and_impossible_budgets(self):
        with self.assertRaisesRegex(ValueError, "整数倍"):
            make_problem(step=4)
        with self.assertRaisesRegex(ValueError, "最后一个时段"):
            make_problem(demand=[{"end": 4, "rate": 2}])
        with self.assertRaisesRegex(ValueError, "大于零"):
            make_problem(demand=[{"end": 6, "rate": 0}])
        with self.assertRaisesRegex(ValueError, "最后一班车"):
            make_problem(baseline_departures=[1, 2, 5])
        with self.assertRaisesRegex(ValueError, "至少需要 3"):
            optimize_dispatch(make_problem(trip_budget=2, max_headway=2))
        with self.assertRaisesRegex(ValueError, "完整的 horizon"):
            optimize_dispatch(make_problem(min_headway=4, max_headway=4))

    def test_work_limit_guards_both_grid_and_transitions(self):
        problem = make_problem()
        with self.assertRaisesRegex(CapacityError, "发车网格"):
            optimize_dispatch(problem, max_work=6)
        with self.assertRaisesRegex(CapacityError, "动态规划"):
            optimize_dispatch(problem, max_work=7)
