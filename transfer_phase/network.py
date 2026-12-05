"""Periodic coordination between a trunk line and its connecting routes."""

from collections import defaultdict
from dataclasses import dataclass
from fractions import Fraction
from math import gcd
from typing import Optional

from .model import time_value


def _fields(data, required, optional, label):
    if not isinstance(data, dict) or required - data.keys():
        raise ValueError(f"{label} 需要提供 {', '.join(sorted(required))}")
    unknown = data.keys() - required - optional
    if unknown:
        raise ValueError(f"{label} 包含未知字段 {', '.join(sorted(unknown))}")


def _text(value, label):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} 需要非空字符串")
    return value.strip()


def _nonnegative(value, label):
    value = time_value(value, label)
    if value < 0:
        raise ValueError(f"{label} 需要非负数")
    return value


def _array(values, label):
    if not isinstance(values, list) or not values:
        raise ValueError(f"{label} 需要非空数组")
    return values


@dataclass(frozen=True)
class Call:
    station: str
    direction: str
    arrival: Fraction
    departure: Fraction


@dataclass(frozen=True)
class Plan:
    headway: Fraction
    phase: Fraction


@dataclass(frozen=True)
class Route:
    name: str
    headways: tuple
    baseline: Plan
    entry_weight: Fraction
    service_cost: Fraction
    calls: tuple

    @property
    def directions(self):
        return len({call.direction for call in self.calls})

    @classmethod
    def from_dict(cls, data, label, *, main=False):
        optional = {"baseline_headway", "entry_weight", "service_cost"}
        if not main:
            optional.add("baseline_phase")
        _fields(data, {"name", "headways", "calls"}, optional, label)
        name = _text(data["name"], f"{label}.name")
        headways = tuple(time_value(value, f"{label}.headways") for value in _array(data["headways"], f"{label}.headways"))
        if min(headways) <= 0 or len(set(headways)) != len(headways):
            raise ValueError(f"{label}.headways 需要互不重复的正数")
        headway = time_value(data.get("baseline_headway", headways[0]), f"{label}.baseline_headway")
        phase = time_value(data.get("baseline_phase", 0), f"{label}.baseline_phase")
        if headway not in headways or not 0 <= phase < headway:
            raise ValueError(f"{label} 的基线间隔须在候选中，基线相位须在 [0, 基线间隔) 内")

        calls = {}
        for i, item in enumerate(_array(data["calls"], f"{label}.calls")):
            at = f"{label}.calls[{i}]"
            _fields(item, {"station", "direction", "arrival"}, {"departure"}, at)
            station = _text(item["station"], f"{at}.station")
            direction = _text(item["direction"], f"{at}.direction")
            arrival = _nonnegative(item["arrival"], f"{at}.arrival")
            departure = _nonnegative(item.get("departure", arrival), f"{at}.departure")
            if departure < arrival or (station, direction) in calls:
                raise ValueError(f"{at} 的出发须不早于到站，且站名和方向的组合须唯一")
            calls[station, direction] = Call(station, direction, arrival, departure)
        return cls(name, tuple(sorted(headways)), Plan(headway, phase),
                   _nonnegative(data.get("entry_weight", 0), f"{label}.entry_weight"),
                   _nonnegative(data.get("service_cost", 0), f"{label}.service_cost"), tuple(calls.values()))


@dataclass(frozen=True)
class Flow:
    line_index: int
    main_call: Call
    line_call: Call
    from_main: bool
    walk: Fraction
    weight: Fraction
    target_wait: Optional[Fraction]
    max_wait: Optional[Fraction]

    @property
    def alignment(self):
        """Phase at which the source plus walking meets the destination departure."""
        if self.from_main:
            return self.main_call.arrival + self.walk - self.line_call.departure
        return self.main_call.departure - self.line_call.arrival - self.walk

    def description(self, routes):
        def direction_name(route, call):
            sign = {"+": "+", "-": "−"}.get(call.direction)
            return route.name + (sign if sign is not None else " " + call.direction)

        ends = (direction_name(routes[0], self.main_call), direction_name(routes[self.line_index], self.line_call))
        source, destination = ends if self.from_main else ends[::-1]
        return f"{self.main_call.station} · {source} → {destination}"


@dataclass(frozen=True)
class Network:
    unit: str
    routes: tuple
    flows: tuple
    max_total_rate: Optional[Fraction] = None
    trip_period: Optional[Fraction] = None

    @classmethod
    def from_dict(cls, data):
        _fields(data, {"main", "lines", "flows"}, {"unit", "max_total_rate", "trip_period", "max_trips"}, "走廊方案")
        unit = _text(data.get("unit", "分钟"), "unit")
        limit = data.get("max_total_rate")
        if limit is not None:
            limit = time_value(limit, "max_total_rate")
            if limit <= 0:
                raise ValueError("max_total_rate 需要大于 0")
        period = data.get("trip_period")
        if period is not None:
            period = time_value(period, "trip_period")
            if period <= 0:
                raise ValueError("trip_period 需要大于 0")
        if "max_trips" in data:
            if period is None or limit is not None:
                raise ValueError("max_trips 需要 trip_period，且与 max_total_rate 二选一")
            limit = _nonnegative(data["max_trips"], "max_trips") / period
        main = Route.from_dict(data["main"], "main", main=True)
        lines = [Route.from_dict(item, f"lines[{i}]") for i, item in enumerate(_array(data["lines"], "lines"))]
        routes = (main, *lines)
        if period is not None and any(route.service_cost for route in routes):
            raise ValueError("使用 trip_period 时，service_cost 需为 0，请用 max_trips 描述开行限额")
        names = {route.name: i for i, route in enumerate(routes)}
        if len(names) != len(routes):
            raise ValueError("线路名称须唯一")
        calls = [{(call.station, call.direction): call for call in route.calls} for route in routes]
        flows = []
        for i, item in enumerate(_array(data["flows"], "flows")):
            label = f"flows[{i}]"
            _fields(item, {"station", "line", "main_direction", "line_direction", "source", "weight"},
                    {"walk", "target_wait", "max_wait"}, label)
            line_index = names.get(_text(item["line"], f"{label}.line"))
            if not line_index:
                raise ValueError(f"{label}.line 需要引用一条接续线路")
            station = _text(item["station"], f"{label}.station")
            main_call = calls[0].get((station, _text(item["main_direction"], f"{label}.main_direction")))
            line_call = calls[line_index].get((station, _text(item["line_direction"], f"{label}.line_direction")))
            if main_call is None or line_call is None:
                raise ValueError(f"{label} 引用的站名或方向没有对应的站台时刻")
            source = item["source"]
            if source not in ("main", "line"):
                raise ValueError(f"{label}.source 需要是 main 或 line")
            weight = _nonnegative(item["weight"], f"{label}.weight")
            if weight == 0:
                raise ValueError(f"{label}.weight 需要大于 0")
            target_wait = item.get("target_wait")
            if target_wait is not None:
                target_wait = _nonnegative(target_wait, f"{label}.target_wait")
            max_wait = item.get("max_wait")
            if max_wait is not None:
                max_wait = _nonnegative(max_wait, f"{label}.max_wait")
            flows.append(Flow(line_index, main_call, line_call, source == "main",
                              _nonnegative(item.get("walk", 0), f"{label}.walk"), weight, target_wait, max_wait))
        return cls(unit, routes, tuple(flows), limit, period)

    def dispatch_rate(self, route, headway):
        count = route.directions if self.trip_period is not None else 1
        return Fraction(count, headway)


def _gcd(a, b):
    return Fraction(gcd(a.numerator * b.denominator, b.numerator * a.denominator), a.denominator * b.denominator)


@dataclass(frozen=True)
class FlowWait:
    mean: Fraction
    minimum: Fraction
    maximum: Fraction
    target_share: Optional[Fraction]


@dataclass(frozen=True)
class NetworkEvaluation:
    plans: tuple
    waiting: tuple
    transfer_cost: Fraction
    entry_cost: Fraction
    service_cost: Fraction
    rate: Fraction
    rate_feasible: bool
    wait_feasible: bool
    boarding_weight: Fraction

    @property
    def feasible(self):
        return self.rate_feasible and self.wait_feasible

    @property
    def objective(self):
        return self.weighted_wait + self.service_cost

    @property
    def weighted_wait(self):
        return self.transfer_cost + self.entry_cost

    @property
    def mean_wait(self):
        return self.weighted_wait / self.boarding_weight


@dataclass(frozen=True)
class HeadwayResult:
    headway: Fraction
    evaluation: Optional[NetworkEvaluation]
    infeasibility: Optional[str] = None


@dataclass(frozen=True)
class NetworkOptimization:
    baseline: NetworkEvaluation
    best: NetworkEvaluation
    by_headway: tuple
    frontier: tuple = ()


def _flow_wait(flow, main, line):
    g = _gcd(main.headway, line.headway)
    shift = line.phase - main.phase - flow.alignment
    minimum = (shift if flow.from_main else -shift) % g
    headway = line.headway if flow.from_main else main.headway
    width = headway - g
    share = None
    if flow.target_wait is not None:
        trips = int(headway / g)
        on_time = (flow.target_wait - minimum) // g + 1
        share = Fraction(max(0, min(trips, on_time)), trips)
    return FlowWait(minimum + width / 2, minimum, minimum + width, share)


def evaluate_network(network, plans=None):
    """Evaluate a baseline or a complete tuple of Plan objects in route order."""
    if plans is None:
        plans = tuple(route.baseline for route in network.routes)
    else:
        plans = tuple(Plan(time_value(plan.headway, "headway"), time_value(plan.phase, "phase")) for plan in plans)
    if len(plans) != len(network.routes):
        raise ValueError("须为每条线路给出间隔和相位")
    for route, plan in zip(network.routes, plans):
        if plan.headway not in route.headways or not 0 <= plan.phase < plan.headway:
            raise ValueError(f"{route.name} 的间隔须在候选中，相位须在 [0, 间隔) 内")
    if plans[0].phase != 0:
        raise ValueError("主线相位固定为 0")

    waits = tuple(_flow_wait(flow, plans[0], plans[flow.line_index]) for flow in network.flows)
    transfer = sum((flow.weight * wait.mean for flow, wait in zip(network.flows, waits)), Fraction(0))
    entry = sum(route.entry_weight * plan.headway / 2 for route, plan in zip(network.routes, plans))
    service = sum(route.service_cost / plan.headway for route, plan in zip(network.routes, plans))
    rate = sum(network.dispatch_rate(route, plan.headway) for route, plan in zip(network.routes, plans))
    boarding_weight = sum(flow.weight for flow in network.flows) + sum(route.entry_weight for route in network.routes)
    return NetworkEvaluation(plans, waits, transfer, entry, service, rate,
                             network.max_total_rate is None or rate <= network.max_total_rate,
                             all(flow.max_wait is None or wait.maximum <= flow.max_wait
                                 for flow, wait in zip(network.flows, waits)), boarding_weight)


def _best_phase(flows, main_headway, headway, preferred):
    g = _gcd(main_headway, headway)
    forward, reverse = defaultdict(Fraction), defaultdict(Fraction)
    starts, ends = defaultdict(int), defaultdict(int)
    arc_count = wrapping = 0
    unavoidable = Fraction(0)
    preferred %= headway
    for flow in flows:
        residue = flow.alignment % g
        destination = headway if flow.from_main else main_headway
        unavoidable += flow.weight * (destination - g) / 2
        (forward if flow.from_main else reverse)[residue] += flow.weight
        if flow.max_wait is not None:
            span = flow.max_wait - (destination - g)
            if span < 0:
                return None
            if span < g:
                start, end = (residue, (residue + span) % g) if flow.from_main else ((residue - span) % g, residue)
                starts[start] += 1
                ends[end] += 1
                arc_count += 1
                wrapping += start > end
    slope = sum(forward.values()) - sum(reverse.values())
    cost = sum((-r % g) * w for r, w in forward.items()) + sum(r * w for r, w in reverse.items())
    preferred_residue = preferred % g
    best_phase, best_cost = None, None
    previous = Fraction(0)
    active = wrapping + starts[0]
    events = sorted(set(forward) | set(reverse) | set(starts) | set(ends) | {previous, preferred_residue})
    for phase in events:
        if phase:
            cost += slope * (phase - previous) + g * (reverse[previous] - forward[phase])
            active += starts[phase] - ends[previous]
        if active == arc_count and (best_cost is None or cost < best_cost or (cost == best_cost and phase == preferred_residue)):
            best_phase, best_cost = phase, cost
        previous = phase
    if best_phase is None:
        return None
    return (preferred if best_phase == preferred_residue else best_phase), best_cost + unavoidable


@dataclass(frozen=True)
class _Choice:
    plan: Plan
    score: Fraction
    rate: Fraction


def _insert(labels, rate, score, plans):
    if rate not in labels or score < labels[rate][0]:
        labels[rate] = (score, plans)


def _nondominated(labels):
    remaining = {}
    best_score = None
    for rate, label in sorted(labels.items()):
        if best_score is None or label[0] < best_score:
            remaining[rate] = label
            best_score = label[0]
    return remaining


def _combine(options, limit):
    labels = {Fraction(0): (Fraction(0), ())}
    for choices in options:
        merged = {}
        for rate, (cost, plans) in labels.items():
            for choice in choices:
                new_rate = rate + choice.rate
                if limit is None or new_rate <= limit:
                    _insert(merged, new_rate, cost + choice.score, (*plans, choice.plan))
        if not merged:
            return {}
        labels = _nondominated(merged)
    return labels


def optimize_network(network):
    """Find the exact best phase and headways over the configured domains."""
    baseline = evaluate_network(network)
    by_headway = []
    frontier_labels = {}
    groups = [[] for _ in network.routes]
    for flow in network.flows:
        groups[flow.line_index].append(flow)

    main = network.routes[0]
    for headway in main.headways:
        main_plan = Plan(headway, Fraction(0))
        main_rate = network.dispatch_rate(main, headway)
        options = []
        for route, flows in zip(network.routes[1:], groups[1:]):
            choices = []
            for other in route.headways:
                solution = _best_phase(flows, headway, other, route.baseline.phase)
                if solution is None:
                    continue
                phase, wait = solution
                score = wait + route.entry_weight * other / 2 + route.service_cost / other
                choices.append(_Choice(Plan(other, phase), score, network.dispatch_rate(route, other)))
            options.append(choices)

        if not all(options):
            by_headway.append(HeadwayResult(headway, None, "maximum_wait"))
            continue
        if network.max_total_rate is None and network.trip_period is None:
            plans = tuple(min(choices, key=lambda choice: (choice.score, -choice.plan.headway)).plan for choices in options)
        else:
            limit = None if network.max_total_rate is None else network.max_total_rate - main_rate
            choices_by_rate = _combine(options, limit)
            plans = min(choices_by_rate.values(), key=lambda label: label[0])[1] if choices_by_rate else None
            if network.trip_period is not None:
                for rate, (score, options_plans) in choices_by_rate.items():
                    _insert(frontier_labels, rate + main_rate, score + main.entry_weight * headway / 2,
                            (main_plan, *options_plans))
        candidate = None if plans is None else evaluate_network(network, (main_plan, *plans))
        by_headway.append(HeadwayResult(headway, candidate, "rate_limit" if candidate is None else None))

    feasible = [case.evaluation for case in by_headway if case.evaluation is not None]
    if not feasible:
        raise ValueError("候选间隔与相位无法满足开行和等待上限，请检查 max_trips 或 max_total_rate、max_wait 和 headways")
    best = min(feasible, key=lambda result: (result.objective, result.rate, result.plans[0].headway))
    frontier = tuple(evaluate_network(network, plans) for _, plans in _nondominated(frontier_labels).values())
    return NetworkOptimization(baseline, best, tuple(by_headway), frontier)


@dataclass(frozen=True)
class TransferEvent:
    arrival: Fraction
    ready: Fraction
    departure: Fraction


def transfer_events(flow, plans, trips):
    """Get the first source trips for a representative transfer timeline."""
    main, line = plans[0], plans[flow.line_index]
    if flow.from_main:
        first = main.phase + flow.main_call.arrival
        departure = line.phase + flow.line_call.departure
        source, destination = main.headway, line.headway
    else:
        first = line.phase + flow.line_call.arrival
        departure = main.phase + flow.main_call.departure
        source, destination = line.headway, main.headway
    for i in range(trips):
        arrival = first + i * source
        ready = arrival + flow.walk
        yield TransferEvent(arrival, ready, ready + (departure - ready) % destination)
