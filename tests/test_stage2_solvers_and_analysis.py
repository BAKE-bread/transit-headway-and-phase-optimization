"""Stage 2 tests: P1, P3-diametral (CR-004), P5, P6, P7 solvers and high-dimensional rule extraction."""

from __future__ import annotations

from fractions import Fraction
import json
from pathlib import Path
import unittest

import numpy as np

from transfer_phase.analysis import (
    ParameterAxis,
    compute_sobol_indices,
    run_p2_analysis_bundle,
    run_p6_analysis_bundle,
    saltelli_sobol_design,
    verify_laws_f1_to_f6,
)
from transfer_phase.schema import OperatingScenario, validate_scenario
from transfer_phase.solvers import (
    evaluate_p3_multi_plan,
    optimize_p1,
    optimize_p3,
    optimize_p5,
    optimize_p6,
    optimize_p7,
)

ROOT = Path(__file__).resolve().parents[1]
BDIR = ROOT / "scenarios" / "benchmarks"


class Stage2SolversTests(unittest.TestCase):
    def test_all_stage2_benchmarks_valid(self) -> None:
        for fn in (
            "p1_line_ramp.json",
            "p3_diametral_short_turn.json",
            "p5_last_train_curfew.json",
            "p6_holding_full_cost.json",
            "p7_express_local.json",
        ):
            scen = OperatingScenario.from_file(BDIR / fn)
            rep = validate_scenario(scen)
            self.assertTrue(rep.valid, f"{fn} errors: {rep.errors}")
            self.assertEqual(len(rep.warnings), 0, f"{fn} warnings: {rep.warnings}")

    def test_p1_fleet_frontier_and_newell_f4(self) -> None:
        scen = OperatingScenario.from_file(BDIR / "p1_line_ramp.json")
        res = optimize_p1(scen)
        self.assertLess(res.best.mean_wait, res.baseline.mean_wait)
        self.assertGreaterEqual(len(res.fleet_frontier), 4)
        for a, b in zip(res.fleet_frontier, res.fleet_frontier[1:]):
            self.assertLess(a.fleet_used, b.fleet_used)
            self.assertGreater(a.mean_wait, b.mean_wait)
        # Newell F4 approximation within 5% regret on benchmark
        self.assertLess(res.newell_regret_pct, 5.0)
        # Lead shift moves earlier toward peak station offset
        self.assertGreater(res.best.effective_lead_shift, 5.0)

    def test_p3_diametral_nested_and_staggered_cr004(self) -> None:
        scen = OperatingScenario.from_file(BDIR / "p3_diametral_short_turn.json")
        res = optimize_p3(scen)
        self.assertLess(res.best.mean_generalized, res.baseline.mean_generalized)
        # Nested short-turn S4-S14 uses BOTH interior turnback stations
        nested_sols = [c for c in res.all_candidates if set(c.turnback_stations) == {"S4", "S14"}]
        self.assertGreater(len(nested_sols), 0)
        # Staggered 1:1:1 candidate is feasible at cycle=15 within 24 trains
        stag_sols = [c for c in res.all_candidates if c.regime_label == "staggered_1_1_1"]
        self.assertGreater(len(stag_sols), 0)
        # Turnback capacity violation at S4 (left endpoint of nested S4-S14) must be caught
        data = scen.to_dict()
        for st in data["infrastructure"]["stations"]:
            if st["id"] == "S4":
                st["turnback_max_tph"] = 2  # impossibly low for S4-S14 at cycle=12 (5 tph)
        s_tight = OperatingScenario.from_dict(data)
        full_p = s_tight.service_plan.patterns[0]
        short_p = s_tight.service_plan.patterns[1]
        infeas = evaluate_p3_multi_plan(
            s_tight,
            full_pattern=full_p,
            active_patterns=[(full_p, 1, Fraction(0), None), (short_p, 1, Fraction(6), None)],
            cycle_period=Fraction(12),
        )
        self.assertFalse(infeas.feasible)

    def test_p5_last_train_curfew_monotone_curve(self) -> None:
        scen = OperatingScenario.from_file(BDIR / "p5_last_train_curfew.json")
        res = optimize_p5(scen)
        self.assertTrue(res.best.feasible)
        self.assertGreater(res.best.reached_weight, res.baseline.reached_weight)
        self.assertEqual(res.best.reached_weight, Fraction(365))
        # Curfew marginal step curve must be non-decreasing in curfew time
        for (_, w1, _), (_, w2, _) in zip(res.curfew_marginal_curve, res.curfew_marginal_curve[1:]):
            self.assertLessEqual(w1, w2)

    def test_p6_full_cost_vs_f5_and_monotonicity(self) -> None:
        scen = OperatingScenario.from_file(BDIR / "p6_holding_full_cost.json")
        res = optimize_p6(scen)
        self.assertLess(res.best.expected_total_cost, res.baseline.expected_total_cost)
        self.assertEqual(res.best.regime_label, "capped_hold")
        self.assertGreater(res.best.expected_onboard_cost, Fraction(0))
        # Zero onboard & downstream cost should push optimum to higher catch probability
        d = scen.to_dict()
        d["demand"]["onboard_and_downstream"] = {"onboard_passengers": 0, "downstream_arrival_rate": 0, "recovery_budget": 0}
        res_free = optimize_p6(OperatingScenario.from_dict(d))
        self.assertGreaterEqual(res_free.best.catch_probability, res.best.catch_probability)

    def test_p7_express_local_overtaking_and_frontier(self) -> None:
        from transfer_phase.solvers.p7_express_local import evaluate_p7_plan

        scen = OperatingScenario.from_file(BDIR / "p7_express_local.json")
        res = optimize_p7(scen, bidirectional=False)
        self.assertLess(res.best.mean_generalized, res.baseline.mean_generalized)
        self.assertGreater(res.best.k_express, 0)
        self.assertTrue(res.best.overtaking_occurred)
        self.assertTrue(res.best.feasible)
        self.assertLessEqual(res.best.max_local_gap, Fraction(12))
        for a, b in zip(res.fleet_frontier, res.fleet_frontier[1:]):
            self.assertLess(a.fleet.active_fleet, b.fleet.active_fleet)
            self.assertGreater(a.mean_generalized, b.mean_generalized)

        # R01 regression: single-station overtake on even [0, 10] creates 15m > 12m gap at S5 & must be rejected
        full_stops = scen.service_plan.patterns[0].stops
        exp_stops = scen.service_plan.patterns[1].stops
        bad = evaluate_p7_plan(
            scen,
            full_stops=full_stops,
            express_stops=exp_stops,
            cycle_period=Fraction(20),
            k_express=1,
            k_local=2,
            express_offset=Fraction(15, 2),
            local_extra_dwell={"S4": Fraction(5)},
            local_departures=[Fraction(0), Fraction(10)],
            bidirectional=True,
        )
        self.assertFalse(bad.feasible)
        self.assertGreater(bad.max_local_gap, Fraction(12))

        # Bidirectional mode must also find a strictly feasible dual-overtaking optimum
        res_bi = optimize_p7(scen, bidirectional=True)
        self.assertTrue(res_bi.best.feasible)
        self.assertGreater(res_bi.best.k_express, 0)
        self.assertTrue(res_bi.best.overtaking_occurred)

        # CR-008 regression: asymmetric reverse min_run_bwd must change turnaround & generalized cost
        d_asym = scen.to_dict()
        d_asym["infrastructure"]["segments"][0]["min_run_bwd"] = 6
        s_asym = OperatingScenario.from_dict(d_asym)
        sol_sym = evaluate_p7_plan(
            scen,
            full_stops=full_stops,
            express_stops=exp_stops,
            cycle_period=res_bi.best.cycle_period,
            k_express=res_bi.best.k_express,
            k_local=res_bi.best.k_local,
            express_offset=res_bi.best.express_offset,
            local_extra_dwell=res_bi.best.local_overtake_dwell,
            bidirectional=True,
            exp_turnback_extra=res_bi.best.exp_turnback_extra,
        )
        sol_asym = evaluate_p7_plan(
            s_asym,
            full_stops=full_stops,
            express_stops=exp_stops,
            cycle_period=res_bi.best.cycle_period,
            k_express=res_bi.best.k_express,
            k_local=res_bi.best.k_local,
            express_offset=res_bi.best.express_offset,
            local_extra_dwell=res_bi.best.local_overtake_dwell,
            bidirectional=True,
            exp_turnback_extra=res_bi.best.exp_turnback_extra,
        )
        self.assertGreater(sol_asym.fleet.turnarounds["local"], sol_sym.fleet.turnarounds["local"])
        self.assertNotEqual(sol_asym.mean_generalized, sol_sym.mean_generalized)

    def test_cr008_p1_tail_coverage_and_p6_multicycle_wrap(self) -> None:
        from transfer_phase.solvers.p1_line_dispatch import evaluate_p1_departures
        from transfer_phase.solvers.p6_holding_control import evaluate_p6_policy

        # P1 last departure < horizon must be infeasible (matching TS)
        s1 = OperatingScenario.from_file(BDIR / "p1_line_ramp.json")
        short_deps = [Fraction(6 * i) for i in range(1, 15)] + [Fraction(89)]
        p1_bad = evaluate_p1_departures(s1, short_deps)
        self.assertFalse(p1_bad.feasible)

        # P6 delay exceeding headway (delay=12, phase=1.5, cap=0, H=10) -> wait = 8.0 >= 0
        s6_d = OperatingScenario.from_file(BDIR / "p6_holding_full_cost.json").to_dict()
        s6_d["timetable"]["perturbation"]["delay_scenarios"] = [{"delay": 12, "probability": 1}]
        s6 = OperatingScenario.from_dict(s6_d)
        sol6 = evaluate_p6_policy(s6, phase=Fraction(3, 2), hold_cap=Fraction(0))
        self.assertEqual(sol6.expected_transfer_wait, Fraction(8))
        self.assertGreater(sol6.expected_total_cost, Fraction(0))

    def test_cr009_p5_hold_cap_and_p7_zero_express_dwell(self) -> None:
        from transfer_phase.solvers.p5_last_train import evaluate_p5_plan
        from transfer_phase.solvers.p7_express_local import evaluate_p7_plan

        # P5 max_station_hold enforced in public evaluator
        s5_d = OperatingScenario.from_file(BDIR / "p5_last_train_curfew.json").to_dict()
        s5_d["timetable"]["aperiodic"]["max_station_hold"] = 1
        s5 = OperatingScenario.from_dict(s5_d)
        p5_bad = evaluate_p5_plan(s5, dep_fwd=Fraction(9), dep_bwd=Fraction(5), extra_holds_bwd={"S8": Fraction(3)})
        self.assertFalse(p5_bad.feasible)

        # P7 k_express=0 ignores hidden local_extra_dwell
        s7 = OperatingScenario.from_file(BDIR / "p7_express_local.json")
        stops = s7.service_plan.patterns[0].stops
        z_hidden = evaluate_p7_plan(
            s7, full_stops=stops, express_stops=stops, cycle_period=Fraction(20),
            k_express=0, k_local=2, express_offset=Fraction(0), local_extra_dwell={"S4": Fraction(4), "S10": Fraction(4)},
        )
        z_clean = evaluate_p7_plan(
            s7, full_stops=stops, express_stops=stops, cycle_period=Fraction(20),
            k_express=0, k_local=2, express_offset=Fraction(0), local_extra_dwell={},
        )
        self.assertEqual(z_hidden.mean_generalized, z_clean.mean_generalized)
        self.assertEqual(z_hidden.fleet.active_fleet, z_clean.fleet.active_fleet)

    def test_p5_departure_shift_bounds_apply_before_curfew(self) -> None:
        from transfer_phase.solvers.p5_last_train import evaluate_p5_plan

        raw = OperatingScenario.from_file(BDIR / "p5_last_train_curfew.json").to_dict()
        raw["timetable"]["aperiodic"].update(max_earlier_shift=1, max_later_shift=1)
        scenario = OperatingScenario.from_dict(raw)
        curfew = Fraction(44)
        cases = (
            (Fraction(13, 2), Fraction(5), False),
            (Fraction(5), Fraction(7, 2), False),
            (Fraction(6), Fraction(4), True),
        )
        for dep_fwd, dep_bwd, feasible in cases:
            with self.subTest(dep_fwd=dep_fwd, dep_bwd=dep_bwd):
                result = evaluate_p5_plan(scenario, dep_fwd=dep_fwd, dep_bwd=dep_bwd, curfew_override=curfew)
                self.assertGreaterEqual(result.curfew_slack, 0)
                self.assertEqual(result.feasible, feasible)


class Stage2AnalysisEngineTests(unittest.TestCase):
    def test_sobol_jansen_estimator_on_ishigami_like_additive_function(self) -> None:
        # Exact analytical test: f(x1, x2, x3) = 3*x1 + 1*x2 + 0*x3 on [0, 1]^3
        # Variances proportional to 9 : 1 : 0 -> S1 = (0.9, 0.1, 0.0), ST = (0.9, 0.1, 0.0)
        axes = [ParameterAxis("x1", 0.0, 1.0), ParameterAxis("x2", 0.0, 1.0), ParameterAxis("x3", 0.0, 1.0)]
        design = saltelli_sobol_design(axes, base_n=256, seed=7)
        y = [3.0 * p["x1"] + 1.0 * p["x2"] for p in design.all_parameter_dicts()]
        idx = {r.param: r for r in compute_sobol_indices(y, ["x1", "x2", "x3"], design.base_n)}
        self.assertAlmostEqual(idx["x1"].s1, 0.9, delta=0.05)
        self.assertAlmostEqual(idx["x1"].st, 0.9, delta=0.05)
        self.assertAlmostEqual(idx["x2"].s1, 0.1, delta=0.05)
        self.assertAlmostEqual(idx["x3"].st, 0.0, delta=0.02)

    def test_p6_and_p2_rule_extraction_bundles_and_f1_f6_report(self) -> None:
        b6 = run_p6_analysis_bundle(BDIR / "p6_holding_full_cost.json", grid_n=5, sobol_base_n=16, holdout_n=40, seed=11)
        self.assertEqual(len(b6["regime_grid"]), 25)
        self.assertEqual(len(b6["sobol_indices"]), 3)
        self.assertGreater(len(b6["rule_cards"]), 0)
        for rc in b6["rule_cards"]:
            self.assertIn("mean_regret_pct", rc["validation"])
            self.assertIn("p95_regret_pct", rc["validation"])
            self.assertIn(rc["validation"]["grade"], ("recommended", "weak_trend"))

        b2 = run_p2_analysis_bundle(BDIR / "p2_dual_hub_sync.json", grid_n=5, sobol_base_n=8, holdout_n=30, seed=11)
        self.assertEqual(len(b2["regime_grid"]), 25)
        self.assertGreater(len(b2["rule_cards"]), 0)

        f_rep = verify_laws_f1_to_f6(BDIR)
        for law in ("F1", "F2", "F3", "F4", "F5", "F6"):
            self.assertIn(law, f_rep)
            self.assertIn(f_rep[law]["verdict"], ("confirmed", "confirmed_with_condition", "refuted"))
        # F5 must show ETA-informed regret < 1% while blind-cap regret > 5%
        self.assertLess(f_rep["F5"]["evidence"]["eta_informed_regret_pct"], 1.0)
        self.assertGreater(f_rep["F5"]["evidence"]["blind_cap_regret_pct"], 5.0)


if __name__ == "__main__":
    unittest.main()
