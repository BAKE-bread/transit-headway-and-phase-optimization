"""JSON-RPC 2.0 v2 dispatcher and PySide6 QWebChannel bridge for Stage 4.5 Pro Workbench (CR-011)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from ..eval.cyclic_template import CyclicDispatchTemplate, expand_cyclic_template, inspect_rotations
from ..schema import OperatingScenario
from .exporter import VALID_EXPORT_FORMATS, export_deliverables
from .protocol import (
    DESKTOP_CAPABILITIES,
    ERR_INTERNAL,
    ERR_INVALID_PARAMS,
    ERR_INVALID_REQUEST,
    ERR_METHOD_NOT_FOUND,
    ERR_PARSE,
    ERR_TASK_NOT_FOUND,
    ERR_VALIDATION,
    make_error,
    make_event,
    make_response,
)
from .worker import TaskManager, run_eval_sync
from .workspace import open_workspace, save_workspace

MAX_PROJECT_FILE_BYTES = 8 * 1024 * 1024


class DesktopRpcCore:
    """Qt-independent JSON-RPC 2.0 v2 router (unit-testable headlessly)."""

    def __init__(
        self,
        task_manager: Optional[TaskManager] = None,
        *,
        catalog_path: Optional[Path] = None,
        open_file_dialog: Optional[Callable[[], Optional[str]]] = None,
        save_file_dialog: Optional[Callable[[str], Optional[str]]] = None,
        pick_dir_dialog: Optional[Callable[[str], Optional[str]]] = None,
        emit_event: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> None:
        self.tasks = task_manager or TaskManager()
        self._catalog_path = (
            catalog_path
            if catalog_path is not None
            else Path(__file__).resolve().parents[2] / "scenarios" / "benchmarks" / "bundles" / "web_catalog.json"
        )
        self._catalog_cache: Optional[Dict[str, Any]] = None
        self._open_file_dialog = open_file_dialog
        self._save_file_dialog = save_file_dialog
        self._pick_dir_dialog = pick_dir_dialog
        self._emit_event = emit_event

    def _load_catalog(self) -> Dict[str, Any]:
        if self._catalog_cache is None:
            if self._catalog_path.is_file():
                self._catalog_cache = json.loads(self._catalog_path.read_text(encoding="utf-8"))
            else:
                self._catalog_cache = {"scenarios": {}, "analyses": {}, "laws": {}}
        return self._catalog_cache

    def handle_json(self, payload_json: str) -> str:
        try:
            req = json.loads(payload_json)
        except Exception as exc:
            return json.dumps(make_error(None, ERR_PARSE, f"JSON 解析失败: {exc}"), ensure_ascii=False)
        resp = self.handle_request(req)
        return json.dumps(resp, ensure_ascii=False)

    def handle_request(self, req: Any) -> Dict[str, Any]:
        if not isinstance(req, dict):
            return make_error(None, ERR_INVALID_REQUEST, "请求必须为 JSON 对象")
        req_id = req.get("id")
        method = req.get("method")
        params = req.get("params") if isinstance(req.get("params"), dict) else {}
        if not isinstance(method, str) or not method:
            return make_error(req_id, ERR_INVALID_REQUEST, "缺少合法的 method 字段")

        try:
            if method == "system.getCapabilities":
                return make_response(req_id, DESKTOP_CAPABILITIES)

            if method == "scenario.validate":
                raw = params.get("scenario")
                if not isinstance(raw, dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "缺少 scenario 对象")
                try:
                    scen = OperatingScenario.from_dict(raw)
                    return make_response(
                        req_id,
                        {
                            "ok": True,
                            "id": scen.meta.id,
                            "problem_type": scen.meta.problem_type,
                            "stations": len(scen.infrastructure.stations),
                        },
                    )
                except Exception as exc:
                    return make_error(req_id, ERR_VALIDATION, f"场景校验失败: {exc}")

            if method == "eval.run":
                raw = params.get("scenario")
                draft = params.get("draft") or {}
                if not isinstance(raw, dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "eval.run 需要 scenario 对象")
                return make_response(
                    req_id,
                    run_eval_sync(
                        raw,
                        draft,
                        locks=params.get("locks"),
                        objective_profile=params.get("objective_profile"),
                    ),
                )

            if method == "plan.expand_template":
                raw = params.get("scenario")
                tpl_raw = params.get("template")
                if not isinstance(raw, dict) or not isinstance(tpl_raw, dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "plan.expand_template 需要 scenario 与 template")
                scen = OperatingScenario.from_dict(raw)
                tpl = CyclicDispatchTemplate.from_dict(tpl_raw)
                return make_response(req_id, expand_cyclic_template(scen, tpl))

            if method == "plan.enumerate_corridor":
                if not isinstance(params.get("scenario"), dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "plan.enumerate_corridor 需要 scenario")
                task_id = self.tasks.submit_enumerate_corridor(params)
                return make_response(req_id, {"task_id": task_id, "status": "running"})

            if method == "rotation.inspect":
                raw = params.get("scenario")
                draft = params.get("draft") or {}
                if not isinstance(raw, dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "rotation.inspect 需要 scenario")
                scen = OperatingScenario.from_dict(raw)
                pool_mode = str(params.get("pool_mode") or ("endpoint_pool" if draft.get("sharedPool") else "independent"))
                return make_response(req_id, inspect_rotations(scen, draft, pool_mode=pool_mode))

            if method == "solve.start":
                if not isinstance(params.get("scenario"), dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "solve.start 需要 scenario 对象")
                task_id = self.tasks.submit_solve(params)
                return make_response(req_id, {"task_id": task_id, "status": "running"})

            if method == "lab.listParameters":
                raw = params.get("scenario")
                if not isinstance(raw, dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "lab.listParameters 需要 scenario 对象")
                try:
                    from ..analysis.lab import list_lab_parameters
                except ImportError as exc:
                    return make_error(req_id, ERR_INTERNAL, f"参数实验台需要安装 numpy/scipy：{exc}")
                return make_response(req_id, list_lab_parameters(raw))

            if method == "lab.start":
                if not isinstance(params.get("scenario"), dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "lab.start 需要 scenario 对象")
                task_id = self.tasks.submit_lab(params)
                return make_response(req_id, {"task_id": task_id, "status": "running"})

            if method == "lab.resume":
                if not isinstance(params.get("scenario"), dict) or not params.get("checkpoint_path"):
                    return make_error(req_id, ERR_INVALID_PARAMS, "lab.resume 需要 scenario 与 checkpoint_path")
                resume_params = dict(params)
                resume_params.setdefault("execution", {})["checkpoint_path"] = params["checkpoint_path"]
                task_id = self.tasks.submit_lab(resume_params)
                return make_response(req_id, {"task_id": task_id, "status": "running"})

            if method == "sweep.start":
                if not isinstance(params.get("scenario"), dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "sweep.start 需要 scenario 对象")
                task_id = self.tasks.submit_sweep(params)
                return make_response(req_id, {"task_id": task_id, "status": "running"})

            if method == "task.cancel":
                task_id = str(params.get("task_id") or "")
                if not task_id:
                    return make_error(req_id, ERR_INVALID_PARAMS, "缺少 task_id")
                cancelled, partial = self.tasks.cancel(task_id)
                if not cancelled:
                    return make_error(req_id, ERR_TASK_NOT_FOUND, f"未找到运行中的任务 {task_id}")
                ev_payload = partial if isinstance(partial, dict) else {"task_id": task_id}
                if self._emit_event is not None:
                    self._emit_event(make_event("task.cancelled", ev_payload))
                return make_response(req_id, {"task_id": task_id, "cancelled": True, "partial": partial})

            if method == "bundle.list":
                cat = self._load_catalog()
                items = [
                    {
                        "id": sid,
                        "problem_type": b["scenario"]["meta"]["problem_type"],
                        "topology": b["scenario"]["infrastructure"]["topology_type"],
                        "mode": b["scenario"]["timetable"]["mode"],
                        "summary": b["scenario"]["meta"].get("summary", sid),
                    }
                    for sid, b in cat.get("scenarios", {}).items()
                ]
                return make_response(req_id, {"bundles": items})

            if method == "bundle.load":
                sid = str(params.get("id") or "")
                cat = self._load_catalog()
                bundle = cat.get("scenarios", {}).get(sid)
                if bundle is None:
                    return make_error(req_id, ERR_INVALID_PARAMS, f"未找到基准算例 {sid}")
                return make_response(req_id, bundle)

            if method == "project.open":
                chosen = params.get("path")
                mode = str(params.get("mode") or "file")
                if not chosen:
                    if mode == "dir" and self._pick_dir_dialog is not None:
                        chosen = self._pick_dir_dialog("打开 .topt 工程目录")
                    elif self._open_file_dialog is not None:
                        chosen = self._open_file_dialog()
                if not chosen:
                    return make_response(req_id, {"canceled": True})
                opened = open_workspace(Path(str(chosen)))
                if opened["format"] == "legacy_json":
                    return make_response(req_id, {"canceled": False, "format": "legacy_json", "path": opened["path"], "payload": opened["payload"]})
                return make_response(req_id, {"canceled": False, "format": opened["format"], "path": opened["path"], "workspace": opened["workspace"]})

            if method == "project.save":
                payload = params.get("payload")
                if payload is None:
                    return make_error(req_id, ERR_INVALID_PARAMS, "缺少待保存的 payload")
                suggested = str(params.get("suggested_name") or "transit_plan.topt.json")
                chosen = params.get("path")
                mode = str(params.get("mode") or "file")
                if not chosen:
                    if mode == "dir" and self._pick_dir_dialog is not None:
                        chosen = self._pick_dir_dialog("选择 .topt 工程保存目录")
                    elif self._save_file_dialog is not None:
                        chosen = self._save_file_dialog(suggested)
                if not chosen:
                    return make_response(req_id, {"canceled": True})
                saved = save_workspace(Path(str(chosen)), payload)
                return make_response(req_id, {"canceled": False, **saved})

            if method == "export.deliverables":
                variants = params.get("variants") or []
                formats = params.get("formats") or list(VALID_EXPORT_FORMATS)
                unknown = [f for f in formats if f not in VALID_EXPORT_FORMATS]
                if not formats or unknown:
                    return make_error(
                        req_id,
                        ERR_INVALID_PARAMS,
                        f"不支持的导出格式标识: {', '.join(unknown) if unknown else '(空)'}（有效标识: {', '.join(VALID_EXPORT_FORMATS)}）",
                    )
                out_dir = params.get("output_dir")
                if not out_dir:
                    if self._pick_dir_dialog is None:
                        return make_response(req_id, {"canceled": True})
                    out_dir = self._pick_dir_dialog("选择工程交付物导出目录")
                if not out_dir:
                    return make_response(req_id, {"canceled": True})
                res = export_deliverables(output_dir=Path(str(out_dir)), variants=variants, formats=formats)
                return make_response(req_id, {"canceled": False, **res})

            return make_error(req_id, ERR_METHOD_NOT_FOUND, f"未知 RPC 方法: {method}")
        except Exception as exc:
            return make_error(req_id, ERR_INTERNAL, str(exc))

    def shutdown(self) -> None:
        self.tasks.shutdown()


def create_qt_bridge(parent_widget=None):
    """Instantiate the PySide6 QObject QWebChannel bridge bound to DesktopRpcCore."""
    from PySide6.QtCore import QObject, QTimer, Signal, Slot
    from PySide6.QtWidgets import QFileDialog

    class DesktopBridge(QObject):
        eventEmitted = Signal(str)

        def __init__(self, parent=None) -> None:
            super().__init__(parent)
            self._parent_widget = parent
            self._core = DesktopRpcCore(
                open_file_dialog=self._pick_open_file,
                save_file_dialog=self._pick_save_file,
                pick_dir_dialog=self._pick_dir,
                emit_event=self._emit_dict,
            )
            self._poll_timer = QTimer(self)
            self._poll_timer.setInterval(50)
            self._poll_timer.timeout.connect(self._pump_worker_events)
            self._poll_timer.start()

        def _emit_dict(self, ev: Dict[str, Any]) -> None:
            self.eventEmitted.emit(json.dumps(ev, ensure_ascii=False))

        def _pick_open_file(self) -> Optional[str]:
            path, _ = QFileDialog.getOpenFileName(
                self._parent_widget,
                "打开工程或方案 JSON",
                str(Path.cwd()),
                "工程与方案 (*.topt.json *.json);;所有文件 (*.*)",
            )
            return path or None

        def _pick_save_file(self, suggested: str) -> Optional[str]:
            path, _ = QFileDialog.getSaveFileName(
                self._parent_widget,
                "保存工程或方案 JSON",
                str(Path.cwd() / suggested),
                "工程与方案 (*.topt.json *.json);;所有文件 (*.*)",
            )
            return path or None

        def _pick_dir(self, title: str) -> Optional[str]:
            path = QFileDialog.getExistingDirectory(self._parent_widget, title, str(Path.cwd()))
            return path or None

        def _pump_worker_events(self) -> None:
            for ev in self._core.tasks.poll_events():
                self._emit_dict(ev)

        @Slot(str, result=str)
        def dispatch(self, payload_json: str) -> str:
            return self._core.handle_json(payload_json)

        def shutdown(self) -> None:
            self._poll_timer.stop()
            self._core.shutdown()

    return DesktopBridge(parent_widget)
