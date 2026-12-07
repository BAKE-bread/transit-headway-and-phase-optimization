"""Independent Python worker process manager (multiprocessing spawn) for live solving and sweeps.

This module intentionally has ZERO Qt imports so spawned worker processes stay fast,
lightweight, and testable in headless Python environments.
"""

from __future__ import annotations

from copy import deepcopy
from fractions import Fraction
import multiprocessing as mp
import queue
import time
import traceback
from typing import Any, Dict, List, Optional, Tuple
import uuid

from ..analysis.export_web_bundles import (
    _export_p0,
    _export_p1,
    _export_p2,
    _export_p4,
    _export_p5,
    _export_p6,
    _export_p7,
    _f,
    _uniform_int_frontier,
)
from ..schema import OperatingScenario, parse_time
from ..solvers.p3_short_turn import (
    DEFAULT_CORE_UNIFORM_SEQUENCES,
    evaluate_p3_plan,
    optimize_p3,
)
from ..solvers.p2_runtime_sync import optimize_p2
from ..solvers.p6_holding_control import optimize_p6
from ..solvers.p7_express_local import optimize_p7
from .protocol import make_event


def _apply_options_to_scenario(raw_scen: Dict[str, Any], options: Dict[str, Any]) -> Dict[str, Any]:
    """Return a deep-copied scenario dict with any live user constraint/behavior overrides applied."""
    data = deepcopy(raw_scen)
    pt = data.get("meta", {}).get("problem_type", "")

    # Behavior overlay overrides
    beh = data.setdefault("behavior", {})
    if "arrival_mode" in options and options["arrival_mode"] in ("uniform", "mixture"):
        arr = beh.setdefault("arrival", {})
        arr["mode"] = options["arrival_mode"]
    if "allow_branch_transfer" in options:
        ch = beh.setdefault("choice", {})
        ch["allow_branch_transfer"] = bool(options["allow_branch_transfer"])
    if "shared_pool" in options:
        fl = data.setdefault("service_plan", {}).setdefault("fleet", {})
        fl["shared_pool"] = bool(options["shared_pool"])

    # Fleet & frequency overrides (P3 / P4 / P7)
    if options.get("fleet_max") is not None:
        fl = data.setdefault("service_plan", {}).setdefault("fleet", {})
        fl["max_trains"] = int(options["fleet_max"])
    if options.get("max_tph") is not None:
        cons = data.setdefault("optimization", {}).setdefault("constraints", {})
        cons["max_tph"] = float(options["max_tph"])
    if pt == "P5" and options.get("curfew") is not None:
        cons = data.setdefault("optimization", {}).setdefault("constraints", {})
        cons["maintenance_curfew"] = float(options["curfew"])
    if pt == "P7" and options.get("max_local_wait") is not None:
        cons = data.setdefault("optimization", {}).setdefault("constraints", {})
        cons["max_local_wait"] = float(options["max_local_wait"])
    if pt == "P3" and options.get("cycle_period") is not None:
        ps = data.setdefault("service_plan", {}).setdefault("periodic_structure", {})
        c_val = float(options["cycle_period"])
        cands = list(ps.get("cycle_candidates") or [])
        if c_val not in cands:
            cands.append(c_val)
            ps["cycle_candidates"] = sorted(cands)
        ps["cycle_headway"] = c_val
    return data


def _serialize_p3_solution(s: Any) -> Dict[str, Any]:
    return {
        "turnback_station": s.turnback_station,
        "turnback_stations": list(s.turnback_stations),
        "cycle_period": float(s.cycle_period),
        "k_full": s.k_full,
        "k_short": s.k_short,
        "pattern_trips": dict(s.pattern_trips),
        "offset_short": float(s.offset_short),
        "layover_short_end": float(s.layover_short_end),
        "regime_label": s.regime_label,
        "interleaving_sequence": list(s.interleaving_sequence) if s.interleaving_sequence else None,
        "fleet_independent": s.fleet.fleet_independent,
        "fleet_pooled": s.fleet.fleet_pooled,
        "fleet_active": s.fleet.active_fleet,
        "overlap_tph": _f(s.overlap_tph),
        "outer_tph": _f(s.outer_tph),
        "overlap_cv_fwd": round(s.overlap_cv_fwd, 6),
        "overlap_cv_bwd": round(s.overlap_cv_bwd, 6),
        "mean_generalized": _f(s.mean_generalized),
        "groups": [
            {
                "name": g.group_name,
                "share": round(g.demand_share, 4),
                "mean_wait": _f(g.mean_wait),
                "p90_wait": _f(g.p90_wait),
                "max_wait": _f(g.max_wait),
                "mean_ride": _f(g.mean_ride),
                "mean_generalized": _f(g.mean_generalized),
            }
            for g in s.groups
        ],
    }


def run_eval_sync(scenario_dict: Dict[str, Any], draft: Dict[str, Any]) -> Dict[str, Any]:
    """Run an immediate exact Python evaluation for parity or desktop inspection."""
    scen = OperatingScenario.from_dict(scenario_dict)
    pt = scen.meta.problem_type
    if pt == "P3":
        full_pat = next(p for p in scen.service_plan.patterns if p.service_class == "full")
        short_pats = [p for p in scen.service_plan.patterns if p.service_class == "short_turn"]
        sp_id = draft.get("shortPatternId")
        short_pat = next((p for p in short_pats if p.id == sp_id), short_pats[0] if short_pats else None)
        cycle = parse_time(draft.get("cyclePeriod", 12), "cyclePeriod")
        seq = draft.get("p3InterleavingSeq") if draft.get("p3InterleavingMode") == "core_uniform" else None
        sol = evaluate_p3_plan(
            scen,
            full_pattern=full_pat,
            short_pattern=short_pat,
            cycle_period=cycle,
            k_full=int(draft.get("kFull", 2)),
            k_short=int(draft.get("kShort", 0)),
            offset_short=parse_time(draft.get("offsetShort", float(cycle) / 2), "offsetShort"),
            layover_short_end=parse_time(draft.get("layoverShortEnd", 4), "layoverShortEnd"),
            layover_full_end=parse_time(draft.get("layoverFullEnd", 4), "layoverFullEnd")
            if draft.get("layoverFullEnd") is not None
            else None,
            interleaving_sequence=seq,
            short_phase_shift=parse_time(draft.get("p3CoreShift", 0), "p3CoreShift"),
        )
        return {
            "problem_type": pt,
            "feasible": sol.feasible,
            "result": _serialize_p3_solution(sol),
        }
    return {"problem_type": pt, "validated": True}


def _run_solve_task(task_id: str, params: Dict[str, Any], event_queue: Any) -> Dict[str, Any]:
    t0 = time.perf_counter()

    def _emit_prog(completed: int, total: int, message: str, best_obj: Optional[float] = None) -> None:
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        payload: Dict[str, Any] = {
            "task_id": task_id,
            "completed": completed,
            "total": total,
            "pct": round(100.0 * completed / max(1, total), 1),
            "elapsed_ms": elapsed_ms,
            "message": message,
        }
        if best_obj is not None:
            payload["best_objective"] = best_obj
        event_queue.put(make_event("task.progress", payload))

    raw_scen = params.get("scenario")
    if not isinstance(raw_scen, dict):
        raise ValueError("solve.start 需要有效的 scenario 对象")
    options = params.get("options") if isinstance(params.get("options"), dict) else {}

    _emit_prog(1, 4, "校验场景与约束参数…")
    patched = _apply_options_to_scenario(raw_scen, options)
    scen = OperatingScenario.from_dict(patched)
    pt = scen.meta.problem_type

    _emit_prog(2, 4, f"正在执行 {pt} 精确求解…")
    if pt == "P0":
        bundle = _export_p0(scen)
    elif pt == "P1":
        bundle = _export_p1(scen)
    elif pt == "P2":
        bundle = _export_p2(scen)
    elif pt == "P3":
        include_il = bool(options.get("include_core_uniform_interleaving", True))
        custom_seqs = list(DEFAULT_CORE_UNIFORM_SEQUENCES)
        user_seq = options.get("custom_interleaving_sequence")
        if isinstance(user_seq, list) and user_seq and all(x in ("full", "short") for x in user_seq):
            t_seq = tuple(user_seq)
            if t_seq not in custom_seqs:
                custom_seqs.append(t_seq)
        res = optimize_p3(
            scen,
            include_core_uniform_interleaving=include_il,
            interleaving_candidates=tuple(custom_seqs),
        )
        bundle = {
            "scenario": scen.to_dict(),
            "baseline": _serialize_p3_solution(res.baseline),
            "optimal": _serialize_p3_solution(res.best),
            "frontier": _uniform_int_frontier(
                [
                    {
                        "x": s.fleet.active_fleet,
                        "y": _f(s.mean_generalized),
                        "label": f"{s.fleet.active_fleet} 列 ({s.regime_label})",
                    }
                    for s in res.fleet_frontier
                ],
                unit="列",
            ),
            "frontier_axes": {"x": "总车底数 (列)", "y": "平均广义时间 (min)"},
            "drivers": res.dimensionless_drivers,
        }
    elif pt == "P4":
        bundle = _export_p4(scen)
    elif pt == "P5":
        bundle = _export_p5(scen)
    elif pt == "P6":
        bundle = _export_p6(scen)
    elif pt == "P7":
        bi_mode = bool(options.get("bidirectional", False))
        max_tph = options.get("max_tph")
        max_wait = options.get("max_local_wait")
        if bi_mode or max_tph is not None or max_wait is not None:
            res_p7 = optimize_p7(
                scen,
                bidirectional=bi_mode,
                max_local_wait=parse_time(max_wait, "max_local_wait") if max_wait is not None else None,
            )
            cands = list(res_p7.all_candidates)
            if max_tph is not None:
                cands = [
                    c for c in cands
                    if float(60 * (c.k_express + c.k_local) / c.cycle_period) <= float(max_tph) + 1e-6
                ]
            if not cands:
                raise ValueError("当前车底/频率/最大候车约束下 P7 无可行方案")
            best_c = min(cands, key=lambda s: (s.mean_generalized, s.fleet.active_fleet))
            bundle = _export_p7(scen)
            # Replace optimal with exact constraint-matched optimum
            bundle["optimal"] = {
                "express_stops": list(best_c.express_stops),
                "cycle_period": float(best_c.cycle_period),
                "k_express": best_c.k_express,
                "k_local": best_c.k_local,
                "express_offset": float(best_c.express_offset),
                "local_overtake_dwell": {k: float(v) for k, v in best_c.local_overtake_dwell.items()},
                "local_departures": [float(d) for d in best_c.local_departures],
                "max_local_gap": float(best_c.max_local_gap),
                "overtake_counts": dict(best_c.overtake_counts),
                "bidirectional": bool(best_c.bidirectional),
                "exp_turnback_extra": float(best_c.exp_turnback_extra),
                "loc_turnback_extra": float(best_c.loc_turnback_extra),
                "overtaking_occurred": best_c.overtaking_occurred,
                "regime_label": best_c.regime_label,
                "fleet_independent": best_c.fleet.fleet_independent,
                "fleet_pooled": best_c.fleet.fleet_pooled,
                "fleet_active": best_c.fleet.active_fleet,
                "mean_generalized": _f(best_c.mean_generalized),
            }
        else:
            bundle = _export_p7(scen)
    else:
        raise ValueError(f"不支持的子问题类型: {pt}")

    opt = bundle.get("optimal", {})
    obj_val = (
        opt.get("mean_generalized")
        or opt.get("total_objective")
        or opt.get("expected_total_cost")
        or opt.get("net_score")
        or opt.get("mean_wait")
    )
    _emit_prog(4, 4, "精确求解完成", float(obj_val) if isinstance(obj_val, (int, float)) else None)
    return {
        "task_id": task_id,
        "problem_type": pt,
        "elapsed_ms": int((time.perf_counter() - t0) * 1000),
        "bundle": bundle,
    }


def _run_sweep_task(task_id: str, params: Dict[str, Any], event_queue: Any) -> Dict[str, Any]:
    """Execute a live configurable 2D parametric phase-map sweep in the background worker."""
    t0 = time.perf_counter()
    raw_scen = params.get("scenario")
    if not isinstance(raw_scen, dict):
        raise ValueError("sweep.start 需要有效的 scenario 对象")
    pt = raw_scen.get("meta", {}).get("problem_type", "")
    nx = max(3, min(15, int(params.get("x_steps", 5))))
    ny = max(3, min(15, int(params.get("y_steps", 5))))
    total = nx * ny
    points: List[Dict[str, Any]] = []
    regime_counts: Dict[str, int] = {}

    def _emit_prog(done: int, best_obj: Optional[float]) -> None:
        event_queue.put(
            make_event(
                "task.progress",
                {
                    "task_id": task_id,
                    "completed": done,
                    "total": total,
                    "pct": round(100.0 * done / max(1, total), 1),
                    "elapsed_ms": int((time.perf_counter() - t0) * 1000),
                    "best_objective": best_obj,
                    "message": f"参数扫描中 ({done}/{total})…",
                },
            )
        )

    x_label = "参数 X"
    y_label = "参数 Y"
    best_obj: Optional[float] = None
    done = 0

    if pt == "P2":
        x_label = "主线发车间隔 h (min)"
        y_label = "枢纽换乘权重倍比"
        xs = [6 + round((14 * i) / max(1, nx - 1), 1) for i in range(nx)]
        ys = [round(0.5 + (2.0 * j) / max(1, ny - 1), 2) for j in range(ny)]
        for x in xs:
            for y in ys:
                d = deepcopy(raw_scen)
                d["service_plan"]["periodic_structure"]["headway_candidates"] = [x]
                d["service_plan"]["periodic_structure"]["cycle_headway"] = x
                for fl in d.get("demand", {}).get("transfer_flows", []):
                    fl["weight"] = round(float(fl["weight"]) * y, 2)
                try:
                    sol = optimize_p2(OperatingScenario.from_dict(d)).best
                    reg = sol.regime_label
                    obj = float(sol.total_objective)
                except Exception:
                    reg = "infeasible"
                    obj = float("nan")
                points.append({"x": x, "y": y, "regime": reg, "objective": None if obj != obj else round(obj, 3)})
                regime_counts[reg] = regime_counts.get(reg, 0) + 1
                if obj == obj and (best_obj is None or obj < best_obj):
                    best_obj = round(obj, 3)
                done += 1
                _emit_prog(done, best_obj)
    elif pt == "P3":
        x_label = "外围/核心客流倍比"
        y_label = "最大可用车底数 (列)"
        include_il = bool(params.get("include_core_uniform_interleaving", True))
        xs = [round(0.4 + (1.4 * i) / max(1, nx - 1), 2) for i in range(nx)]
        base_fleet = int(raw_scen.get("service_plan", {}).get("fleet", {}).get("max_trains") or 22)
        f_lo = max(10, base_fleet - 6)
        f_hi = base_fleet + 4
        ys = sorted({int(round(f_lo + ((f_hi - f_lo) * j) / max(1, ny - 1))) for j in range(ny)})
        total = len(xs) * len(ys)
        short_pats = [p for p in raw_scen["service_plan"]["patterns"] if p["service_class"] == "short_turn"]
        core_stops = set(short_pats[0]["stops"]) if short_pats else set()
        for x in xs:
            for y in ys:
                d = deepcopy(raw_scen)
                d["service_plan"]["fleet"]["max_trains"] = y
                for blk in d.get("demand", {}).get("od_blocks", []):
                    is_core = blk["origin"] in core_stops and blk["dest"] in core_stops
                    if not is_core:
                        blk["rate"] = round(float(blk["rate"]) * x, 3)
                try:
                    sol = optimize_p3(
                        OperatingScenario.from_dict(d),
                        include_core_uniform_interleaving=include_il,
                    ).best
                    reg = sol.regime_label
                    obj = float(sol.mean_generalized)
                except Exception:
                    reg = "infeasible"
                    obj = float("nan")
                points.append({"x": x, "y": y, "regime": reg, "objective": None if obj != obj else round(obj, 3)})
                regime_counts[reg] = regime_counts.get(reg, 0) + 1
                if obj == obj and (best_obj is None or obj < best_obj):
                    best_obj = round(obj, 3)
                done += 1
                _emit_prog(done, best_obj)
    elif pt == "P6":
        x_label = "车上既有乘客数 (人)"
        y_label = "区间可追回余量 (min)"
        xs = [int(round(60 + (240 * i) / max(1, nx - 1))) for i in range(nx)]
        ys = [round((3.0 * j) / max(1, ny - 1), 2) for j in range(ny)]
        for x in xs:
            for y in ys:
                d = deepcopy(raw_scen)
                od = d.setdefault("demand", {}).setdefault("onboard_and_downstream", {})
                od["onboard_passengers"] = x
                od["recovery_budget"] = y
                try:
                    sol = optimize_p6(OperatingScenario.from_dict(d)).best
                    reg = sol.regime_label
                    obj = float(sol.expected_total_cost)
                except Exception:
                    reg = "infeasible"
                    obj = float("nan")
                points.append({"x": x, "y": y, "regime": reg, "objective": None if obj != obj else round(obj, 3)})
                regime_counts[reg] = regime_counts.get(reg, 0) + 1
                if obj == obj and (best_obj is None or obj < best_obj):
                    best_obj = round(obj, 3)
                done += 1
                _emit_prog(done, best_obj)
    else:
        # Generic P4/P5/P7/P0/P1 sweep over a single key scaling axis + resource axis
        x_label = "需求倍率"
        y_label = "资源/余量倍率"
        xs = [round(0.7 + (0.6 * i) / max(1, nx - 1), 2) for i in range(nx)]
        ys = [round(0.8 + (0.4 * j) / max(1, ny - 1), 2) for j in range(ny)]
        for x in xs:
            for y in ys:
                d = deepcopy(raw_scen)
                if pt == "P5":
                    base_c = float(d["optimization"]["constraints"]["maintenance_curfew"])
                    d["optimization"]["constraints"]["maintenance_curfew"] = round(base_c - 4 + 8 * (y - 0.8) / 0.4, 1)
                elif pt in ("P4", "P7") and d.get("service_plan", {}).get("fleet", {}).get("max_trains"):
                    base_f = int(d["service_plan"]["fleet"]["max_trains"])
                    d["service_plan"]["fleet"]["max_trains"] = max(4, int(round(base_f * y)))
                try:
                    res = _run_solve_task(f"{task_id}_sub", {"scenario": d, "options": {}}, _NullQueue())
                    opt = res["bundle"]["optimal"]
                    reg = str(opt.get("regime_label", "feasible"))
                    obj = float(
                        opt.get("mean_generalized")
                        or opt.get("net_score")
                        or opt.get("mean_wait")
                        or 0.0
                    )
                except Exception:
                    reg = "infeasible"
                    obj = float("nan")
                points.append({"x": x, "y": y, "regime": reg, "objective": None if obj != obj else round(obj, 3)})
                regime_counts[reg] = regime_counts.get(reg, 0) + 1
                if obj == obj and (best_obj is None or obj < best_obj):
                    best_obj = round(obj, 3)
                done += 1
                _emit_prog(done, best_obj)

    top_regime = max(regime_counts.items(), key=lambda kv: kv[1])[0] if regime_counts else "none"
    return {
        "task_id": task_id,
        "problem_type": pt,
        "x_label": x_label,
        "y_label": y_label,
        "points": points,
        "regime_counts": regime_counts,
        "dominant_regime": top_regime,
        "elapsed_ms": int((time.perf_counter() - t0) * 1000),
    }


class _NullQueue:
    def put(self, _item: Any) -> None:
        return None


def _worker_entry(task_id: str, kind: str, params: Dict[str, Any], event_queue: Any) -> None:
    """Top-level spawnable worker entry point."""
    try:
        if kind == "solve":
            result = _run_solve_task(task_id, params, event_queue)
        elif kind == "sweep":
            result = _run_sweep_task(task_id, params, event_queue)
        else:
            raise ValueError(f"未知后台任务类型: {kind}")
        event_queue.put(make_event("task.completed", {"task_id": task_id, "kind": kind, "result": result}))
    except Exception as exc:
        event_queue.put(
            make_event(
                "task.failed",
                {
                    "task_id": task_id,
                    "kind": kind,
                    "error": str(exc),
                    "traceback": traceback.format_exc(limit=4),
                },
            )
        )


class TaskManager:
    """Manages spawned background Python worker processes with non-blocking event polling and cancel."""

    def __init__(self) -> None:
        self._ctx = mp.get_context("spawn")
        self._tasks: Dict[str, Tuple[mp.Process, Any, str, bool]] = {}

    def _start(self, kind: str, params: Dict[str, Any]) -> str:
        task_id = f"{kind}_{uuid.uuid4().hex[:10]}"
        ev_q = self._ctx.Queue()
        proc = self._ctx.Process(target=_worker_entry, args=(task_id, kind, params, ev_q), daemon=True)
        proc.start()
        self._tasks[task_id] = (proc, ev_q, kind, False)
        return task_id

    def submit_solve(self, scenario: Dict[str, Any], options: Optional[Dict[str, Any]] = None) -> str:
        return self._start("solve", {"scenario": scenario, "options": options or {}})

    def submit_sweep(self, params: Dict[str, Any]) -> str:
        return self._start("sweep", params)

    def cancel(self, task_id: str) -> bool:
        rec = self._tasks.pop(task_id, None)
        if rec is None:
            return False
        proc, ev_q, kind, _ = rec
        if proc.is_alive():
            proc.terminate()
            proc.join(timeout=3.0)
            if proc.is_alive():
                proc.kill()
                proc.join(timeout=1.0)
        try:
            ev_q.close()
        except Exception:
            pass
        return True

    def poll_events(self) -> List[Dict[str, Any]]:
        """Drain queued worker events and detect unexpected worker crashes without blocking."""
        events: List[Dict[str, Any]] = []
        finished_ids: List[str] = []

        for task_id, (proc, ev_q, kind, terminal_seen) in list(self._tasks.items()):
            saw_terminal = terminal_seen
            while True:
                try:
                    ev = ev_q.get_nowait()
                except queue.Empty:
                    break
                except Exception:
                    break
                events.append(ev)
                if ev.get("event") in ("task.completed", "task.failed", "task.cancelled"):
                    saw_terminal = True

            if saw_terminal:
                if not proc.is_alive():
                    proc.join(timeout=0.5)
                    finished_ids.append(task_id)
                else:
                    self._tasks[task_id] = (proc, ev_q, kind, True)
            elif not proc.is_alive():
                # Process exited without sending terminal event -> crash isolation
                exit_code = proc.exitcode
                proc.join(timeout=0.5)
                events.append(
                    make_event(
                        "task.failed",
                        {
                            "task_id": task_id,
                            "kind": kind,
                            "error": f"后台计算进程异常退出 (exitcode={exit_code})",
                        },
                    )
                )
                finished_ids.append(task_id)

        for tid in finished_ids:
            rec = self._tasks.pop(tid, None)
            if rec is not None:
                try:
                    rec[1].close()
                except Exception:
                    pass
        return events

    def active_task_ids(self) -> List[str]:
        return list(self._tasks.keys())

    def shutdown(self) -> None:
        for tid in list(self._tasks.keys()):
            self.cancel(tid)
