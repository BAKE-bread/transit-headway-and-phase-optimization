import csv
import io
import json
import math
import os
import random
import subprocess
import sys
import unittest
from fractions import Fraction as F
from itertools import product
from pathlib import Path

from transfer_phase import CapacityError, Schedule, evaluate, optimize, trace


def scenario(periods, transfers=None, phases=None):
    return Schedule.from_dict({
        "lines": [{"period": period, "transfer": lag} for period, lag in zip(
            periods, transfers if transfers is not None else [0] * len(periods)
        )],
        "baseline_phases": phases if phases is not None else [0] * len(periods),
    })


def direct_waits(schedule, phases, cohorts):
    # Simulate absolute departures without using the solver's integer-clock representation.
    waiting = [[] for _ in schedule.periods[1:]]
    for k in range(cohorts):
        departure = phases[0] + k * schedule.periods[0]
        for i, waits in enumerate(waiting, 1):
            ready = departure + schedule.transfers[i]
            trip = math.ceil((ready - phases[i]) / schedule.periods[i])
            departure = phases[i] + trip * schedule.periods[i]
            waits.append(departure - ready)
    return waiting


def brute_force(schedule, scale, cohorts):
    domains = (range(int(period * scale)) for period in schedule.periods[1:])
    return min(
        schedule.periods[0] / 2 + sum(sum(row) / cohorts for row in direct_waits(
            schedule, (schedule.baseline_phases[0],) + tuple(F(value, scale) for value in indices), cohorts
        ))
        for indices in product(*domains)
    )


class SolverTests(unittest.TestCase):
    def test_exact_boarding_with_fractional_phase_and_large_transfer(self):
        model = scenario([4, 6, "5/2"], [0, "33/4", "5/4"], ["1/4", "1/2", "7/4"])
        scores = evaluate(model)
        waits = direct_waits(model, model.baseline_phases, 15)
        self.assertEqual(scores.cycle, 60)
        self.assertEqual(scores.first_departures, 15)
        self.assertEqual([stage.mean for stage in scores.waiting[1:]], [sum(row) / 15 for row in waits])
        self.assertEqual([stage.upper_bound for stage in scores.waiting[1:]], [max(row) for row in waits])
        events = list(trace(model, limit=20))
        self.assertEqual((events[0].ready, events[0].departure, events[0].wait), (F(17, 2), F(25, 2), 4))
        self.assertEqual([event.wait for event in events[::2]], waits[0])
        self.assertEqual([event.wait for event in events[1::2]], waits[1])

    def test_many_small_models_match_independent_full_search(self):
        rng = random.Random(2026)
        for case in range(48):
            n = 2 + case % 4
            periods = [rng.randrange(2, 6) for _ in range(n)]
            lags = [0] + [rng.randrange(7) for _ in range(n - 1)]
            phases = [rng.randrange(period) for period in periods]
            model = scenario(periods, lags, phases)
            result = optimize(model)
            with self.subTest(periods=periods, lags=lags, phases=phases):
                self.assertTrue(result.optimal)
                self.assertEqual(result.best.phases[0], phases[0])
                self.assertEqual(result.best.total_wait, brute_force(model, 1, result.best.first_departures))

    def test_continuous_event_solution_matches_finer_grid(self):
        model = scenario(["3/2", 2, 3], [0, "1/4", "1/2"], ["1/4", "2/7", "1/9"])
        result = optimize(model)
        self.assertTrue(result.optimal)
        self.assertEqual(result.best.total_wait, brute_force(model, 8, 4))

    def test_huge_common_cycle_uses_weighted_departure_counts(self):
        model = scenario([2, 2_000_000_001, 3], [0, 8, 0])
        scores = evaluate(model, max_work=6)
        self.assertEqual(scores.first_departures, 2_000_000_001)
        self.assertEqual([stage.mean for stage in scores.waiting], [1, 1_000_000_000, 0])
        self.assertEqual(optimize(model, max_work=6).gap, 0)

    def test_work_budget_returns_an_interval_or_evaluation_error(self):
        model = scenario([12, 14, 8, 3, 10], [0, 5, 0, 3, 5], [0, 2, 3, 0, 8])
        complete = optimize(model)
        partial = optimize(model, max_work=150)
        self.assertFalse(partial.optimal)
        self.assertLessEqual(partial.work, 150)
        self.assertLess(partial.lower_bound, partial.best.total_wait)
        self.assertLessEqual(partial.lower_bound, complete.best.total_wait)
        self.assertLessEqual(complete.best.total_wait, partial.best.total_wait)
        self.assertEqual(partial.best, evaluate(model, partial.best.phases))
        with self.assertRaises(CapacityError):
            optimize(model, max_work=1)

    def test_invalid_values_and_phase_ranges_are_rejected(self):
        for value in [0, -1, True, "nan", "1/0", None]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                scenario([value, 2])
        with self.assertRaises(ValueError):
            evaluate(scenario([4, 4]), [0, 4])
        with self.assertRaises(ValueError):
            scenario([4, 4], [1, 0])


class CommandLineTests(unittest.TestCase):
    def run_cli(self, *args):
        return subprocess.run(
            [sys.executable, "-B", "-m", "transfer_phase", *args],
            cwd=Path(__file__).resolve().parent.parent,
            env={**os.environ, "PYTHONIOENCODING": "utf-8"},
            capture_output=True, encoding="utf-8", check=False,
        )

    def test_demo_and_export(self):
        demo = self.run_cli("demo", "--json")
        self.assertEqual(demo.returncode, 0, demo.stderr)
        result = json.loads(demo.stdout)
        self.assertEqual(result["status"], "optimal")
        self.assertEqual(F(result["best"]["mean_wait"]), F(178, 13))
        self.assertEqual(F(result["improvement"]), F(27, 26))
        export = self.run_cli("trace", "examples/four_lines.json", "--optimized", "--limit", "2")
        self.assertEqual(export.returncode, 0, export.stderr)
        rows = list(csv.DictReader(io.StringIO(export.stdout)))
        self.assertEqual(len(rows), 6)
        self.assertEqual(rows[3]["wait"], "0")

    def test_invalid_cli_phase_returns_a_readable_error(self):
        error = self.run_cli("evaluate", "examples/four_lines.json", "--phases", "0", "6", "0", "0")
        self.assertEqual(error.returncode, 2)
        self.assertIn("phases[1]", error.stderr)


if __name__ == "__main__":
    unittest.main()
