"""Lossless migration from v0.3 legacy JSON examples to Schema v1.0."""

from __future__ import annotations

from fractions import Fraction
import json
from pathlib import Path
from typing import Any, Dict, List, Mapping, Union

from .types import (
    ArrivalBehavior,
    BehaviorSpec,
    ChoiceBehavior,
    CohortSpec,
    DemandSpec,
    ExternalLineSpec,
    FleetSpec,
    HubCall,
    InfrastructureSpec,
    ObjectiveWeights,
    ODBlock,
    OperatingScenario,
    OptimizationSpec,
    PeriodicStructureSpec,
    ScenarioMeta,
    SegmentSpec,
    ServicePatternSpec,
    ServicePlanSpec,
    StationSpec,
    TimetableSpec,
    TransferFlowSpec,
    TransferLinkSpec,
    format_time,
    parse_time,
)


def migrate_dispatch(data: Mapping[str, Any], scenario_id: str = "migrated_dispatch") -> OperatingScenario:
    """Migrate examples/dispatch.json -> P0 unified schema."""
    horizon = parse_time(data["horizon"], "horizon")
    step = parse_time(data.get("step", 1), "step")
    blocks: List[ODBlock] = []
    prev_end = Fraction(0)
    for row in data["demand"]:
        end = parse_time(row["end"], "end")
        rate = parse_time(row["rate"], "rate")
        blocks.append(ODBlock(t_start=prev_end, t_end=end, origin="S0", dest="S1", rate=rate))
        prev_end = end

    aperiodic: Dict[str, Any] = {
        "step": format_time(step),
        "min_headway": format_time(parse_time(data["min_headway"], "min_headway")),
        "max_headway": format_time(parse_time(data["max_headway"], "max_headway")),
    }
    if "trip_budget" in data:
        aperiodic["trip_budget"] = int(data["trip_budget"])

    baseline: Dict[str, Any] = {}
    if "baseline_departures" in data:
        baseline["departures"] = [format_time(parse_time(t, "baseline_departures")) for t in data["baseline_departures"]]

    return OperatingScenario(
        schema_version="1.0",
        meta=ScenarioMeta(
            id=scenario_id,
            problem_type="P0",
            scale_profile="urban_metro",
            time_unit="min",
            granularity=step,
            horizon=horizon,
            summary="单站 S0 分时需求下的 A 线非周期发车（由 v0.3 dispatch.json 等价迁移）",
        ),
        infrastructure=InfrastructureSpec(
            topology_type="single_station",
            stations=(
                StationSpec(id="S0", roles=("terminal",), min_dwell=Fraction(0)),
                StationSpec(id="S1", roles=("terminal",), min_dwell=Fraction(0)),
            ),
            segments=(),
        ),
        service_plan=ServicePlanSpec(
            patterns=(ServicePatternSpec(id="A(S0-S1)", stops=("S0", "S1"), directions=("+",), service_class="full"),),
            fleet=FleetSpec(evaluate_frontier=True),
        ),
        timetable=TimetableSpec(mode="aperiodic", direction_coupling="physical", aperiodic=aperiodic),
        demand=DemandSpec(od_blocks=tuple(blocks)),
        behavior=BehaviorSpec(),
        optimization=OptimizationSpec(
            decision_vars=("departures",),
            weights=ObjectiveWeights(wait=Fraction(1), ride=Fraction(0), walk=Fraction(0), transfer_penalty=Fraction(0)),
            baseline=baseline,
        ),
    )


def migrate_connection(data: Mapping[str, Any], scenario_id: str = "migrated_connection") -> OperatingScenario:
    """Migrate examples/connection.json -> P6 unified schema (legacy hold-cost parity)."""
    headway = parse_time(data["headway"], "headway")
    walk = parse_time(data["walk"], "walk")
    scenarios = [
        {
            "delay": format_time(parse_time(s["delay"], "delay")),
            "probability": format_time(parse_time(s["probability"], "probability")),
        }
        for s in data["scenarios"]
    ]
    pert: Dict[str, Any] = {
        "headway": format_time(headway),
        "walk": format_time(walk),
        "phases": [format_time(parse_time(p, "phases")) for p in data["phases"]],
        "hold_caps": [format_time(parse_time(c, "hold_caps")) for c in data["hold_caps"]],
        "delay_scenarios": scenarios,
    }
    constraints: Dict[str, Any] = {}
    if "max_expected_hold" in data:
        constraints["max_expected_hold"] = format_time(parse_time(data["max_expected_hold"], "max_expected_hold"))
    baseline: Dict[str, Any] = {}
    if "baseline" in data:
        baseline = {
            "phase": format_time(parse_time(data["baseline"]["phase"], "baseline.phase")),
            "hold_cap": format_time(parse_time(data["baseline"]["hold_cap"], "baseline.hold_cap")),
        }

    return OperatingScenario(
        schema_version="1.0",
        meta=ScenarioMeta(
            id=scenario_id,
            problem_type="P6",
            scale_profile="urban_metro",
            time_unit="min",
            granularity=Fraction(1),
            summary="枢纽 S1 的 A+ -> B+ 有限等候接续（由 v0.3 connection.json 等价迁移，旧口径无车上/下游代价）",
        ),
        infrastructure=InfrastructureSpec(
            topology_type="single_station",
            stations=(StationSpec(id="S1", roles=("hub",), min_dwell=Fraction(0)),),
            external_lines=(
                ExternalLineSpec(
                    id="B",
                    mode="periodic",
                    headway_candidates=(headway,),
                    baseline_headway=headway,
                    hub_calls=(HubCall(station="S1", direction="+", arrival_offset=Fraction(0), departure_offset=Fraction(0)),),
                ),
            ),
            transfers=(
                TransferLinkSpec(hub="S1", from_line="A", from_dir="+", to_line="B", to_dir="+", walk_time=walk),
            ),
        ),
        service_plan=ServicePlanSpec(
            patterns=(ServicePatternSpec(id="A(S1-S1)", stops=("S1",), directions=("+",), service_class="full"),),
            fleet=FleetSpec(evaluate_frontier=True),
        ),
        timetable=TimetableSpec(mode="perturbation", direction_coupling="physical", perturbation=pert),
        demand=DemandSpec(
            transfer_flows=(
                TransferFlowSpec(
                    id="F1",
                    hub="S1",
                    from_line="A",
                    from_dir="+",
                    to_line="B",
                    to_dir="+",
                    weight=Fraction(1),
                    walk_time=walk,
                ),
            ),
            onboard_and_downstream={"onboard_passengers": 0, "downstream_arrival_rate": 0, "recovery_budget": 0},
        ),
        behavior=BehaviorSpec(),
        optimization=OptimizationSpec(
            decision_vars=("phase", "hold_cap"),
            weights=ObjectiveWeights(wait=Fraction(1), ride=Fraction(0), walk=Fraction(0), transfer_penalty=Fraction(0)),
            constraints=constraints,
            baseline=baseline,
        ),
    )


def migrate_corridor(data: Mapping[str, Any], scenario_id: str = "migrated_corridor") -> OperatingScenario:
    """Migrate examples/corridor.json -> P2 legacy-compatible decoupled copy."""
    main = data["main"]
    fwd_calls = [c for c in main["calls"] if c["direction"] == "+"]
    bwd_calls = [c for c in main["calls"] if c["direction"] == "-"]
    station_order = [c["station"] for c in fwd_calls]

    hub_stations = {fl["station"] for fl in data["flows"]}
    stations: List[StationSpec] = []
    for idx, st_id in enumerate(station_order):
        roles: List[str] = []
        if idx == 0 or idx == len(station_order) - 1:
            roles.append("terminal")
        if st_id in hub_stations:
            roles.append("hub")
        call = fwd_calls[idx]
        arr = parse_time(call["arrival"], "arrival")
        dep = parse_time(call.get("departure", arr), "departure")
        stations.append(StationSpec(id=st_id, roles=tuple(roles), min_dwell=dep - arr))

    # Build segments from forward and backward main calls
    bwd_by_st = {c["station"]: c for c in bwd_calls}
    segments: List[SegmentSpec] = []
    for i in range(len(fwd_calls) - 1):
        c1, c2 = fwd_calls[i], fwd_calls[i + 1]
        dep1 = parse_time(c1.get("departure", c1["arrival"]), "departure")
        arr2 = parse_time(c2["arrival"], "arrival")
        run_fwd = arr2 - dep1

        bc2, bc1 = bwd_by_st[c2["station"]], bwd_by_st[c1["station"]]
        bdep2 = parse_time(bc2.get("departure", bc2["arrival"]), "departure")
        barr1 = parse_time(bc1["arrival"], "arrival")
        run_bwd = barr1 - bdep2
        segments.append(
            SegmentSpec(
                from_station=c1["station"],
                to_station=c2["station"],
                min_run_fwd=run_fwd,
                min_run_bwd=run_bwd,
                min_headway=Fraction(2),
            )
        )

    ext_lines: List[ExternalLineSpec] = []
    entry_weights: Dict[str, Fraction] = {main["name"]: parse_time(main.get("entry_weight", 0), "entry_weight")}
    for line in data["lines"]:
        calls = [
            HubCall(
                station=c["station"],
                direction=c["direction"],
                arrival_offset=parse_time(c["arrival"], "arrival"),
                departure_offset=parse_time(c.get("departure", c["arrival"]), "departure"),
            )
            for c in line["calls"]
            if c["station"] in hub_stations
        ]
        cands = tuple(parse_time(h, "headways") for h in line["headways"])
        ext_lines.append(
            ExternalLineSpec(
                id=line["name"],
                mode="periodic",
                headway_candidates=cands,
                baseline_headway=parse_time(line.get("baseline_headway", cands[0]), "baseline_headway"),
                baseline_phase=parse_time(line.get("baseline_phase", 0), "baseline_phase"),
                entry_weight=parse_time(line.get("entry_weight", 0), "entry_weight"),
                hub_calls=tuple(calls),
            )
        )
        entry_weights[line["name"]] = parse_time(line.get("entry_weight", 0), "entry_weight")

    flows: List[TransferFlowSpec] = []
    transfers: List[TransferLinkSpec] = []
    for idx, fl in enumerate(data["flows"], start=1):
        walk = parse_time(fl["walk"], "walk")
        if fl["source"] == "main":
            from_line, from_dir, to_line, to_dir = main["name"], fl["main_direction"], fl["line"], fl["line_direction"]
        else:
            from_line, from_dir, to_line, to_dir = fl["line"], fl["line_direction"], main["name"], fl["main_direction"]
        flows.append(
            TransferFlowSpec(
                id=f"F{idx}",
                hub=fl["station"],
                from_line=from_line,
                from_dir=from_dir,
                to_line=to_line,
                to_dir=to_dir,
                weight=parse_time(fl["weight"], "weight"),
                walk_time=walk,
                target_wait=parse_time(fl["target_wait"], "target_wait") if "target_wait" in fl else None,
                max_wait=parse_time(fl["max_wait"], "max_wait") if "max_wait" in fl else None,
            )
        )
        transfers.append(
            TransferLinkSpec(
                hub=fl["station"],
                from_line=from_line,
                from_dir=from_dir,
                to_line=to_line,
                to_dir=to_dir,
                walk_time=walk,
            )
        )

    main_cands = tuple(parse_time(h, "headways") for h in main["headways"])
    main_base_h = parse_time(main.get("baseline_headway", main_cands[0]), "baseline_headway")

    return OperatingScenario(
        schema_version="1.0",
        meta=ScenarioMeta(
            id=scenario_id,
            problem_type="P2",
            scale_profile="urban_metro",
            time_unit="min",
            granularity=Fraction(1, 2),
            summary="主线 A 沿线 3 枢纽接续（由 v0.3 corridor.json 兼容迁移，保留 decoupled_legacy 以对照回归）",
        ),
        infrastructure=InfrastructureSpec(
            topology_type="linear",
            stations=tuple(stations),
            segments=tuple(segments),
            external_lines=tuple(ext_lines),
            transfers=tuple(transfers),
        ),
        service_plan=ServicePlanSpec(
            patterns=(
                ServicePatternSpec(
                    id=f"{main['name']}({station_order[0]}-{station_order[-1]})",
                    stops=tuple(station_order),
                    directions=("+", "-"),
                    service_class="full",
                ),
            ),
            periodic_structure=PeriodicStructureSpec(
                cycle_headway=main_base_h,
                cycle_candidates=main_cands,
                ratios={f"{main['name']}({station_order[0]}-{station_order[-1]})": 1},
            ),
            fleet=FleetSpec(evaluate_frontier=True),
        ),
        timetable=TimetableSpec(
            mode="periodic",
            direction_coupling="decoupled_legacy",
            periodic={
                "legacy_main_calls": main["calls"],
                "legacy_trip_period": format_time(parse_time(data.get("trip_period", 60), "trip_period")),
            },
        ),
        demand=DemandSpec(
            transfer_flows=tuple(flows),
            entry_weights=entry_weights,
        ),
        behavior=BehaviorSpec(),
        optimization=OptimizationSpec(
            decision_vars=("headways", "phases"),
            weights=ObjectiveWeights(wait=Fraction(1), ride=Fraction(0), walk=Fraction(0), transfer_penalty=Fraction(0)),
            constraints={"legacy_max_trips": format_time(parse_time(data["max_trips"], "max_trips"))}
            if "max_trips" in data
            else {},
            baseline={"main_headway": format_time(main_base_h)},
        ),
    )


def migrate_choice(data: Mapping[str, Any], scenario_id: str = "migrated_choice") -> OperatingScenario:
    """Migrate examples/choice.json -> P0 + Overlay B choice benchmark."""
    horizon = parse_time(data["horizon"], "horizon")
    step = parse_time(data.get("step", 1), "step")
    walk = parse_time(data["walk"], "walk")
    ride_a = parse_time(data["ride_a"], "ride_a")
    ride_b = parse_time(data["ride_b"], "ride_b")
    cohorts = tuple(
        CohortSpec(
            arrival=parse_time(c["arrival"], "arrival"),
            origin="S1",
            dest="S2",
            size=parse_time(c["size"], "size"),
        )
        for c in data["cohorts"]
    )
    aperiodic: Dict[str, Any] = {
        "step": format_time(step),
        "min_headway": format_time(parse_time(data["min_headway"], "min_headway")),
        "max_headway": format_time(parse_time(data["max_headway"], "max_headway")),
        "ride_a": format_time(ride_a),
        "ride_b": format_time(ride_b),
        "walk": format_time(walk),
    }
    if "trip_budget" in data:
        aperiodic["trip_budget"] = int(data["trip_budget"])

    baseline = {}
    if "baseline_departures" in data:
        baseline["departures"] = [format_time(parse_time(t, "baseline_departures")) for t in data["baseline_departures"]]

    return OperatingScenario(
        schema_version="1.0",
        meta=ScenarioMeta(
            id=scenario_id,
            problem_type="P0",
            scale_profile="urban_metro",
            time_unit="min",
            granularity=step,
            horizon=horizon,
            summary="S1->S2 双路径择路（由 v0.3 choice.json 等价迁移，启用行为层 B 实时择路）",
        ),
        infrastructure=InfrastructureSpec(
            topology_type="linear",
            stations=(
                StationSpec(id="S1", roles=("terminal", "hub"), min_dwell=Fraction(0)),
                StationSpec(id="S2", roles=("terminal",), min_dwell=Fraction(0)),
            ),
            segments=(
                SegmentSpec(from_station="S1", to_station="S2", min_run_fwd=ride_a, min_run_bwd=ride_a),
            ),
            external_lines=(
                ExternalLineSpec(
                    id="B",
                    mode="aperiodic",
                    hub_calls=(HubCall(station="S1", direction="+", arrival_offset=Fraction(0), departure_offset=Fraction(0)),),
                ),
            ),
            transfers=(
                TransferLinkSpec(hub="S1", from_line="A", from_dir="+", to_line="B", to_dir="+", walk_time=walk),
            ),
        ),
        service_plan=ServicePlanSpec(
            patterns=(ServicePatternSpec(id="A(S1-S2)", stops=("S1", "S2"), directions=("+",), service_class="full"),),
            fleet=FleetSpec(evaluate_frontier=True),
        ),
        timetable=TimetableSpec(mode="aperiodic", direction_coupling="physical", aperiodic=aperiodic),
        demand=DemandSpec(cohorts=cohorts),
        behavior=BehaviorSpec(
            arrival=ArrivalBehavior(mode="uniform", aware_share=Fraction(0)),
            choice=ChoiceBehavior(realtime_info_share=Fraction(1), tie_break="stay"),
        ),
        optimization=OptimizationSpec(
            decision_vars=("departures",),
            weights=ObjectiveWeights(wait=Fraction(1), ride=Fraction(1), walk=Fraction(1), transfer_penalty=Fraction(0)),
            baseline=baseline,
        ),
    )


def migrate_chain(data: Mapping[str, Any], scenario_id: str = "migrated_four_lines") -> OperatingScenario:
    """Migrate examples/four_lines.json or legacy_three_lines.json -> legacy_chain."""
    lines_raw = data["lines"]
    base_phases = data.get("baseline_phases", [0] * len(lines_raw))
    stations = tuple(
        StationSpec(
            id=f"S{i}",
            roles=("terminal",) if i in (0, len(lines_raw)) else ("hub",),
            min_dwell=Fraction(0),
        )
        for i in range(len(lines_raw) + 1)
    )
    ext_lines: List[ExternalLineSpec] = []
    for idx, row in enumerate(lines_raw):
        period = parse_time(row["period"], "period")
        transfer = parse_time(row.get("transfer", 0), "transfer")
        phase = parse_time(base_phases[idx], "baseline_phases")
        name = str(row.get("name", chr(ord("A") + idx)))
        ext_lines.append(
            ExternalLineSpec(
                id=name,
                mode="periodic",
                headway_candidates=(period,),
                baseline_headway=period,
                baseline_phase=phase,
                transfer_offset=transfer,
                hub_calls=(HubCall(station=f"S{idx}", direction="+", arrival_offset=Fraction(0), departure_offset=Fraction(0)),),
            )
        )

    return OperatingScenario(
        schema_version="1.0",
        meta=ScenarioMeta(
            id=scenario_id,
            problem_type="legacy_chain",
            scale_profile="urban_metro",
            time_unit="min",
            granularity=Fraction(1, 2),
            summary="固定顺序多线换乘链（由 v0.3 换乘链算例等价迁移）",
        ),
        infrastructure=InfrastructureSpec(
            topology_type="linear",
            stations=stations,
            external_lines=tuple(ext_lines),
        ),
        service_plan=ServicePlanSpec(fleet=FleetSpec(evaluate_frontier=False)),
        timetable=TimetableSpec(
            mode="periodic",
            direction_coupling="decoupled_legacy",
            periodic={"chain_phases": [format_time(parse_time(p, "baseline_phases")) for p in base_phases]},
        ),
        demand=DemandSpec(),
        behavior=BehaviorSpec(),
        optimization=OptimizationSpec(
            decision_vars=("phases",),
            weights=ObjectiveWeights(wait=Fraction(1), ride=Fraction(0), walk=Fraction(0), transfer_penalty=Fraction(0)),
        ),
    )


def export_migrated_examples(examples_dir: Union[str, Path], out_dir: Union[str, Path]) -> Dict[str, Path]:
    """Generate all migrated v1.0 JSON scenarios in scenarios/migrated/."""
    src = Path(examples_dir)
    dst = Path(out_dir)
    dst.mkdir(parents=True, exist_ok=True)

    mapping = [
        ("dispatch.json", "p0_dispatch_migrated.json", migrate_dispatch, "migrated_dispatch"),
        ("connection.json", "p6_connection_migrated.json", migrate_connection, "migrated_connection"),
        ("corridor.json", "p2_corridor_legacy_migrated.json", migrate_corridor, "migrated_corridor"),
        ("choice.json", "p0_choice_migrated.json", migrate_choice, "migrated_choice"),
        ("four_lines.json", "legacy_four_lines_migrated.json", migrate_chain, "migrated_four_lines"),
        ("legacy_three_lines.json", "legacy_three_lines_migrated.json", migrate_chain, "migrated_three_lines"),
    ]
    written: Dict[str, Path] = {}
    for src_name, dst_name, fn, sid in mapping:
        raw = json.loads((src / src_name).read_text(encoding="utf-8"))
        scen = fn(raw, scenario_id=sid)
        out_path = dst / dst_name
        out_path.write_text(scen.to_json() + "\n", encoding="utf-8")
        written[dst_name] = out_path
    return written
