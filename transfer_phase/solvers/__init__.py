"""Batch 1 unified solvers package (P0, P2, P3, P4 + legacy regression adapters)."""

from .p0_dispatch import (
    solve_legacy_chain,
    solve_legacy_connection,
    solve_legacy_corridor,
    solve_p0_choice,
    solve_p0_dispatch,
)
from .p2_runtime_sync import (
    P2FlowBreakdown,
    P2OptimizationResult,
    P2Solution,
    evaluate_p2_solution,
    optimize_p2,
    solve_p2_pesp_milp,
)
from .p3_short_turn import (
    P3GroupMetrics,
    P3OptimizationResult,
    P3Solution,
    evaluate_p3_plan,
    optimize_p3,
)
from .p4_y_branch import (
    P4GroupMetrics,
    P4OptimizationResult,
    P4Solution,
    YTopologyParsed,
    evaluate_p4_plan,
    legal_y_patterns,
    optimize_p4,
    parse_y_topology,
)

__all__ = [
    "P2FlowBreakdown",
    "P2OptimizationResult",
    "P2Solution",
    "P3GroupMetrics",
    "P3OptimizationResult",
    "P3Solution",
    "P4GroupMetrics",
    "P4OptimizationResult",
    "P4Solution",
    "YTopologyParsed",
    "evaluate_p2_solution",
    "evaluate_p3_plan",
    "evaluate_p4_plan",
    "legal_y_patterns",
    "optimize_p2",
    "optimize_p3",
    "optimize_p4",
    "parse_y_topology",
    "solve_legacy_chain",
    "solve_legacy_connection",
    "solve_legacy_corridor",
    "solve_p0_choice",
    "solve_p0_dispatch",
    "solve_p2_pesp_milp",
]
