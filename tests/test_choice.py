import json
import random
import unittest
from fractions import Fraction as F
from itertools import combinations
from pathlib import Path

from transfer_phase.choice import ChoiceProblem, evaluate_choice, optimize_choice


def make_problem(**changes):
    data = {
        "unit": "min",
        "horizon": 8,
        "step": 1,
        "min_headway": 1,
        "max_headway": 8,
        "trip_budget": 3,
        "walk": 2,
        "ride_a": 5,
        "ride_b": 2,
        "cohorts": [{"arrival": 1, "size": 2}, {"arrival": 2, "size": 4}, {"arrival": 6, "size": 1}],
    }
    data.update(changes)
    return ChoiceProblem.from_dict(data)


def independent_duration(problem, departures):
    total = F(0)
    for cohort in problem.cohorts:
        earliest_b = next(t for t in departures if t >= cohort.arrival + problem.walk)
        at_destination = min(cohort.arrival + problem.ride_a, earliest_b + problem.ride_b)
        total += cohort.size * (at_destination - cohort.arrival)
    return total


def enumerate_timetables(problem):
    n = int(problem.horizon / problem.step)
    grid = [j * problem.step for j in range(1, n)]
    optima = {}
    for count in range(1, min(problem.trip_budget, n) + 1):
        for interior in combinations(grid, count - 1):
            times = interior + (problem.horizon,)
            gaps = [end - start for start, end in zip((F(0),) + times, times)]
            if min(gaps) < problem.min_headway or max(gaps) > problem.max_headway:
                continue
            duration = independent_duration(problem, times)
            optima[count] = min(duration, optima.get(count, duration))
    return optima


class ChoiceTests(unittest.TestCase):
    def test_sample_changes_both_directions_of_choice_at_equal_trip_counts(self):
        path = Path(__file__).resolve().parent.parent / "examples" / "choice.json"
        problem = ChoiceProblem.from_dict(json.loads(path.read_text(encoding="utf-8")))
        result = optimize_choice(problem)
        self.assertEqual(result.best.trips, result.baseline.trips)
        self.assertEqual(result.best.departures, (7, 16, 30))
        self.assertEqual(result.best.mean_duration, F(20, 3))
        self.assertEqual(result.best.transfer_share, F(7, 9))
        self.assertEqual(result.baseline.mean_duration, F(269, 36))
        self.assertEqual(result.baseline.transfer_share, F(4, 9))
        self.assertEqual([row.takes_b for row in result.baseline.decisions], [False, True, False, True, True])
        self.assertEqual([row.takes_b for row in result.best.decisions], [True, False, True, False, True])

    def test_ties_stay_on_a_and_equality_can_board_b(self):
        result = evaluate_choice(make_problem(), [4, 8])
        tied, at_departure, at_final_departure = result.decisions
        self.assertEqual(tied.stay_duration, tied.transfer_duration)
        self.assertFalse(tied.takes_b)
        self.assertEqual(at_departure.ready, at_departure.b_departure)
        self.assertTrue(at_departure.takes_b)
        self.assertEqual(at_final_departure.b_departure, 8)
        self.assertTrue(at_final_departure.takes_b)
        self.assertEqual(result.transfer_share, F(5, 7))

    def test_extra_departures_are_dominated_when_everyone_stays(self):
        result = optimize_choice(make_problem(ride_a=1))
        self.assertEqual([row.trips for row in result.by_trips], [1, 2, 3])
        self.assertEqual([row.trips for row in result.frontier], [1])
        self.assertEqual(result.best.mean_duration, 1)
        self.assertEqual(result.best.transfer_passengers, 0)

    def test_optima_match_independent_enumeration_with_fractional_cohorts(self):
        rng = random.Random(8328)
        for case in range(32):
            n = rng.randrange(4, 9)
            step = rng.choice([F(1, 2), F(1)])
            horizon = step * n
            shortest = rng.randrange(1, 4)
            longest = rng.randrange(shortest, n + 1)
            walk = rng.choice([F(0), F(1, 3), F(3, 4)])
            arrivals = [F(rng.randrange(1, int(12 * (horizon - walk)) + 1), 12) for _ in range(7)]
            problem = make_problem(
                horizon=horizon,
                step=step,
                min_headway=step * shortest,
                max_headway=step * longest,
                trip_budget=rng.randrange(1, n + 1),
                walk=walk,
                ride_a=F(rng.randrange(3, 10), 3),
                ride_b=F(rng.randrange(1, 8), 4),
                cohorts=[{"arrival": time, "size": F(rng.randrange(1, 7), 2)} for time in arrivals],
            )
            expected = enumerate_timetables(problem)
            with self.subTest(case=case):
                if not expected:
                    with self.assertRaises(ValueError):
                        optimize_choice(problem)
                    continue
                result = optimize_choice(problem)
                self.assertEqual({row.trips: row.total_duration for row in result.by_trips}, expected)
                for plan in result.by_trips:
                    self.assertEqual(independent_duration(problem, plan.departures), plan.total_duration)
                    self.assertEqual(evaluate_choice(problem, plan.departures), plan)

    def test_ready_must_follow_zero_and_be_within_the_service_window(self):
        with self.assertRaisesRegex(ValueError, "站台时刻"):
            make_problem(walk=0, cohorts=[{"arrival": 0, "size": 1}])
        with self.assertRaisesRegex(ValueError, "站台时刻"):
            make_problem(cohorts=[{"arrival": 7, "size": 1}])
        with self.assertRaisesRegex(ValueError, "size 需要为正"):
            make_problem(cohorts=[{"arrival": 4, "size": 0}])
