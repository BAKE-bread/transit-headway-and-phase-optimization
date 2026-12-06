"""Parameter-space experimental design (2D grid, LHS holdout, Saltelli-Sobol sequences)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Sequence, Tuple
import numpy as np
from scipy.stats import qmc


@dataclass(frozen=True)
class ParameterAxis:
    name: str
    low: float
    high: float
    label: str = ""

    def scale(self, unit_vals: np.ndarray) -> np.ndarray:
        return self.low + unit_vals * (self.high - self.low)


def grid_2d(axis_x: ParameterAxis, axis_y: ParameterAxis, nx: int = 21, ny: int = 21) -> Tuple[np.ndarray, np.ndarray, List[Dict[str, float]]]:
    """Generate uniform 2D grid for regime phase diagrams."""
    xs = np.linspace(axis_x.low, axis_x.high, nx)
    ys = np.linspace(axis_y.low, axis_y.high, ny)
    points: List[Dict[str, float]] = []
    for y in ys:
        for x in xs:
            points.append({axis_x.name: float(x), axis_y.name: float(y)})
    return xs, ys, points


def latin_hypercube(axes: Sequence[ParameterAxis], n_samples: int, *, seed: int = 42) -> List[Dict[str, float]]:
    """Generate independent Latin Hypercube samples for out-of-sample rule validation."""
    d = len(axes)
    sampler = qmc.LatinHypercube(d=d, seed=seed)
    unit = sampler.random(n=n_samples)
    out: List[Dict[str, float]] = []
    for row in unit:
        out.append({ax.name: float(ax.low + row[i] * (ax.high - ax.low)) for i, ax in enumerate(axes)})
    return out


@dataclass(frozen=True)
class SaltelliDesign:
    axes: Tuple[ParameterAxis, ...]
    base_n: int
    matrix_a: np.ndarray        # (base_n, d)
    matrix_b: np.ndarray        # (base_n, d)
    matrices_ab: Tuple[np.ndarray, ...]  # d matrices, each (base_n, d)

    def all_parameter_dicts(self) -> List[Dict[str, float]]:
        """Flatten A, B, AB_0, ..., AB_{d-1} into evaluation list of length base_n * (d + 2)."""
        mats = [self.matrix_a, self.matrix_b, *self.matrices_ab]
        names = [ax.name for ax in self.axes]
        out: List[Dict[str, float]] = []
        for mat in mats:
            for row in mat:
                out.append({names[i]: float(row[i]) for i in range(len(names))})
        return out


def saltelli_sobol_design(axes: Sequence[ParameterAxis], base_n: int = 64, *, seed: int = 123) -> SaltelliDesign:
    """Build exact Saltelli sampling matrices A, B, and A_B^(i) using Sobol QMC."""
    d = len(axes)
    # Power-of-two Sobol sample size >= base_n
    m_pow = int(np.ceil(np.log2(max(2, base_n))))
    n_actual = 2 ** m_pow
    sampler = qmc.Sobol(d=2 * d, scramble=True, seed=seed)
    u = sampler.random_base2(m=m_pow)  # (n_actual, 2d)
    u_a = u[:, :d]
    u_b = u[:, d:]

    lows = np.array([ax.low for ax in axes], dtype=float)
    highs = np.array([ax.high for ax in axes], dtype=float)
    mat_a = lows + u_a * (highs - lows)
    mat_b = lows + u_b * (highs - lows)

    mats_ab: List[np.ndarray] = []
    for i in range(d):
        ab = mat_a.copy()
        ab[:, i] = mat_b[:, i]
        mats_ab.append(ab)

    return SaltelliDesign(
        axes=tuple(axes),
        base_n=n_actual,
        matrix_a=mat_a,
        matrix_b=mat_b,
        matrices_ab=tuple(mats_ab),
    )
