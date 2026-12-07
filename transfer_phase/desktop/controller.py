"""JSON-RPC 2.0 dispatcher and PySide6 QWebChannel bridge for Stage 4 desktop edition."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from ..schema import OperatingScenario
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

MAX_PROJECT_FILE_BYTES = 2 * 1024 * 1024


class DesktopRpcCore:
    """Qt-independent JSON-RPC 2.0 router so all bridge logic is directly unit-testable."""

    def __init__(
        self,
        task_manager: Optional[TaskManager] = None,
        *,
        catalog_path: Optional[Path] = None,
        open_file_dialog: Optional[Callable[[], Optional[str]]] = None,
        save_file_dialog: Optional[Callable[[str], Optional[str]]] = None,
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
                return make_response(req_id, run_eval_sync(raw, draft))

            if method == "solve.start":
                raw = params.get("scenario")
                options = params.get("options") or {}
                if not isinstance(raw, dict):
                    return make_error(req_id, ERR_INVALID_PARAMS, "solve.start 需要 scenario 对象")
                task_id = self.tasks.submit_solve(raw, options)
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
                cancelled = self.tasks.cancel(task_id)
                if not cancelled:
                    return make_error(req_id, ERR_TASK_NOT_FOUND, f"未找到运行中的任务 {task_id}")
                ev = make_event("task.cancelled", {"task_id": task_id})
                if self._emit_event is not None:
                    self._emit_event(ev)
                return make_response(req_id, {"task_id": task_id, "cancelled": True})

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
                if not chosen:
                    if self._open_file_dialog is None:
                        return make_response(req_id, {"canceled": True})
                    chosen = self._open_file_dialog()
                if not chosen:
                    return make_response(req_id, {"canceled": True})
                p = Path(str(chosen))
                if not p.is_file():
                    return make_error(req_id, ERR_INVALID_PARAMS, f"文件不存在: {p}")
                if p.stat().st_size > MAX_PROJECT_FILE_BYTES:
                    return make_error(req_id, ERR_VALIDATION, "工程文件超过 2 MB 安全上限")
                payload = json.loads(p.read_text(encoding="utf-8"))
                return make_response(req_id, {"canceled": False, "path": str(p), "payload": payload})

            if method == "project.save":
                payload = params.get("payload")
                if payload is None:
                    return make_error(req_id, ERR_INVALID_PARAMS, "缺少待保存的 payload")
                suggested = str(params.get("suggested_name") or "transit_plan.json")
                chosen = params.get("path")
                if not chosen:
                    if self._save_file_dialog is None:
                        return make_response(req_id, {"canceled": True})
                    chosen = self._save_file_dialog(suggested)
                if not chosen:
                    return make_response(req_id, {"canceled": True})
                p = Path(str(chosen))
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                return make_response(req_id, {"canceled": False, "path": str(p)})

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
                "打开线路方案 JSON",
                str(Path.cwd()),
                "JSON 方案文件 (*.json);;所有文件 (*.*)",
            )
            return path or None

        def _pick_save_file(self, suggested: str) -> Optional[str]:
            path, _ = QFileDialog.getSaveFileName(
                self._parent_widget,
                "保存当前方案 JSON",
                str(Path.cwd() / suggested),
                "JSON 方案文件 (*.json);;所有文件 (*.*)",
            )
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
