"""Stage 4.5 Parametric Lab: dynamic parameter registry, 1D/2D/What-If/Sobol/Rule-Refit & JSONL checkpoints."""

from __future__ import annotations

from copy import deepcopy
import hashlib
import json
from pathlib import Path
import tempfile
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple
import uuid

import numpy as np

from ..schema import OperatingScenario, parse_time
from ..solvers.constrained import ObjectiveProfile, solve_v2
from .rules import SweepPoint, extract_rule_cards
from .sampling import ParameterAxis, latin_hypercube, saltelli_sobol_design
from .sensitivity import compute_sobol_indices


def _num(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    try:
        return float(parse_time(val))
    except Exception:
        return default


def list_lab_parameters(scenario_dict: Mapping[str, Any]) -> Dict[str, Any]:
    """Return dynamic scannable parameter descriptors for the given OperatingScenario."""
    pt = str(scenario_dict.get("meta", {}).get("problem_type") or "")
    fleet_max = int(round(_num(scenario_dict.get("service_plan", {}).get("fleet", {}).get("max_trains"), 22)))
    w_wait = _num(scenario_dict.get("optimization", {}).get("weights", {}).get("wait"), 1.5)
    xfer_pen = _num(scenario_dict.get("optimization", {}).get("weights", {}).get("transfer_penalty"), 3.0)
    aware = _num(scenario_dict.get("behavior", {}).get("arrival", {}).get("aware_share"), 0.0)

    params: List[Dict[str, Any]] = [
        {"key": "demand_scale", "label": "全线客流倍率", "category": "需求", "unit": "×", "default_min": 0.6, "default_max": 1.6, "current_value": 1.0},
        {"key": "w_wait", "label": "候车时间权重 α_w", "category": "目标权重", "unit": "", "default_min": 1.0, "default_max": 3.0, "current_value": w_wait},
        {"key": "aware_share", "label": "按时刻表到达比例 q_aware", "category": "行为层 B", "unit": "", "default_min": 0.0, "default_max": 0.8, "current_value": aware},
        {"key": "fleet_shadow_cost", "label": "车底影子成本 μ_fleet", "category": "目标权重", "unit": "min/列", "default_min": 0.0, "default_max": 0.6, "current_value": 0.0},
    ]

    if pt in ("P1", "P2", "P3", "P4", "P7"):
        params.insert(
            0,
            {
                "key": "fleet_max",
                "label": "最大可用车底数",
                "category": "资源约束",
                "unit": "列",
                "value_type": "int",
                "default_min": max(8, fleet_max - 6),
                "default_max": fleet_max + 6,
                "current_value": fleet_max,
            },
        )
    if pt == "P2":
        params.insert(0, {"key": "p2_main_headway", "label": "主线发车间隔 h_A", "category": "排班参数", "unit": "min", "default_min": 6.0, "default_max": 20.0, "current_value": 10.0})
        params.insert(1, {"key": "p2_transfer_weight_scale", "label": "换乘权重倍率", "category": "需求", "unit": "×", "default_min": 0.5, "default_max": 2.5, "current_value": 1.0})
        default_2d = ("p2_main_headway", "p2_transfer_weight_scale")
    elif pt == "P3":
        params.insert(0, {"key": "p3_outer_demand_scale", "label": "外围客流倍率 (η_q 缩放)", "category": "无量纲/需求", "unit": "×", "default_min": 0.4, "default_max": 1.8, "current_value": 1.0})
        params.append({"key": "transfer_penalty", "label": "中途换乘等效惩罚", "category": "目标权重", "unit": "min", "default_min": 0.0, "default_max": 6.0, "current_value": xfer_pen})
        default_2d = ("p3_outer_demand_scale", "fleet_max")
    elif pt == "P4":
        params.insert(0, {"key": "p4_branch_ratio_scale", "label": "主/辅支线需求比 β 倍率", "category": "无量纲/需求", "unit": "×", "default_min": 0.5, "default_max": 2.0, "current_value": 1.0})
        params.append({"key": "transfer_penalty", "label": "分叉换乘惩罚", "category": "目标权重", "unit": "min", "default_min": 0.0, "default_max": 6.0, "current_value": xfer_pen})
        default_2d = ("p4_branch_ratio_scale", "fleet_max")
    elif pt == "P5":
        curfew = _num(scenario_dict.get("optimization", {}).get("constraints", {}).get("maintenance_curfew"), 36)
        params.insert(0, {"key": "p5_curfew", "label": "维修天窗截止 (+min)", "category": "约束边界", "unit": "min", "default_min": max(28.0, curfew - 6), "default_max": curfew + 8, "current_value": curfew})
        default_2d = ("p5_curfew", "demand_scale")
    elif pt == "P6":
        od = scenario_dict.get("demand", {}).get("onboard_and_downstream") or {}
        onb = _num(od.get("onboard_passengers"), 180)
        rec = _num(od.get("recovery_budget"), 1.0)
        params.insert(0, {"key": "p6_onboard", "label": "车上既有乘客数", "category": "需求", "unit": "人", "value_type": "int", "default_min": 60, "default_max": 320, "current_value": int(onb)})
        params.insert(1, {"key": "p6_recovery", "label": "区间可追回余量", "category": "物理参数", "unit": "min", "default_min": 0.0, "default_max": 3.0, "current_value": rec})
        default_2d = ("p6_onboard", "p6_recovery")
    elif pt == "P7":
        mlw = _num(scenario_dict.get("optimization", {}).get("constraints", {}).get("max_local_wait"), 12)
        params.insert(0, {"key": "p7_max_local_wait", "label": "小站最大等车上限", "category": "约束边界", "unit": "min", "default_min": 8.0, "default_max": 18.0, "current_value": mlw})
        default_2d = ("p7_max_local_wait", "fleet_max")
    else:
        default_2d = ("demand_scale", "w_wait")

    return {
        "problem_type": pt,
        "parameters": params,
        "presets": {
            "default_2d": list(default_2d),
            "default_sobol": [p["key"] for p in params[: min(4, len(params))]],
        },
    }


def apply_lab_param_mutation(
    scenario_dict: Mapping[str, Any],
    profile_dict: Mapping[str, Any],
    param_values: Mapping[str, float],
    working_draft: Optional[Mapping[str, Any]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any], Dict[str, Any], List[str]]:
    """Pure deterministic mutator applying scanned values synchronously to scenario, profile, AND draft (C09/C10)."""
    scen = deepcopy(dict(scenario_dict))
    prof = deepcopy(dict(profile_dict))
    draft = deepcopy(dict(working_draft or {}))
    effective_params: Dict[str, Any] = {}
    override_notes: List[str] = []

    for key, val in param_values.items():
        if key == "fleet_max":
            n_fl = max(2, int(round(val)))
            scen.setdefault("service_plan", {}).setdefault("fleet", {})["max_trains"] = n_fl
            if draft.get("fleetMaxOverride") is not None:
                override_notes.append(f"车底上限由草稿 {draft['fleetMaxOverride']} 同步为实验值 {n_fl}")
            draft["fleetMaxOverride"] = n_fl
            effective_params[key] = n_fl
        elif key == "w_wait":
            v = round(float(val), 4)
            prof.setdefault("weights", {})["wait"] = v
            effective_params[key] = v
        elif key == "transfer_penalty":
            v = round(float(val), 4)
            prof.setdefault("weights", {})["transfer_penalty"] = v
            effective_params[key] = v
        elif key == "fleet_shadow_cost":
            v = round(float(val), 4)
            prof.setdefault("penalties", {})["fleet_shadow_cost"] = v
            effective_params[key] = v
        elif key == "aware_share":
            v = round(max(0.0, min(1.0, float(val))), 4)
            arr = scen.setdefault("behavior", {}).setdefault("arrival", {})
            arr["mode"] = "mixture" if v > 1e-4 else "uniform"
            arr["aware_share"] = v
            if draft.get("arrivalMode") and draft["arrivalMode"] != arr["mode"]:
                override_notes.append(f"到达模式由草稿 {draft['arrivalMode']} 同步为 {arr['mode']}")
            draft["arrivalMode"] = arr["mode"]
            effective_params[key] = v
        elif key == "demand_scale":
            v = round(float(val), 4)
            for blk in scen.get("demand", {}).get("od_blocks") or []:
                blk["rate"] = round(_num(blk["rate"]) * v, 4)
            for fl in scen.get("demand", {}).get("transfer_flows") or []:
                fl["weight"] = round(_num(fl["weight"]) * v, 4)
            effective_params[key] = v
        elif key == "p2_main_headway":
            h = round(float(val) * 2) / 2
            ps = scen.setdefault("service_plan", {}).setdefault("periodic_structure", {})
            ps["headway_candidates"] = [h]
            ps["cycle_headway"] = h
            draft["mainHeadway"] = h
            effective_params[key] = h
        elif key == "p2_transfer_weight_scale":
            v = round(float(val), 4)
            for fl in scen.get("demand", {}).get("transfer_flows") or []:
                fl["weight"] = round(_num(fl["weight"]) * v, 4)
            effective_params[key] = v
        elif key == "p3_outer_demand_scale":
            v = round(float(val), 4)
            short_pats = [p for p in scen.get("service_plan", {}).get("patterns", []) if p.get("service_class") == "short_turn"]
            core = set(short_pats[0]["stops"]) if short_pats else set()
            for blk in scen.get("demand", {}).get("od_blocks") or []:
                if not (blk["origin"] in core and blk["dest"] in core):
                    blk["rate"] = round(_num(blk["rate"]) * v, 4)
            effective_params[key] = v
        elif key == "p4_branch_ratio_scale":
            v = round(float(val), 4)
            b1 = next((p for p in scen.get("service_plan", {}).get("patterns", []) if p.get("service_class") == "branch_primary"), None)
            b2 = next((p for p in scen.get("service_plan", {}).get("patterns", []) if p.get("service_class") == "branch_secondary"), None)
            if b1 and b2:
                b1_only = set(b1["stops"]) - set(b2["stops"])
                for blk in scen.get("demand", {}).get("od_blocks") or []:
                    if blk["origin"] in b1_only or blk["dest"] in b1_only:
                        blk["rate"] = round(_num(blk["rate"]) * v, 4)
            effective_params[key] = v
        elif key == "p5_curfew":
            c_val = round(float(val) * 2) / 2
            scen.setdefault("optimization", {}).setdefault("constraints", {})["maintenance_curfew"] = c_val
            if draft.get("curfew") is not None and abs(float(draft["curfew"]) - c_val) > 1e-6:
                override_notes.append(f"天窗由草稿 +{float(draft['curfew']):g}m 同步为实验值 +{c_val:g}m")
            draft["curfew"] = c_val
            effective_params[key] = c_val
        elif key == "p6_onboard":
            n_onb = max(10, int(round(val)))
            scen.setdefault("demand", {}).setdefault("onboard_and_downstream", {})["onboard_passengers"] = n_onb
            effective_params[key] = n_onb
        elif key == "p6_recovery":
            v = round(max(0.0, float(val)), 3)
            scen.setdefault("demand", {}).setdefault("onboard_and_downstream", {})["recovery_budget"] = v
            effective_params[key] = v
        elif key == "p7_max_local_wait":
            mlw = round(max(4.0, float(val)), 2)
            scen.setdefault("optimization", {}).setdefault("constraints", {})["max_local_wait"] = mlw
            if draft.get("maxLocalWait") is not None and abs(float(draft["maxLocalWait"]) - mlw) > 1e-6:
                override_notes.append(f"小站最大间隔由草稿 {draft['maxLocalWait']}m 同步为实验值 {mlw}m")
            draft["maxLocalWait"] = mlw
            effective_params[key] = mlw

    return scen, prof, draft, effective_params, override_notes


def _cache_key(scen: Mapping[str, Any], draft: Mapping[str, Any], locks: Mapping[str, Any], prof: Mapping[str, Any]) -> str:
    blob = json.dumps({"s": scen, "d": draft, "l": locks, "p": prof, "v": "4.6"}, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:24]


def _eval_single_point(
    scen_dict: Dict[str, Any],
    working_draft: Mapping[str, Any],
    locks: Mapping[str, Any],
    profile_dict: Dict[str, Any],
    cache: Dict[str, Dict[str, Any]],
) -> Tuple[Dict[str, Any], bool]:
    ck = _cache_key(scen_dict, working_draft, locks, profile_dict)
    if ck in cache:
        return cache[ck], True

    res = solve_v2(
        {
            "scenario": scen_dict,
            "working_draft": working_draft,
            "scope": "custom_locks" if locks else "global_explore",
            "solve_mode": "diverse_topk",
            "locks": locks,
            "objective_profile": profile_dict,
            "pool_config": {"top_k": 5, "rel_gap_pct": 20.0},
        }
    )
    cands = res.get("candidates") or []
    if not cands:
        out = {"feasible": False, "regime": "infeasible", "objective": None, "fleet": None, "regime_objectives": {}, "best_draft": None}
    else:
        best = cands[0]
        reg_objs: Dict[str, float] = {}
        for c in cands:
            rg = str(c["regime_label"])
            val = float(c["metrics"]["primary_value"])
            if rg not in reg_objs or val < reg_objs[rg]:
                reg_objs[rg] = val
        out = {
            "feasible": True,
            "regime": str(best["regime_label"]),
            "objective": float(best["metrics"]["primary_value"]),
            "fleet": int(best["metrics"]["fleet_active"]),
            "regime_objectives": reg_objs,
            "best_draft": best["draft"],
        }
    cache[ck] = out
    return out, False


def run_lab_experiment(
    params: Mapping[str, Any],
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    cancel_event: Optional[Any] = None,
) -> Dict[str, Any]:
    """Execute 1D/2D sweep, What-If matrix, Sobol GSA, or Rule-Refit with JSONL checkpointing."""
    t0 = time.perf_counter()
    exp_id = str(params.get("experiment_id") or f"exp_{uuid.uuid4().hex[:8]}")
    exp_type = str(params.get("experiment_type") or "sweep_2d")
    raw_scen = params.get("scenario")
    if not isinstance(raw_scen, dict):
        raise ValueError("lab.start 需要有效的 scenario 对象")

    pt = str(raw_scen.get("meta", {}).get("problem_type") or "")
    working_draft = dict(params.get("working_draft") or {})
    inherit_locks = bool(params.get("inherit_locks", False))
    locks = dict(params.get("locks") or {}) if inherit_locks else {}
    profile_dict = dict(params.get("objective_profile") or ObjectiveProfile().to_dict())
    cfg = dict(params.get("config") or {})
    exec_cfg = dict(params.get("execution") or {})
    seed = int(exec_cfg.get("seed", 42))

    # Optional JSONL checkpoint path (C11: handle both .topt/ directory AND portable .topt.json file safely!)
    ckpt_path_str = exec_cfg.get("checkpoint_path")
    ws_dir = exec_cfg.get("workspace_dir")
    ckpt_path: Optional[Path] = None
    if ckpt_path_str:
        ckpt_path = Path(str(ckpt_path_str))
        ckpt_path.parent.mkdir(parents=True, exist_ok=True)
    elif ws_dir:
        ws_p = Path(str(ws_dir))
        if ws_p.is_file() or ws_p.suffix.lower() == ".json":
            # Portable single-file workspace: store checkpoints in sibling cache folder, NEVER inside the file path!
            cache_root = ws_p.parent / f".{ws_p.stem}.lab_cache"
            cache_root.mkdir(parents=True, exist_ok=True)
            ckpt_path = cache_root / f"{exp_id}.ckpt.jsonl"
        else:
            ckpt_path = ws_p / "experiments" / f"{exp_id}.ckpt.jsonl"
            ckpt_path.parent.mkdir(parents=True, exist_ok=True)
    else:
        cache_root = Path(tempfile.gettempdir()) / "transit_workbench_lab_cache"
        cache_root.mkdir(parents=True, exist_ok=True)
        ckpt_path = cache_root / f"{exp_id}.ckpt.jsonl"

    # Load existing checkpoint rows keyed by exact point input signature (C11: never mismatch changed ranges!)
    resumed_by_sig: Dict[str, Dict[str, Any]] = {}
    if ckpt_path and ckpt_path.is_file():
        for line in ckpt_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                rec = json.loads(line)
                psig = rec.get("point_sig")
                if isinstance(psig, str) and psig:
                    resumed_by_sig[psig] = rec
            except Exception:
                pass

    param_meta = {p["key"]: p for p in list_lab_parameters(raw_scen)["parameters"]}
    cache: Dict[str, Dict[str, Any]] = {}
    cached_hits = 0
    failed_count = 0

    def _build_axis(ax_raw: Mapping[str, Any]) -> Tuple[str, str, float, float, int]:
        key = str(ax_raw["key"])
        meta = param_meta.get(key, {})
        lbl = str(ax_raw.get("label") or meta.get("label") or key)
        lo = float(ax_raw.get("min", meta.get("default_min", 0.5)))
        hi = float(ax_raw.get("max", meta.get("default_max", 1.5)))
        steps = max(2, min(25, int(ax_raw.get("steps", 5))))
        return key, lbl, lo, hi, steps

    # Build evaluation point list based on experiment_type
    eval_jobs: List[Dict[str, float]] = []
    meta_out: Dict[str, Any] = {"experiment_id": exp_id, "experiment_type": exp_type, "problem_type": pt, "seed": seed}

    if exp_type == "sweep_1d":
        axes_cfg = cfg.get("axes") or [{"key": list_lab_parameters(raw_scen)["presets"]["default_2d"][0], "steps": 7}]
        xk, xl, xlo, xhi, nx = _build_axis(axes_cfg[0])
        xs = np.linspace(xlo, xhi, nx)
        eval_jobs = [{xk: round(float(v), 4)} for v in xs]
        meta_out.update({"x_key": xk, "x_label": xl})
    elif exp_type == "sweep_2d":
        defaults = list_lab_parameters(raw_scen)["presets"]["default_2d"]
        axes_cfg = cfg.get("axes") or [
            {"key": defaults[0], "steps": int(cfg.get("x_steps", 5))},
            {"key": defaults[1], "steps": int(cfg.get("y_steps", 5))},
        ]
        xk, xl, xlo, xhi, nx = _build_axis(axes_cfg[0])
        yk, yl, ylo, yhi, ny = _build_axis(axes_cfg[1])
        xs = np.linspace(xlo, xhi, nx)
        ys = np.linspace(ylo, yhi, ny)
        for xv in xs:
            for yv in ys:
                eval_jobs.append({xk: round(float(xv), 4), yk: round(float(yv), 4)})
        meta_out.update({"x_key": xk, "x_label": xl, "y_key": yk, "y_label": yl})
    elif exp_type == "what_if_matrix":
        cases = cfg.get("cases") or [
            {"name": "基准情景", "mutations": {}},
            {"name": "客流 +25%", "mutations": {"demand_scale": 1.25}},
            {"name": "混合到达 50%", "mutations": {"aware_share": 0.5}},
            {"name": "车底收紧 -2列", "mutations": {"fleet_max": max(6, int(param_meta.get("fleet_max", {}).get("current_value", 20)) - 2)}},
            {"name": "车底影子成本 0.2", "mutations": {"fleet_shadow_cost": 0.2}},
        ]
        eval_jobs = [dict(c.get("mutations") or {}) for c in cases]
        meta_out["case_names"] = [str(c.get("name") or f"情景 {i+1}") for i, c in enumerate(cases)]
    elif exp_type == "sobol_gsa":
        default_keys = list_lab_parameters(raw_scen)["presets"]["default_sobol"][:3]
        axes_cfg = cfg.get("axes") or [{"key": k} for k in default_keys]
        p_axes: List[ParameterAxis] = []
        for a in axes_cfg[:5]:
            k, lbl, lo, hi, _ = _build_axis(a)
            p_axes.append(ParameterAxis(k, lo, hi, lbl))
        base_n = max(4, min(64, int(cfg.get("base_n", 8))))
        design = saltelli_sobol_design(p_axes, base_n=base_n, seed=seed)
        eval_jobs = design.all_parameter_dicts()
        meta_out["sobol_axes"] = [{"key": ax.name, "label": ax.label, "low": ax.low, "high": ax.high} for ax in p_axes]
        meta_out["base_n"] = design.base_n
    elif exp_type == "rule_refit":
        defaults = list_lab_parameters(raw_scen)["presets"]["default_2d"]
        axes_cfg = cfg.get("axes") or [{"key": defaults[0]}, {"key": defaults[1]}]
        p_axes = []
        for a in axes_cfg[:3]:
            k, lbl, lo, hi, _ = _build_axis(a)
            p_axes.append(ParameterAxis(k, lo, hi, lbl))
        n_train = max(12, min(120, int(cfg.get("n_train", 24))))
        n_test = max(8, min(80, int(cfg.get("n_test", 16))))
        eval_jobs = latin_hypercube(p_axes, n_train, seed=seed) + latin_hypercube(p_axes, n_test, seed=seed + 7919)
        meta_out["rule_axes"] = [{"key": ax.name, "label": ax.label} for ax in p_axes]
        meta_out["n_train"] = n_train
        meta_out["n_test"] = n_test
    else:
        raise ValueError(f"不支持的实验类型: {exp_type}")

    total = len(eval_jobs)
    records: List[Dict[str, Any]] = []
    regime_counts: Dict[str, int] = {}
    cancelled = False
    last_emit = 0.0

    for idx, pvals in enumerate(eval_jobs):
        if cancel_event is not None and cancel_event.is_set():
            cancelled = True
            break

        m_scen, m_prof, m_draft, eff_params, override_notes = apply_lab_param_mutation(
            raw_scen, profile_dict, pvals, working_draft=working_draft
        )
        point_sig = _cache_key(m_scen, m_draft, locks, m_prof)

        if point_sig in resumed_by_sig:
            rec = dict(resumed_by_sig[point_sig])
            rec["idx"] = idx
            rec["params"] = pvals
            rec["effective_params"] = eff_params
            rec["override_notes"] = override_notes
            rec["effective_scenario"] = m_scen
            rec["effective_objective_profile"] = m_prof
            cached_hits += 1
        else:
            res, hit = _eval_single_point(m_scen, m_draft, locks, m_prof, cache)
            if hit:
                cached_hits += 1
            if not res["feasible"]:
                failed_count += 1
            rec = {
                "idx": idx,
                "point_sig": point_sig,
                "params": pvals,
                "effective_params": eff_params,
                "override_notes": override_notes,
                "effective_scenario": m_scen,
                "effective_objective_profile": m_prof,
                **res,
            }
            if ckpt_path is not None:
                # Write lightweight checkpoint row (without duplicating full scenario JSON on every line)
                ckpt_rec = {k: v for k, v in rec.items() if k != "effective_scenario"}
                with ckpt_path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(ckpt_rec, ensure_ascii=False) + "\n")

        records.append(rec)
        rg = str(rec.get("regime", "infeasible"))
        regime_counts[rg] = regime_counts.get(rg, 0) + 1

        now = time.perf_counter()
        if progress_cb and (idx == total - 1 or (now - last_emit) >= 0.12):
            last_emit = now
            elapsed_ms = int((now - t0) * 1000)
            pct = round(100.0 * (idx + 1) / max(1, total), 1)
            eta_ms = int(elapsed_ms * (total - idx - 1) / max(1, idx + 1))
            progress_cb(
                {
                    "completed": idx + 1,
                    "total": total,
                    "cached_hits": cached_hits,
                    "failed_count": failed_count,
                    "pct": pct,
                    "elapsed_ms": elapsed_ms,
                    "eta_ms": eta_ms,
                    "message": f"实验计算中 ({idx + 1}/{total})…",
                }
            )

    # Assemble structured outputs (C09/C10: full provenance + effective scenario per point!)
    points_out: List[Dict[str, Any]] = []
    for rec in records:
        pv = rec["params"]
        pt_item: Dict[str, Any] = {
            "params": pv,
            "requested_params": pv,
            "effective_params": rec.get("effective_params", pv),
            "override_notes": rec.get("override_notes", []),
            "regime": rec["regime"],
            "objective": rec["objective"],
            "fleet": rec["fleet"],
            "feasible": rec["feasible"],
            "best_draft": rec.get("best_draft"),
            "effective_scenario": rec.get("effective_scenario"),
            "effective_objective_profile": rec.get("effective_objective_profile"),
            "seed": seed,
        }
        if "x_key" in meta_out:
            pt_item["x"] = pv.get(meta_out["x_key"])
        if "y_key" in meta_out:
            pt_item["y"] = pv.get(meta_out["y_key"])
        points_out.append(pt_item)

    result: Dict[str, Any] = {
        **meta_out,
        "inherit_locks": inherit_locks,
        "locks_used": locks,
        "source_variant_id": str(params.get("source_variant_id") or ""),
        "source_revision": int(params.get("source_revision") or 0),
        "cancelled": cancelled,
        "checkpoint_path": str(ckpt_path) if ckpt_path else None,
        "points": points_out,
        "regime_counts": regime_counts,
        "dominant_regime": max(regime_counts.items(), key=lambda kv: kv[1])[0] if regime_counts else "none",
        "cached_hits": cached_hits,
        "failed_count": failed_count,
        "quality_grade": "approximate" if (total > 0 and failed_count / total > 0.02) else "exact",
        "elapsed_ms": int((time.perf_counter() - t0) * 1000),
    }

    if not cancelled and exp_type == "sobol_gsa" and len(records) == total:
        ys = [float(r["objective"]) if r["objective"] is not None else 0.0 for r in records]
        p_names = [a["key"] for a in meta_out["sobol_axes"]]
        sobol_res = compute_sobol_indices(ys, p_names, meta_out["base_n"])
        result["sobol_indices"] = [s.to_dict() for s in sobol_res]

    if not cancelled and exp_type == "rule_refit" and len(records) == total:
        n_tr = meta_out["n_train"]
        to_sp = lambda r: SweepPoint(
            params=r["params"],
            optimal_regime=r["regime"],
            optimal_objective=float(r["objective"]) if r["objective"] is not None else 999.0,
            regime_objectives=r.get("regime_objectives") or {r["regime"]: float(r["objective"] or 999.0)},
        )
        train_pts = [to_sp(r) for r in records[:n_tr] if r["feasible"]]
        test_pts = [to_sp(r) for r in records[n_tr:] if r["feasible"]]
        if train_pts and test_pts:
            regimes_seen = sorted({p.optimal_regime for p in train_pts})
            titles = {rg: (f"推荐策略：{rg}", f"满足叶节点条件时优先采用 {rg}") for rg in regimes_seen}
            law_map = {"P0": "F4", "P1": "F4", "P2": "F1", "P3": "F3", "P4": "F6", "P5": "F1", "P6": "F5", "P7": "F3"}
            cards = extract_rule_cards(
                pt,
                [a["key"] for a in meta_out["rule_axes"]],
                train_pts,
                test_pts,
                regime_titles=titles,
                linked_law=law_map.get(pt, "F2"),
                max_depth=3,
                min_leaf_fraction=0.1,
            )
            result["rule_cards"] = [c.to_dict() for c in cards]
        else:
            result["rule_cards"] = []

    if not cancelled and exp_type == "what_if_matrix":
        names = meta_out.get("case_names", [])
        result["matrix_rows"] = [
            {
                "case_name": names[i] if i < len(names) else f"情景 {i+1}",
                "params": r["params"],
                "effective_params": r.get("effective_params", r["params"]),
                "override_notes": r.get("override_notes", []),
                "feasible": r["feasible"],
                "regime": r["regime"],
                "objective": r["objective"],
                "fleet": r["fleet"],
                "best_draft": r.get("best_draft"),
                "effective_scenario": r.get("effective_scenario"),
                "effective_objective_profile": r.get("effective_objective_profile"),
            }
            for i, r in enumerate(records)
        ]

    return result
