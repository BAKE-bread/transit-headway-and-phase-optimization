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

from transfer_phase import Network, Plan, evaluate_network, optimize_network
from transfer_phase.network import transfer_events


ROOT = Path(__file__).resolve().parent.parent


def corridor():
    return json.loads((ROOT / "examples" / "corridor.json").read_text(encoding="utf-8"))


def direct_waits(flow, plans):
    source, target = (plans[0], plans[flow.line_index])
    a, b = flow.main_call.arrival, flow.line_call.departure
    if not flow.from_main:
        source, target = target, source
        a, b = flow.line_call.arrival, flow.main_call.departure
    size = int(2 * target.headway) // math.gcd(int(2 * source.headway), int(2 * target.headway))
    waits = []
    for k in range(size):
        ready = source.phase + a + k * source.headway + flow.walk
        epoch = target.phase + b
        boarded = epoch + math.ceil((ready - epoch) / target.headway) * target.headway
        waits.append(boarded - ready)
    return waits


def brute_force(model, *, by_rate=False):
    best = {}
    for headways in product(*(route.headways for route in model.routes)):
        rate = sum((len({call.direction for call in route.calls}) if model.trip_period is not None else 1) / h
                   for route, h in zip(model.routes, headways))
        if model.max_total_rate is not None and rate > model.max_total_rate:
            continue
        fixed = sum(route.entry_weight * h / 2 + route.service_cost / h for route, h in zip(model.routes, headways))
        for phases in product(*(range(int(2 * h)) for h in headways[1:])):
            plans = (Plan(headways[0], F(0)), *(Plan(h, F(p, 2)) for h, p in zip(headways[1:], phases)))
            waits = [direct_waits(flow, plans) for flow in model.flows]
            if any(flow.max_wait is not None and max(wait) > flow.max_wait for flow, wait in zip(model.flows, waits)):
                continue
            cost = fixed + sum(flow.weight * sum(wait) / len(wait) for flow, wait in zip(model.flows, waits))
            key = rate if by_rate else headways[0]
            best[key] = min(cost, best.get(key, cost))
    return best


class NetworkTests(unittest.TestCase):
    def test_corridor_optimum_and_tradeoff(self):
        model = Network.from_dict(corridor())
        result = optimize_network(model)
        self.assertEqual(result.baseline.mean_wait, F(64, 13))
        self.assertEqual(result.best.mean_wait, F(61, 26))
        self.assertEqual(result.best.rate, model.max_total_rate)
        self.assertEqual(result.best.rate * model.trip_period, 50)
        self.assertEqual([(point.rate * model.trip_period, point.mean_wait) for point in result.frontier],
                         [(34, F(274, 65)), (36, F(246, 65)), (38, F(97, 26)), (40, F(329, 130)), (50, F(61, 26))])
        self.assertEqual(result.best.plans, (Plan(12, 0), Plan(6, F(9, 2)), Plan(12, 1), Plan(12, 1)))
        self.assertEqual(result.by_headway[0].infeasibility, "rate_limit")
        self.assertEqual(result.best.waiting[2].mean, F(17, 2))
        self.assertEqual(result.best.waiting[2].target_share, 0)
        for flow, stats in zip(model.flows, result.best.waiting):
            waits = direct_waits(flow, result.best.plans)
            events = list(transfer_events(flow, result.best.plans, len(waits)))
            self.assertEqual([event.departure - event.ready for event in events], waits)
            self.assertEqual((stats.minimum, stats.mean, stats.maximum), (min(waits), sum(waits) / len(waits), max(waits)))
            self.assertEqual(stats.target_share, F(sum(wait <= flow.target_wait for wait in waits), len(waits)))

    def test_maximum_wait_can_change_the_best_main_headway(self):
        data = corridor()
        data["flows"][2]["max_wait"] = 3
        model = Network.from_dict(data)
        result = optimize_network(model)
        self.assertEqual(result.best.plans[0].headway, 8)
        self.assertEqual(result.best.mean_wait, F(81, 26))
        self.assertEqual(result.best.waiting[2].maximum, F(1, 2))
        self.assertEqual(result.by_headway[-1].infeasibility, "maximum_wait")
        self.assertFalse(evaluate_network(model, optimize_network(Network.from_dict(corridor())).best.plans).feasible)

    def test_exact_solver_matches_independent_enumeration(self):
        rng = random.Random(6401)
        for i in range(20):
            settings = {"name": "A", "headways": [2, 3], "entry_weight": 2, "service_cost": 8,
                        "calls": [{"station": "S", "direction": "forward", "arrival": 1, "departure": "3/2"}]}
            lines = [dict(settings, name="B", headways=[2, 4]), dict(settings, name="C", headways=[3, 4])]
            flows = []
            for name, source in product(("B", "C"), ("main", "line")):
                flows.append({"station": "S", "line": name, "main_direction": "forward", "line_direction": "forward",
                              "walk": str(F(rng.randrange(8), 2)), "weight": rng.randrange(1, 5), "source": source,
                              "max_wait": rng.choice([None, "0", "1/2", "3/2", "5/2"]) if i % 2 else None})
            model = Network.from_dict({"main": settings, "lines": lines, "flows": flows,
                                       "max_total_rate": rng.choice([None, "5/6", "7/6", "4/3"])})
            expected = brute_force(model)
            with self.subTest(case=i):
                if not expected:
                    with self.assertRaisesRegex(ValueError, "无法满足"):
                        optimize_network(model)
                    continue
                result = optimize_network(model)
                self.assertEqual({case.headway: case.evaluation.objective for case in result.by_headway
                                  if case.evaluation is not None}, expected)
                self.assertTrue(result.best.feasible)

    def test_phase_optimum_can_land_on_a_fractional_wait_bound(self):
        main = {"name": "A", "headways": [6],
                "calls": [{"station": "S", "direction": "east", "arrival": 0, "departure": 3}]}
        line = {"name": "B", "headways": [6],
                "calls": [{"station": "S", "direction": "north", "arrival": 0}]}
        shared = {"station": "S", "line": "B", "main_direction": "east", "line_direction": "north"}
        flows = [dict(shared, source="main", weight=3), dict(shared, source="line", weight=1, max_wait="1/3")]
        model = Network.from_dict({"main": main, "lines": [line], "flows": flows})
        result = optimize_network(model)
        self.assertFalse(result.baseline.wait_feasible)
        self.assertEqual(result.best.plans[1].phase, F(8, 3))
        self.assertEqual(result.best.waiting[1].maximum, F(1, 3))
        self.assertEqual(result.best.objective, F(25, 3))

    def test_trip_frontier_counts_each_direction_and_matches_exhaustive_options(self):
        calls = [{"station": "S1", "direction": "+", "arrival": 0},
                 {"station": "S1", "direction": "-", "arrival": "3/2"}]
        main = {"name": "A", "headways": [2, 3, 4], "calls": calls, "entry_weight": 2}
        line = {"name": "B", "headways": [2, 3, 4], "calls": calls, "entry_weight": 1}
        core = {"station": "S1", "line": "B", "main_direction": "+", "line_direction": "-"}
        data = {"main": main, "lines": [line], "trip_period": 12, "max_trips": 20,
                "flows": [dict(core, source="main", weight=3), dict(core, source="line", weight=2, walk="1/2")]}
        model = Network.from_dict(data)
        observed = optimize_network(model)
        expected = []
        for rate, score in sorted(brute_force(model, by_rate=True).items()):
            if not expected or score < expected[-1][1]:
                expected.append((rate, score))
        self.assertEqual([(point.rate, point.weighted_wait) for point in observed.frontier], expected)
        self.assertEqual(observed.baseline.rate * model.trip_period, 24)
        self.assertFalse(observed.baseline.rate_feasible)
        self.assertTrue(observed.best.rate_feasible)

    def test_invalid_reference_is_rejected(self):
        data = corridor()
        data["flows"][0]["line_direction"] = "inexistent"
        with self.assertRaisesRegex(ValueError, r"flows\[0\]"):
            Network.from_dict(data)

    def test_cli_reports_exact_values(self):
        cli = subprocess.run([sys.executable, "-B", "-m", "transfer_phase", "network", "examples/corridor.json", "--json"],
                             cwd=ROOT, capture_output=True, encoding="utf-8",
                             env={**os.environ, "PYTHONIOENCODING": "utf-8"})
        self.assertEqual(cli.returncode, 0, cli.stderr)
        result = json.loads(cli.stdout)
        self.assertEqual(result["best"]["mean_wait"], "61/26")
        self.assertEqual(result["best"]["nominal_trips"], "50")
        self.assertEqual(result["flows"][2]["best"]["maximum"], "23/2")
        self.assertEqual(result["by_headway"][0]["infeasibility"], "rate_limit")

        capped = subprocess.run(
            [sys.executable, "-B", "-m", "transfer_phase", "network", "examples/corridor.json", "--max-wait", "3", "3", "--json"],
            cwd=ROOT, capture_output=True, encoding="utf-8", env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        )
        self.assertEqual(capped.returncode, 0, capped.stderr)
        result = json.loads(capped.stdout)
        self.assertEqual(result["best"]["lines"][0]["headway"], "8")
        self.assertEqual(result["flows"][2]["max_wait"], "3")
