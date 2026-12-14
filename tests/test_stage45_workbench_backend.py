"""Stage 4.5A tests: CyclicDispatchTemplate, Lock-Aware Multi-Solution Solver, Parametric Lab & .topt Workspace."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
import tempfile
import unittest

from transfer_phase.analysis.lab import list_lab_parameters, run_lab_experiment
from transfer_phase.desktop.controller import DesktopRpcCore
from transfer_phase.desktop.exporter import export_deliverables
from transfer_phase.desktop.workspace import open_workspace, save_workspace
from transfer_phase.eval.cyclic_template import (
    CyclicDispatchTemplate,
    canonical_necklace,
    enumerate_corridor_plans,
    expand_cyclic_template,
    inspect_rotations,
)
from transfer_phase.schema import OperatingScenario
from transfer_phase.solvers.constrained import PHYSICAL_SAFETY_KEYS, run_eval_v2, solve_v2

BDIR = Path(__file__).resolve().parents[1] / "scenarios" / "benchmarks"


class Stage45CyclicTemplateTests(unittest.TestCase):
    def test_canonical_necklace_deduplicates_cyclic_rotations(self) -> None:
        a = canonical_necklace(["full", "full", "short", "full", "short"])
        b = canonical_necklace(["short", "full", "short", "full", "full"])
        c = canonical_necklace(["full", "short", "full", "full", "short"])
        self.assertEqual(a, b)
        self.assertEqual(a, c)

    def test_fractional_m1_exact_vs_quantized_and_y_branch_independent_group_cycle(self) -> None:
        # 1. Fractional T=12.5, M=4 => 3.125m not on 0.25m grid (review-5.md Rule 2)
        scen_p3 = OperatingScenario.from_file(BDIR / "p3_diametral_short_turn.json")
        fp = next(p for p in scen_p3.service_plan.patterns if p.service_class == "full")
        sp = next(p for p in scen_p3.service_plan.patterns if p.service_class == "short_turn")
        tpl_raw = {
            "cycle_period": "25/2",
            "granularity": "1/4",
            "paradigm": "core_uniform",
            "quantize_to_granularity": False,
            "direction_return_mode": "coupled_per_pattern",
            "corridor_groups": [
                {
                    "id": "core_trunk",
                    "role": "shared_corridor",
                    "group_cycle": "25/2",
                    "anchor_station": "S4",
                    "slots_fwd": [
                        {"slot_id": "T1", "pattern_id": fp.id},
                        {"slot_id": "T2", "pattern_id": fp.id},
                        {"slot_id": "T3", "pattern_id": sp.id},
                        {"slot_id": "T4", "pattern_id": sp.id},
                    ],
                }
            ],
            "corridor_rules": [
                {"name": "核心段", "from_station": "S4", "to_station": "S14", "min_headway": 2, "max_headway": 4}
            ],
        }
        exact_out = expand_cyclic_template(scen_p3, CyclicDispatchTemplate.from_dict(tpl_raw))
        self.assertAlmostEqual(exact_out["groups"][0]["cv_fwd"], 0.0, places=6)
        self.assertGreater(len(exact_out["warnings"]), 0)

        tpl_raw["quantize_to_granularity"] = True
        quant_out = expand_cyclic_template(scen_p3, CyclicDispatchTemplate.from_dict(tpl_raw))
        self.assertGreater(quant_out["groups"][0]["cv_fwd"], 0.0)

        # 2. P4 Y-branch with separate shuttle group_cycle=10 and common anchor S4
        scen_p4 = OperatingScenario.from_file(BDIR / "p4_y_branch_mode2.json")
        b1 = next(p for p in scen_p4.service_plan.patterns if p.service_class == "branch_primary")
        b2 = next(p for p in scen_p4.service_plan.patterns if p.service_class == "branch_secondary")
        c_pat = next(p for p in scen_p4.service_plan.patterns if p.service_class == "trunk_core_short")
        sh = next(p for p in scen_p4.service_plan.patterns if p.service_class == "branch_shuttle")
        p4_tpl = CyclicDispatchTemplate.from_dict(
            {
                "cycle_period": 20,
                "granularity": 0.25,
                "paradigm": "core_uniform",
                "corridor_groups": [
                    {
                        "id": "core_trunk",
                        "role": "shared_corridor",
                        "group_cycle": 20,
                        "anchor_station": "S4",
                        "slots_fwd": [
                            {"slot_id": "T1", "pattern_id": b1.id},
                            {"slot_id": "T2", "pattern_id": b2.id},
                            {"slot_id": "T3", "pattern_id": b1.id},
                            {"slot_id": "T4", "pattern_id": c_pat.id},
                        ],
                    },
                    {
                        "id": "branch_shuttle",
                        "role": "feeder_shuttle",
                        "group_cycle": 10,
                        "anchor_station": "S10",
                        "slots_fwd": [{"slot_id": "Sh1", "pattern_id": sh.id, "nominal_time": 2.5}],
                    },
                ],
                "corridor_rules": [
                    {"name": "干线核心正向", "from_station": "S4", "to_station": "S10", "direction": "+", "min_headway": 2, "max_headway": 6}
                ],
            }
        )
        p4_exp = expand_cyclic_template(scen_p4, p4_tpl)
        self.assertEqual(p4_exp["common_check_cycle"], 20.0)
        self.assertTrue(p4_exp["all_hard_compliant"])

    def test_m5_corridor_enumeration_and_rotation_inspector(self) -> None:
        scen_p3 = OperatingScenario.from_file(BDIR / "p3_diametral_short_turn.json")
        enum_res = enumerate_corridor_plans(
            scen_p3,
            corridor_rules=[
                {"name": "核心段", "from_station": "S4", "to_station": "S14", "min_headway": 2, "max_avg_headway": 5, "max_headway": 6},
                {"name": "外段", "from_station": "S0", "to_station": "S4", "min_headway": 2, "max_headway": 10},
            ],
            cycle_candidates=(15, 20),
            max_slots=5,
        )
        self.assertGreater(enum_res["total_feasible"], 0)
        rot = inspect_rotations(
            scen_p3,
            {
                "cyclePeriod": 20,
                "p3InterleavingMode": "core_uniform",
                "p3InterleavingSeq": ["full", "full", "short", "full", "short"],
                "layoverShortEnd": 8.0,
            },
        )
        self.assertEqual(rot["total_fleet"], 24)
        self.assertEqual(len(rot["vehicles"]), 24)
        self.assertIn("marginal_fleet_slack", rot)


class Stage45ConstrainedSolverAndLabTests(unittest.TestCase):
    def test_p3_locked_solve_topk_and_1lock_relaxation(self) -> None:
        raw_p3 = OperatingScenario.from_file(BDIR / "p3_diametral_short_turn.json").to_dict()
        working = {
            "cyclePeriod": 20,
            "kFull": 3,
            "kShort": 2,
            "p3InterleavingMode": "core_uniform",
            "p3InterleavingSeq": ["full", "full", "short", "full", "short"],
            "layoverShortEnd": 4.0,
            "p3CoreShift": 0.0,
            "arrivalMode": "uniform",
            "allowBranchTransfer": False,
            "sharedPool": False,
        }
        res = solve_v2(
            {
                "scenario": raw_p3,
                "working_draft": working,
                "source_variant_id": "var_test",
                "source_revision": 7,
                "scope": "custom_locks",
                "solve_mode": "diverse_topk",
                "locks": {
                    "cycle_period": {"mode": "pinned", "value": 20},
                    "interleaving_mode": {"mode": "pinned", "value": "core_uniform"},
                    "slot_0": {"mode": "pinned", "value": "full"},
                },
                "objective_profile": {"id": "fleet_frugal", "penalties": {"fleet_shadow_cost": 0.15}},
                "pool_config": {"top_k": 6, "rel_gap_pct": 25.0},
            }
        )
        self.assertEqual(res["status"], "optimal")
        self.assertEqual(res["source_variant_id"], "var_test")
        self.assertEqual(res["source_revision"], 7)
        self.assertGreater(len(res["candidates"]), 1)
        for c in res["candidates"]:
            self.assertEqual(c["draft"]["cyclePeriod"], 20.0)
            self.assertEqual(c["draft"]["p3InterleavingSeq"][0], "full")
            self.assertIn("diff_vs_working", c)

        # Infeasible under overly tight fleet_max=10 -> triggers 1-Lock Relaxation (never touches physical safety!)
        tight_scen = deepcopy(raw_p3)
        tight_scen["service_plan"]["fleet"]["max_trains"] = 10
        infeas = solve_v2(
            {
                "scenario": tight_scen,
                "working_draft": working,
                "scope": "custom_locks",
                "solve_mode": "diverse_topk",
                "locks": {"cycle_period": {"mode": "pinned", "value": 20}},
            }
        )
        self.assertEqual(infeas["status"], "infeasible_proven")
        self.assertIsNotNone(infeas["infeasibility_report"])
        suggs = infeas["infeasibility_report"]["suggestions"]
        self.assertGreater(len(suggs), 0)
        for s in suggs:
            self.assertNotIn(s["target"], PHYSICAL_SAFETY_KEYS)

    def test_p7_solve_v2_and_global_explore_suspended_locks(self) -> None:
        raw_p7 = OperatingScenario.from_file(BDIR / "p7_express_local.json").to_dict()
        res = solve_v2(
            {
                "scenario": raw_p7,
                "working_draft": {"cyclePeriod": 20, "kExpress": 1, "kLocal": 2, "p7Bidirectional": False},
                "scope": "global_explore",
                "solve_mode": "pareto_frontier",
                "locks": {"cycle_period": {"mode": "pinned", "value": 20}},
                "pool_config": {"top_k": 5},
            }
        )
        self.assertEqual(res["status"], "optimal")
        self.assertIn("cycle_period", res["suspended_locks"])
        self.assertGreater(len(res["candidates"]), 0)

    def test_parametric_lab_sobol_rule_refit_and_checkpoint_resume(self) -> None:
        raw_p6 = OperatingScenario.from_file(BDIR / "p6_holding_full_cost.json").to_dict()
        reg = list_lab_parameters(raw_p6)
        self.assertGreaterEqual(len(reg["parameters"]), 4)

        with tempfile.TemporaryDirectory() as tmp:
            ckpt = Path(tmp) / "p6_sweep.ckpt.jsonl"
            sw = run_lab_experiment(
                {
                    "experiment_id": "exp_p6_test",
                    "experiment_type": "sweep_2d",
                    "scenario": raw_p6,
                    "config": {"x_steps": 3, "y_steps": 3},
                    "execution": {"checkpoint_path": str(ckpt), "seed": 7},
                }
            )
            self.assertEqual(len(sw["points"]), 9)
            self.assertTrue(ckpt.is_file())

            # Resuming from same checkpoint hits all 9 points from disk!
            sw2 = run_lab_experiment(
                {
                    "experiment_id": "exp_p6_test",
                    "experiment_type": "sweep_2d",
                    "scenario": raw_p6,
                    "config": {"x_steps": 3, "y_steps": 3},
                    "execution": {"checkpoint_path": str(ckpt), "seed": 7},
                }
            )
            self.assertEqual(sw2["cached_hits"], 9)

            # Sobol GSA
            sob = run_lab_experiment(
                {
                    "experiment_type": "sobol_gsa",
                    "scenario": raw_p6,
                    "config": {"base_n": 4, "axes": [{"key": "p6_onboard"}, {"key": "p6_recovery"}]},
                }
            )
            self.assertEqual(len(sob["sobol_indices"]), 2)

            # Rule Refit
            rr = run_lab_experiment(
                {
                    "experiment_type": "rule_refit",
                    "scenario": raw_p6,
                    "config": {"n_train": 12, "n_test": 8, "axes": [{"key": "p6_onboard"}, {"key": "p6_recovery"}]},
                }
            )
            self.assertIn("rule_cards", rr)

    def test_topt_workspace_per_variant_scenario_revisions_and_deliverables(self) -> None:
        raw_p3 = OperatingScenario.from_file(BDIR / "p3_diametral_short_turn.json").to_dict()
        raw_p3_heavy = deepcopy(raw_p3)
        raw_p3_heavy["service_plan"]["fleet"]["max_trains"] = 28

        with tempfile.TemporaryDirectory() as tmp:
            ws_dir = Path(tmp) / "study.topt"
            save_workspace(
                ws_dir,
                {
                    "workspace_name": "study.topt",
                    "base_scenario": raw_p3,
                    "active_variant_id": "v2",
                    "baseline_variant_id": "v0",
                    "variants": [
                        {"id": "v0", "name": "V0_Baseline", "revision": 1, "scenario": raw_p3, "draft": {"cyclePeriod": 12, "kFull": 2, "kShort": 0}},
                        {"id": "v2", "name": "V2_3_2_Core", "revision": 3, "scenario": raw_p3_heavy, "draft": {"cyclePeriod": 20, "p3InterleavingMode": "core_uniform", "p3InterleavingSeq": ["full", "full", "short", "full", "short"], "layoverShortEnd": 8.0}},
                    ],
                },
            )
            reopened = open_workspace(ws_dir)
            self.assertEqual(reopened["format"], "topt_dir")
            vars_by_id = {v["id"]: v for v in reopened["workspace"]["variants"]}
            self.assertEqual(vars_by_id["v0"]["scenario"]["service_plan"]["fleet"]["max_trains"], raw_p3["service_plan"]["fleet"]["max_trains"])
            self.assertEqual(vars_by_id["v2"]["scenario"]["service_plan"]["fleet"]["max_trains"], 28)

            # Deliverables export
            exp_dir = Path(tmp) / "deliverables"
            exp_out = export_deliverables(output_dir=exp_dir, variants=reopened["workspace"]["variants"])
            self.assertEqual(len(exp_out["files"]), 3)
            for fp in exp_out["files"]:
                self.assertTrue(Path(fp).is_file())

            # RPC v2 smoke through DesktopRpcCore
            rpc = DesktopRpcCore()
            try:
                cap = rpc.handle_request({"jsonrpc": "2.0", "id": 1, "method": "system.getCapabilities", "params": {}})
                self.assertEqual(cap["result"]["protocol_version"], "2.0")
                self.assertTrue(cap["result"]["features"]["workbench_layout"])
                rot_r = rpc.handle_request(
                    {"jsonrpc": "2.0", "id": 2, "method": "rotation.inspect", "params": {"scenario": raw_p3, "draft": vars_by_id["v2"]["draft"]}}
                )
                self.assertEqual(rot_r["result"]["total_fleet"], 24)
            finally:
                rpc.shutdown()

    def test_c01_export_rejects_unknown_format_and_writes_all_canonical_files(self) -> None:
        raw_p3 = OperatingScenario.from_file(BDIR / "p3_diametral_short_turn.json").to_dict()
        rpc = DesktopRpcCore()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                bad = rpc.handle_request(
                    {
                        "jsonrpc": "2.0",
                        "id": 10,
                        "method": "export.deliverables",
                        "params": {
                            "output_dir": tmp,
                            "formats": ["timetable.csv"],
                            "variants": [{"id": "v0", "name": "V0", "scenario": raw_p3, "draft": {"cyclePeriod": 12, "kFull": 2, "kShort": 1}}],
                        },
                    }
                )
                self.assertIn("error", bad)
                self.assertEqual(bad["error"]["code"], -32602)
                self.assertEqual(list(Path(tmp).iterdir()), [])

                good = rpc.handle_request(
                    {
                        "jsonrpc": "2.0",
                        "id": 11,
                        "method": "export.deliverables",
                        "params": {
                            "output_dir": tmp,
                            "formats": ["timetable_csv", "rotations_csv", "comparison_md"],
                            "variants": [{"id": "v0", "name": "V0", "scenario": raw_p3, "draft": {"cyclePeriod": 12, "kFull": 2, "kShort": 1}}],
                        },
                    }
                )
                self.assertNotIn("error", good)
                self.assertEqual(len(good["result"]["files"]), 3)
                for fp in good["result"]["files"]:
                    self.assertGreater(Path(fp).stat().st_size, 40)
        finally:
            rpc.shutdown()

    def test_c02_p4_and_p7_run_eval_v2_return_real_fleet_and_infeasibility(self) -> None:
        raw_p4 = OperatingScenario.from_file(BDIR / "p4_y_branch_mode1.json").to_dict()
        ev_p4 = run_eval_v2(
            raw_p4,
            {
                "cyclePeriod": 12,
                "fleetMaxOverride": 1,
                "p4PatternTrips": {p["id"]: 1 for p in raw_p4["service_plan"]["patterns"][:2]},
            },
        )
        self.assertTrue(ev_p4["evaluated"])
        self.assertFalse(ev_p4["feasible"])
        self.assertGreaterEqual(ev_p4["metrics"]["fleet_active"], 10)
        self.assertGreater(ev_p4["metrics"]["primary_value"], 0.0)

        raw_p7 = OperatingScenario.from_file(BDIR / "p7_express_local.json").to_dict()
        ev_p7 = run_eval_v2(raw_p7, {"cyclePeriod": 12, "kExpress": 1, "kLocal": 2, "fleetMaxOverride": 1})
        self.assertTrue(ev_p7["evaluated"])
        self.assertFalse(ev_p7["feasible"])
        self.assertGreaterEqual(ev_p7["metrics"]["fleet_active"], 10)
        self.assertGreater(ev_p7["metrics"]["primary_value"], 0.0)

    def test_c03_p2_eval_v2_and_locked_phase_solve(self) -> None:
        raw_p2 = OperatingScenario.from_file(BDIR / "p2_dual_hub_sync.json").to_dict()
        ev = run_eval_v2(raw_p2, {"mainHeadway": 10, "mainPhase": 0, "layoverEnd": 4})
        self.assertTrue(ev["evaluated"])
        self.assertTrue(ev["feasible"])
        self.assertAlmostEqual(ev["metrics"]["primary_value"], 4515.0, places=1)

        res = solve_v2(
            {
                "scenario": raw_p2,
                "working_draft": {"mainHeadway": 10, "mainPhase": 0, "layoverEnd": 4},
                "scope": "custom_locks",
                "solve_mode": "diverse_topk",
                "locks": {
                    "main_headway": {"mode": "pinned", "value": 10},
                    "main_phase": {"mode": "pinned", "value": 0},
                },
            }
        )
        self.assertEqual(res["status"], "optimal")
        self.assertGreaterEqual(len(res["candidates"]), 1)
        for c in res["candidates"]:
            self.assertEqual(c["draft"]["mainHeadway"], 10.0)
            self.assertEqual(c["draft"]["mainPhase"], 0.0)

    def test_c04_p3_5th_slot_pin_rejects_shorter_candidates(self) -> None:
        raw_p3 = OperatingScenario.from_file(BDIR / "p3_diametral_short_turn.json").to_dict()
        res = solve_v2(
            {
                "scenario": raw_p3,
                "working_draft": {
                    "cyclePeriod": 20,
                    "p3InterleavingMode": "core_uniform",
                    "p3InterleavingSeq": ["full", "full", "short", "full", "short"],
                    "kFull": 3,
                    "kShort": 2,
                    "layoverShortEnd": 8.0,
                },
                "scope": "custom_locks",
                "solve_mode": "diverse_topk",
                "locks": {"slot_4": {"mode": "pinned", "value": "short"}},
                "pool_config": {"top_k": 12, "rel_gap_pct": 100.0},
            }
        )
        self.assertEqual(res["status"], "optimal")
        self.assertGreaterEqual(len(res["candidates"]), 1)
        for c in res["candidates"]:
            seq = c["draft"].get("p3InterleavingSeq")
            self.assertIsNotNone(seq)
            self.assertGreaterEqual(len(seq), 5)
            self.assertEqual(seq[4], "short")

    def test_c05_export_p0_p1_p5_p6_exact_events_and_tb_min(self) -> None:
        raw_p0 = OperatingScenario.from_file(BDIR / "p0_peak_ramp.json").to_dict()
        raw_p1 = OperatingScenario.from_file(BDIR / "p1_line_ramp.json").to_dict()
        raw_p5 = OperatingScenario.from_file(BDIR / "p5_last_train_curfew.json").to_dict()
        raw_p6 = OperatingScenario.from_file(BDIR / "p6_holding_full_cost.json").to_dict()
        raw_p2 = OperatingScenario.from_file(BDIR / "p2_dual_hub_sync.json").to_dict()

        with tempfile.TemporaryDirectory() as tmp:
            # P0 exports all 15 single-station departures without crashing on S0-S1
            p0_dir = Path(tmp) / "p0"
            out0 = export_deliverables(output_dir=p0_dir, variants=[{"id": "v0", "name": "P0", "scenario": raw_p0, "draft": {"departures": [6 * (i + 1) for i in range(15)]}}])
            self.assertEqual(len(out0["files"]), 3)
            tt0 = (p0_dir / "timetable.csv").read_text(encoding="utf-8-sig").splitlines()
            self.assertEqual(len(tt0), 16)  # header + 15 departures

            # P1 exports ALL 15 trips (30 +/- rows, not truncated at 12!)
            p1_dir = Path(tmp) / "p1"
            export_deliverables(output_dir=p1_dir, variants=[{"id": "v1", "name": "P1", "scenario": raw_p1, "draft": {"departures": [6 * (i + 1) for i in range(15)]}}])
            tt1 = (p1_dir / "timetable.csv").read_text(encoding="utf-8-sig").splitlines()
            self.assertEqual(len(tt1), 31)  # header + 15*2 directional legs

            # P5 exports exact 2 directional last trains at depFwd=12, depBwd=8
            p5_dir = Path(tmp) / "p5"
            export_deliverables(output_dir=p5_dir, variants=[{"id": "v5", "name": "P5", "scenario": raw_p5, "draft": {"depFwd": 12, "depBwd": 8, "curfew": 38}}])
            tt5 = (p5_dir / "timetable.csv").read_text(encoding="utf-8-sig")
            self.assertIn("12:00", tt5)
            self.assertIn("08:00", tt5)
            self.assertEqual(len(tt5.splitlines()), 3)  # header + 2 last trains

            # P6 exports real holding scenario rows
            p6_dir = Path(tmp) / "p6"
            export_deliverables(output_dir=p6_dir, variants=[{"id": "v6", "name": "P6", "scenario": raw_p6, "draft": {"plannedPhase": 2, "holdCap": 1}}])
            tt6 = (p6_dir / "timetable.csv").read_text(encoding="utf-8-sig").splitlines()
            self.assertGreaterEqual(len(tt6), 5)

            # P2 rotations.csv writes distinct tb_end_duration (6.0) vs physical tb_end_min (4.0)
            p2_dir = Path(tmp) / "p2"
            export_deliverables(output_dir=p2_dir, variants=[{"id": "v2", "name": "P2", "scenario": raw_p2, "draft": {"mainHeadway": 10, "mainPhase": 0, "layoverEnd": 6.0}}])
            rot2 = (p2_dir / "rotations.csv").read_text(encoding="utf-8-sig")
            self.assertIn("tb_end_duration,tb_end_min,tb_end_buffer", rot2)
            self.assertIn(",6.0,4.0,2.0,", rot2)

    def test_c09_c10_c11_lab_p5_curfew_sync_effective_scenario_and_file_checkpoint(self) -> None:
        # C09: P5 curfew sweep MUST NOT be overwritten by working_draft.curfew=36!
        raw_p5 = OperatingScenario.from_file(BDIR / "p5_last_train_curfew.json").to_dict()
        res_p5 = run_lab_experiment(
            {
                "experiment_type": "sweep_1d",
                "scenario": raw_p5,
                "working_draft": {"depFwd": 5, "depBwd": 5, "curfew": 36},
                "config": {"axes": [{"key": "p5_curfew", "min": 28, "max": 44, "steps": 2}]},
            }
        )
        self.assertEqual(len(res_p5["points"]), 2)
        obj_28 = res_p5["points"][0]["objective"]
        obj_44 = res_p5["points"][1]["objective"]
        self.assertNotEqual(obj_28, obj_44)
        self.assertEqual(res_p5["points"][0]["effective_params"]["p5_curfew"], 28.0)
        self.assertEqual(res_p5["points"][1]["effective_params"]["p5_curfew"], 44.0)

        # C10 & C11: P6 onboard=100 reproducible via effective_scenario + portable .topt.json file checkpoint + range change invalidation!
        raw_p6 = OperatingScenario.from_file(BDIR / "p6_holding_full_cost.json").to_dict()
        with tempfile.TemporaryDirectory() as tmp:
            portable_file = Path(tmp) / "portable.topt.json"
            portable_file.write_text("{}", encoding="utf-8")
            ckpt = Path(tmp) / "shared.ckpt.jsonl"
            run1 = run_lab_experiment(
                {
                    "experiment_type": "sweep_1d",
                    "scenario": raw_p6,
                    "config": {"axes": [{"key": "p6_onboard", "min": 100, "max": 200, "steps": 2}]},
                    "execution": {"workspace_dir": str(portable_file), "checkpoint_path": str(ckpt)},
                }
            )
            pt100 = run1["points"][0]
            ev100 = run_eval_v2(pt100["effective_scenario"], pt100["best_draft"])
            self.assertAlmostEqual(ev100["metrics"]["primary_value"], pt100["objective"], places=3)

            # Reuse SAME checkpoint path with DIFFERENT range [300, 400] -> must NOT return [100, 200] scores!
            run2 = run_lab_experiment(
                {
                    "experiment_type": "sweep_1d",
                    "scenario": raw_p6,
                    "config": {"axes": [{"key": "p6_onboard", "min": 300, "max": 400, "steps": 2}]},
                    "execution": {"workspace_dir": str(portable_file), "checkpoint_path": str(ckpt)},
                }
            )
            self.assertEqual(run2["points"][0]["effective_params"]["p6_onboard"], 300)
            self.assertNotAlmostEqual(run2["points"][0]["objective"], pt100["objective"], places=1)

    def test_c12_workspace_missing_scenario_ref_raises_clear_error(self) -> None:
        raw_p3 = OperatingScenario.from_file(BDIR / "p3_diametral_short_turn.json").to_dict()
        with tempfile.TemporaryDirectory() as tmp:
            ws_dir = Path(tmp) / "integrity.topt"
            save_workspace(
                ws_dir,
                {
                    "workspace_name": "integrity.topt",
                    "base_scenario": raw_p3,
                    "variants": [{"id": "v0", "name": "V0", "revision": 1, "scenario": raw_p3, "draft": {"cyclePeriod": 12}}],
                },
            )
            # Delete all scenario revision files to simulate missing scenario_ref
            for sf in (ws_dir / "scenarios").glob("*.json"):
                sf.unlink()
            with self.assertRaises(ValueError) as ctx:
                open_workspace(ws_dir)
            self.assertIn("缺少引用的场景修订文件", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
