import json
import random
import unittest
from fractions import Fraction as F
from itertools import product
from pathlib import Path

from transfer_phase.connection import Connection, HoldPlan, evaluate_connection, optimize_connection


def _example():
    path = Path(__file__).resolve().parent.parent / "examples" / "connection.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _direct(model, plan):
    weighted_wait = F(0)
    largest_wait = F(0)
    caught_probability = F(0)
    weighted_hold = F(0)
    for scenario in model.scenarios:
        ready = scenario.delay + model.walk
        if ready <= plan.phase:
            departure, hold, caught = plan.phase, F(0), True
        elif ready - plan.phase <= plan.hold_cap:
            departure, hold, caught = ready, ready - plan.phase, True
        else:
            departure, hold, caught = plan.phase + model.headway, plan.hold_cap, False
        wait = departure - ready
        weighted_wait += scenario.probability * wait
        largest_wait = max(largest_wait, wait)
        if caught:
            caught_probability += scenario.probability
        weighted_hold += scenario.probability * hold
    return weighted_wait, largest_wait, caught_probability, weighted_hold


class ConnectionTests(unittest.TestCase):
    def test_example_and_unconstrained_frontier(self):
        result = optimize_connection(Connection.from_dict(_example()))
        self.assertEqual(result.evaluated_count, 9)
        self.assertEqual(result.baseline.mean_wait, F(35, 8))
        self.assertEqual(result.baseline.max_wait, 9)
        self.assertEqual(result.baseline.catch_share, F(1, 2))
        self.assertEqual(result.best.plan, HoldPlan(3, 1))
        self.assertEqual(result.best.mean_wait, F(7, 4))
        self.assertEqual(result.best.max_wait, 6)
        self.assertEqual(result.best.catch_share, F(7, 8))
        self.assertEqual(result.best.mean_hold, F(1, 4))
        self.assertEqual([(row.mean_hold, row.mean_wait, row.feasible) for row in result.frontier], [
            (0, F(23, 8), True), (F(1, 4), F(7, 4), True), (F(3, 4), F(9, 8), False),
        ])

    def test_trace_distinguishes_hold_and_passenger_wait_on_timeout(self):
        result = optimize_connection(Connection.from_dict(_example()))
        caught, missed = result.best.events[2:]
        self.assertEqual((caught.arrival, caught.ready, caught.planned_departure, caught.actual_departure, caught.boarded),
                         (3, 4, 3, 4, 4))
        self.assertTrue(caught.caught)
        self.assertEqual((caught.wait, caught.hold), (0, 1))
        self.assertEqual((missed.arrival, missed.ready, missed.actual_departure, missed.boarded), (6, 7, 4, 13))
        self.assertFalse(missed.caught)
        self.assertEqual((missed.wait, missed.hold), (6, 1))
        self.assertEqual(sum(event.probability * event.wait for event in result.best.events), result.best.mean_wait)
        self.assertEqual(sum(event.probability * event.hold for event in result.best.events), result.best.mean_hold)

    def test_random_scores_and_frontiers_match_independent_enumeration(self):
        rng = random.Random(2027)
        for _ in range(15):
            data = {
                "headway": 7,
                "walk": "1/2",
                "phases": [str(F(phase, 2)) for phase in rng.sample(range(14), 5)],
                "hold_caps": [0] + [str(F(cap, 2)) for cap in rng.sample(range(1, 14), 4)],
                "scenarios": [{"delay": str(F(rng.randrange(14), 2)), "probability": "1/6"} for _ in range(6)],
                "max_expected_hold": "3/4",
            }
            model = Connection.from_dict(data)
            expected = {}
            for phase, cap in product(model.phases, model.hold_caps):
                plan = HoldPlan(phase, cap)
                direct = _direct(model, plan)
                score = evaluate_connection(model, plan)
                self.assertEqual((score.mean_wait, score.max_wait, score.catch_share, score.mean_hold), direct)
                expected[plan] = direct
            result = optimize_connection(model)
            candidates = {(values[3], values[0]) for values in expected.values()}
            frontier = sorted((hold, wait) for hold, wait in candidates if not any(
                other_hold <= hold and other_wait <= wait and (other_hold, other_wait) != (hold, wait)
                for other_hold, other_wait in candidates
            ))
            self.assertEqual([(score.mean_hold, score.mean_wait) for score in result.frontier], frontier)
            best = min((wait, hold, worst, -success, plan.phase, plan.hold_cap)
                       for plan, (wait, worst, success, hold) in expected.items() if hold <= model.max_expected_hold)
            self.assertEqual((result.best.mean_wait, result.best.mean_hold, result.best.max_wait, -result.best.catch_share,
                              result.best.plan.phase, result.best.plan.hold_cap), best)

    def test_next_departure_at_exact_readiness_can_have_zero_wait_on_miss(self):
        model = Connection.from_dict({"headway": 10, "phases": [0], "hold_caps": [8],
                                      "scenarios": [{"delay": 10, "probability": 1}]})
        event = optimize_connection(model).best.events[0]
        self.assertFalse(event.caught)
        self.assertEqual((event.boarded, event.wait, event.hold), (10, 0, 8))

    def test_input_and_no_feasible_choice_errors(self):
        data = _example()
        bad_probability = [{"delay": 1, "probability": "9/10"}]
        bad_readiness = [{"delay": 10, "probability": 1}]
        for updates, message in (({"scenarios": bad_probability}, "概率"),
                                 ({"scenarios": bad_readiness}, "不超过 headway"),
                                 ({"hold_caps": [0, 10]}, "hold_caps"),
                                 ({"baseline": {"phase": 7, "hold_cap": 0}}, "baseline")):
            with self.subTest(updates=updates), self.assertRaisesRegex(ValueError, message):
                Connection.from_dict(dict(data, **updates))
        constrained = Connection.from_dict(dict(data, phases=[2], hold_caps=[2], max_expected_hold=0,
                                                baseline={"phase": 2, "hold_cap": 2}))
        self.assertFalse(evaluate_connection(constrained).feasible)
        with self.assertRaisesRegex(ValueError, "max_expected_hold"):
            optimize_connection(constrained)
