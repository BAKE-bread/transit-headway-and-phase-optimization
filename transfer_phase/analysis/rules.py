"""Interpretable shallow CART rule extraction and out-of-sample Regret Audit (03-rule-extraction-spec.md)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple
import numpy as np


@dataclass(frozen=True)
class SweepPoint:
    params: Dict[str, float]
    optimal_regime: str
    optimal_objective: float
    regime_objectives: Dict[str, float]
    extra: Dict[str, float] = None  # type: ignore

    def __post_init__(self) -> None:
        if self.extra is None:
            object.__setattr__(self, "extra", {})


@dataclass(frozen=True)
class RuleCondition:
    param: str
    op: str  # "<=" | ">"
    value: float

    def matches(self, params: Mapping[str, float]) -> bool:
        v = params[self.param]
        return (v <= self.value) if self.op == "<=" else (v > self.value)

    def to_dict(self) -> Dict[str, Any]:
        return {"param": self.param, "op": self.op, "value": self.value}


@dataclass(frozen=True)
class RuleCard:
    rule_id: str
    problem_type: str
    title: str
    conditions: Tuple[RuleCondition, ...]
    recommended_regime: str
    action_summary: str
    validation: Dict[str, Any]
    linked_law: str
    representative_point: Dict[str, float]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "rule_id": self.rule_id,
            "problem_type": self.problem_type,
            "title": self.title,
            "conditions": [c.to_dict() for c in self.conditions],
            "recommended_regime": self.recommended_regime,
            "action_summary": self.action_summary,
            "validation": dict(self.validation),
            "linked_law": self.linked_law,
            "representative_point": dict(self.representative_point),
        }


def _round_sig2(val: float) -> float:
    if val == 0.0:
        return 0.0
    mag = int(np.floor(np.log10(abs(val))))
    return float(round(val, max(0, 2 - mag)))


def _gini(labels: np.ndarray) -> float:
    if len(labels) == 0:
        return 0.0
    _, counts = np.unique(labels, return_counts=True)
    probs = counts / len(labels)
    return float(1.0 - np.sum(probs * probs))


@dataclass
class _TreeNode:
    regime: str
    feature_idx: Optional[int] = None
    threshold: Optional[float] = None
    left: Optional[_TreeNode] = None
    right: Optional[_TreeNode] = None


def _fit_cart(
    X: np.ndarray,
    y: np.ndarray,
    *,
    max_depth: int = 3,
    min_leaf: int = 10,
    depth: int = 0,
) -> _TreeNode:
    vals, counts = np.unique(y, return_counts=True)
    majority = str(vals[int(np.argmax(counts))])
    cur_gini = _gini(y)
    if depth >= max_depth or cur_gini <= 1e-9 or len(y) < 2 * min_leaf:
        return _TreeNode(regime=majority)

    n_samples, n_features = X.shape
    best_gain = 0.0
    best_feat: Optional[int] = None
    best_thr: Optional[float] = None

    for f in range(n_features):
        col = X[:, f]
        uniq = np.unique(col)
        if len(uniq) < 2:
            continue
        # Evaluate candidate midpoints (at most 32 quantiles for speed)
        if len(uniq) > 33:
            cands = np.quantile(uniq, np.linspace(0.05, 0.95, 31))
        else:
            cands = (uniq[:-1] + uniq[1:]) / 2.0
        for thr in cands:
            thr_r = _round_sig2(float(thr))
            left_mask = col <= thr_r
            n_l = int(np.sum(left_mask))
            n_r = n_samples - n_l
            if n_l < min_leaf or n_r < min_leaf:
                continue
            g = (n_l * _gini(y[left_mask]) + n_r * _gini(y[~left_mask])) / n_samples
            gain = cur_gini - g
            if gain > best_gain + 1e-9:
                best_gain = gain
                best_feat = f
                best_thr = thr_r

    if best_feat is None or best_thr is None:
        return _TreeNode(regime=majority)

    mask = X[:, best_feat] <= best_thr
    return _TreeNode(
        regime=majority,
        feature_idx=best_feat,
        threshold=best_thr,
        left=_fit_cart(X[mask], y[mask], max_depth=max_depth, min_leaf=min_leaf, depth=depth + 1),
        right=_fit_cart(X[~mask], y[~mask], max_depth=max_depth, min_leaf=min_leaf, depth=depth + 1),
    )


def _extract_leaves(
    node: _TreeNode,
    param_names: Sequence[str],
    prefix: Tuple[RuleCondition, ...] = (),
) -> List[Tuple[Tuple[RuleCondition, ...], str]]:
    if node.feature_idx is None or node.threshold is None or node.left is None or node.right is None:
        return [(prefix, node.regime)]
    pname = param_names[node.feature_idx]
    left_cond = RuleCondition(pname, "<=", node.threshold)
    right_cond = RuleCondition(pname, ">", node.threshold)
    return _extract_leaves(node.left, param_names, prefix + (left_cond,)) + _extract_leaves(
        node.right, param_names, prefix + (right_cond,)
    )


def _simplify_conditions(conds: Sequence[RuleCondition]) -> Tuple[RuleCondition, ...]:
    """Merge redundant inequalities on the same parameter."""
    upper: Dict[str, float] = {}
    lower: Dict[str, float] = {}
    for c in conds:
        if c.op == "<=":
            upper[c.param] = min(upper[c.param], c.value) if c.param in upper else c.value
        else:
            lower[c.param] = max(lower[c.param], c.value) if c.param in lower else c.value
    out: List[RuleCondition] = []
    for p in sorted(set(upper) | set(lower)):
        if p in lower:
            out.append(RuleCondition(p, ">", lower[p]))
        if p in upper:
            out.append(RuleCondition(p, "<=", upper[p]))
    return tuple(out)


def audit_rule_on_holdout(
    conditions: Sequence[RuleCondition],
    recommended_regime: str,
    holdout_points: Sequence[SweepPoint],
) -> Tuple[Dict[str, Any], Dict[str, float]]:
    """Evaluate coverage, match rate, mean/P95/max regret %, and grade on independent LHS holdout."""
    matched = [pt for pt in holdout_points if all(c.matches(pt.params) for c in conditions)]
    n_tot = len(holdout_points)
    n_hit = len(matched)
    if n_hit == 0:
        return (
            {
                "test_samples": n_tot,
                "matched_samples": 0,
                "coverage": 0.0,
                "match_rate": 0.0,
                "mean_regret_pct": 100.0,
                "p95_regret_pct": 100.0,
                "max_regret_pct": 100.0,
                "grade": "weak_trend",
            },
            {},
        )

    matches_opt = sum(1 for pt in matched if pt.optimal_regime == recommended_regime)
    regrets: List[float] = []
    for pt in matched:
        opt_j = pt.optimal_objective
        rec_j = pt.regime_objectives.get(recommended_regime)
        if rec_j is None:
            regrets.append(100.0)
        elif abs(opt_j) <= 1e-12:
            regrets.append(0.0 if abs(rec_j) <= 1e-12 else 100.0)
        else:
            regrets.append(max(0.0, (rec_j - opt_j) / abs(opt_j) * 100.0))

    r_arr = np.asarray(regrets, dtype=float)
    mean_reg = float(np.mean(r_arr))
    p95_reg = float(np.percentile(r_arr, 95))
    max_reg = float(np.max(r_arr))
    # Spec gate: mean_regret <= 3% AND p95_regret <= 8%
    grade = "recommended" if (mean_reg <= 3.0 and p95_reg <= 8.0) else "weak_trend"

    # Representative point closest to centroid of matched region
    pnames = list(matched[0].params.keys())
    centroid = {p: float(np.mean([pt.params[p] for pt in matched])) for p in pnames}
    rep = min(
        matched,
        key=lambda pt: sum((pt.params[p] - centroid[p]) ** 2 for p in pnames),
    ).params

    return (
        {
            "test_samples": n_tot,
            "matched_samples": n_hit,
            "coverage": round(n_hit / n_tot, 4),
            "match_rate": round(matches_opt / n_hit, 4),
            "mean_regret_pct": round(mean_reg, 3),
            "p95_regret_pct": round(p95_reg, 3),
            "max_regret_pct": round(max_reg, 3),
            "grade": grade,
        },
        {k: round(v, 4) for k, v in rep.items()},
    )


def extract_rule_cards(
    problem_type: str,
    param_names: Sequence[str],
    train_points: Sequence[SweepPoint],
    holdout_points: Sequence[SweepPoint],
    *,
    regime_titles: Mapping[str, Tuple[str, str]],
    linked_law: str,
    max_depth: int = 3,
    min_leaf_fraction: float = 0.05,
) -> List[RuleCard]:
    """Fit shallow CART on train_points, audit each leaf on independent holdout_points, and return RuleCards."""
    if not train_points:
        return []
    X = np.array([[pt.params[p] for p in param_names] for pt in train_points], dtype=float)
    y = np.array([pt.optimal_regime for pt in train_points], dtype=object)
    min_leaf = max(5, int(len(train_points) * min_leaf_fraction))
    tree = _fit_cart(X, y, max_depth=max_depth, min_leaf=min_leaf)
    leaves = _extract_leaves(tree, param_names)

    cards: List[RuleCard] = []
    for idx, (raw_conds, reg) in enumerate(leaves, start=1):
        conds = _simplify_conditions(raw_conds)
        val_dict, rep = audit_rule_on_holdout(conds, reg, holdout_points)
        if val_dict["matched_samples"] == 0:
            continue
        title, action = regime_titles.get(reg, (f"选用结构 {reg}", f"采用 {reg} 方案。"))
        cards.append(
            RuleCard(
                rule_id=f"R-{problem_type}-{idx:02d}",
                problem_type=problem_type,
                title=title,
                conditions=conds,
                recommended_regime=reg,
                action_summary=action,
                validation=val_dict,
                linked_law=linked_law,
                representative_point=rep,
            )
        )
    cards.sort(key=lambda c: (-c.validation["coverage"], c.validation["mean_regret_pct"]))
    return cards
