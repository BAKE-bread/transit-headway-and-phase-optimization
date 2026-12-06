"""Dual-path evaluation engine (closed-form + independent event simulation)."""

from .corridor_headways import (
    ChoiceEvalResult,
    HeadwayStats,
    ServiceOption,
    cyclic_gaps,
    evaluate_headway_stats,
    evaluate_od_with_choice,
    exact_uniform_wait_quantile,
)
from .periodic_transfer import (
    TransferWaitMetrics,
    exact_cycle_transfer_wait,
    exact_two_line_transfer_wait,
    frac_gcd,
)
from .physics import (
    FleetSummary,
    PatternKinematics,
    StationOffset,
    compute_pattern_kinematics,
    compute_periodic_fleet,
    exact_periodic_pooled_fleet,
)
from .simulator import SimResult, SimulatedTrip, simulate_periodic_od_events, simulate_transfer_events

__all__ = [
    "ChoiceEvalResult",
    "FleetSummary",
    "HeadwayStats",
    "PatternKinematics",
    "ServiceOption",
    "SimResult",
    "SimulatedTrip",
    "StationOffset",
    "TransferWaitMetrics",
    "compute_pattern_kinematics",
    "compute_periodic_fleet",
    "cyclic_gaps",
    "evaluate_headway_stats",
    "evaluate_od_with_choice",
    "exact_cycle_transfer_wait",
    "exact_periodic_pooled_fleet",
    "exact_two_line_transfer_wait",
    "exact_uniform_wait_quantile",
    "frac_gcd",
    "simulate_periodic_od_events",
    "simulate_transfer_events",
]
