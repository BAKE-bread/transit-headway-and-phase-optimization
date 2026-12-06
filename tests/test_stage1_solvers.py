"""Stage 1 tests: P2 (exact + HiGHS MILP), P3 short-turn, and P4 Y-branch (Mode I vs Mode II)."""

from __future__ import annotations

from fractions import Fraction
import json
from pathlib import Path
import unittest

from transfer_phase.eval import SimulatedTrip, compute_pattern_kinematics, simulate_periodic_od_events
from transfer_phase.schema import OperatingScenario
from transfer_phase.solvers import (
    legal_y_patterns,
    optimize_p2,
    optimize_p3,
    optimize_p4,
    parse_y_topology,
    solve_p2_pesp_milp,
)

ROOT = Path(__file__).resolve().parents[1]


class P2SolverTests(unittest.TestCase):
    def test_p2_exact_matches_highs_milp_on_benchmark(self) -> None:
        scen = OperatingScenario.from_file(ROOT / "scenarios" / "benchmarks" / "p2_dual_hub_sync.json")
        res = optimize_p2(scen)
        self.assertLess(res.best.total_objective, res.baseline.total_objective)
        self.assertEqual(res.best.fleet_main, 7)
        self.assertEqual(res.best.total_objective, Fraction(2190))

        milp_res = solve_p2_pesp_milp(scen, res.best.main_headway)
        if milp_res is not None:
            self.assertAlmostEqual(float(res.best.total_objective), milp_res["objective"], places=4)
            self.assertEqual(res.best.fleet_main, milp_res["fleet_main"])

    def test_p2_switches_to_add_supplement_when_through_load_is_low(self) -> None:
        data = json.loads((ROOT / "scenarios" / "benchmarks" / "p2_dual_hub_sync.json").read_text(encoding="utf-8"))
        # Low through passenger load makes slowing down slightly between hubs worthwhile!
        data["demand"]["through_loads"] = {"S3-S4": 5, "S4-S3": 5}
        data["service_plan"]["periodic_structure"]["cycle_candidates"] = [10]
        data["service_plan"]["fleet"]["max_trains"] = 8
        scen = OperatingScenario.from_dict(data)
        res = optimize_p2(scen)
        self.assertEqual(res.best.regime_label, "add_supplement")
        self.assertGreater(sum(res.best.run_supplements.values(), Fraction(0)), Fraction(0))

        milp_res = solve_p2_pesp_milp(scen, Fraction(10))
        if milp_res is not None:
            # MILP is continuous so <= discrete granularity exact optimum, close within step
            self.assertLessEqual(milp_res["objective"], float(res.best.total_objective) + 1e-4)
            self.assertGreater(milp_res["s_fwd"] + milp_res["s_bwd"], 0.0)


class P3SolverTests(unittest.TestCase):
    def test_p3_frontier_and_event_sim_agreement(self) -> None:
        scen = OperatingScenario.from_file(ROOT / "scenarios" / "benchmarks" / "p3_short_turn.json")
        res = optimize_p3(scen)
        # Frontier strictly monotone decreasing in generalized cost as fleet increases
        self.assertGreaterEqual(len(res.fleet_frontier), 3)
        for a, b in zip(res.fleet_frontier, res.fleet_frontier[1:]):
            self.assertLess(a.fleet.active_fleet, b.fleet.active_fleet)
            self.assertGreater(a.mean_generalized, b.mean_generalized)

        # Verify closed-form evaluation of best plan against independent event simulator
        best = res.best
        full_pat = next(p for p in scen.service_plan.patterns if p.service_class == "full")
        short_pat = next(p for p in scen.service_plan.patterns if p.stops[-1] == best.turnback_station)
        kin_f = compute_pattern_kinematics(scen.infrastructure, full_pat)
        kin_s = compute_pattern_kinematics(scen.infrastructure, short_pat, layover_end=best.layover_short_end)
        T = best.cycle_period

        sim_trips = []
        for i in range(best.k_full):
            dep = i * T / best.k_full
            fwd = {st: (kin_f.station_times(st, dep)[0].arrival, kin_f.station_times(st, dep)[0].departure) for st in full_pat.stops}
            bwd = {st: (kin_f.station_times(st, dep)[1].arrival, kin_f.station_times(st, dep)[1].departure) for st in full_pat.stops}
            sim_trips.append(SimulatedTrip(full_pat.id, "+", fwd))
            sim_trips.append(SimulatedTrip(full_pat.id, "-", bwd))
        for i in range(best.k_short):
            dep = best.offset_short + i * T / best.k_short
            fwd = {st: (kin_s.station_times(st, dep)[0].arrival, kin_s.station_times(st, dep)[0].departure) for st in short_pat.stops}
            bwd = {st: (kin_s.station_times(st, dep)[1].arrival, kin_s.station_times(st, dep)[1].departure) for st in short_pat.stops}
            sim_trips.append(SimulatedTrip(short_pat.id, "+", fwd))
            sim_trips.append(SimulatedTrip(short_pat.id, "-", bwd))

        # Check aggregate OD generalized cost matches simulation within 0.01 min
        tot_q = 0.0
        tot_sim_gen = 0.0
        for blk in scen.demand.od_blocks:
            vol = float(blk.rate * (blk.t_end - blk.t_start))
            sr = simulate_periodic_od_events(T, sim_trips, blk.origin, blk.dest, scen.optimization.weights, samples_per_cycle=600)
            tot_q += vol
            tot_sim_gen += vol * sr.mean_generalized_cost
        self.assertAlmostEqual(float(best.mean_generalized), tot_sim_gen / tot_q, places=2)


class P4YBranchSolverTests(unittest.TestCase):
    def test_mode1_vs_mode2_turnback_permissions_and_frontier(self) -> None:
        s1 = OperatingScenario.from_file(ROOT / "scenarios" / "benchmarks" / "p4_y_branch_mode1.json")
        s2 = OperatingScenario.from_file(ROOT / "scenarios" / "benchmarks" / "p4_y_branch_mode2.json")

        t1 = parse_y_topology(s1)
        t2 = parse_y_topology(s2)
        self.assertFalse(t1.junction_allows_turnback)
        self.assertTrue(t2.junction_allows_turnback)

        p1 = legal_y_patterns(t1)
        p2 = legal_y_patterns(t2)
        self.assertNotIn("branch_shuttle", p1)
        self.assertNotIn("junction_turnback", p1)
        self.assertIn("branch_shuttle", p2)
        self.assertIn("junction_turnback", p2)

        r1 = optimize_p4(s1)
        r2 = optimize_p4(s2)
        self.assertTrue(all(x.min_junction_gap_fwd >= Fraction(2) and x.min_junction_gap_bwd >= Fraction(2) for x in r1.fleet_frontier))
        self.assertTrue(all(x.min_junction_gap_fwd >= Fraction(2) and x.min_junction_gap_bwd >= Fraction(2) for x in r2.fleet_frontier))

        # Mode II unlocks main_plus_branch_shuttle at N=20..21 and beats Mode I at N=21
        m1_at_21 = next(x for x in r1.fleet_frontier if x.fleet.active_fleet == 21)
        m2_at_21 = next(x for x in r2.fleet_frontier if x.fleet.active_fleet == 21)
        self.assertEqual(m2_at_21.regime_label, "main_plus_branch_shuttle")
        self.assertLess(m2_at_21.mean_generalized, m1_at_21.mean_generalized)

    def test_p4_shuttle_plan_matches_independent_event_sim(self) -> None:
        s2 = OperatingScenario.from_file(ROOT / "scenarios" / "benchmarks" / "p4_y_branch_mode2.json")
        r2 = optimize_p4(s2)
        shuttle_sol = next(x for x in r2.fleet_frontier if x.regime_label == "main_plus_branch_shuttle")
        topo = r2.topology
        pats = legal_y_patterns(topo)
        pid_to_role = {p.id: role for role, p in pats.items()}
        T = shuttle_sol.cycle_period

        sim_trips = []
        for pid, deps in shuttle_sol.pattern_departures.items():
            role = pid_to_role[pid]
            pat = pats[role]
            kin = compute_pattern_kinematics(s2.infrastructure, pat, layover_end=shuttle_sol.branch_layovers[role])
            for dep in deps:
                fwd = {st: (kin.station_times(st, dep)[0].arrival, kin.station_times(st, dep)[0].departure) for st in pat.stops}
                bwd = {st: (kin.station_times(st, dep)[1].arrival, kin.station_times(st, dep)[1].departure) for st in pat.stops}
                sim_trips.append(SimulatedTrip(pid, "+", fwd))
                sim_trips.append(SimulatedTrip(pid, "-", bwd))

        tot_q = 0.0
        tot_sim_gen = 0.0
        for blk in s2.demand.od_blocks:
            vol = float(blk.rate * (blk.t_end - blk.t_start))
            sr = simulate_periodic_od_events(
                T,
                sim_trips,
                blk.origin,
                blk.dest,
                s2.optimization.weights,
                transfer_station=topo.junction,
                walk_time=Fraction(1),
                samples_per_cycle=600,
            )
            tot_q += vol
            tot_sim_gen += vol * sr.mean_generalized_cost
        self.assertAlmostEqual(float(shuttle_sol.mean_generalized), tot_sim_gen / tot_q, places=2)

    def test_p4_pooled_fleet_never_exceeds_independent_fleet(self) -> None:
        data = json.loads((ROOT / "scenarios" / "benchmarks" / "p4_y_branch_mode1.json").read_text(encoding="utf-8"))
        data["service_plan"]["fleet"]["shared_pool"] = True
        s_pool = OperatingScenario.from_dict(data)
        res = optimize_p4(s_pool)
        for sol in res.fleet_frontier:
            self.assertLessEqual(sol.fleet.fleet_pooled, sol.fleet.fleet_independent)
            self.assertEqual(sol.fleet.active_fleet, sol.fleet.fleet_pooled)


if __name__ == "__main__":
    unittest.main()
