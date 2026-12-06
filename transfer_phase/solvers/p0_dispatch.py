"""P0 unified solver and v0.3 legacy regression adapters on Schema v1.0."""

from __future__ import annotations

from fractions import Fraction
from typing import Any, Dict, List

from ..choice import ChoiceOptimization, ChoiceProblem, optimize_choice
from ..connection import Connection, ConnectionOptimization, optimize_connection
from ..dispatch import DispatchOptimization, DispatchProblem, optimize_dispatch
from ..model import Schedule
from ..network import Network, NetworkOptimization, optimize_network
from ..schema.types import OperatingScenario, format_time, parse_time
from ..solver import Optimization as ChainOptimization, optimize as optimize_chain


def solve_p0_dispatch(scenario: OperatingScenario, *, max_work: int = 250_000) -> DispatchOptimization:
    """Solve P0 single-station aperiodic dispatch from unified Schema v1.0."""
    if scenario.meta.horizon is None:
        raise ValueError("P0 场景必须提供 meta.horizon")
    ap = scenario.timetable.aperiodic
    demand_rows = [
        {"end": format_time(b.t_end), "rate": format_time(b.rate)}
        for b in sorted(scenario.demand.od_blocks, key=lambda x: x.t_start)
    ]
    payload: Dict[str, Any] = {
        "unit": scenario.meta.time_unit,
        "horizon": format_time(scenario.meta.horizon),
        "step": ap.get("step", format_time(scenario.meta.granularity)),
        "min_headway": ap["min_headway"],
        "max_headway": ap["max_headway"],
        "demand": demand_rows,
    }
    if "trip_budget" in ap:
        payload["trip_budget"] = ap["trip_budget"]
    if "departures" in scenario.optimization.baseline:
        payload["baseline_departures"] = scenario.optimization.baseline["departures"]
    prob = DispatchProblem.from_dict(payload)
    return optimize_dispatch(prob, max_work=max_work)


def solve_p0_choice(scenario: OperatingScenario, *, max_work: int = 250_000) -> ChoiceOptimization:
    """Solve P0 + Overlay B two-path choice from unified Schema v1.0."""
    if scenario.meta.horizon is None:
        raise ValueError("择路场景必须提供 meta.horizon")
    ap = scenario.timetable.aperiodic
    payload: Dict[str, Any] = {
        "unit": scenario.meta.time_unit,
        "horizon": format_time(scenario.meta.horizon),
        "step": ap.get("step", format_time(scenario.meta.granularity)),
        "min_headway": ap["min_headway"],
        "max_headway": ap["max_headway"],
        "walk": ap["walk"],
        "ride_a": ap["ride_a"],
        "ride_b": ap["ride_b"],
        "cohorts": [
            {"arrival": format_time(c.arrival), "size": format_time(c.size)}
            for c in scenario.demand.cohorts
        ],
    }
    if "trip_budget" in ap:
        payload["trip_budget"] = ap["trip_budget"]
    if "departures" in scenario.optimization.baseline:
        payload["baseline_departures"] = scenario.optimization.baseline["departures"]
    prob = ChoiceProblem.from_dict(payload)
    return optimize_choice(prob, max_work=max_work)


def solve_legacy_connection(scenario: OperatingScenario) -> ConnectionOptimization:
    """Run legacy v0.3 connection solver from migrated P6 schema for exact regression."""
    pert = scenario.timetable.perturbation
    payload: Dict[str, Any] = {
        "unit": scenario.meta.time_unit,
        "headway": pert["headway"],
        "walk": pert["walk"],
        "phases": pert["phases"],
        "hold_caps": pert["hold_caps"],
        "scenarios": pert["delay_scenarios"],
    }
    if "max_expected_hold" in scenario.optimization.constraints:
        payload["max_expected_hold"] = scenario.optimization.constraints["max_expected_hold"]
    if scenario.optimization.baseline:
        payload["baseline"] = dict(scenario.optimization.baseline)
    conn = Connection.from_dict(payload)
    return optimize_connection(conn)


def solve_legacy_corridor(scenario: OperatingScenario, *, flow_max_waits: Dict[int, Fraction] | None = None) -> NetworkOptimization:
    """Run legacy v0.3 corridor solver from migrated decoupled_legacy schema for exact regression."""
    ps = scenario.service_plan.periodic_structure
    assert ps is not None
    main_calls = scenario.timetable.periodic["legacy_main_calls"]
    main_name = "A"
    main_obj: Dict[str, Any] = {
        "name": main_name,
        "headways": [format_time(h) for h in ps.cycle_candidates],
        "baseline_headway": format_time(ps.cycle_headway or ps.cycle_candidates[0]),
        "entry_weight": format_time(scenario.demand.entry_weights.get(main_name, Fraction(0))),
        "calls": main_calls,
    }
    lines_obj: List[Dict[str, Any]] = []
    for ext in scenario.infrastructure.external_lines:
        calls = [
            {
                "station": c.station,
                "direction": c.direction,
                "arrival": format_time(c.arrival_offset),
                "departure": format_time(c.departure_offset),
            }
            for c in ext.hub_calls
        ]
        lines_obj.append(
            {
                "name": ext.id,
                "headways": [format_time(h) for h in ext.headway_candidates],
                "baseline_headway": format_time(ext.baseline_headway),
                "baseline_phase": format_time(ext.baseline_phase),
                "entry_weight": format_time(ext.entry_weight),
                "calls": calls,
            }
        )
    flows_obj: List[Dict[str, Any]] = []
    for idx, fl in enumerate(scenario.demand.transfer_flows, start=1):
        if fl.from_line == main_name:
            source, line_id, main_dir, line_dir = "main", fl.to_line, fl.from_dir, fl.to_dir
        else:
            source, line_id, main_dir, line_dir = "line", fl.from_line, fl.to_dir, fl.from_dir
        row: Dict[str, Any] = {
            "station": fl.hub,
            "line": line_id,
            "main_direction": main_dir,
            "line_direction": line_dir,
            "source": source,
            "walk": format_time(fl.walk_time or Fraction(0)),
            "weight": format_time(fl.weight),
        }
        if fl.target_wait is not None:
            row["target_wait"] = format_time(fl.target_wait)
        mw = (flow_max_waits or {}).get(idx, fl.max_wait)
        if mw is not None:
            row["max_wait"] = format_time(mw)
        flows_obj.append(row)

    payload: Dict[str, Any] = {
        "unit": scenario.meta.time_unit,
        "trip_period": scenario.timetable.periodic.get("legacy_trip_period", 60),
        "main": main_obj,
        "lines": lines_obj,
        "flows": flows_obj,
    }
    if "legacy_max_trips" in scenario.optimization.constraints:
        payload["max_trips"] = scenario.optimization.constraints["legacy_max_trips"]
    net = Network.from_dict(payload)
    return optimize_network(net)


def solve_legacy_chain(scenario: OperatingScenario, *, max_work: int = 250_000) -> ChainOptimization:
    """Run legacy v0.3 transfer-chain solver from migrated schema for exact regression."""
    lines_obj = [
        {
            "name": ext.id,
            "period": format_time(ext.baseline_headway),
            "transfer": format_time(ext.transfer_offset),
        }
        for ext in scenario.infrastructure.external_lines
    ]
    phases = [format_time(ext.baseline_phase) for ext in scenario.infrastructure.external_lines]
    sched = Schedule.from_dict({"unit": scenario.meta.time_unit, "lines": lines_obj, "baseline_phases": phases})
    return optimize_chain(sched, max_work=max_work)
