"""Stage 1 tests: Unified Schema v1.0/v1.1, two-level validator, and exact v0.3 legacy regression."""

from __future__ import annotations

from fractions import Fraction
import json
from pathlib import Path
import tempfile
import unittest

from transfer_phase.choice import ChoiceProblem, optimize_choice
from transfer_phase.connection import Connection, optimize_connection
from transfer_phase.dispatch import DispatchProblem, optimize_dispatch
from transfer_phase.model import Schedule
from transfer_phase.network import Network, optimize_network
from transfer_phase.schema import OperatingScenario, validate_scenario
from transfer_phase.solver import optimize as optimize_chain
from transfer_phase.solvers import (
    solve_legacy_chain,
    solve_legacy_connection,
    solve_legacy_corridor,
    solve_p0_choice,
    solve_p0_dispatch,
)

ROOT = Path(__file__).resolve().parents[1]


class SchemaValidationTests(unittest.TestCase):
    def test_all_migrated_and_benchmark_scenarios_valid_and_roundtrip(self) -> None:
        files = sorted((ROOT / "scenarios" / "migrated").glob("*.json")) + sorted(
            (ROOT / "scenarios" / "benchmarks").glob("*.json")
        )
        self.assertGreaterEqual(len(files), 11)
        for path in files:
            scen = OperatingScenario.from_file(path)
            rep = validate_scenario(scen)
            self.assertTrue(rep.valid, f"{path.name} failed validation: {rep.errors}")
            # Round-trip JSON fidelity
            reloaded = OperatingScenario.from_dict(json.loads(scen.to_json()))
            self.assertEqual(scen, reloaded)

    def test_yaml_loading_when_pyyaml_installed(self) -> None:
        try:
            import yaml
        except ImportError:
            self.skipTest("PyYAML not installed")
        scen = OperatingScenario.from_file(ROOT / "scenarios" / "benchmarks" / "p0_peak_ramp.json")
        with tempfile.TemporaryDirectory() as tmp:
            ypath = Path(tmp) / "p0.yaml"
            ypath.write_text(yaml.safe_dump(scen.to_dict(), allow_unicode=True), encoding="utf-8")
            loaded = OperatingScenario.from_file(ypath)
            self.assertEqual(scen, loaded)

    def test_cr001_rejects_junction_turnback_without_turnback_role(self) -> None:
        data = json.loads((ROOT / "scenarios" / "benchmarks" / "p4_y_branch_mode1.json").read_text(encoding="utf-8"))
        # Mode I forbids turnback at S10; injecting A(S10-S20) shuttle must trigger E_TURNBACK_FORBIDDEN
        data["service_plan"]["patterns"].append(
            {
                "id": "A(S10-S20)",
                "stops": ["S10", "S16", "S17", "S18", "S19", "S20"],
                "directions": ["+", "-"],
                "service_class": "branch_shuttle",
            }
        )
        rep = validate_scenario(OperatingScenario.from_dict(data))
        self.assertFalse(rep.valid)
        self.assertIn("E_TURNBACK_FORBIDDEN", {e.code for e in rep.errors})

    def test_cr001_rejects_more_than_four_patterns(self) -> None:
        data = json.loads((ROOT / "scenarios" / "benchmarks" / "p4_y_branch_mode2.json").read_text(encoding="utf-8"))
        data["service_plan"]["patterns"].append(
            {
                "id": "A(S0-S10)",
                "stops": ["S0", "S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10"],
                "directions": ["+", "-"],
                "service_class": "junction_turnback",
            }
        )
        rep = validate_scenario(OperatingScenario.from_dict(data))
        self.assertFalse(rep.valid)
        self.assertIn("E_SCALE_PATTERNS", {e.code for e in rep.errors})

    def test_symbolic_naming_and_realism_warnings(self) -> None:
        data = json.loads((ROOT / "scenarios" / "benchmarks" / "p2_dual_hub_sync.json").read_text(encoding="utf-8"))
        # Hard error: supplement > 15% (1 min on a 2-min segment = 50%)
        data["timetable"]["periodic"]["run_supplements"] = {"S3-S4": 1}
        rep = validate_scenario(OperatingScenario.from_dict(data))
        self.assertIn("E_SUPP_EXCEEDS_HARD", {e.code for e in rep.errors})

        # Warning: realistic 50 tph single-line should trigger W_HIGH_TPH (and W_HIGH_TRUNK_TPH on Y)
        ydata = json.loads((ROOT / "scenarios" / "benchmarks" / "p4_y_branch_mode1.json").read_text(encoding="utf-8"))
        ydata["service_plan"]["periodic_structure"]["cycle_headway"] = 12
        ydata["service_plan"]["periodic_structure"]["ratios"] = {"A(S0-S15)": 5, "A(S0-S20)": 5}  # 50 tph on trunk!
        yrep = validate_scenario(OperatingScenario.from_dict(ydata))
        warn_codes = {w.code for w in yrep.warnings}
        self.assertIn("W_HIGH_TPH", warn_codes)
        self.assertIn("W_HIGH_TRUNK_TPH", warn_codes)


class LegacyRegressionTests(unittest.TestCase):
    def test_dispatch_migrated_matches_v03_exact(self) -> None:
        old = optimize_dispatch(DispatchProblem.from_dict(json.loads((ROOT / "examples" / "dispatch.json").read_text(encoding="utf-8"))))
        new = solve_p0_dispatch(OperatingScenario.from_file(ROOT / "scenarios" / "migrated" / "p0_dispatch_migrated.json"))
        self.assertEqual(old.baseline.mean_wait, new.baseline.mean_wait)
        self.assertEqual(old.best.mean_wait, new.best.mean_wait)
        self.assertEqual(old.best.departures, new.best.departures)
        self.assertEqual(new.baseline.mean_wait, Fraction(595, 123))
        self.assertEqual(new.best.mean_wait, Fraction(973, 246))

    def test_connection_migrated_matches_v03_exact(self) -> None:
        old = optimize_connection(Connection.from_dict(json.loads((ROOT / "examples" / "connection.json").read_text(encoding="utf-8"))))
        new = solve_legacy_connection(OperatingScenario.from_file(ROOT / "scenarios" / "migrated" / "p6_connection_migrated.json"))
        self.assertEqual(old.baseline.mean_wait, new.baseline.mean_wait)
        self.assertEqual(old.best.mean_wait, new.best.mean_wait)
        self.assertEqual(old.best.plan, new.best.plan)
        self.assertEqual(new.best.mean_wait, Fraction(7, 4))
        self.assertEqual(new.best.catch_share, Fraction(7, 8))

    def test_corridor_migrated_matches_v03_exact(self) -> None:
        raw_old = json.loads((ROOT / "examples" / "corridor.json").read_text(encoding="utf-8"))
        old = optimize_network(Network.from_dict(raw_old))
        scen = OperatingScenario.from_file(ROOT / "scenarios" / "migrated" / "p2_corridor_legacy_migrated.json")
        new = solve_legacy_corridor(scen)
        self.assertEqual(old.baseline.mean_wait, new.baseline.mean_wait)
        self.assertEqual(old.best.mean_wait, new.best.mean_wait)
        self.assertEqual(old.best.plans[0].headway, new.best.plans[0].headway)

        # With flow 3 max_wait = 3
        raw_old["flows"][2]["max_wait"] = 3
        old_c = optimize_network(Network.from_dict(raw_old))
        new_c = solve_legacy_corridor(scen, flow_max_waits={3: Fraction(3)})
        self.assertEqual(old_c.best.mean_wait, new_c.best.mean_wait)
        self.assertEqual(new_c.best.plans[0].headway, Fraction(8))

    def test_choice_migrated_matches_v03_exact(self) -> None:
        old = optimize_choice(ChoiceProblem.from_dict(json.loads((ROOT / "examples" / "choice.json").read_text(encoding="utf-8"))))
        new = solve_p0_choice(OperatingScenario.from_file(ROOT / "scenarios" / "migrated" / "p0_choice_migrated.json"))
        self.assertEqual(old.baseline.mean_duration, new.baseline.mean_duration)
        self.assertEqual(old.best.mean_duration, new.best.mean_duration)
        self.assertEqual(old.best.departures, new.best.departures)
        self.assertEqual(new.best.mean_duration, Fraction(20, 3))
        self.assertEqual(new.best.transfer_share, Fraction(7, 9))

    def test_chains_migrated_match_v03_exact(self) -> None:
        for old_fn, new_fn in (
            ("four_lines.json", "legacy_four_lines_migrated.json"),
            ("legacy_three_lines.json", "legacy_three_lines_migrated.json"),
        ):
            old = optimize_chain(Schedule.from_dict(json.loads((ROOT / "examples" / old_fn).read_text(encoding="utf-8"))))
            new = solve_legacy_chain(OperatingScenario.from_file(ROOT / "scenarios" / "migrated" / new_fn))
            self.assertEqual(old.baseline.total_wait, new.baseline.total_wait)
            self.assertEqual(old.best.total_wait, new.best.total_wait)


if __name__ == "__main__":
    unittest.main()
