"""Unified v1.0 operating-plan data model (Schema v1.0 / CR-001..CR-003)."""

from __future__ import annotations

from dataclasses import dataclass, field
from fractions import Fraction
import json
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple, Union

TimeLike = Union[int, float, str, Fraction]


def parse_time(value: Any, field_name: str = "time") -> Fraction:
    """Parse int, float, rational string ('13/2'), or Fraction into exact Fraction."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str, Fraction)):
        raise ValueError(f"{field_name} 需要整数、小数或精确分数字符串，例如 6.5 或 '13/2'")
    if isinstance(value, float) and (value != value or value in (float("inf"), float("-inf"))):
        raise ValueError(f"{field_name} 不能为 NaN 或无穷大")
    try:
        return Fraction(str(value).strip()) if isinstance(value, str) else Fraction(str(value))
    except (ValueError, ZeroDivisionError) as exc:
        raise ValueError(f"{field_name} 需要有效的有限时间值: {value!r}") from exc


def format_time(value: Fraction) -> Union[int, str]:
    """Serialize Fraction losslessly: int if whole, otherwise exact rational string."""
    if value.denominator == 1:
        return int(value.numerator)
    return f"{value.numerator}/{value.denominator}"


def _opt_time(data: Mapping[str, Any], key: str, default: Optional[Fraction] = None) -> Optional[Fraction]:
    raw = data.get(key)
    if raw is None:
        return default
    return parse_time(raw, key)


@dataclass(frozen=True)
class ScenarioMeta:
    id: str
    problem_type: str
    scale_profile: str = "urban_metro"
    time_unit: str = "min"
    granularity: Fraction = Fraction(1, 4)
    horizon: Optional[Fraction] = None
    summary: str = ""

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ScenarioMeta:
        scale_profile = str(data.get("scale_profile", "urban_metro"))
        default_gran = Fraction(1) if scale_profile == "suburban_rail" else Fraction(1, 4)
        return cls(
            id=str(data["id"]),
            problem_type=str(data["problem_type"]),
            scale_profile=scale_profile,
            time_unit=str(data.get("time_unit", "min")),
            granularity=_opt_time(data, "granularity", default_gran) or default_gran,
            horizon=_opt_time(data, "horizon"),
            summary=str(data.get("summary", "")),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "id": self.id,
            "problem_type": self.problem_type,
            "scale_profile": self.scale_profile,
            "time_unit": self.time_unit,
            "granularity": format_time(self.granularity),
        }
        if self.horizon is not None:
            out["horizon"] = format_time(self.horizon)
        if self.summary:
            out["summary"] = self.summary
        return out


@dataclass(frozen=True)
class StationSpec:
    id: str
    roles: Tuple[str, ...] = ()
    min_dwell: Fraction = Fraction(1, 2)
    min_turnback: Optional[Fraction] = None
    turnback_max_tph: Optional[Fraction] = None
    junction_min_headway: Optional[Fraction] = None
    overtaking_clear_time: Optional[Fraction] = None

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> StationSpec:
        return cls(
            id=str(data["id"]),
            roles=tuple(str(r) for r in data.get("roles", ())),
            min_dwell=_opt_time(data, "min_dwell", Fraction(1, 2)) or Fraction(0),
            min_turnback=_opt_time(data, "min_turnback"),
            turnback_max_tph=_opt_time(data, "turnback_max_tph"),
            junction_min_headway=_opt_time(data, "junction_min_headway"),
            overtaking_clear_time=_opt_time(data, "overtaking_clear_time"),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "id": self.id,
            "roles": list(self.roles),
            "min_dwell": format_time(self.min_dwell),
        }
        if self.min_turnback is not None:
            out["min_turnback"] = format_time(self.min_turnback)
        if self.turnback_max_tph is not None:
            out["turnback_max_tph"] = format_time(self.turnback_max_tph)
        if self.junction_min_headway is not None:
            out["junction_min_headway"] = format_time(self.junction_min_headway)
        if self.overtaking_clear_time is not None:
            out["overtaking_clear_time"] = format_time(self.overtaking_clear_time)
        return out


@dataclass(frozen=True)
class SegmentSpec:
    from_station: str
    to_station: str
    min_run_fwd: Fraction
    min_run_bwd: Fraction
    min_headway: Fraction = Fraction(2)
    max_supplement_ratio: Fraction = Fraction(1, 10)
    min_freq_tph_fwd: Fraction = Fraction(0)
    min_freq_tph_bwd: Fraction = Fraction(0)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> SegmentSpec:
        run_fwd = parse_time(data["min_run_fwd"], "min_run_fwd")
        run_bwd = parse_time(data.get("min_run_bwd", run_fwd), "min_run_bwd")
        return cls(
            from_station=str(data["from"]),
            to_station=str(data["to"]),
            min_run_fwd=run_fwd,
            min_run_bwd=run_bwd,
            min_headway=parse_time(data.get("min_headway", 2), "min_headway"),
            max_supplement_ratio=parse_time(data.get("max_supplement_ratio", "1/10"), "max_supplement_ratio"),
            min_freq_tph_fwd=parse_time(data.get("min_freq_tph_fwd", 0), "min_freq_tph_fwd"),
            min_freq_tph_bwd=parse_time(data.get("min_freq_tph_bwd", 0), "min_freq_tph_bwd"),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "from": self.from_station,
            "to": self.to_station,
            "min_run_fwd": format_time(self.min_run_fwd),
            "min_run_bwd": format_time(self.min_run_bwd),
            "min_headway": format_time(self.min_headway),
            "max_supplement_ratio": format_time(self.max_supplement_ratio),
        }
        if self.min_freq_tph_fwd > 0:
            out["min_freq_tph_fwd"] = format_time(self.min_freq_tph_fwd)
        if self.min_freq_tph_bwd > 0:
            out["min_freq_tph_bwd"] = format_time(self.min_freq_tph_bwd)
        return out


@dataclass(frozen=True)
class HubCall:
    station: str
    direction: str
    arrival_offset: Fraction
    departure_offset: Fraction

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> HubCall:
        arr = parse_time(data["arrival_offset"], "arrival_offset")
        dep = parse_time(data.get("departure_offset", arr), "departure_offset")
        return cls(
            station=str(data["station"]),
            direction=str(data["direction"]),
            arrival_offset=arr,
            departure_offset=dep,
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "station": self.station,
            "direction": self.direction,
            "arrival_offset": format_time(self.arrival_offset),
            "departure_offset": format_time(self.departure_offset),
        }


@dataclass(frozen=True)
class ExternalLineSpec:
    id: str
    mode: str = "periodic"
    headway_candidates: Tuple[Fraction, ...] = ()
    baseline_headway: Fraction = Fraction(10)
    baseline_phase: Fraction = Fraction(0)
    entry_weight: Fraction = Fraction(0)
    hub_calls: Tuple[HubCall, ...] = ()
    last_departures: Tuple[HubCall, ...] = ()
    transfer_offset: Fraction = Fraction(0)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ExternalLineSpec:
        cands = tuple(parse_time(v, "headway_candidates") for v in data.get("headway_candidates", ()))
        base_h = parse_time(
            data.get("baseline_headway", cands[0] if cands else 10),
            "baseline_headway",
        )
        if not cands:
            cands = (base_h,)
        return cls(
            id=str(data["id"]),
            mode=str(data.get("mode", "periodic")),
            headway_candidates=cands,
            baseline_headway=base_h,
            baseline_phase=parse_time(data.get("baseline_phase", 0), "baseline_phase"),
            entry_weight=parse_time(data.get("entry_weight", 0), "entry_weight"),
            hub_calls=tuple(HubCall.from_dict(c) for c in data.get("hub_calls", ())),
            last_departures=tuple(HubCall.from_dict(c) for c in data.get("last_departures", ())),
            transfer_offset=parse_time(data.get("transfer_offset", 0), "transfer_offset"),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "id": self.id,
            "mode": self.mode,
            "headway_candidates": [format_time(h) for h in self.headway_candidates],
            "baseline_headway": format_time(self.baseline_headway),
            "baseline_phase": format_time(self.baseline_phase),
            "entry_weight": format_time(self.entry_weight),
            "hub_calls": [c.to_dict() for c in self.hub_calls],
        }
        if self.last_departures:
            out["last_departures"] = [c.to_dict() for c in self.last_departures]
        if self.transfer_offset != 0:
            out["transfer_offset"] = format_time(self.transfer_offset)
        return out


@dataclass(frozen=True)
class TransferLinkSpec:
    hub: str
    from_line: str
    from_dir: str
    to_line: str
    to_dir: str
    walk_time: Fraction
    walk_spread: Fraction = Fraction(0)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> TransferLinkSpec:
        return cls(
            hub=str(data["hub"]),
            from_line=str(data["from_line"]),
            from_dir=str(data["from_dir"]),
            to_line=str(data["to_line"]),
            to_dir=str(data["to_dir"]),
            walk_time=parse_time(data["walk_time"], "walk_time"),
            walk_spread=parse_time(data.get("walk_spread", 0), "walk_spread"),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "hub": self.hub,
            "from_line": self.from_line,
            "from_dir": self.from_dir,
            "to_line": self.to_line,
            "to_dir": self.to_dir,
            "walk_time": format_time(self.walk_time),
        }
        if self.walk_spread != 0:
            out["walk_spread"] = format_time(self.walk_spread)
        return out


@dataclass(frozen=True)
class InfrastructureSpec:
    topology_type: str
    stations: Tuple[StationSpec, ...]
    segments: Tuple[SegmentSpec, ...] = ()
    external_lines: Tuple[ExternalLineSpec, ...] = ()
    transfers: Tuple[TransferLinkSpec, ...] = ()

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> InfrastructureSpec:
        return cls(
            topology_type=str(data["topology_type"]),
            stations=tuple(StationSpec.from_dict(s) for s in data.get("stations", ())),
            segments=tuple(SegmentSpec.from_dict(e) for e in data.get("segments", ())),
            external_lines=tuple(ExternalLineSpec.from_dict(l) for l in data.get("external_lines", ())),
            transfers=tuple(TransferLinkSpec.from_dict(t) for t in data.get("transfers", ())),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "topology_type": self.topology_type,
            "stations": [s.to_dict() for s in self.stations],
            "segments": [e.to_dict() for e in self.segments],
        }
        if self.external_lines:
            out["external_lines"] = [l.to_dict() for l in self.external_lines]
        if self.transfers:
            out["transfers"] = [t.to_dict() for t in self.transfers]
        return out

    def station_map(self) -> Dict[str, StationSpec]:
        return {s.id: s for s in self.stations}

    def segment_map(self) -> Dict[Tuple[str, str], Tuple[SegmentSpec, bool]]:
        """Map (u, v) -> (SegmentSpec, is_forward)."""
        result: Dict[Tuple[str, str], Tuple[SegmentSpec, bool]] = {}
        for seg in self.segments:
            result[(seg.from_station, seg.to_station)] = (seg, True)
            result[(seg.to_station, seg.from_station)] = (seg, False)
        return result


@dataclass(frozen=True)
class ServicePatternSpec:
    id: str
    stops: Tuple[str, ...]
    directions: Tuple[str, ...] = ("+", "-")
    service_class: str = "full"

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ServicePatternSpec:
        return cls(
            id=str(data["id"]),
            stops=tuple(str(s) for s in data.get("stops", ())),
            directions=tuple(str(d) for d in data.get("directions", ("+", "-"))),
            service_class=str(data.get("service_class", "full")),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "stops": list(self.stops),
            "directions": list(self.directions),
            "service_class": self.service_class,
        }


@dataclass(frozen=True)
class PeriodicStructureSpec:
    cycle_headway: Optional[Fraction] = None
    cycle_candidates: Tuple[Fraction, ...] = ()
    ratios: Dict[str, int] = field(default_factory=dict)
    interleaving: Tuple[str, ...] = ()

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> PeriodicStructureSpec:
        ch = _opt_time(data, "cycle_headway")
        cands = tuple(parse_time(v, "cycle_candidates") for v in data.get("cycle_candidates", ()))
        if ch is None and cands:
            ch = cands[0]
        return cls(
            cycle_headway=ch,
            cycle_candidates=cands,
            ratios={str(k): int(v) for k, v in data.get("ratios", {}).items()},
            interleaving=tuple(str(x) for x in data.get("interleaving", ())),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        if self.cycle_headway is not None:
            out["cycle_headway"] = format_time(self.cycle_headway)
        if self.cycle_candidates:
            out["cycle_candidates"] = [format_time(v) for v in self.cycle_candidates]
        if self.ratios:
            out["ratios"] = dict(self.ratios)
        if self.interleaving:
            out["interleaving"] = list(self.interleaving)
        return out


@dataclass(frozen=True)
class FleetSpec:
    max_trains: Optional[int] = None
    shared_pool: bool = False
    evaluate_frontier: bool = True

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> FleetSpec:
        mt = data.get("max_trains")
        return cls(
            max_trains=int(mt) if mt is not None else None,
            shared_pool=bool(data.get("shared_pool", False)),
            evaluate_frontier=bool(data.get("evaluate_frontier", True)),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "shared_pool": self.shared_pool,
            "evaluate_frontier": self.evaluate_frontier,
        }
        if self.max_trains is not None:
            out["max_trains"] = self.max_trains
        return out


@dataclass(frozen=True)
class ServicePlanSpec:
    patterns: Tuple[ServicePatternSpec, ...] = ()
    periodic_structure: Optional[PeriodicStructureSpec] = None
    fleet: FleetSpec = field(default_factory=FleetSpec)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ServicePlanSpec:
        ps = data.get("periodic_structure")
        fl = data.get("fleet")
        return cls(
            patterns=tuple(ServicePatternSpec.from_dict(p) for p in data.get("patterns", ())),
            periodic_structure=PeriodicStructureSpec.from_dict(ps) if ps else None,
            fleet=FleetSpec.from_dict(fl) if fl else FleetSpec(),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "patterns": [p.to_dict() for p in self.patterns],
            "fleet": self.fleet.to_dict(),
        }
        if self.periodic_structure is not None:
            out["periodic_structure"] = self.periodic_structure.to_dict()
        return out


@dataclass(frozen=True)
class TimetableSpec:
    mode: str
    direction_coupling: str = "physical"
    periodic: Dict[str, Any] = field(default_factory=dict)
    aperiodic: Dict[str, Any] = field(default_factory=dict)
    perturbation: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> TimetableSpec:
        return cls(
            mode=str(data["mode"]),
            direction_coupling=str(data.get("direction_coupling", "physical")),
            periodic=dict(data.get("periodic", {})),
            aperiodic=dict(data.get("aperiodic", {})),
            perturbation=dict(data.get("perturbation", {})),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "mode": self.mode,
            "direction_coupling": self.direction_coupling,
        }
        if self.periodic:
            out["periodic"] = dict(self.periodic)
        if self.aperiodic:
            out["aperiodic"] = dict(self.aperiodic)
        if self.perturbation:
            out["perturbation"] = dict(self.perturbation)
        return out


@dataclass(frozen=True)
class ODBlock:
    t_start: Fraction
    t_end: Fraction
    origin: str
    dest: str
    rate: Fraction

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ODBlock:
        return cls(
            t_start=parse_time(data.get("t_start", 0), "t_start"),
            t_end=parse_time(data["t_end"], "t_end"),
            origin=str(data["origin"]),
            dest=str(data["dest"]),
            rate=parse_time(data["rate"], "rate"),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "t_start": format_time(self.t_start),
            "t_end": format_time(self.t_end),
            "origin": self.origin,
            "dest": self.dest,
            "rate": format_time(self.rate),
        }


@dataclass(frozen=True)
class CohortSpec:
    arrival: Fraction
    origin: str
    dest: str
    size: Fraction

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> CohortSpec:
        return cls(
            arrival=parse_time(data["arrival"], "arrival"),
            origin=str(data["origin"]),
            dest=str(data["dest"]),
            size=parse_time(data["size"], "size"),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "arrival": format_time(self.arrival),
            "origin": self.origin,
            "dest": self.dest,
            "size": format_time(self.size),
        }


@dataclass(frozen=True)
class TransferFlowSpec:
    id: str
    hub: str
    from_line: str
    from_dir: str
    to_line: str
    to_dir: str
    weight: Fraction
    walk_time: Optional[Fraction] = None
    target_wait: Optional[Fraction] = None
    max_wait: Optional[Fraction] = None
    is_last_train: bool = False

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> TransferFlowSpec:
        return cls(
            id=str(data["id"]),
            hub=str(data["hub"]),
            from_line=str(data["from_line"]),
            from_dir=str(data["from_dir"]),
            to_line=str(data["to_line"]),
            to_dir=str(data["to_dir"]),
            weight=parse_time(data["weight"], "weight"),
            walk_time=_opt_time(data, "walk_time"),
            target_wait=_opt_time(data, "target_wait"),
            max_wait=_opt_time(data, "max_wait"),
            is_last_train=bool(data.get("is_last_train", False)),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "id": self.id,
            "hub": self.hub,
            "from_line": self.from_line,
            "from_dir": self.from_dir,
            "to_line": self.to_line,
            "to_dir": self.to_dir,
            "weight": format_time(self.weight),
        }
        if self.walk_time is not None:
            out["walk_time"] = format_time(self.walk_time)
        if self.target_wait is not None:
            out["target_wait"] = format_time(self.target_wait)
        if self.max_wait is not None:
            out["max_wait"] = format_time(self.max_wait)
        if self.is_last_train:
            out["is_last_train"] = True
        return out


@dataclass(frozen=True)
class DemandSpec:
    od_blocks: Tuple[ODBlock, ...] = ()
    cohorts: Tuple[CohortSpec, ...] = ()
    transfer_flows: Tuple[TransferFlowSpec, ...] = ()
    entry_weights: Dict[str, Fraction] = field(default_factory=dict)
    through_loads: Dict[str, Fraction] = field(default_factory=dict)
    onboard_and_downstream: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> DemandSpec:
        return cls(
            od_blocks=tuple(ODBlock.from_dict(b) for b in data.get("od_blocks", ())),
            cohorts=tuple(CohortSpec.from_dict(c) for c in data.get("cohorts", ())),
            transfer_flows=tuple(TransferFlowSpec.from_dict(f) for f in data.get("transfer_flows", ())),
            entry_weights={str(k): parse_time(v, f"entry_weights.{k}") for k, v in data.get("entry_weights", {}).items()},
            through_loads={str(k): parse_time(v, f"through_loads.{k}") for k, v in data.get("through_loads", {}).items()},
            onboard_and_downstream=dict(data.get("onboard_and_downstream", {})),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        if self.od_blocks:
            out["od_blocks"] = [b.to_dict() for b in self.od_blocks]
        if self.cohorts:
            out["cohorts"] = [c.to_dict() for c in self.cohorts]
        if self.transfer_flows:
            out["transfer_flows"] = [f.to_dict() for f in self.transfer_flows]
        if self.entry_weights:
            out["entry_weights"] = {k: format_time(v) for k, v in self.entry_weights.items()}
        if self.through_loads:
            out["through_loads"] = {k: format_time(v) for k, v in self.through_loads.items()}
        if self.onboard_and_downstream:
            out["onboard_and_downstream"] = dict(self.onboard_and_downstream)
        return out


@dataclass(frozen=True)
class ArrivalBehavior:
    mode: str = "uniform"
    aware_share: Fraction = Fraction(0)
    aware_lead_mean: Fraction = Fraction(3, 2)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ArrivalBehavior:
        return cls(
            mode=str(data.get("mode", "uniform")),
            aware_share=parse_time(data.get("aware_share", 0), "aware_share"),
            aware_lead_mean=parse_time(data.get("aware_lead_mean", "3/2"), "aware_lead_mean"),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "mode": self.mode,
            "aware_share": format_time(self.aware_share),
            "aware_lead_mean": format_time(self.aware_lead_mean),
        }


@dataclass(frozen=True)
class ChoiceBehavior:
    realtime_info_share: Fraction = Fraction(1)
    tie_break: str = "stay"
    allow_branch_transfer: bool = False

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ChoiceBehavior:
        return cls(
            realtime_info_share=parse_time(data.get("realtime_info_share", 1), "realtime_info_share"),
            tie_break=str(data.get("tie_break", "stay")),
            allow_branch_transfer=bool(data.get("allow_branch_transfer", False)),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "realtime_info_share": format_time(self.realtime_info_share),
            "tie_break": self.tie_break,
            "allow_branch_transfer": self.allow_branch_transfer,
        }


@dataclass(frozen=True)
class BehaviorSpec:
    arrival: ArrivalBehavior = field(default_factory=ArrivalBehavior)
    choice: ChoiceBehavior = field(default_factory=ChoiceBehavior)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> BehaviorSpec:
        return cls(
            arrival=ArrivalBehavior.from_dict(data.get("arrival", {})),
            choice=ChoiceBehavior.from_dict(data.get("choice", {})),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "arrival": self.arrival.to_dict(),
            "choice": self.choice.to_dict(),
        }


@dataclass(frozen=True)
class ObjectiveWeights:
    wait: Fraction = Fraction(3, 2)
    ride: Fraction = Fraction(1)
    walk: Fraction = Fraction(3, 2)
    transfer_penalty: Fraction = Fraction(3)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ObjectiveWeights:
        return cls(
            wait=parse_time(data.get("wait", "3/2"), "weights.wait"),
            ride=parse_time(data.get("ride", 1), "weights.ride"),
            walk=parse_time(data.get("walk", "3/2"), "weights.walk"),
            transfer_penalty=parse_time(data.get("transfer_penalty", 3), "weights.transfer_penalty"),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "wait": format_time(self.wait),
            "ride": format_time(self.ride),
            "walk": format_time(self.walk),
            "transfer_penalty": format_time(self.transfer_penalty),
        }


@dataclass(frozen=True)
class OptimizationSpec:
    decision_vars: Tuple[str, ...] = ()
    weights: ObjectiveWeights = field(default_factory=ObjectiveWeights)
    constraints: Dict[str, Any] = field(default_factory=dict)
    baseline: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> OptimizationSpec:
        return cls(
            decision_vars=tuple(str(v) for v in data.get("decision_vars", ())),
            weights=ObjectiveWeights.from_dict(data.get("weights", {})),
            constraints=dict(data.get("constraints", {})),
            baseline=dict(data.get("baseline", {})),
        )

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "decision_vars": list(self.decision_vars),
            "weights": self.weights.to_dict(),
        }
        if self.constraints:
            out["constraints"] = dict(self.constraints)
        if self.baseline:
            out["baseline"] = dict(self.baseline)
        return out


@dataclass(frozen=True)
class OperatingScenario:
    schema_version: str
    meta: ScenarioMeta
    infrastructure: InfrastructureSpec
    service_plan: ServicePlanSpec
    timetable: TimetableSpec
    demand: DemandSpec
    behavior: BehaviorSpec = field(default_factory=BehaviorSpec)
    optimization: OptimizationSpec = field(default_factory=OptimizationSpec)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> OperatingScenario:
        version = str(data.get("schema_version", "1.0"))
        return cls(
            schema_version=version,
            meta=ScenarioMeta.from_dict(data["meta"]),
            infrastructure=InfrastructureSpec.from_dict(data["infrastructure"]),
            service_plan=ServicePlanSpec.from_dict(data.get("service_plan", {})),
            timetable=TimetableSpec.from_dict(data["timetable"]),
            demand=DemandSpec.from_dict(data.get("demand", {})),
            behavior=BehaviorSpec.from_dict(data.get("behavior", {})),
            optimization=OptimizationSpec.from_dict(data.get("optimization", {})),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "meta": self.meta.to_dict(),
            "infrastructure": self.infrastructure.to_dict(),
            "service_plan": self.service_plan.to_dict(),
            "timetable": self.timetable.to_dict(),
            "demand": self.demand.to_dict(),
            "behavior": self.behavior.to_dict(),
            "optimization": self.optimization.to_dict(),
        }

    def to_json(self, *, indent: int = 2) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=indent)

    @classmethod
    def from_file(cls, path: Union[str, Path]) -> OperatingScenario:
        p = Path(path)
        text = p.read_text(encoding="utf-8")
        if p.suffix.lower() in (".yaml", ".yml"):
            try:
                import yaml  # type: ignore
            except ImportError as exc:
                raise RuntimeError("读取 YAML 场景文件需要安装 PyYAML") from exc
            data = yaml.safe_load(text)
        else:
            data = json.loads(text)
        if not isinstance(data, Mapping):
            raise ValueError("场景文件顶层必须为对象")
        return cls.from_dict(data)
