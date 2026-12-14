"""Lock-aware, multi-mode, non-destructive constrained optimization layer for Stage 4.5 Desktop (CR-011)."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field
from fractions import Fraction
import math
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple
import uuid

from ..dispatch import DispatchProblem, evaluate_dispatch
from ..eval.cyclic_template import canonical_necklace
from ..schema import OperatingScenario, format_time, parse_time
from ..solvers.p0_dispatch import solve_p0_dispatch
from ..solvers.p1_line_dispatch import evaluate_p1_departures, optimize_p1
from ..solvers.p2_runtime_sync import evaluate_p2_solution, optimize_p2
from ..solvers.p3_short_turn import (
    DEFAULT_CORE_UNIFORM_SEQUENCES,
    build_p3_interleaving_departures,
    evaluate_p3_plan,
    optimize_p3,
)
from ..solvers.p4_y_branch import _spread_interleaving, evaluate_p4_plan, legal_y_patterns, optimize_p4, parse_y_topology
from ..solvers.p5_last_train import evaluate_p5_plan, optimize_p5
from ..solvers.p6_holding_control import evaluate_p6_policy, optimize_p6
from ..solvers.p7_express_local import evaluate_p7_plan, optimize_p7


# Physical safety minimums are NEVER relaxed by 1-Lock Relaxation (review-5.md Rule 1).
PHYSICAL_SAFETY_KEYS = frozenset(
    {"min_headway", "min_turnback", "junction_min_headway", "overtaking_clear_time"}
)


@dataclass(frozen=True)
class VariableLockSpec:
    mode: str = "free"  # "pinned" | "bounded" | "free"
    value: Any = None
    min_val: Optional[float] = None
    max_val: Optional[float] = None
    allowed_values: Optional[Tuple[Any, ...]] = None

    @classmethod
    def from_raw(cls, raw: Any) -> "VariableLockSpec":
        if not isinstance(raw, Mapping):
            return cls("free")
        mode = str(raw.get("mode") or "free")
        if mode not in ("pinned", "bounded", "free"):
            mode = "free"
        allowed = raw.get("allowed_values")
        return cls(
            mode=mode,
            value=raw.get("value"),
            min_val=float(raw["min"]) if raw.get("min") is not None else None,
            max_val=float(raw["max"]) if raw.get("max") is not None else None,
            allowed_values=tuple(allowed) if isinstance(allowed, list) else None,
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {"mode": self.mode}
        if self.value is not None:
            out["value"] = self.value
        if self.min_val is not None:
            out["min"] = self.min_val
        if self.max_val is not None:
            out["max"] = self.max_val
        if self.allowed_values is not None:
            out["allowed_values"] = list(self.allowed_values)
        return out

    def matches_number(self, val: float, tol: float = 1e-4) -> bool:
        if self.mode == "pinned" and self.value is not None:
            return abs(val - float(self.value)) <= tol
        if self.mode == "bounded":
            if self.min_val is not None and val < self.min_val - tol:
                return False
            if self.max_val is not None and val > self.max_val + tol:
                return False
            if self.allowed_values is not None:
                return any(abs(val - float(a)) <= tol for a in self.allowed_values)
        return True

    def matches_discrete(self, val: Any) -> bool:
        if self.mode == "pinned" and self.value is not None:
            return val == self.value
        if self.mode == "bounded" and self.allowed_values is not None:
            return val in self.allowed_values
        return True


@dataclass(frozen=True)
class ObjectiveProfile:
    id: str = "passenger_efficiency"
    primary_mode: str = "min_generalized_time"  # min_generalized_time | min_max_fairness | min_fleet_under_los | lexicographic_tiered | p5_last_train_utility | p6_risk_aware
    w_wait: float = 1.5
    w_ride: float = 1.0
    w_walk: float = 1.5
    transfer_penalty: float = 3.0
    fleet_shadow_cost: float = 0.0
    train_km_shadow_cost: float = 0.0
    cv_uniformity_penalty: float = 0.0
    tail_wait_penalty: float = 0.0
    tail_wait_threshold: float = 10.0
    group_weights: Dict[str, float] = field(default_factory=dict)

    @classmethod
    def from_raw(cls, raw: Optional[Mapping[str, Any]]) -> "ObjectiveProfile":
        if not isinstance(raw, Mapping):
            return cls()
        w = raw.get("weights") if isinstance(raw.get("weights"), Mapping) else {}
        p = raw.get("penalties") if isinstance(raw.get("penalties"), Mapping) else {}
        gw = raw.get("group_weights") if isinstance(raw.get("group_weights"), Mapping) else {}
        return cls(
            id=str(raw.get("id") or "custom"),
            primary_mode=str(raw.get("primary_mode") or "min_generalized_time"),
            w_wait=float(w.get("wait", 1.5)),
            w_ride=float(w.get("ride", 1.0)),
            w_walk=float(w.get("walk", 1.5)),
            transfer_penalty=float(w.get("transfer_penalty", 3.0)),
            fleet_shadow_cost=float(p.get("fleet_shadow_cost", 0.0)),
            train_km_shadow_cost=float(p.get("train_km_shadow_cost", 0.0)),
            cv_uniformity_penalty=float(p.get("cv_uniformity_penalty", 0.0)),
            tail_wait_penalty=float(p.get("tail_wait_penalty", 0.0)),
            tail_wait_threshold=float(p.get("tail_wait_threshold", 10.0)),
            group_weights={str(k): float(v) for k, v in gw.items()},
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "primary_mode": self.primary_mode,
            "weights": {
                "wait": self.w_wait,
                "ride": self.w_ride,
                "walk": self.w_walk,
                "transfer_penalty": self.transfer_penalty,
            },
            "penalties": {
                "fleet_shadow_cost": self.fleet_shadow_cost,
                "train_km_shadow_cost": self.train_km_shadow_cost,
                "cv_uniformity_penalty": self.cv_uniformity_penalty,
                "tail_wait_penalty": self.tail_wait_penalty,
                "tail_wait_threshold": self.tail_wait_threshold,
            },
            "group_weights": dict(self.group_weights),
        }


def _apply_profile_to_scenario(raw_scen: Dict[str, Any], profile: ObjectiveProfile, draft: Mapping[str, Any]) -> Dict[str, Any]:
    data = deepcopy(raw_scen)
    opt = data.setdefault("optimization", {})
    weights = opt.setdefault("weights", {})
    weights["wait"] = profile.w_wait
    weights["ride"] = profile.w_ride
    weights["walk"] = profile.w_walk
    weights["transfer_penalty"] = profile.transfer_penalty

    beh = data.setdefault("behavior", {})
    if draft.get("arrivalMode") in ("uniform", "mixture"):
        beh.setdefault("arrival", {})["mode"] = draft["arrivalMode"]
    if "allowBranchTransfer" in draft:
        beh.setdefault("choice", {})["allow_branch_transfer"] = bool(draft["allowBranchTransfer"])
    if "sharedPool" in draft:
        data.setdefault("service_plan", {}).setdefault("fleet", {})["shared_pool"] = bool(draft["sharedPool"])
    if draft.get("fleetMaxOverride") is not None:
        data.setdefault("service_plan", {}).setdefault("fleet", {})["max_trains"] = int(draft["fleetMaxOverride"])
    if draft.get("maxTphLimit") is not None:
        opt.setdefault("constraints", {})["max_tph"] = float(draft["maxTphLimit"])
    if data.get("meta", {}).get("problem_type") == "P5" and draft.get("curfew") is not None:
        opt.setdefault("constraints", {})["maintenance_curfew"] = float(draft["curfew"])
    if data.get("meta", {}).get("problem_type") == "P7" and draft.get("maxLocalWait") is not None:
        opt.setdefault("constraints", {})["max_local_wait"] = float(draft["maxLocalWait"])
    return data


def _score_candidate(
    base_obj: float,
    *,
    lower_is_better: bool,
    fleet_active: int,
    cv_fwd: float,
    cv_bwd: float,
    worst_group_wait: float,
    profile: ObjectiveProfile,
    groups: Sequence[Mapping[str, Any]] = (),
) -> float:
    """Compute scalar ranking score under ObjectiveProfile (always lower-is-better internally)."""
    if profile.primary_mode == "min_max_fairness" and groups:
        return round(worst_group_wait + 0.01 * (base_obj if lower_is_better else -base_obj), 6)
    if profile.primary_mode == "min_fleet_under_los":
        return round(float(fleet_active) * 100.0 + (base_obj if lower_is_better else -base_obj), 6)

    eff = base_obj if lower_is_better else -base_obj
    if profile.group_weights and groups:
        num = 0.0
        den = 0.0
        for g in groups:
            sh = float(g.get("share", 0.0))
            gw = float(profile.group_weights.get(str(g.get("name", "")), 1.0))
            num += sh * gw * float(g.get("mean_generalized", g.get("meanWait", 0.0)))
            den += sh * gw
        if den > 1e-9:
            eff = num / den

    eff += profile.fleet_shadow_cost * fleet_active
    eff += profile.cv_uniformity_penalty * (cv_fwd * cv_fwd + cv_bwd * cv_bwd)
    if profile.tail_wait_penalty > 0 and worst_group_wait > profile.tail_wait_threshold:
        eff += profile.tail_wait_penalty * (worst_group_wait - profile.tail_wait_threshold)
    return round(eff, 6)


def _normalize_scope_locks(
    pt: str,
    scope: str,
    raw_locks: Mapping[str, Any],
    working_draft: Mapping[str, Any],
) -> Tuple[Dict[str, VariableLockSpec], List[str]]:
    """Compile scope preset + explicit user locks into effective lock map + suspended_locks list.

    Per review-5.md Rule 1:
    - VariableLockSpec is the single source of truth.
    - global_explore suspends L1-L3 locks ONLY and preserves L4 single-trip pinned locks!
    """
    locks: Dict[str, VariableLockSpec] = {str(k): VariableLockSpec.from_raw(v) for k, v in (raw_locks or {}).items()}
    suspended: List[str] = []

    l1_l2_l3_keys_by_pt: Dict[str, Tuple[Tuple[str, str], ...]] = {
        "P0": (("trip_count", "departures_len"),),
        "P1": (("trip_count", "departures_len"),),
        "P2": (("main_headway", "mainHeadway"),),
        "P3": (
            ("short_pattern_id", "shortPatternId"),
            ("cycle_period", "cyclePeriod"),
            ("k_full", "kFull"),
            ("k_short", "kShort"),
            ("interleaving_mode", "p3InterleavingMode"),
            ("interleaving_sequence", "p3InterleavingSeq"),
        ),
        "P4": (
            ("cycle_period", "cyclePeriod"),
            ("pattern_trips", "p4PatternTrips"),
        ),
        "P5": (("symmetric_departure", "p5Symmetric"),),
        "P6": (),
        "P7": (
            ("cycle_period", "cyclePeriod"),
            ("k_express", "kExpress"),
            ("k_local", "kLocal"),
            ("express_stops", "expressStops"),
            ("bidirectional", "p7Bidirectional"),
        ),
    }

    if scope == "polish_timing":
        for lk, dk in l1_l2_l3_keys_by_pt.get(pt, ()):
            if dk == "departures_len" and isinstance(working_draft.get("departures"), list):
                locks[lk] = VariableLockSpec("pinned", len(working_draft["departures"]))
            elif working_draft.get(dk) is not None:
                locks[lk] = VariableLockSpec("pinned", working_draft[dk])
    elif scope == "optimize_sequence":
        for lk, dk in l1_l2_l3_keys_by_pt.get(pt, ()):
            if lk in ("interleaving_mode", "interleaving_sequence"):
                continue
            if working_draft.get(dk) is not None:
                locks[lk] = VariableLockSpec("pinned", working_draft[dk])
    elif scope == "global_explore":
        # Suspend L1-L3 locks ONLY; preserve any L4 pinned single-trip/slot locks and all L5 boundaries!
        l123_names = {lk for lk, _ in l1_l2_l3_keys_by_pt.get(pt, ())}
        for lk in list(locks.keys()):
            if lk in l123_names and locks[lk].mode != "free":
                suspended.append(lk)
                locks[lk] = VariableLockSpec("free")

    return locks, suspended


def _build_diff_vs_working(
    working_draft: Mapping[str, Any],
    cand_draft: Mapping[str, Any],
    locks: Mapping[str, VariableLockSpec],
    working_metrics: Mapping[str, Any],
    cand_metrics: Mapping[str, Any],
    working_groups: Sequence[Mapping[str, Any]],
    cand_groups: Sequence[Mapping[str, Any]],
) -> Dict[str, Any]:
    layer_map = {
        "shortPatternId": "结构",
        "expressStops": "结构",
        "p7Bidirectional": "结构",
        "cyclePeriod": "频次",
        "mainHeadway": "频次",
        "kFull": "频次",
        "kShort": "频次",
        "kExpress": "频次",
        "kLocal": "频次",
        "p4PatternTrips": "频次",
        "p3InterleavingMode": "插序",
        "p3InterleavingSeq": "插序",
        "mainPhase": "时刻",
        "layoverEnd": "时刻",
        "offsetShort": "时刻",
        "p3CoreShift": "时刻",
        "layoverShortEnd": "时刻",
        "layoverFullEnd": "时刻",
        "runSupplements": "时刻",
        "depFwd": "时刻",
        "depBwd": "时刻",
        "extraHoldsFwd": "时刻",
        "extraHoldsBwd": "时刻",
        "plannedPhase": "时刻",
        "holdCap": "时刻",
        "expressOffset": "时刻",
        "overtakeDwell": "时刻",
        "departures": "时刻",
        "p4PatternDepartures": "时刻",
        "p4BranchLayovers": "时刻",
    }
    changed_vars: List[Dict[str, Any]] = []
    for k, after in cand_draft.items():
        if k not in layer_map:
            continue
        before = working_draft.get(k)
        if before != after:
            # Skip tiny floating noise
            if isinstance(before, (int, float)) and isinstance(after, (int, float)) and abs(before - after) < 1e-4:
                continue
            changed_vars.append(
                {
                    "key": k,
                    "layer": layer_map[k],
                    "before": before,
                    "after": after,
                }
            )

    locked_verified = [k for k, spec in locks.items() if spec.mode == "pinned"]
    metric_deltas: Dict[str, float] = {}
    for mk in ("primary_value", "mean_generalized", "fleet_active", "cv_fwd", "cv_bwd", "worst_group_wait"):
        if mk in working_metrics and mk in cand_metrics:
            try:
                metric_deltas[mk] = round(float(cand_metrics[mk]) - float(working_metrics[mk]), 4)
            except Exception:
                pass

    w_by_name = {str(g.get("name")): g for g in working_groups}
    group_deltas: List[Dict[str, Any]] = []
    for g in cand_groups:
        gname = str(g.get("name"))
        wg = w_by_name.get(gname)
        after_v = float(g.get("mean_generalized", g.get("meanWait", 0.0)))
        before_v = float(wg.get("mean_generalized", wg.get("meanWait", after_v))) if wg else after_v
        delta = round(after_v - before_v, 3)
        impact = "improved" if delta < -0.02 else ("worsened" if delta > 0.02 else "neutral")
        group_deltas.append(
            {
                "group": gname,
                "share": round(float(g.get("share", 0.0)), 4),
                "before": round(before_v, 3),
                "after": round(after_v, 3),
                "delta": delta,
                "impact": impact,
            }
        )

    return {
        "changed_vars": changed_vars,
        "locked_vars_verified": locked_verified,
        "metric_deltas": metric_deltas,
        "group_deltas": group_deltas,
    }


def _collect_p3_candidates(
    scen: OperatingScenario,
    working_draft: Mapping[str, Any],
    locks: Mapping[str, VariableLockSpec],
    profile: ObjectiveProfile,
) -> List[Dict[str, Any]]:
    full_pat = next(p for p in scen.service_plan.patterns if p.service_class == "full")
    short_pats = [p for p in scen.service_plan.patterns if p.service_class == "short_turn"]
    ps = scen.service_plan.periodic_structure
    base_cycles = list(ps.cycle_candidates) if (ps and ps.cycle_candidates) else [Fraction(12), Fraction(15), Fraction(18), Fraction(20)]

    # Respect cycle_period lock/bound
    c_lock = locks.get("cycle_period", VariableLockSpec())
    if c_lock.mode == "pinned" and c_lock.value is not None:
        cycles = [parse_time(c_lock.value)]
    else:
        wc = working_draft.get("cyclePeriod")
        if wc is not None:
            wcf = parse_time(wc)
            if wcf not in base_cycles:
                base_cycles.append(wcf)
        cycles = [c for c in sorted(set(base_cycles)) if c_lock.matches_number(float(c))]

    # Respect short_pattern_id lock
    sp_lock = locks.get("short_pattern_id", VariableLockSpec())
    active_sps = [sp for sp in short_pats if sp_lock.matches_discrete(sp.id)]
    if not active_sps and short_pats:
        active_sps = short_pats

    il_mode_lock = locks.get("interleaving_mode", VariableLockSpec())
    il_seq_lock = locks.get("interleaving_sequence", VariableLockSpec())
    kf_lock = locks.get("k_full", VariableLockSpec())
    ks_lock = locks.get("k_short", VariableLockSpec())
    lay_s_lock = locks.get("layover_short_end", VariableLockSpec())
    shift_lock = locks.get("p3_core_shift", VariableLockSpec())
    off_lock = locks.get("offset_short", VariableLockSpec())

    # Respect single-slot pattern pins (key: "slot_0", "slot_1", ...)
    slot_pins: Dict[int, str] = {}
    for lk, spec in locks.items():
        if lk.startswith("slot_") and spec.mode == "pinned" and spec.value in ("full", "short"):
            try:
                slot_pins[int(lk.split("_", 1)[1])] = str(spec.value)
            except ValueError:
                pass

    raw_cands: List[Dict[str, Any]] = []
    st_map = scen.infrastructure.station_map()

    def _pack(sol: Any, sp: Optional[Any], mode_name: str, seq: Optional[Sequence[str]], core_shift: Fraction) -> Dict[str, Any]:
        groups = [
            {
                "name": g.group_name,
                "share": round(g.demand_share, 4),
                "mean_wait": round(float(g.mean_wait), 4),
                "p90_wait": round(float(g.p90_wait), 4),
                "max_wait": round(float(g.max_wait), 4),
                "mean_generalized": round(float(g.mean_generalized), 4),
            }
            for g in sol.groups
        ]
        worst_w = max((g["p90_wait"] for g in groups), default=0.0)
        obj = _score_candidate(
            float(sol.mean_generalized),
            lower_is_better=True,
            fleet_active=sol.fleet.active_fleet,
            cv_fwd=sol.overlap_cv_fwd,
            cv_bwd=sol.overlap_cv_bwd,
            worst_group_wait=worst_w,
            profile=profile,
            groups=groups,
        )
        neck = canonical_necklace(seq) if seq else (f"{sol.k_full}:{sol.k_short}",)
        div_key = f"P3|T={float(sol.cycle_period):g}|tb={sol.turnback_station or 'none'}|{mode_name}|{','.join(neck)}|N={sol.fleet.active_fleet}"
        draft_out = {
            **{k: v for k, v in working_draft.items() if k in ("arrivalMode", "allowBranchTransfer", "sharedPool")},
            "cyclePeriod": float(sol.cycle_period),
            "kFull": sol.k_full,
            "kShort": sol.k_short,
            "shortPatternId": sp.id if sp is not None else working_draft.get("shortPatternId"),
            "offsetShort": float(sol.offset_short),
            "layoverShortEnd": float(sol.layover_short_end),
            "layoverFullEnd": float(working_draft.get("layoverFullEnd", 4)),
            "p3InterleavingMode": mode_name,
            "p3InterleavingSeq": list(seq) if seq else None,
            "p3CoreShift": float(core_shift),
        }
        seq_lbl = (
            "(" + "、".join("大" if x == "full" else "小" for x in seq) + ")"
            if seq
            else f"{sol.k_full}:{sol.k_short}"
        )
        return {
            "diversity_key": div_key,
            "regime_label": sol.regime_label,
            "label": f"T={float(sol.cycle_period):g}m · {seq_lbl} · {sol.fleet.active_fleet}列",
            "score": obj,
            "primary_value": round(float(sol.mean_generalized), 4),
            "lower_is_better": True,
            "draft": draft_out,
            "metrics": {
                "objective_score": obj,
                "primary_value": round(float(sol.mean_generalized), 4),
                "mean_generalized": round(float(sol.mean_generalized), 4),
                "fleet_active": sol.fleet.active_fleet,
                "max_tph": round(float(sol.overlap_tph), 2),
                "cv_fwd": round(sol.overlap_cv_fwd, 4),
                "cv_bwd": round(sol.overlap_cv_bwd, 4),
                "worst_group_wait": round(worst_w, 3),
            },
            "groups": groups,
            "timing_vec": (float(sol.offset_short), float(sol.layover_short_end), float(core_shift)),
        }

    # 1. Core-uniform interleaving candidates
    if il_mode_lock.matches_discrete("core_uniform"):
        seqs_to_try: List[Tuple[str, ...]] = list(DEFAULT_CORE_UNIFORM_SEQUENCES)
        user_seq = working_draft.get("p3InterleavingSeq")
        if isinstance(user_seq, list) and user_seq and all(x in ("full", "short") for x in user_seq):
            t_u = tuple(user_seq)
            if t_u not in seqs_to_try:
                seqs_to_try.insert(0, t_u)
        if il_seq_lock.mode == "pinned" and isinstance(il_seq_lock.value, (list, tuple)):
            seqs_to_try = [tuple(str(x) for x in il_seq_lock.value)]

        for cyc in cycles:
            for sp in active_sps:
                min_tb = st_map[sp.stops[-1]].min_turnback or Fraction(3)
                for seq in seqs_to_try:
                    # C04: Any pinned slot_i requires sequence length > i AND matching class!
                    if any(i >= len(seq) or seq[i] != val for i, val in slot_pins.items()):
                        continue
                    kf = sum(1 for x in seq if x == "full")
                    ks = sum(1 for x in seq if x == "short")
                    if kf == 0 or not kf_lock.matches_number(kf) or not ks_lock.matches_number(ks):
                        continue
                    _, _, ideal_lay = build_p3_interleaving_departures(
                        scen, full_pattern=full_pat, short_pattern=sp, cycle_period=cyc, interleaving_sequence=seq
                    )
                    lay_cands: List[Fraction] = []
                    if lay_s_lock.mode == "pinned" and lay_s_lock.value is not None:
                        lay_cands = [parse_time(lay_s_lock.value)]
                    else:
                        base_lays = {min_tb, ideal_lay, min_tb + Fraction(1), min_tb + Fraction(2)}
                        # Also scan half-minute grid around min_tb..min_tb+min(10, cyc)
                        v = min_tb
                        while v <= min_tb + min(Fraction(10), cyc):
                            base_lays.add(v)
                            v += Fraction(1)
                        lay_cands = [l for l in sorted(base_lays) if l >= min_tb and lay_s_lock.matches_number(float(l))]

                    shift_cands = (
                        [parse_time(shift_lock.value)]
                        if shift_lock.mode == "pinned" and shift_lock.value is not None
                        else [s for s in (Fraction(0), Fraction(-1, 2), Fraction(1, 2), Fraction(-1), Fraction(1)) if shift_lock.matches_number(float(s))]
                    )
                    for l_s in lay_cands:
                        for sh in shift_cands:
                            sol = evaluate_p3_plan(
                                scen,
                                full_pattern=full_pat,
                                short_pattern=sp,
                                cycle_period=cyc,
                                k_full=kf,
                                k_short=ks,
                                offset_short=Fraction(0),
                                layover_short_end=l_s,
                                interleaving_sequence=seq,
                                short_phase_shift=sh,
                            )
                            if sol.feasible:
                                raw_cands.append(_pack(sol, sp, "core_uniform", seq, sh))

    # 2. Independent pattern-uniform candidates (skip if slot pins require core_uniform)
    if il_mode_lock.matches_discrete("independent") and not slot_pins and il_seq_lock.mode != "pinned":
        ratios = [(1, 0), (2, 0), (1, 1), (1, 2), (2, 1), (3, 2)]
        wkf = working_draft.get("kFull")
        wks = working_draft.get("kShort")
        if wkf is not None and wks is not None and (int(wkf), int(wks)) not in ratios:
            ratios.append((int(wkf), int(wks)))
        for cyc in cycles:
            for kf, ks in ratios:
                if not kf_lock.matches_number(kf) or not ks_lock.matches_number(ks):
                    continue
                if ks == 0:
                    sol = evaluate_p3_plan(
                        scen,
                        full_pattern=full_pat,
                        short_pattern=None,
                        cycle_period=cyc,
                        k_full=kf,
                        k_short=0,
                        offset_short=Fraction(0),
                    )
                    if sol.feasible:
                        raw_cands.append(_pack(sol, None, "independent", None, Fraction(0)))
                    continue
                for sp in active_sps:
                    min_tb = st_map[sp.stops[-1]].min_turnback or Fraction(3)
                    off_cands = (
                        [parse_time(off_lock.value)]
                        if off_lock.mode == "pinned" and off_lock.value is not None
                        else [
                            Fraction(i, 2)
                            for i in range(0, int(float(cyc / max(kf, ks)) * 2) + 1, 2)
                            if off_lock.matches_number(i / 2)
                        ]
                    )
                    if not off_cands:
                        off_cands = [Fraction(0)]
                    lay_cands = (
                        [parse_time(lay_s_lock.value)]
                        if lay_s_lock.mode == "pinned" and lay_s_lock.value is not None
                        else [
                            min_tb + Fraction(k)
                            for k in range(0, min(8, int(float(cyc)) + 1), 2)
                            if lay_s_lock.matches_number(float(min_tb + Fraction(k)))
                        ]
                    )
                    for l_s in lay_cands:
                        for off in off_cands:
                            sol = evaluate_p3_plan(
                                scen,
                                full_pattern=full_pat,
                                short_pattern=sp,
                                cycle_period=cyc,
                                k_full=kf,
                                k_short=ks,
                                offset_short=off % cyc,
                                layover_short_end=l_s,
                            )
                            if sol.feasible:
                                raw_cands.append(_pack(sol, sp, "independent", None, Fraction(0)))

    return raw_cands


def _deduplicate_and_rank(
    raw_cands: List[Dict[str, Any]],
    *,
    solve_mode: str,
    top_k: int,
    rel_gap_pct: float,
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Two-level structural deduplication + Pareto Skyline marking."""
    if not raw_cands:
        return [], []

    # Level 1: bucket by diversity_key, keep best score per bucket
    buckets: Dict[str, Dict[str, Any]] = {}
    for c in raw_cands:
        dk = c["diversity_key"]
        prev = buckets.get(dk)
        if prev is None or c["score"] < prev["score"]:
            buckets[dk] = c

    unique = sorted(buckets.values(), key=lambda x: (x["score"], x["metrics"]["fleet_active"]))

    # Level 2: if tightly locked (<= 2 unique structures), surface non-dominated timing tradeoffs from raw_cands
    if len(unique) <= 2 and len(raw_cands) > len(unique):
        sorted_raw = sorted(raw_cands, key=lambda x: x["score"])
        chosen: List[Dict[str, Any]] = [sorted_raw[0]]
        for cand in sorted_raw[1:]:
            if len(chosen) >= min(5, top_k):
                break
            tv = cand.get("timing_vec", ())
            far_enough = True
            for prev in chosen:
                ptv = prev.get("timing_vec", ())
                if len(tv) == len(ptv) and tv:
                    dist = math.sqrt(sum((a - b) ** 2 for a, b in zip(tv, ptv)))
                    if dist < 0.75:
                        far_enough = False
                        break
            if far_enough:
                chosen.append(cand)
        unique = chosen

    # Pareto frontier over (fleet_active, primary_value)
    by_fleet: Dict[int, Dict[str, Any]] = {}
    for c in raw_cands:
        nf = int(c["metrics"]["fleet_active"])
        prev = by_fleet.get(nf)
        better = (
            c["primary_value"] < prev["primary_value"]
            if c.get("lower_is_better", True)
            else c["primary_value"] > prev["primary_value"]
        ) if prev else True
        if better:
            by_fleet[nf] = c

    pareto_list: List[Dict[str, Any]] = []
    best_y: Optional[float] = None
    for nf in sorted(by_fleet):
        c = by_fleet[nf]
        y = c["primary_value"]
        lb = c.get("lower_is_better", True)
        if best_y is None or (y < best_y - 1e-6 if lb else y > best_y + 1e-6):
            pareto_list.append(c)
            best_y = y

    pareto_keys = {c["diversity_key"] for c in pareto_list}

    if solve_mode == "pareto_frontier":
        final_list = pareto_list[:top_k]
    elif solve_mode == "local_polish":
        final_list = unique[: min(5, top_k)]
    else:
        best_sc = unique[0]["score"]
        thresh = best_sc * (1.0 + rel_gap_pct / 100.0) if best_sc > 0 else best_sc + abs(best_sc) * (rel_gap_pct / 100.0) + 5.0
        filtered = [c for c in unique if c["score"] <= thresh + 1e-6]
        final_list = (filtered if filtered else unique)[:top_k]
        # Ensure Pareto frontier members are also represented, then restore strict objective ordering
        existing_dks = {c["diversity_key"] for c in final_list}
        for pc in pareto_list:
            if pc["diversity_key"] not in existing_dks and len(final_list) < top_k:
                final_list.append(pc)
                existing_dks.add(pc["diversity_key"])
        final_list.sort(key=lambda x: (x["score"], x["metrics"]["fleet_active"]))

    out_cands: List[Dict[str, Any]] = []
    pareto_ids: List[str] = []
    for idx, c in enumerate(final_list):
        cid = f"cand_{idx + 1:02d}"
        tags: List[str] = []
        if idx == 0:
            tags.append("best_objective")
        if c["diversity_key"] in pareto_keys:
            tags.append("pareto_optimal")
            pareto_ids.append(cid)
        entry = {
            "candidate_id": cid,
            "rank": idx + 1,
            "label": c["label"],
            "tags": tags,
            "diversity_key": c["diversity_key"],
            "regime_label": c["regime_label"],
            "crosses_locks": c.get("crosses_locks", []),
            "draft": c["draft"],
            "metrics": c["metrics"],
            "groups": c["groups"],
        }
        out_cands.append(entry)
    return out_cands, pareto_ids


def _collect_generic_candidates(
    scen: OperatingScenario,
    working_draft: Mapping[str, Any],
    locks: Mapping[str, VariableLockSpec],
    profile: ObjectiveProfile,
    *,
    progress_cb: Optional[Callable[[int, int, str, Optional[float]], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> List[Dict[str, Any]]:
    """Collect lock-filtered candidates for P0, P1, P2, P4, P5, P6, P7."""
    pt = scen.meta.problem_type
    out: List[Dict[str, Any]] = []
    base_flags = {k: working_draft[k] for k in ("arrivalMode", "allowBranchTransfer", "sharedPool") if k in working_draft}

    if pt == "P0":
        res = solve_p0_dispatch(scen)
        k_lock = locks.get("trip_count", VariableLockSpec())
        for p in res.frontier:
            if not k_lock.matches_number(len(p.departures)):
                continue
            mw = float(p.mean_wait)
            sc = _score_candidate(mw, lower_is_better=True, fleet_active=len(p.departures), cv_fwd=0.0, cv_bwd=0.0, worst_group_wait=mw, profile=profile)
            out.append(
                {
                    "diversity_key": f"P0|K={len(p.departures)}",
                    "regime_label": "peak_concentrated",
                    "label": f"{len(p.departures)} 班 · 均候 {mw:.2f}m",
                    "score": sc,
                    "primary_value": round(mw, 4),
                    "lower_is_better": True,
                    "draft": {**base_flags, "departures": [float(d) for d in p.departures], "p01Blend": 100, "p01Shift": 0},
                    "metrics": {"objective_score": sc, "primary_value": round(mw, 4), "mean_generalized": round(mw, 4), "fleet_active": len(p.departures), "cv_fwd": 0.0, "cv_bwd": 0.0, "worst_group_wait": round(mw, 3)},
                    "groups": [{"name": "全线乘客", "share": 1.0, "mean_generalized": round(mw, 4)}],
                }
            )
    elif pt == "P1":
        res = optimize_p1(scen)
        k_lock = locks.get("trip_count", VariableLockSpec())
        for s in res.fleet_frontier:
            if not k_lock.matches_number(s.trips):
                continue
            mw = float(s.mean_wait)
            sc = _score_candidate(mw, lower_is_better=True, fleet_active=s.fleet_used, cv_fwd=0.0, cv_bwd=0.0, worst_group_wait=mw, profile=profile)
            out.append(
                {
                    "diversity_key": f"P1|N={s.fleet_used}|K={s.trips}",
                    "regime_label": s.regime_label,
                    "label": f"{s.fleet_used}列 / {s.trips}班 · 均候 {mw:.2f}m",
                    "score": sc,
                    "primary_value": round(mw, 4),
                    "lower_is_better": True,
                    "draft": {**base_flags, "departures": [float(d) for d in s.departures], "p01Blend": 100, "p01Shift": 0},
                    "metrics": {"objective_score": sc, "primary_value": round(mw, 4), "mean_generalized": round(mw, 4), "fleet_active": s.fleet_used, "cv_fwd": 0.0, "cv_bwd": 0.0, "worst_group_wait": round(mw, 3)},
                    "groups": [{"name": "全线乘客", "share": 1.0, "mean_generalized": round(mw, 4)}],
                }
            )
    elif pt == "P2":
        res = optimize_p2(scen)
        h_lock = locks.get("main_headway", VariableLockSpec())
        ph_lock = locks.get("main_phase", VariableLockSpec())
        lay_lock = locks.get("layover_end", VariableLockSpec())

        pat = scen.service_plan.patterns[0]
        st_map = scen.infrastructure.station_map()
        min_tb_end = st_map[pat.stops[-1]].min_turnback or Fraction(3)
        min_tb_start = st_map[pat.stops[0]].min_turnback or Fraction(3)
        ext_base_h = {l.id: l.baseline_headway for l in scen.infrastructure.external_lines}
        ext_base_phi = {l.id: l.baseline_phase for l in scen.infrastructure.external_lines}

        # Start with unconstrained optimal per headway, AND directly search locked phase/layover grid (C03!)
        p2_solutions: List[Any] = list(res.by_headway)
        ps = scen.service_plan.periodic_structure
        h_cands = list(ps.cycle_candidates) if (ps and ps.cycle_candidates) else [Fraction(8), Fraction(10), Fraction(12), Fraction(15)]
        if working_draft.get("mainHeadway") is not None:
            wh = parse_time(working_draft["mainHeadway"])
            if wh not in h_cands:
                h_cands.append(wh)
        if h_lock.mode == "pinned" and h_lock.value is not None:
            h_cands = [parse_time(h_lock.value)]
        else:
            h_cands = [h for h in h_cands if h_lock.matches_number(float(h))]

        # Enumerate grid when phase/layover lock is active OR to include working draft / nearby feasible points
        if ph_lock.mode != "free" or lay_lock.mode != "free" or h_lock.mode != "free":
            base_supps_list: List[Dict[str, Fraction]] = [{}]
            w_supps = {k: parse_time(v) for k, v in (working_draft.get("runSupplements") or {}).items() if float(parse_time(v)) > 0}
            if w_supps:
                base_supps_list.append(w_supps)
            for s_val in (Fraction(1, 2), Fraction(1)):
                base_supps_list.append({"S3-S4": s_val, "S4-S3": s_val})

            for h in h_cands:
                if ph_lock.mode == "pinned" and ph_lock.value is not None:
                    ph_cands = [parse_time(ph_lock.value) % h]
                else:
                    ph_cands = [Fraction(k, 2) for k in range(int(h * 2)) if ph_lock.matches_number(k / 2.0)]
                if lay_lock.mode == "pinned" and lay_lock.value is not None:
                    lay_cands = [parse_time(lay_lock.value)]
                else:
                    lay_max = min_tb_end + min(h, Fraction(12))
                    lay_cands = []
                    lv = min_tb_end
                    while lv <= lay_max:
                        if lay_lock.matches_number(float(lv)):
                            lay_cands.append(lv)
                        lv += Fraction(1)
                for phi in ph_cands:
                    for lay in lay_cands:
                        for supps in base_supps_list:
                            sol = evaluate_p2_solution(
                                scen,
                                main_headway=h,
                                main_phase=phi,
                                external_headways=ext_base_h,
                                external_phases=ext_base_phi,
                                layover_end=lay,
                                layover_start=min_tb_start,
                                run_supplements=supps,
                            )
                            if sol.feasible:
                                p2_solutions.append(sol)

        seen_p2: set[Tuple[Any, ...]] = set()
        for s in p2_solutions:
            if not s.feasible:
                continue
            if not h_lock.matches_number(float(s.main_headway)):
                continue
            if not ph_lock.matches_number(float(s.main_phase)):
                continue
            if not lay_lock.matches_number(float(s.layover_end)):
                continue
            sig = (s.main_headway, s.main_phase, s.layover_end, tuple(sorted(s.run_supplements.items())))
            if sig in seen_p2:
                continue
            seen_p2.add(sig)
            obj_val = float(s.total_objective)
            tot_w = max(1.0, sum(float(x.weight) for x in s.flow_breakdown))
            groups = [
                {
                    "name": f"{f.hub} {f.from_line}{f.from_dir}→{f.to_line}{f.to_dir}",
                    "share": round(float(f.weight) / tot_w, 4),
                    "mean_generalized": round(float(f.mean_wait), 3),
                }
                for f in s.flow_breakdown
            ]
            worst_w = max((float(f.max_wait) for f in s.flow_breakdown), default=0.0)
            sc = _score_candidate(obj_val, lower_is_better=True, fleet_active=s.fleet_main, cv_fwd=0.0, cv_bwd=0.0, worst_group_wait=worst_w, profile=profile, groups=groups)
            supp_mask = ",".join(sorted(k for k, v in s.run_supplements.items() if float(v) > 0)) or "none"
            out.append(
                {
                    "diversity_key": f"P2|h={float(s.main_headway):g}|ph={float(s.main_phase):g}|N={s.fleet_main}|{s.regime_label}|s={supp_mask}",
                    "regime_label": s.regime_label,
                    "label": f"h={float(s.main_headway):g}m · φ={float(s.main_phase):g}m · {s.fleet_main}列",
                    "score": sc,
                    "primary_value": round(obj_val, 3),
                    "lower_is_better": True,
                    "draft": {
                        **base_flags,
                        "mainHeadway": float(s.main_headway),
                        "mainPhase": float(s.main_phase),
                        "layoverEnd": float(s.layover_end),
                        "runSupplements": {k: float(v) for k, v in s.run_supplements.items()},
                    },
                    "metrics": {
                        "objective_score": sc,
                        "primary_value": round(obj_val, 3),
                        "mean_generalized": round(obj_val, 3),
                        "fleet_active": s.fleet_main,
                        "max_tph": round(60.0 / max(1.0, float(s.main_headway)), 2),
                        "cv_fwd": 0.0,
                        "cv_bwd": 0.0,
                        "worst_group_wait": round(worst_w, 3),
                        "transfer_cost": round(float(s.total_objective - s.entry_wait_cost - s.through_ride_penalty), 2),
                        "entry_cost": round(float(s.entry_wait_cost), 2),
                        "supplement_cost": round(float(s.through_ride_penalty), 2),
                    },
                    "groups": groups,
                }
            )
    elif pt == "P4":
        res = optimize_p4(scen)
        c_lock = locks.get("cycle_period", VariableLockSpec())
        pt_lock = locks.get("pattern_trips", VariableLockSpec())
        max_tph = working_draft.get("maxTphLimit")
        # C04: Consume P4 slot_* locks against trunk_interleaving
        p4_slot_pins: Dict[int, str] = {}
        role_alias = {
            "B1": "branch_primary",
            "B2": "branch_secondary",
            "C": "trunk_core_short",
            "J": "junction_turnback",
            "Sh": "branch_shuttle",
        }
        for lk, lv in locks.items():
            if lk.startswith("slot_") and lv.mode == "pinned" and lv.value is not None:
                try:
                    idx = int(lk.split("_", 1)[1])
                    raw_val = str(lv.value)
                    p4_slot_pins[idx] = role_alias.get(raw_val, raw_val)
                except ValueError:
                    pass
        for s in res.all_candidates:
            if not s.feasible:
                continue
            if not c_lock.matches_number(float(s.cycle_period)):
                continue
            if pt_lock.mode == "pinned" and isinstance(pt_lock.value, Mapping):
                if any(int(s.pattern_trips.get(k, 0)) != int(v) for k, v in pt_lock.value.items()):
                    continue
            if any(i >= len(s.trunk_interleaving) or s.trunk_interleaving[i] != val for i, val in p4_slot_pins.items()):
                continue
            if max_tph is not None and float(s.trunk_core_tph) > float(max_tph) + 1e-6:
                continue
            groups = [
                {"name": g.group_name, "share": round(g.demand_share, 4), "mean_generalized": round(float(g.mean_generalized), 4), "p90_wait": round(float(g.p90_wait), 3)}
                for g in s.groups
            ]
            worst_w = max((g["p90_wait"] for g in groups), default=0.0)
            sc = _score_candidate(float(s.mean_generalized), lower_is_better=True, fleet_active=s.fleet.active_fleet, cv_fwd=s.trunk_core_cv_fwd, cv_bwd=0.0, worst_group_wait=worst_w, profile=profile, groups=groups)
            neck = canonical_necklace(s.trunk_interleaving)
            trips_sig = ",".join(f"{k}:{v}" for k, v in sorted(s.pattern_trips.items()) if v > 0)
            p4_regime_zh = {
                "even_branches": "主辅均衡",
                "asym_branches": "主辅差异",
                "core_short_turn": "核心加密",
                "branch_shuttle": "辅支穿梭",
                "junction_turnback": "分叉折返",
                "trunk_core_short": "核心小交路",
            }.get(str(s.regime_label), str(s.regime_label))
            p4_draft: Dict[str, Any] = {
                **base_flags,
                "cyclePeriod": float(s.cycle_period),
                "p4PatternTrips": dict(s.pattern_trips),
                "p4PatternDepartures": {k: [float(v) for v in vs] for k, vs in s.pattern_departures.items()},
                "p4BranchLayovers": {k: float(v) for k, v in s.branch_layovers.items()},
            }
            if working_draft.get("fleetMaxOverride") is not None:
                p4_draft["fleetMaxOverride"] = working_draft.get("fleetMaxOverride")
            if working_draft.get("maxTphLimit") is not None:
                p4_draft["maxTphLimit"] = working_draft.get("maxTphLimit")
            out.append(
                {
                    "diversity_key": f"P4|T={float(s.cycle_period):g}|{trips_sig}|{','.join(neck)}|N={s.fleet.active_fleet}",
                    "regime_label": s.regime_label,
                    "label": f"T={float(s.cycle_period):g}m · {p4_regime_zh} · {s.fleet.active_fleet}列",
                    "score": sc,
                    "primary_value": round(float(s.mean_generalized), 4),
                    "lower_is_better": True,
                    "draft": p4_draft,
                    "metrics": {"objective_score": sc, "primary_value": round(float(s.mean_generalized), 4), "mean_generalized": round(float(s.mean_generalized), 4), "fleet_active": s.fleet.active_fleet, "max_tph": round(float(s.trunk_core_tph), 2), "cv_fwd": round(s.trunk_core_cv_fwd, 4), "cv_bwd": 0.0, "worst_group_wait": round(worst_w, 3)},
                    "groups": groups,
                }
            )
    elif pt == "P5":
        res = optimize_p5(scen)
        sym_lock = locks.get("symmetric_departure", VariableLockSpec())
        curfew = parse_time(working_draft.get("curfew", scen.optimization.constraints["maintenance_curfew"]))
        s_list = [res.best, res.baseline]
        # Also evaluate symmetric optimum if requested/for diversity
        for d_try in (4, 5, 6, 7, 8, 9, 10, 11, 12, 13):
            sol_sym = evaluate_p5_plan(scen, dep_fwd=Fraction(d_try), dep_bwd=Fraction(d_try), curfew_override=curfew)
            if sol_sym.feasible:
                s_list.append(sol_sym)
        for s in s_list:
            if not s.feasible:
                continue
            is_sym = abs(float(s.dep_fwd) - float(s.dep_bwd)) < 1e-6
            if sym_lock.mode == "pinned" and bool(sym_lock.value) and not is_sym:
                continue
            net = float(s.net_score)
            conn_sig = ",".join(sorted(f.flow_id for f in s.flow_results if f.connected))
            hold_sig = ",".join(sorted(list(s.extra_holds_fwd.keys()) + list(s.extra_holds_bwd.keys())))
            out.append(
                {
                    "diversity_key": f"P5|conn={conn_sig}|hold={hold_sig}|sym={int(is_sym)}",
                    "regime_label": s.regime_label,
                    "label": f"可达 {int(s.reached_weight)}人 · 净分 {net:.1f}",
                    "score": -net,
                    "primary_value": round(net, 2),
                    "lower_is_better": False,
                    "draft": {
                        **base_flags,
                        "depFwd": float(s.dep_fwd),
                        "depBwd": float(s.dep_bwd),
                        "p5Symmetric": is_sym,
                        "extraHoldsFwd": {k: float(v) for k, v in s.extra_holds_fwd.items()},
                        "extraHoldsBwd": {k: float(v) for k, v in s.extra_holds_bwd.items()},
                        "curfew": float(curfew),
                    },
                    "metrics": {"objective_score": round(-net, 2), "primary_value": round(net, 2), "mean_generalized": round(net, 2), "fleet_active": 2, "cv_fwd": 0.0, "cv_bwd": 0.0, "worst_group_wait": 0.0},
                    "groups": [{"name": f"{f.hub} {f.from_line}{f.from_dir}→{f.to_line}{f.to_dir}", "share": round(float(f.weight) / max(1.0, float(s.total_weight)), 4), "mean_generalized": 0.0 if f.connected else 30.0} for f in s.flow_results],
                }
            )
    elif pt == "P6":
        res = optimize_p6(scen)
        ph_lock = locks.get("planned_phase", VariableLockSpec())
        cap_lock = locks.get("hold_cap", VariableLockSpec())
        s_pool = [res.best, res.baseline, res.rule_f5_solution, *res.hold_frontier]
        if ph_lock.mode == "pinned" and ph_lock.value is not None:
            ph_f = parse_time(ph_lock.value)
            for cap_half in range(0, 13):
                s_pool.append(evaluate_p6_policy(scen, phase=ph_f, hold_cap=Fraction(cap_half, 2)))
        for s in s_pool:
            if not ph_lock.matches_number(float(s.phase)) or not cap_lock.matches_number(float(s.hold_cap)):
                continue
            cost = float(s.expected_total_cost)
            out.append(
                {
                    "diversity_key": f"P6|{s.regime_label}|ph={round(float(s.phase)*2)/2}|cap={round(float(s.hold_cap)*2)/2}",
                    "regime_label": s.regime_label,
                    "label": f"发车 +{float(s.phase):g}m · 上限 {float(s.hold_cap):g}m · 成本 {cost:.1f}",
                    "score": round(cost, 4),
                    "primary_value": round(cost, 4),
                    "lower_is_better": True,
                    "draft": {**base_flags, "plannedPhase": float(s.phase), "holdCap": float(s.hold_cap)},
                    "metrics": {"objective_score": round(cost, 4), "primary_value": round(cost, 4), "mean_generalized": round(cost, 4), "fleet_active": 1, "cv_fwd": 0.0, "cv_bwd": 0.0, "worst_group_wait": round(float(s.expected_transfer_wait), 3)},
                    "groups": [
                        {"name": "换乘候车成本", "share": 0.5, "mean_generalized": round(float(s.expected_transfer_cost), 2)},
                        {"name": "车上与下游延误", "share": 0.5, "mean_generalized": round(float(s.expected_onboard_cost + s.expected_downstream_cost), 2)},
                    ],
                }
            )
    elif pt == "P7":
        bi_lock = locks.get("bidirectional", VariableLockSpec())
        bi = bool(bi_lock.value) if bi_lock.mode == "pinned" and bi_lock.value is not None else bool(working_draft.get("p7Bidirectional", False))
        # Fixed bug from Stage 4 worker: optimize_p7 takes (scenario, bidirectional=..., progress_cb=..., cancel_check=...)
        def _p7_prog(done: int, total: int, msg: str) -> None:
            if progress_cb:
                # Map inner P7 search into [25%, 85%] range so UI progresses smoothly
                mapped_done = 25 + int(60 * done / max(1, total))
                progress_cb(mapped_done, 100, msg, None)

        res = optimize_p7(scen, bidirectional=bi, progress_cb=_p7_prog, cancel_check=cancel_check)
        c_lock = locks.get("cycle_period", VariableLockSpec())
        ke_lock = locks.get("k_express", VariableLockSpec())
        kl_lock = locks.get("k_local", VariableLockSpec())
        es_lock = locks.get("express_stops", VariableLockSpec())
        max_tph = working_draft.get("maxTphLimit")
        # C04: Consume P7 slot_* locks against cyclic ordered departure sequence
        p7_slot_pins: Dict[int, str] = {}
        p7_alias = {"E": "express", "L": "local", "快": "express", "慢": "local"}
        for lk, lv in locks.items():
            if lk.startswith("slot_") and lv.mode == "pinned" and lv.value is not None:
                try:
                    idx = int(lk.split("_", 1)[1])
                    raw_val = str(lv.value)
                    p7_slot_pins[idx] = p7_alias.get(raw_val, raw_val)
                except ValueError:
                    pass
        for s in res.all_candidates:
            if not s.feasible:
                continue
            if not c_lock.matches_number(float(s.cycle_period)):
                continue
            if not ke_lock.matches_number(s.k_express) or not kl_lock.matches_number(s.k_local):
                continue
            if es_lock.mode == "pinned" and isinstance(es_lock.value, (list, tuple)):
                if tuple(s.express_stops) != tuple(es_lock.value):
                    continue
            if p7_slot_pins:
                T_s = float(s.cycle_period)
                ordered_ev = sorted(
                    [(float(d) % T_s, "local") for d in s.local_departures]
                    + [((float(s.express_offset) + i * T_s / max(1, s.k_express)) % T_s, "express") for i in range(s.k_express)],
                    key=lambda x: (x[0], 0 if x[1] == "express" else 1),
                )
                ordered_cls = [c for _, c in ordered_ev]
                if any(i >= len(ordered_cls) or ordered_cls[i] != val for i, val in p7_slot_pins.items()):
                    continue
            tph = float(60 * (s.k_express + s.k_local) / s.cycle_period)
            if max_tph is not None and tph > float(max_tph) + 1e-6:
                continue
            groups = [
                {"name": g.group_name, "share": round(g.demand_share, 4), "mean_generalized": round(float(g.mean_generalized), 4)}
                for g in s.groups
            ]
            sc = _score_candidate(float(s.mean_generalized), lower_is_better=True, fleet_active=s.fleet.active_fleet, cv_fwd=0.0, cv_bwd=0.0, worst_group_wait=float(s.max_local_gap), profile=profile, groups=groups)
            ov_sig = ",".join(f"{k}:{v}" for k, v in s.overtake_counts)
            p7_draft: Dict[str, Any] = {
                **base_flags,
                "cyclePeriod": float(s.cycle_period),
                "kExpress": s.k_express,
                "kLocal": s.k_local,
                "expressStops": list(s.express_stops),
                "expressOffset": float(s.express_offset),
                "overtakeDwell": {k: float(v) for k, v in s.local_overtake_dwell.items()},
                "localDepartures": [float(d) for d in s.local_departures],
                "p7Bidirectional": bi,
                "p7ExpTurnbackExtra": float(s.exp_turnback_extra),
                "p7LocTurnbackExtra": float(s.loc_turnback_extra),
            }
            if working_draft.get("fleetMaxOverride") is not None:
                p7_draft["fleetMaxOverride"] = working_draft.get("fleetMaxOverride")
            if working_draft.get("maxTphLimit") is not None:
                p7_draft["maxTphLimit"] = working_draft.get("maxTphLimit")
            if working_draft.get("maxLocalWait") is not None:
                p7_draft["maxLocalWait"] = working_draft.get("maxLocalWait")
            out.append(
                {
                    "diversity_key": f"P7|T={float(s.cycle_period):g}|e={s.k_express}|l={s.k_local}|ov={ov_sig}|N={s.fleet.active_fleet}|bi={int(bi)}",
                    "regime_label": s.regime_label,
                    "label": f"T={float(s.cycle_period):g}m · {s.k_express}快{s.k_local}慢 · {s.fleet.active_fleet}列",
                    "score": sc,
                    "primary_value": round(float(s.mean_generalized), 4),
                    "lower_is_better": True,
                    "draft": p7_draft,
                    "metrics": {"objective_score": sc, "primary_value": round(float(s.mean_generalized), 4), "mean_generalized": round(float(s.mean_generalized), 4), "fleet_active": s.fleet.active_fleet, "max_tph": round(tph, 2), "cv_fwd": 0.0, "cv_bwd": 0.0, "worst_group_wait": round(float(s.max_local_gap), 2)},
                    "groups": groups,
                }
            )
    return out


def diagnose_1lock_relaxation(
    raw_scen: Dict[str, Any],
    working_draft: Mapping[str, Any],
    locks: Mapping[str, VariableLockSpec],
    profile: ObjectiveProfile,
) -> Dict[str, Any]:
    """Probe single-lock/planning-boundary relaxations when locked problem is proven infeasible.

    Per review-5.md Rule 1: NEVER suggests relaxing physical safety minimums!
    """
    suggestions: List[Dict[str, Any]] = []
    pt = raw_scen.get("meta", {}).get("problem_type", "")

    # 1. Probe exact minimum feasible fleet in O(1) by lifting fleet_max cap once
    cur_fl = raw_scen.get("service_plan", {}).get("fleet", {}).get("max_trains")
    if cur_fl is not None:
        test_raw = deepcopy(raw_scen)
        test_raw["service_plan"]["fleet"]["max_trains"] = None
        scen_t = OperatingScenario.from_dict(test_raw)
        cands = (
            _collect_p3_candidates(scen_t, working_draft, locks, profile)
            if pt == "P3"
            else _collect_generic_candidates(scen_t, working_draft, locks, profile)
        )
        if cands:
            min_fl_cand = min(cands, key=lambda c: (int(c["metrics"]["fleet_active"]), c["score"]))
            req_fl = int(min_fl_cand["metrics"]["fleet_active"])
            if req_fl > int(cur_fl):
                suggestions.append(
                    {
                        "target": "fleet_max",
                        "layer": "边界",
                        "label": f"放宽车底上限 ({cur_fl} → {req_fl} 列)",
                        "patch_lock": {"fleet_max": {"mode": "bounded", "max": req_fl}},
                        "patch_draft": {"fleetMaxOverride": req_fl},
                        "estimated_primary": min_fl_cand["primary_value"],
                    }
                )

    # 2. Try relaxing each single non-physical pinned lock
    for lk, spec in locks.items():
        if lk in PHYSICAL_SAFETY_KEYS or spec.mode == "free":
            continue
        relaxed = {k: (VariableLockSpec("free") if k == lk else v) for k, v in locks.items()}
        scen_t = OperatingScenario.from_dict(raw_scen)
        cands = (
            _collect_p3_candidates(scen_t, working_draft, relaxed, profile)
            if pt == "P3"
            else _collect_generic_candidates(scen_t, working_draft, relaxed, profile)
        )
        if cands:
            best = min(cands, key=lambda c: c["score"])
            suggestions.append(
                {
                    "target": lk,
                    "layer": "约束锁",
                    "label": f"放开锁定项 {lk}",
                    "patch_lock": {lk: {"mode": "free"}},
                    "patch_draft": {},
                    "estimated_primary": best["primary_value"],
                }
            )
            if len(suggestions) >= 3:
                break

    return {
        "proven": True,
        "conflict_core": [k for k, v in locks.items() if v.mode != "free"] + (["fleet_max"] if cur_fl is not None else []),
        "suggestions": suggestions,
    }


def solve_v2(
    request: Mapping[str, Any],
    progress_cb: Optional[Callable[[int, int, str, Optional[float]], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """Execute a lock-aware, multi-mode, non-destructive SolveRequestV2."""
    t0 = time.perf_counter()
    run_id = f"run_{uuid.uuid4().hex[:10]}"
    raw_scen = request.get("scenario")
    if not isinstance(raw_scen, dict):
        raise ValueError("solve.start 缺少合法的 scenario 对象")

    working_draft = dict(request.get("working_draft") or {})
    scope = str(request.get("scope") or "custom_locks")
    solve_mode = str(request.get("solve_mode") or "diverse_topk")
    pool_cfg = request.get("pool_config") if isinstance(request.get("pool_config"), Mapping) else {}
    top_k = max(1, min(30, int(pool_cfg.get("top_k", 8))))
    rel_gap_pct = float(pool_cfg.get("rel_gap_pct", 15.0))
    profile = ObjectiveProfile.from_raw(request.get("objective_profile"))
    source_variant_id = str(request.get("source_variant_id") or "var_active")
    source_revision = int(request.get("source_revision") or 0)
    source_scenario_id = str(raw_scen.get("meta", {}).get("id") or "")
    source_workspace_id = str(request.get("source_workspace_id") or "")

    if progress_cb:
        progress_cb(1, 4, "校验约束锁与目标配置档…", None)

    patched_raw = _apply_profile_to_scenario(raw_scen, profile, working_draft)
    scen = OperatingScenario.from_dict(patched_raw)
    pt = scen.meta.problem_type

    eff_locks, suspended_locks = _normalize_scope_locks(pt, scope, request.get("locks") or {}, working_draft)

    if progress_cb:
        mode_zh = {
            "local_polish": "局部精调",
            "diverse_topk": "多样候选",
            "pareto_frontier": "帕累托前沿",
            "global_explore": "全局探索",
        }.get(solve_mode, solve_mode)
        progress_cb(2, 4, f"正在按「{mode_zh}」模式求解 {pt}…", None)

    raw_cands = (
        _collect_p3_candidates(scen, working_draft, eff_locks, profile)
        if pt == "P3"
        else _collect_generic_candidates(
            scen, working_draft, eff_locks, profile, progress_cb=progress_cb, cancel_check=cancel_check
        )
    )

    if progress_cb:
        progress_cb(3, 4, f"正在去重并生成候选池与差异剖析（共 {len(raw_cands)} 可行点）…", raw_cands[0]["primary_value"] if raw_cands else None)

    if not raw_cands:
        infeas = diagnose_1lock_relaxation(patched_raw, working_draft, eff_locks, profile)
        if progress_cb:
            progress_cb(4, 4, "当前锁组合下无可行解，已生成单锁松弛建议", None)
        return {
            "run_id": run_id,
            "problem_type": pt,
            "status": "infeasible_proven",
            "solve_mode": solve_mode,
            "scope": scope,
            "source_workspace_id": source_workspace_id,
            "source_scenario_id": source_scenario_id,
            "source_variant_id": source_variant_id,
            "source_revision": source_revision,
            "locks_applied": {k: v.to_dict() for k, v in eff_locks.items()},
            "suspended_locks": suspended_locks,
            "objective_profile_used": profile.to_dict(),
            "candidates": [],
            "pareto_frontier": {"axes": ["fleet_active", "primary_value"], "candidate_ids": []},
            "infeasibility_report": infeas,
            "diagnostics": {
                "elapsed_ms": int((time.perf_counter() - t0) * 1000),
                "evaluated_total": 0,
                "feasible_count": 0,
                "unique_structures": 0,
                "solver_engine": "constrained_exact_v2",
            },
        }

    # Mark crosses_locks when scope == global_explore
    orig_locks = {str(k): VariableLockSpec.from_raw(v) for k, v in (request.get("locks") or {}).items()}
    if suspended_locks:
        lock_to_draft = {
            "cycle_period": "cyclePeriod",
            "k_full": "kFull",
            "k_short": "kShort",
            "short_pattern_id": "shortPatternId",
            "interleaving_mode": "p3InterleavingMode",
            "interleaving_sequence": "p3InterleavingSeq",
            "main_headway": "mainHeadway",
            "k_express": "kExpress",
            "k_local": "kLocal",
            "bidirectional": "p7Bidirectional",
        }
        for c in raw_cands:
            crossed: List[str] = []
            for sk in suspended_locks:
                dk = lock_to_draft.get(sk)
                if dk and orig_locks.get(sk) and orig_locks[sk].value is not None and c["draft"].get(dk) != orig_locks[sk].value:
                    crossed.append(sk)
            c["crosses_locks"] = crossed

    candidates, pareto_ids = _deduplicate_and_rank(raw_cands, solve_mode=solve_mode, top_k=top_k, rel_gap_pct=rel_gap_pct)

    # Evaluate working_draft baseline metrics for accurate Diff
    working_eval = run_eval_v2(patched_raw, working_draft, objective_profile=profile.to_dict())
    w_metrics = working_eval.get("metrics", {})
    w_groups = working_eval.get("groups", [])

    for c in candidates:
        c["diff_vs_working"] = _build_diff_vs_working(
            working_draft, c["draft"], eff_locks, w_metrics, c["metrics"], w_groups, c["groups"]
        )

    best_val = candidates[0]["metrics"]["primary_value"] if candidates else None
    if progress_cb:
        progress_cb(4, 4, f"求解完成（产出 {len(candidates)} 个多样化候选方案）", best_val)

    return {
        "run_id": run_id,
        "problem_type": pt,
        "status": "optimal",
        "solve_mode": solve_mode,
        "scope": scope,
        "source_workspace_id": source_workspace_id,
        "source_scenario_id": source_scenario_id,
        "source_variant_id": source_variant_id,
        "source_revision": source_revision,
        "locks_applied": {k: v.to_dict() for k, v in eff_locks.items()},
        "suspended_locks": suspended_locks,
        "objective_profile_used": profile.to_dict(),
        "candidates": candidates,
        "pareto_frontier": {"axes": ["fleet_active", "primary_value"], "candidate_ids": pareto_ids},
        "infeasibility_report": None,
        "diagnostics": {
            "elapsed_ms": int((time.perf_counter() - t0) * 1000),
            "evaluated_total": len(raw_cands),
            "feasible_count": len(raw_cands),
            "unique_structures": len(candidates),
            "solver_engine": "constrained_exact_v2",
        },
    }


def run_eval_v2(
    scenario_dict: Dict[str, Any],
    draft: Mapping[str, Any],
    *,
    locks: Optional[Mapping[str, Any]] = None,
    objective_profile: Optional[Mapping[str, Any]] = None,
) -> Dict[str, Any]:
    """Synchronous exact Python evaluation across P0-P7 for desktop parity & Diff baselines."""
    profile = ObjectiveProfile.from_raw(objective_profile)
    patched = _apply_profile_to_scenario(scenario_dict, profile, draft)
    scen = OperatingScenario.from_dict(patched)
    pt = scen.meta.problem_type

    metrics: Dict[str, Any] = {}
    groups: List[Dict[str, Any]] = []
    feasible = True
    violations: List[str] = []

    if pt == "P0":
        deps = [parse_time(d) for d in (draft.get("departures") or [6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66, 72, 78, 84, 90])]
        ap = scen.timetable.aperiodic
        prob = DispatchProblem.from_dict(
            {
                "unit": scen.meta.time_unit,
                "horizon": format_time(scen.meta.horizon or Fraction(90)),
                "step": ap.get("step", format_time(scen.meta.granularity)),
                "min_headway": ap["min_headway"],
                "max_headway": ap["max_headway"],
                "demand": [
                    {"end": format_time(b.t_end), "rate": format_time(b.rate)}
                    for b in sorted(scen.demand.od_blocks, key=lambda x: x.t_start)
                ],
            }
        )
        try:
            res = evaluate_dispatch(prob, deps)
            feasible = True
            mw = float(res.mean_wait)
        except Exception as exc:
            feasible = False
            violations.append(str(exc))
            mw = 0.0
        metrics = {"primary_value": round(mw, 4), "mean_generalized": round(mw, 4), "fleet_active": len(deps), "cv_fwd": 0.0, "cv_bwd": 0.0, "worst_group_wait": round(mw, 3)}
        groups = [{"name": "全线乘客", "share": 1.0, "mean_generalized": round(mw, 4)}]
    elif pt == "P1":
        deps = [parse_time(d) for d in (draft.get("departures") or [6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66, 72, 78, 84, 90])]
        res = evaluate_p1_departures(scen, deps)
        feasible = res.feasible
        mw = float(res.mean_wait)
        metrics = {"primary_value": round(mw, 4), "mean_generalized": round(mw, 4), "fleet_active": res.fleet_used, "cv_fwd": 0.0, "cv_bwd": 0.0, "worst_group_wait": round(mw, 3)}
        groups = [{"name": "全线乘客", "share": 1.0, "mean_generalized": round(mw, 4)}]
    elif pt == "P2":
        pat = scen.service_plan.patterns[0]
        st_map = scen.infrastructure.station_map()
        min_tb_start = st_map[pat.stops[0]].min_turnback or Fraction(3)
        ext_base_h = {l.id: l.baseline_headway for l in scen.infrastructure.external_lines}
        ext_base_phi = {l.id: l.baseline_phase for l in scen.infrastructure.external_lines}
        h = parse_time(draft.get("mainHeadway", 10))
        phi = parse_time(draft.get("mainPhase", 0))
        lay = parse_time(draft.get("layoverEnd", 4))
        supps = {k: parse_time(v) for k, v in (draft.get("runSupplements") or {}).items()}
        res = evaluate_p2_solution(
            scen,
            main_headway=h,
            main_phase=phi,
            external_headways=ext_base_h,
            external_phases=ext_base_phi,
            layover_end=lay,
            layover_start=min_tb_start,
            run_supplements=supps,
        )
        feasible = res.feasible
        if not feasible:
            if scen.service_plan.fleet.max_trains is not None and res.fleet_main > scen.service_plan.fleet.max_trains:
                violations.append(f"需要车底 {res.fleet_main} 列，超过上限 {scen.service_plan.fleet.max_trains} 列")
            else:
                violations.append("当前相位、折返或附加时分组合违反 P2 物理约束")
        tot_w = max(1.0, sum(float(x.weight) for x in res.flow_breakdown))
        transfer_cost = float(res.total_objective - res.entry_wait_cost - res.through_ride_penalty)
        metrics = {
            "primary_value": round(float(res.total_objective), 3),
            "mean_generalized": round(float(res.total_objective), 3),
            "fleet_active": res.fleet_main,
            "max_tph": round(60.0 / max(1.0, float(h)), 2),
            "cv_fwd": 0.0,
            "cv_bwd": 0.0,
            "transfer_cost": round(transfer_cost, 2),
            "entry_cost": round(float(res.entry_wait_cost), 2),
            "supplement_cost": round(float(res.through_ride_penalty), 2),
        }
        groups = [
            {
                "name": f"{f.hub} {f.from_line}{f.from_dir}→{f.to_line}{f.to_dir}",
                "share": round(float(f.weight) / tot_w, 4),
                "mean_generalized": round(float(f.mean_wait), 3),
            }
            for f in res.flow_breakdown
        ]
    elif pt == "P3":
        full_pat = next(p for p in scen.service_plan.patterns if p.service_class == "full")
        short_pats = [p for p in scen.service_plan.patterns if p.service_class == "short_turn"]
        sp = next((p for p in short_pats if p.id == draft.get("shortPatternId")), short_pats[0] if short_pats else None)
        cyc = parse_time(draft.get("cyclePeriod", 12))
        seq = draft.get("p3InterleavingSeq") if draft.get("p3InterleavingMode") == "core_uniform" else None
        res = evaluate_p3_plan(
            scen,
            full_pattern=full_pat,
            short_pattern=sp,
            cycle_period=cyc,
            k_full=int(draft.get("kFull", 2)),
            k_short=int(draft.get("kShort", 0)),
            offset_short=parse_time(draft.get("offsetShort", float(cyc) / 2)),
            layover_short_end=parse_time(draft.get("layoverShortEnd", 4)),
            layover_full_end=parse_time(draft.get("layoverFullEnd", 4)) if draft.get("layoverFullEnd") is not None else None,
            interleaving_sequence=seq,
            short_phase_shift=parse_time(draft.get("p3CoreShift", 0)),
        )
        feasible = res.feasible
        if not feasible and scen.service_plan.fleet.max_trains is not None and res.fleet.active_fleet > scen.service_plan.fleet.max_trains:
            violations.append(f"需要车底 {res.fleet.active_fleet} 列，超过上限 {scen.service_plan.fleet.max_trains} 列")
        groups = [{"name": g.group_name, "share": round(g.demand_share, 4), "mean_generalized": round(float(g.mean_generalized), 4), "p90_wait": round(float(g.p90_wait), 3)} for g in res.groups]
        metrics = {
            "primary_value": round(float(res.mean_generalized), 4),
            "mean_generalized": round(float(res.mean_generalized), 4),
            "fleet_active": res.fleet.active_fleet,
            "max_tph": round(float(res.overlap_tph), 2),
            "cv_fwd": round(res.overlap_cv_fwd, 4),
            "cv_bwd": round(res.overlap_cv_bwd, 4),
            "worst_group_wait": max((g["p90_wait"] for g in groups), default=0.0),
        }
    elif pt == "P4":
        # C02: Exact P4 evaluation instead of hardcoded placeholder!
        topo = parse_y_topology(scen)
        patterns_by_role = legal_y_patterns(topo)
        cyc = parse_time(draft.get("cyclePeriod", 20))
        raw_trips = draft.get("p4PatternTrips") or {}
        pid_to_role = {p.id: r for r, p in patterns_by_role.items()}
        for p in scen.service_plan.patterns:
            if p.service_class in patterns_by_role:
                pid_to_role[p.id] = p.service_class
        role_counts: Dict[str, int] = {}
        for k, v in raw_trips.items():
            cnt = int(v or 0)
            if cnt > 0:
                role = pid_to_role.get(str(k), str(k))
                if role in patterns_by_role:
                    role_counts[role] = cnt
        if not role_counts:
            role_counts = {"branch_primary": 1, "branch_secondary": 1}

        raw_deps = draft.get("p4PatternDepartures") or {}
        trunk_roles = [r for r in ("branch_primary", "branch_secondary", "trunk_core_short", "junction_turnback") if role_counts.get(r, 0) > 0]
        trunk_events: List[Tuple[Fraction, str]] = []
        used_explicit_deps = False
        for r in trunk_roles:
            pid = patterns_by_role[r].id
            dlist = raw_deps.get(pid) or raw_deps.get(r)
            if isinstance(dlist, list) and len(dlist) == role_counts[r]:
                used_explicit_deps = True
                for dv in dlist:
                    trunk_events.append((parse_time(dv) % cyc, r))
            else:
                step = cyc / role_counts[r]
                for i in range(role_counts[r]):
                    trunk_events.append(((i * step) % cyc, r))
        if used_explicit_deps:
            trunk_events.sort(key=lambda x: x[0])
            trunk_interleaving = [r for _, r in trunk_events]
            trunk_departures = [t for t, _ in trunk_events]
        else:
            trunk_interleaving = list(_spread_interleaving(role_counts, trunk_roles))
            m_tr = max(1, len(trunk_interleaving))
            trunk_departures = [i * cyc / m_tr for i in range(len(trunk_interleaving))]

        sh_phase = Fraction(0)
        if role_counts.get("branch_shuttle", 0) > 0:
            sh_pid = patterns_by_role["branch_shuttle"].id
            sh_d = raw_deps.get(sh_pid) or raw_deps.get("branch_shuttle")
            if isinstance(sh_d, list) and sh_d:
                sh_phase = parse_time(sh_d[0]) % cyc

        raw_lays = draft.get("p4BranchLayovers") or {}
        branch_lays = {pid_to_role.get(str(k), str(k)): parse_time(v) for k, v in raw_lays.items()}

        res = evaluate_p4_plan(
            scen,
            topo,
            patterns_by_role,
            cycle_period=cyc,
            role_counts=role_counts,
            trunk_interleaving=trunk_interleaving,
            trunk_departures=trunk_departures,
            shuttle_phase=sh_phase,
            branch_layovers=branch_lays,
        )
        feasible = res.feasible
        max_tph = draft.get("maxTphLimit")
        if max_tph is not None and float(res.trunk_core_tph) > float(max_tph) + 1e-6:
            feasible = False
            violations.append(f"干线最高频率 {float(res.trunk_core_tph):.1f} 列/h 超过上限 {float(max_tph):g} 列/h")
        if scen.service_plan.fleet.max_trains is not None and res.fleet.active_fleet > scen.service_plan.fleet.max_trains:
            feasible = False
            violations.append(f"需要车底 {res.fleet.active_fleet} 列，超过上限 {scen.service_plan.fleet.max_trains} 列")
        if not feasible and not violations:
            violations.append("当前 Y 形线交路配比、相位或安全间隔违反运行约束")
        groups = [
            {"name": g.group_name, "share": round(g.demand_share, 4), "mean_generalized": round(float(g.mean_generalized), 4), "p90_wait": round(float(g.p90_wait), 3)}
            for g in res.groups
        ]
        metrics = {
            "primary_value": round(float(res.mean_generalized), 4),
            "mean_generalized": round(float(res.mean_generalized), 4),
            "fleet_active": res.fleet.active_fleet,
            "max_tph": round(float(res.trunk_core_tph), 2),
            "cv_fwd": round(res.trunk_core_cv_fwd, 4),
            "cv_bwd": 0.0,
            "worst_group_wait": max((g["p90_wait"] for g in groups), default=0.0),
        }
    elif pt == "P5":
        curfew = parse_time(draft.get("curfew", scen.optimization.constraints["maintenance_curfew"]))
        hf = {k: parse_time(v) for k, v in (draft.get("extraHoldsFwd") or {}).items()}
        hb = {k: parse_time(v) for k, v in (draft.get("extraHoldsBwd") or {}).items()}
        res = evaluate_p5_plan(
            scen,
            dep_fwd=parse_time(draft.get("depFwd", 5)),
            dep_bwd=parse_time(draft.get("depBwd", 5)),
            extra_holds_fwd=hf,
            extra_holds_bwd=hb,
            curfew_override=curfew,
        )
        feasible = res.feasible
        if not feasible:
            violations.append(f"末班车终到时刻超过维修天窗截止 +{float(curfew):g}m")
        metrics = {"primary_value": round(float(res.net_score), 2), "mean_generalized": round(float(res.net_score), 2), "fleet_active": 2, "max_tph": 4.0, "cv_fwd": 0.0, "cv_bwd": 0.0}
        groups = [{"name": f"{f.hub} {f.from_line}{f.from_dir}→{f.to_line}{f.to_dir}", "share": round(float(f.weight) / max(1.0, float(res.total_weight)), 4), "mean_generalized": 0.0 if f.connected else 30.0} for f in res.flow_results]
    elif pt == "P6":
        res = evaluate_p6_policy(scen, phase=parse_time(draft.get("plannedPhase", 2)), hold_cap=parse_time(draft.get("holdCap", 2)))
        tot_cost = max(1e-6, float(res.expected_total_cost))
        tr_c = float(res.expected_transfer_cost)
        ob_c = float(res.expected_onboard_cost)
        ds_c = float(res.expected_downstream_cost)
        metrics = {
            "primary_value": round(float(res.expected_total_cost), 4),
            "mean_generalized": round(float(res.expected_total_cost), 4),
            "fleet_active": 1,
            "max_tph": round(60.0 / max(1.0, float(parse_time(scen.timetable.perturbation.get("headway", 10)))), 2),
            "cv_fwd": 0.0,
            "cv_bwd": 0.0,
            "catch_probability": round(float(res.catch_probability), 4),
            "transfer_cost": round(tr_c, 2),
            "onboard_cost": round(ob_c, 2),
            "downstream_cost": round(ds_c, 2),
        }
        groups = [
            {"name": "换乘候车代价", "share": round(tr_c / tot_cost, 4), "mean_generalized": round(tr_c, 2)},
            {"name": "车上乘客延误代价", "share": round(ob_c / tot_cost, 4), "mean_generalized": round(ob_c, 2)},
            {"name": "下游折返传导代价", "share": round(ds_c / tot_cost, 4), "mean_generalized": round(ds_c, 2)},
        ]
    elif pt == "P7":
        # C02: Exact P7 evaluation instead of hardcoded placeholder!
        loc_pat = next(p for p in scen.service_plan.patterns if p.service_class == "local")
        exp_pat = next((p for p in scen.service_plan.patterns if p.service_class == "express"), None)
        full_stops = tuple(loc_pat.stops)
        exp_stops_raw = draft.get("expressStops")
        exp_stops = tuple(exp_stops_raw) if isinstance(exp_stops_raw, list) and exp_stops_raw else (tuple(exp_pat.stops) if exp_pat else full_stops)
        cyc = parse_time(draft.get("cyclePeriod", 20))
        kl = max(0, int(draft.get("kLocal", 2)))
        ke = max(0, int(draft.get("kExpress", 1)))
        exp_off = parse_time(draft.get("expressOffset", 0))
        ov_dwell = {str(k): parse_time(v) for k, v in (draft.get("overtakeDwell") or {}).items()}
        loc_deps_raw = draft.get("localDepartures")
        loc_deps = [parse_time(d) for d in loc_deps_raw] if isinstance(loc_deps_raw, list) and len(loc_deps_raw) == kl else None
        bi = bool(draft.get("p7Bidirectional", False))
        exp_tb_ex = parse_time(draft.get("p7ExpTurnbackExtra", 0))
        loc_tb_ex = parse_time(draft.get("p7LocTurnbackExtra", 0))
        res = evaluate_p7_plan(
            scen,
            full_stops=full_stops,
            express_stops=exp_stops,
            cycle_period=cyc,
            k_express=ke,
            k_local=kl,
            express_offset=exp_off,
            local_extra_dwell=ov_dwell,
            local_departures=loc_deps,
            bidirectional=bi,
            exp_turnback_extra=exp_tb_ex,
            loc_turnback_extra=loc_tb_ex,
        )
        feasible = res.feasible
        tph = float(60 * (ke + kl) / cyc) if cyc > 0 else 0.0
        max_tph = draft.get("maxTphLimit")
        if max_tph is not None and tph > float(max_tph) + 1e-6:
            feasible = False
            violations.append(f"总开行频率 {tph:.1f} 列/h 超过上限 {float(max_tph):g} 列/h")
        if scen.service_plan.fleet.max_trains is not None and res.fleet.active_fleet > scen.service_plan.fleet.max_trains:
            feasible = False
            violations.append(f"需要车底 {res.fleet.active_fleet} 列，超过上限 {scen.service_plan.fleet.max_trains} 列")
        if res.violations:
            violations.extend(list(res.violations))
        if not feasible and not violations:
            violations.append("当前快慢车组合违反追踪间隔、越行待避或小站最大间隔约束")
        groups = [
            {"name": g.group_name, "share": round(g.demand_share, 4), "mean_generalized": round(float(g.mean_generalized), 4)}
            for g in res.groups
        ]
        metrics = {
            "primary_value": round(float(res.mean_generalized), 4),
            "mean_generalized": round(float(res.mean_generalized), 4),
            "fleet_active": res.fleet.active_fleet,
            "max_tph": round(tph, 2),
            "cv_fwd": 0.0,
            "cv_bwd": 0.0,
            "worst_group_wait": round(float(res.max_local_gap), 2),
        }
    else:
        return {
            "problem_type": pt,
            "evaluated": False,
            "feasible": False,
            "violations": [f"未实现场景类型 {pt} 的后台评价"],
            "metrics": {},
            "groups": [],
        }

    return {
        "problem_type": pt,
        "evaluated": True,
        "feasible": feasible,
        "violations": violations,
        "metrics": metrics,
        "groups": groups,
    }
