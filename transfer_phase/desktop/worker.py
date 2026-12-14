"""Independent Python worker process manager (multiprocessing spawn) for Stage 4.5 Pro Workbench.

Zero Qt imports so spawned worker processes stay fast, isolated, and testable headlessly.
Supports graceful mp.Event cancellation with partial_result + checkpoint_path preservation.
"""

from __future__ import annotations

import multiprocessing as mp
import queue
import time
import traceback
from typing import Any, Dict, List, Mapping, Optional, Tuple
import uuid

from ..eval.cyclic_template import enumerate_corridor_plans
from ..schema import OperatingScenario
from ..solvers.constrained import run_eval_v2, solve_v2
from .protocol import make_event


def run_eval_sync(
    scenario_dict: Dict[str, Any],
    draft: Mapping[str, Any],
    *,
    locks: Optional[Mapping[str, Any]] = None,
    objective_profile: Optional[Mapping[str, Any]] = None,
) -> Dict[str, Any]:
    """Run immediate exact Python evaluation across P0-P7 (preserves backward result keys)."""
    res = run_eval_v2(scenario_dict, draft, locks=locks, objective_profile=objective_profile)
    # Also attach P3 compatibility alias `result.overlap_cv_fwd` for existing Stage 4 tests
    if res["problem_type"] == "P3":
        res["result"] = {
            "overlap_cv_fwd": res["metrics"].get("cv_fwd", 0.0),
            "overlap_cv_bwd": res["metrics"].get("cv_bwd", 0.0),
            "mean_generalized": res["metrics"].get("mean_generalized", 0.0),
            "fleet_active": res["metrics"].get("fleet_active", 0),
        }
    return res


def _worker_entry(task_id: str, kind: str, params: Dict[str, Any], event_queue: Any, cancel_event: Any) -> None:
    """Top-level Windows-spawnable worker entry point."""
    t0 = time.perf_counter()
    try:
        if kind == "solve":
            def _solve_prog(done: int, total: int, message: str, best_obj: Optional[float]) -> None:
                payload: Dict[str, Any] = {
                    "task_id": task_id,
                    "completed": done,
                    "total": total,
                    "pct": round(100.0 * done / max(1, total), 1),
                    "elapsed_ms": int((time.perf_counter() - t0) * 1000),
                    "message": message,
                }
                if best_obj is not None:
                    payload["best_objective"] = best_obj
                event_queue.put(make_event("task.progress", payload))

            res = solve_v2(params, progress_cb=_solve_prog, cancel_check=cancel_event.is_set)
            # Attach backward-compatible `bundle.optimal` alias if legacy callers inspect it
            if res.get("candidates"):
                res["bundle"] = {"optimal": res["candidates"][0]["draft"], "scenario": params.get("scenario")}
            if cancel_event.is_set():
                event_queue.put(make_event("task.cancelled", {"task_id": task_id, "kind": kind, "partial_result": res}))
            else:
                event_queue.put(make_event("task.completed", {"task_id": task_id, "kind": kind, "result": res}))

        elif kind in ("lab", "sweep"):
            try:
                from ..analysis.lab import run_lab_experiment
            except ImportError as exc:
                raise RuntimeError(
                    f"参数实验台需要安装可选分析依赖（numpy/scipy）：{exc}。请运行 pip install -e \".[desktop]\""
                ) from exc

            def _lab_prog(info: Dict[str, Any]) -> None:
                event_queue.put(make_event("task.progress", {"task_id": task_id, **info}))

            res = run_lab_experiment(params, progress_cb=_lab_prog, cancel_event=cancel_event)
            res["task_id"] = task_id
            if res.get("cancelled"):
                event_queue.put(
                    make_event(
                        "task.cancelled",
                        {
                            "task_id": task_id,
                            "kind": kind,
                            "partial_result": res,
                            "checkpoint_path": res.get("checkpoint_path"),
                        },
                    )
                )
            else:
                event_queue.put(make_event("task.completed", {"task_id": task_id, "kind": kind, "result": res}))

        elif kind == "enumerate_corridor":
            event_queue.put(
                make_event(
                    "task.progress",
                    {"task_id": task_id, "completed": 1, "total": 2, "pct": 40.0, "elapsed_ms": 0, "message": "正在按区段标准枚举非同构序列…"},
                )
            )
            scen = OperatingScenario.from_dict(params["scenario"])
            res = enumerate_corridor_plans(
                scen,
                corridor_rules=params.get("corridor_rules") or [],
                cycle_candidates=params.get("cycle_candidates") or (12, 15, 18, 20, 24),
                max_patterns=int(params.get("max_patterns", 4)),
                max_slots=int(params.get("max_slots", 8)),
                max_results=int(params.get("max_results", 16)),
            )
            res["task_id"] = task_id
            event_queue.put(make_event("task.completed", {"task_id": task_id, "kind": kind, "result": res}))
        else:
            raise ValueError(f"未知后台任务类型: {kind}")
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
    """Manages spawned background Python worker processes with graceful cancel & non-blocking event polling."""

    def __init__(self) -> None:
        self._ctx = mp.get_context("spawn")
        # task_id -> (proc, event_queue, cancel_event, kind, terminal_seen)
        self._tasks: Dict[str, Tuple[mp.Process, Any, Any, str, bool]] = {}

    def _start(self, kind: str, params: Dict[str, Any]) -> str:
        task_id = f"{kind}_{uuid.uuid4().hex[:10]}"
        ev_q = self._ctx.Queue()
        cancel_ev = self._ctx.Event()
        proc = self._ctx.Process(target=_worker_entry, args=(task_id, kind, params, ev_q, cancel_ev), daemon=True)
        proc.start()
        self._tasks[task_id] = (proc, ev_q, cancel_ev, kind, False)
        return task_id

    def submit_solve(self, request_params: Dict[str, Any], options: Optional[Dict[str, Any]] = None) -> str:
        payload = dict(request_params)
        if options:
            payload.setdefault("options", options)
        return self._start("solve", payload)

    def submit_lab(self, params: Dict[str, Any], *, kind: str = "lab") -> str:
        return self._start(kind, params)

    def submit_sweep(self, params: Dict[str, Any]) -> str:
        """Backward-compatible adapter mapping legacy sweep.start -> lab sweep_2d."""
        adapted = {
            "experiment_type": "sweep_2d",
            "scenario": params.get("scenario"),
            "working_draft": params.get("working_draft") or {},
            "inherit_locks": False,
            "config": {
                "x_steps": int(params.get("x_steps", 5)),
                "y_steps": int(params.get("y_steps", 5)),
            },
            "execution": params.get("execution") or {},
        }
        return self._start("sweep", adapted)

    def submit_enumerate_corridor(self, params: Dict[str, Any]) -> str:
        return self._start("enumerate_corridor", params)

    def cancel(self, task_id: str) -> Tuple[bool, Optional[Dict[str, Any]]]:
        rec = self._tasks.pop(task_id, None)
        if rec is None:
            return False, None
        proc, ev_q, cancel_ev, _kind, _ = rec
        partial: Optional[Dict[str, Any]] = None
        if proc.is_alive():
            # Graceful cancel signal first (gives lab worker time to flush JSONL checkpoint)
            cancel_ev.set()
            proc.join(timeout=1.5)
            # Drain any partial cancelled event emitted during graceful stop
            while True:
                try:
                    ev = ev_q.get_nowait()
                    if ev.get("event") == "task.cancelled":
                        partial = ev.get("payload")
                except Exception:
                    break
            if proc.is_alive():
                proc.terminate()
                proc.join(timeout=2.0)
                if proc.is_alive():
                    proc.kill()
                    proc.join(timeout=1.0)
        try:
            ev_q.close()
        except Exception:
            pass
        return True, partial

    def poll_events(self) -> List[Dict[str, Any]]:
        events: List[Dict[str, Any]] = []
        finished_ids: List[str] = []

        for task_id, (proc, ev_q, cancel_ev, kind, terminal_seen) in list(self._tasks.items()):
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
                    self._tasks[task_id] = (proc, ev_q, cancel_ev, kind, True)
            elif not proc.is_alive():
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
