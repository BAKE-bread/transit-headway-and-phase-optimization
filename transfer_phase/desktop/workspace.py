"""Multi-variant .topt/ directory workspace manager with per-variant scenario revisions (CR-011 / review-5.md)."""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional
import uuid

MAX_SINGLE_JSON_BYTES = 8 * 1024 * 1024


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _scenario_hash(scenario: Mapping[str, Any]) -> str:
    raw = json.dumps(scenario, sort_keys=True, ensure_ascii=False)
    return f"scen_{hashlib.sha256(raw.encode('utf-8')).hexdigest()[:12]}"


def _ensure_dirs(root: Path) -> None:
    for sub in ("scenarios", "variants", "solve_runs", "experiments", "cache"):
        (root / sub).mkdir(parents=True, exist_ok=True)


def _write_scenario_rev(root: Path, scenario: Mapping[str, Any]) -> str:
    rev_id = _scenario_hash(scenario)
    target = root / "scenarios" / f"{rev_id}.json"
    if not target.exists():
        target.write_text(json.dumps(scenario, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return rev_id


def save_workspace(root_path: Path, payload: Mapping[str, Any]) -> Dict[str, Any]:
    """Persist a full multi-variant workspace into a .topt/ directory (or single .json if suffix is .json)."""
    p = root_path.resolve()
    if p.suffix.lower() == ".json":
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return {"path": str(p), "format": "single_json"}

    # Directory .topt/ workspace
    _ensure_dirs(p)
    base_scen = payload.get("base_scenario") or payload.get("scenario")
    if isinstance(base_scen, Mapping):
        (p / "base_scenario.json").write_text(json.dumps(base_scen, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        base_rev = _write_scenario_rev(p, base_scen)
    else:
        base_rev = ""

    variants_in = payload.get("variants") or []
    variant_ids: List[str] = []
    for raw_v in variants_in:
        if not isinstance(raw_v, Mapping):
            continue
        vid = str(raw_v.get("id") or f"var_{uuid.uuid4().hex[:6]}")
        variant_ids.append(vid)
        v_scen = raw_v.get("scenario")
        scen_ref = _write_scenario_rev(p, v_scen) if isinstance(v_scen, Mapping) else str(raw_v.get("scenario_ref") or base_rev)
        rec = {
            "id": vid,
            "name": str(raw_v.get("name") or vid),
            "revision": int(raw_v.get("revision") or 1),
            "scenario_ref": scen_ref,
            "tags": list(raw_v.get("tags") or []),
            "notes": str(raw_v.get("notes") or ""),
            "archived": bool(raw_v.get("archived", False)),
            "draft": raw_v.get("draft") or {},
            "locks": raw_v.get("locks") or {},
            "objective_profile": raw_v.get("objective_profile"),
            "eval_snapshot": raw_v.get("eval_snapshot"),
            "parent_id": raw_v.get("parent_id"),
            "created_at": str(raw_v.get("created_at") or _now_iso()),
            "updated_at": _now_iso(),
        }
        (p / "variants" / f"{vid}.json").write_text(json.dumps(rec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Persist solve runs if supplied
    for run in payload.get("solve_runs") or []:
        if isinstance(run, Mapping) and run.get("run_id"):
            rid = str(run["run_id"])
            (p / "solve_runs" / f"{rid}.json").write_text(json.dumps(run, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Persist experiments if supplied
    for exp in payload.get("experiments") or []:
        if isinstance(exp, Mapping) and exp.get("experiment_id"):
            eid = str(exp["experiment_id"])
            (p / "experiments" / f"{eid}.result.json").write_text(json.dumps(exp, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    ws_meta = {
        "schema_version": "2.0",
        "workspace_name": str(payload.get("workspace_name") or p.name),
        "active_variant_id": str(payload.get("active_variant_id") or (variant_ids[0] if variant_ids else "var_baseline")),
        "baseline_variant_id": str(payload.get("baseline_variant_id") or (variant_ids[0] if variant_ids else "var_baseline")),
        "variant_order": variant_ids,
        "updated_at": _now_iso(),
    }
    (p / "workspace.json").write_text(json.dumps(ws_meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {"path": str(p), "format": "topt_dir", "variant_count": len(variant_ids)}


def open_workspace(target_path: Path) -> Dict[str, Any]:
    """Open either a .topt/ directory workspace OR a backward-compatible single-file .json."""
    p = target_path.resolve()
    if p.is_file():
        if p.stat().st_size > MAX_SINGLE_JSON_BYTES:
            raise ValueError("工程文件超过 8 MB 安全上限")
        raw = json.loads(p.read_text(encoding="utf-8"))
        # If it is already a portable .topt.json workspace, pass through
        if isinstance(raw, dict) and raw.get("schema_version") == "2.0" and isinstance(raw.get("variants"), list):
            return {"format": "topt_json", "path": str(p), "workspace": raw}
        # Legacy single {scenario, draft} or raw OperatingScenario
        return {"format": "legacy_json", "path": str(p), "payload": raw}

    if not p.is_dir() or not (p / "workspace.json").is_file():
        raise ValueError(f"未找到合法的 .topt 工程目录（缺少 workspace.json）: {p}")

    meta = json.loads((p / "workspace.json").read_text(encoding="utf-8"))
    base_scen = (
        json.loads((p / "base_scenario.json").read_text(encoding="utf-8"))
        if (p / "base_scenario.json").is_file()
        else None
    )

    scen_cache: Dict[str, Dict[str, Any]] = {}
    if (p / "scenarios").is_dir():
        for sf in (p / "scenarios").glob("*.json"):
            scen_cache[sf.stem] = json.loads(sf.read_text(encoding="utf-8"))

    variants: List[Dict[str, Any]] = []
    v_by_id: Dict[str, Dict[str, Any]] = {}
    if (p / "variants").is_dir():
        for vf in sorted((p / "variants").glob("*.json")):
            vrec = json.loads(vf.read_text(encoding="utf-8"))
            sref = vrec.get("scenario_ref")
            vrec["scenario"] = scen_cache.get(sref, base_scen)
            v_by_id[vrec["id"]] = vrec

    ordered_ids = meta.get("variant_order") or list(v_by_id.keys())
    for vid in ordered_ids:
        if vid in v_by_id:
            variants.append(v_by_id.pop(vid))
    variants.extend(v_by_id.values())

    solve_runs: List[Dict[str, Any]] = []
    if (p / "solve_runs").is_dir():
        for rf in sorted((p / "solve_runs").glob("*.json")):
            solve_runs.append(json.loads(rf.read_text(encoding="utf-8")))

    experiments: List[Dict[str, Any]] = []
    if (p / "experiments").is_dir():
        for ef in sorted((p / "experiments").glob("*.result.json")):
            experiments.append(json.loads(ef.read_text(encoding="utf-8")))

    return {
        "format": "topt_dir",
        "path": str(p),
        "workspace": {
            **meta,
            "base_scenario": base_scen,
            "variants": variants,
            "solve_runs": solve_runs,
            "experiments": experiments,
        },
    }
