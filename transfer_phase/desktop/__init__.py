"""Desktop workbench package (PySide6 + QtWebEngine + local Python solver process)."""

from __future__ import annotations

from .protocol import APP_VERSION, DESKTOP_CAPABILITIES, make_error, make_event, make_response
from .worker import TaskManager, run_eval_sync

__all__ = [
    "APP_VERSION",
    "DESKTOP_CAPABILITIES",
    "TaskManager",
    "make_error",
    "make_event",
    "make_response",
    "run_eval_sync",
]
