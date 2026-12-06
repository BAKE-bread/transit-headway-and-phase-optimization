"""Variance-based Global Sensitivity Analysis (Sobol S_i and S_Ti via Jansen 1999 estimator, CR-005)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Sequence
import numpy as np


@dataclass(frozen=True)
class SobolIndexResult:
    param: str
    s1: float
    st: float
    interaction_gap: float
    strongly_coupled: bool  # True if S_Ti - S_i > 0.15 per 03-rule-extraction-spec.md

    def to_dict(self) -> Dict[str, object]:
        return {
            "param": self.param,
            "s1": round(self.s1, 4),
            "st": round(self.st, 4),
            "interaction_gap": round(self.interaction_gap, 4),
            "strongly_coupled": self.strongly_coupled,
        }


def compute_sobol_indices(
    y_all: Sequence[float],
    param_names: Sequence[str],
    base_n: int,
) -> List[SobolIndexResult]:
    """Compute Jansen (1999) first-order S_i and total-order S_Ti indices from Saltelli output vector.

    `y_all` layout: [y_A (base_n), y_B (base_n), y_AB_0 (base_n), ..., y_AB_{d-1} (base_n)].
    """
    d = len(param_names)
    expected = base_n * (d + 2)
    if len(y_all) != expected:
        raise ValueError(f"期望 {expected} 个求值点，实际收到 {len(y_all)}")

    arr = np.asarray(y_all, dtype=float)
    y_a = arr[:base_n]
    y_b = arr[base_n : 2 * base_n]
    var_y = float(np.var(np.concatenate([y_a, y_b]), ddof=1))

    results: List[SobolIndexResult] = []
    if var_y <= 1e-15:
        for name in param_names:
            results.append(SobolIndexResult(name, 0.0, 0.0, 0.0, False))
        return results

    for i, name in enumerate(param_names):
        y_ab = arr[(2 + i) * base_n : (3 + i) * base_n]
        # Jansen (1999) estimators:
        # S_1 = 1 - mean((y_B - y_AB)^2) / (2 * Var(Y))
        # S_T = mean((y_A - y_AB)^2) / (2 * Var(Y))
        s1_raw = 1.0 - float(np.mean((y_b - y_ab) ** 2)) / (2.0 * var_y)
        st_raw = float(np.mean((y_a - y_ab) ** 2)) / (2.0 * var_y)
        s1 = max(0.0, min(1.0, s1_raw))
        st = max(0.0, min(1.0, st_raw))
        gap = max(0.0, st - s1)
        results.append(
            SobolIndexResult(
                param=name,
                s1=s1,
                st=st,
                interaction_gap=gap,
                strongly_coupled=(gap > 0.15),
            )
        )

    results.sort(key=lambda r: (-r.st, -r.s1))
    return results
