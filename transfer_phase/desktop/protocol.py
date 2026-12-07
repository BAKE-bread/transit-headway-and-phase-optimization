"""JSON-RPC 2.0 protocol helpers and capability descriptors for the Stage 4 desktop bridge."""

from __future__ import annotations

from typing import Any, Dict, Optional

APP_VERSION = "0.5.0"

DESKTOP_CAPABILITIES: Dict[str, Any] = {
    "runtime": "desktop",
    "features": {
        "live_milp": True,
        "custom_sweep": True,
        "project_dir": True,
        "native_dialogs": True,
        "advanced_interleaving": True,
    },
    "version": APP_VERSION,
}

# Standard JSON-RPC 2.0 error codes
ERR_PARSE = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL = -32603
ERR_VALIDATION = -32001
ERR_TASK_NOT_FOUND = -32002


def make_response(req_id: Any, result: Any) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def make_error(req_id: Any, code: int, message: str, data: Optional[Any] = None) -> Dict[str, Any]:
    err: Dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": err}


def make_event(event: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "event": event, "payload": payload}
