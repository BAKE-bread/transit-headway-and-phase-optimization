"""Stage 4 tests: P3 core-uniform interleaving (F-F-S-F-S), Desktop RPC protocol, and spawn worker."""

from __future__ import annotations

from fractions import Fraction
from pathlib import Path
import tempfile
import time
import unittest

from transfer_phase.desktop.controller import DesktopRpcCore
from transfer_phase.desktop.protocol import DESKTOP_CAPABILITIES
from transfer_phase.desktop.worker import TaskManager
from transfer_phase.schema import OperatingScenario
from transfer_phase.solvers.p3_short_turn import (
    build_p3_interleaving_departures,
    evaluate_p3_plan,
    optimize_p3,
)

BDIR = Path(__file__).resolve().parents[1] / "scenarios" / "benchmarks"


class Stage4P3InterleavingTests(unittest.TestCase):
    def test_p3_core_uniform_3_2_interleaving_radial_and_diametral(self) -> None:
        seq = ("full", "full", "short", "full", "short")
        for fname in ("p3_short_turn.json", "p3_diametral_short_turn.json"):
            with self.subTest(scenario=fname):
                scen = OperatingScenario.from_file(BDIR / fname)
                fp = next(p for p in scen.service_plan.patterns if p.service_class == "full")
                sp = next(p for p in scen.service_plan.patterns if p.service_class == "short_turn")
                deps_f, deps_s, ideal_lay = build_p3_interleaving_departures(
                    scen,
                    full_pattern=fp,
                    short_pattern=sp,
                    cycle_period=Fraction(20),
                    interleaving_sequence=seq,
                )
                self.assertEqual(len(deps_f), 3)
                self.assertEqual(len(deps_s), 2)
                sol = evaluate_p3_plan(
                    scen,
                    full_pattern=fp,
                    short_pattern=sp,
                    cycle_period=Fraction(20),
                    k_full=3,
                    k_short=2,
                    offset_short=Fraction(0),
                    layover_short_end=ideal_lay,
                    interleaving_sequence=seq,
                )
                self.assertAlmostEqual(sol.overlap_cv_fwd, 0.0, places=9)
                self.assertAlmostEqual(sol.overlap_cv_bwd, 0.0, places=9)
                self.assertEqual(sol.k_full, 3)
                self.assertEqual(sol.k_short, 2)
                self.assertEqual(sol.interleaving_sequence, seq)
                self.assertEqual(sol.regime_label, "core_uniform_3_2")

    def test_p3_optimize_includes_core_uniform_candidates_when_enabled(self) -> None:
        scen = OperatingScenario.from_file(BDIR / "p3_short_turn.json")
        raw = scen.to_dict()
        raw["service_plan"]["periodic_structure"]["cycle_candidates"] = [15, 20]
        res = optimize_p3(
            OperatingScenario.from_dict(raw),
            include_core_uniform_interleaving=True,
        )
        il_cands = [c for c in res.all_candidates if c.interleaving_sequence is not None]
        self.assertGreater(len(il_cands), 0)
        self.assertTrue(any(c.interleaving_sequence == ("full", "full", "short", "full", "short") for c in il_cands))


class Stage4DesktopRpcAndWorkerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tasks = TaskManager()
        self.events = []
        self.rpc = DesktopRpcCore(self.tasks, emit_event=self.events.append)

    def tearDown(self) -> None:
        self.rpc.shutdown()

    def test_capabilities_validate_bundles_and_project_io(self) -> None:
        cap = self.rpc.handle_request({"jsonrpc": "2.0", "id": 1, "method": "system.getCapabilities", "params": {}})
        self.assertEqual(cap["result"], DESKTOP_CAPABILITIES)
        self.assertTrue(cap["result"]["features"]["advanced_interleaving"])

        raw_p3 = OperatingScenario.from_file(BDIR / "p3_short_turn.json").to_dict()
        val_ok = self.rpc.handle_request({"jsonrpc": "2.0", "id": 2, "method": "scenario.validate", "params": {"scenario": raw_p3}})
        self.assertTrue(val_ok["result"]["ok"])

        val_bad = self.rpc.handle_request({"jsonrpc": "2.0", "id": 3, "method": "scenario.validate", "params": {"scenario": {"meta": {}}}})
        self.assertIn("error", val_bad)

        ev_res = self.rpc.handle_request(
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "eval.run",
                "params": {
                    "scenario": raw_p3,
                    "draft": {
                        "cyclePeriod": 20,
                        "p3InterleavingMode": "core_uniform",
                        "p3InterleavingSeq": ["full", "full", "short", "full", "short"],
                        "layoverShortEnd": 4,
                    },
                },
            }
        )
        self.assertAlmostEqual(ev_res["result"]["result"]["overlap_cv_fwd"], 0.0, places=6)

        with tempfile.TemporaryDirectory() as tmp:
            fpath = Path(tmp) / "saved_plan.json"
            save_r = self.rpc.handle_request(
                {
                    "jsonrpc": "2.0",
                    "id": 5,
                    "method": "project.save",
                    "params": {"path": str(fpath), "payload": {"scenario": raw_p3, "draft": {"cyclePeriod": 20}}},
                }
            )
            self.assertFalse(save_r["result"]["canceled"])
            open_r = self.rpc.handle_request(
                {"jsonrpc": "2.0", "id": 6, "method": "project.open", "params": {"path": str(fpath)}}
            )
            self.assertFalse(open_r["result"]["canceled"])
            self.assertEqual(open_r["result"]["payload"]["draft"]["cyclePeriod"], 20)

    def test_spawn_worker_live_solve_and_sweep_and_cancel(self) -> None:
        raw_p6 = OperatingScenario.from_file(BDIR / "p6_holding_full_cost.json").to_dict()

        # 1. Live solve with progress events
        start_r = self.rpc.handle_request(
            {"jsonrpc": "2.0", "id": 10, "method": "solve.start", "params": {"scenario": raw_p6, "options": {}}}
        )
        tid = start_r["result"]["task_id"]
        collected = []
        deadline = time.time() + 20.0
        while time.time() < deadline:
            collected.extend(self.tasks.poll_events())
            if any(ev["event"] in ("task.completed", "task.failed") for ev in collected):
                break
            time.sleep(0.05)

        ev_types = [ev["event"] for ev in collected]
        self.assertIn("task.progress", ev_types)
        self.assertIn("task.completed", ev_types)
        completed = next(ev for ev in collected if ev["event"] == "task.completed")
        self.assertEqual(completed["payload"]["task_id"], tid)
        self.assertIn("optimal", completed["payload"]["result"]["bundle"])

        # 2. Live 3x3 custom sweep
        sw_r = self.rpc.handle_request(
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "sweep.start",
                "params": {"scenario": raw_p6, "x_steps": 3, "y_steps": 3},
            }
        )
        sw_tid = sw_r["result"]["task_id"]
        sw_events = []
        deadline = time.time() + 25.0
        while time.time() < deadline:
            sw_events.extend(self.tasks.poll_events())
            if any(ev["event"] in ("task.completed", "task.failed") for ev in sw_events):
                break
            time.sleep(0.05)
        sw_done = next(ev for ev in sw_events if ev["event"] == "task.completed")
        self.assertEqual(sw_done["payload"]["task_id"], sw_tid)
        self.assertEqual(len(sw_done["payload"]["result"]["points"]), 9)

        # 3. Cancel an in-flight sweep cleanly
        raw_p2 = OperatingScenario.from_file(BDIR / "p2_dual_hub_sync.json").to_dict()
        c_start = self.rpc.handle_request(
            {
                "jsonrpc": "2.0",
                "id": 12,
                "method": "sweep.start",
                "params": {"scenario": raw_p2, "x_steps": 7, "y_steps": 7},
            }
        )
        c_tid = c_start["result"]["task_id"]
        cancel_r = self.rpc.handle_request(
            {"jsonrpc": "2.0", "id": 13, "method": "task.cancel", "params": {"task_id": c_tid}}
        )
        self.assertTrue(cancel_r["result"]["cancelled"])
        self.assertNotIn(c_tid, self.tasks.active_task_ids())


if __name__ == "__main__":
    unittest.main()
