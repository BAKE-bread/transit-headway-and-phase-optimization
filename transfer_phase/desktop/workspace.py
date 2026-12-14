"""Multi-variant .topt/ directory workspace manager with atomic commits & strict revision integrity (CR-011 / C12)."""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
from typing import Any, Dict, List, Mapping
import uuid

MAX_SINGLE_JSON_BYTES = 8 * 1024 * 1024


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _scenario_hash(scenario: Mapping[str, Any]) -> str:
    raw = json.dumps(scenario, sort_keys=True, ensure_ascii=False)
    return f"scen_{hashlib.sha256(raw.encode('utf-8')).hexdigest()[:12]}"


def _atomic_write_json(target: Path, data: Any) -> None:
    """Write JSON to a sibling temporary file and atomically swap into place via os.replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, target)
    except Exception:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
        raise


def _ensure_dirs(root: Path) -> None:
    for sub in ("scenarios", "variants", "solve_runs", "experiments", "cache"):
        (root / sub).mkdir(parents=True, exist_ok=True)


def _write_scenario_rev(root: Path, scenario: Mapping[str, Any]) -> str:
    rev_id = _scenario_hash(scenario)
    target = root / "scenarios" / f"{rev_id}.json"
    if not target.exists():
        _atomic_write_json(target, scenario)
    return rev_id


def save_workspace(root_path: Path, payload: Mapping[str, Any]) -> Dict[str, Any]:
    """Persist a full multi-variant workspace atomically into a .topt/ directory or portable .topt.json."""
    p = root_path.resolve()
    if p.suffix.lower() == ".json":
        _atomic_write_json(p, payload)
        return {"path": str(p), "format": "single_json"}

    # Pre-validate variants & scenarios BEFORE touching disk (C12)
    base_scen = payload.get("base_scenario") or payload.get("scenario")
    variants_in = payload.get("variants") or []
    seen_ids: set[str] = set()
    prepared_variants: List[Dict[str, Any]] = []
    for raw_v in variants_in:
        if not isinstance(raw_v, Mapping):
            continue
        vid = str(raw_v.get("id") or f"var_{uuid.uuid4().hex[:6]}").strip()
        if not vid or "/" in vid or "\\" in vid or ".." in vid:
            raise ValueError(f"非法变体标识: {vid!r}")
        if vid in seen_ids:
            raise ValueError(f"存在重复变体标识: {vid}")
        seen_ids.add(vid)
        v_scen = raw_v.get("scenario")
        if not isinstance(v_scen, Mapping) and not isinstance(base_scen, Mapping) and not raw_v.get("scenario_ref"):
            raise ValueError(f"变体 {vid} 缺少合法的场景定义")
        prepared_variants.append(dict(raw_v, id=vid))

    _ensure_dirs(p)
    base_rev = ""
    if isinstance(base_scen, Mapping):
        _atomic_write_json(p / "base_scenario.json", base_scen)
        base_rev = _write_scenario_rev(p, base_scen)

    variant_ids: List[str] = []
    for raw_v in prepared_variants:
        vid = raw_v["id"]
        variant_ids.append(vid)
        v_scen = raw_v.get("scenario")
        scen_ref = _write_scenario_rev(p, v_scen) if isinstance(v_scen, Mapping) else str(raw_v.get("scenario_ref") or base_rev)
        if scen_ref and not (p / "scenarios" / f"{scen_ref}.json").is_file():
            raise ValueError(f"变体 {vid} 引用的场景修订 scenarios/{scen_ref}.json 不存在，已中止写入")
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
        _atomic_write_json(p / "variants" / f"{vid}.json", rec)

    # Persist solve runs & experiments atomically before flipping manifest
    for run in payload.get("solve_runs") or []:
        if isinstance(run, Mapping) and run.get("run_id"):
            rid = str(run["run_id"])
            _atomic_write_json(p / "solve_runs" / f"{rid}.json", run)

    for exp in payload.get("experiments") or []:
        if isinstance(exp, Mapping) and exp.get("experiment_id"):
            eid = str(exp["experiment_id"])
            _atomic_write_json(p / "experiments" / f"{eid}.result.json", exp)

    # Commit manifest LAST via atomic replace so interrupted writes never corrupt previous committed state!
    ws_meta = {
        "schema_version": "2.0",
        "workspace_name": str(payload.get("workspace_name") or p.name),
        "active_variant_id": str(payload.get("active_variant_id") or (variant_ids[0] if variant_ids else "var_baseline")),
        "baseline_variant_id": str(payload.get("baseline_variant_id") or (variant_ids[0] if variant_ids else "var_baseline")),
        "variant_order": variant_ids,
        "commit_id": uuid.uuid4().hex[:10],
        "updated_at": _now_iso(),
    }
    _atomic_write_json(p / "workspace.json", ws_meta)
    return {"path": str(p), "format": "topt_dir", "variant_count": len(variant_ids), "commit_id": ws_meta["commit_id"]}


def open_workspace(target_path: Path) -> Dict[str, Any]:
    """Open either a .topt/ directory workspace OR a backward-compatible single-file .json."""
    p = target_path.resolve()
    if p.is_file():
        if p.stat().st_size > MAX_SINGLE_JSON_BYTES:
            raise ValueError("工程文件超过 8 MB 安全上限")
        raw = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and raw.get("schema_version") == "2.0" and isinstance(raw.get("variants"), list):
            return {"format": "topt_json", "path": str(p), "workspace": raw}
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
            vid = str(vrec.get("id") or vf.stem)
            sref = vrec.get("scenario_ref")
            if sref:
                if sref not in scen_cache:
                    # C12: NEVER silently substitute base_scenario when an explicit scenario_ref is missing!
                    raise ValueError(
                        f"工程「{p.name}」的变体「{vid}」缺少引用的场景修订文件 scenarios/{sref}.json，无法安全恢复"
                    )
                vrec["scenario"] = scen_cache[sref]
            elif base_scen is not None:
                vrec["scenario"] = base_scen
            else:
                raise ValueError(f"工程「{p.name}」的变体「{vid}」既无 scenario_ref 也无 base_scenario.json")
            v_by_id[vid] = vrec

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
