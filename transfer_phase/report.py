"""Assemble accessible, topology-linked examples using the actual solver outputs."""

from dataclasses import replace
from fractions import Fraction

from .choice import ChoiceProblem, optimize_choice
from .cli_cases import decimal
from .connection import Connection, optimize_connection
from .dispatch import DispatchProblem, optimize_dispatch
from .model import Schedule
from .network import Network, optimize_network, transfer_events
from .scenario_files import example_path, read_scenario
from .solver import optimize, trace
from .viewer import DataTable, Timeline, TimelineEvent, View


def _ordered(title, events):
    return Timeline(title, tuple(sorted(events, key=lambda event: event.time)))


def _dispatch_view():
    problem = read_scenario(example_path("dispatch.json"), DispatchProblem)
    result = optimize_dispatch(problem)
    compared = (("基线", result.baseline), ("分时发车", result.best))
    timelines = tuple(
        Timeline(name, tuple(TimelineEvent(time, "S0", "A+", f"发出第 {i} 班")
                             for i, time in enumerate(plan.departures, 1)))
        for name, plan in compared
    )
    return View(
        "dispatch", "A 的分时发车",
        f"在 {problem.horizon} 分钟内都开 {result.best.trips} 班，重新分配出发时刻后，"
        f"平均候车从 {decimal(result.baseline.mean_wait, 2)} 降至 {decimal(result.best.mean_wait, 2)} 分钟。",
        timelines,
        (DataTable("各时段到达率", ("起点（分钟）", "终点（分钟）", "每分钟到站人数"),
                   tuple((block.start, block.end, block.rate) for block in problem.demand)),
         DataTable("班次数与平均等待", ("班次数", "平均等待（分钟）", "发车时刻（分钟）"),
                   tuple((point.trips, point.mean_wait, ", ".join(map(str, point.departures)))
                         for point in result.frontier))),
    )


def _connection_view():
    problem = read_scenario(example_path("connection.json"), Connection)
    result = optimize_connection(problem)
    timelines = []
    for name, plan in (("基线", result.baseline), ("优化", result.best)):
        for event in plan.events:
            events = [TimelineEvent(event.arrival, "S1", "A+", "A 到达，乘客开始步行"),
                      TimelineEvent(event.ready, "S1", "B+", "乘客到达 B 站台"),
                      TimelineEvent(event.planned_departure, "S1", "B+", "原定接续车的计划发车时刻"),
                      TimelineEvent(event.actual_departure, "S1", "B+", f"原定接续车发出，实际延后 {event.hold} 分钟"),
                      TimelineEvent(event.boarded, "S1", "B+", f"乘客搭上{'原定' if event.caught else '下一'}班 B，站台等候 {event.wait} 分钟")]
            timelines.append(_ordered(f"{name} · A 晚到 {event.arrival} 分钟", events))
    return View(
        "connection", "S1 有限等候接续",
        f"A 晚到时，B 最多等来客 {result.best.plan.hold_cap} 分钟。"
        f"优化后乘客平均站台等待 {result.best.mean_wait} 分钟，B 平均晚发 {result.best.mean_hold} 分钟。",
        tuple(timelines),
        (DataTable("延误情景", ("A 晚到（分钟）", "概率"),
                   tuple((scenario.delay, scenario.probability) for scenario in problem.scenarios)),
         DataTable("乘客等待与列车晚发的取舍", ("B 相位（分钟）", "最多等来客（分钟）", "平均站台等待（分钟）", "平均晚发（分钟）", "满足限制"),
                   tuple((row.plan.phase, row.plan.hold_cap, row.mean_wait, row.mean_hold, "是" if row.feasible else "否")
                         for row in result.frontier))),
    )


def _corridor_timeline(problem, plan, indices, title, trips=1):
    events = []
    for index in indices:
        flow = problem.flows[index]
        main = problem.routes[0].name + flow.main_call.direction
        other = problem.routes[flow.line_index].name + flow.line_call.direction
        source, destination = (main, other) if flow.from_main else (other, main)
        source, destination = (line.replace("-", "−") for line in (source, destination))
        station = flow.main_call.station
        for k, event in enumerate(transfer_events(flow, plan.plans, trips), 1):
            events.extend((TimelineEvent(event.arrival, station, source, f"客流 {index + 1} · 第 {k} 班来车到达"),
                           TimelineEvent(event.ready, station, destination, f"客流 {index + 1} · 完成步行"),
                           TimelineEvent(event.departure, station, destination,
                                         f"客流 {index + 1} · 接上车，等候 {event.departure - event.ready} 分钟")))
    return _ordered(title, events)


def _corridor_view():
    problem = read_scenario(example_path("corridor.json"), Network)
    result = optimize_network(problem)
    protected_flow = replace(problem.flows[2], max_wait=Fraction(3))
    protected = optimize_network(replace(problem, flows=(*problem.flows[:2], protected_flow, *problem.flows[3:]))).best
    compared = (("基线", result.baseline), ("最少等待", result.best), ("客流 3 限等", protected))
    timelines = tuple(_corridor_timeline(problem, plan, (2,), f"客流 3 · {name}", trips=4) for name, plan in compared)
    reasons = {"rate_limit": "班次超限", "maximum_wait": "等待超限"}
    return View(
        "corridor", "A 沿线多站接续",
        f"按每 {problem.trip_period} 分钟名义班次设限。给 S2 的反向客流设 3 分钟等待上限时，"
        f"A 的最优间隔由 {result.best.plans[0].headway} 改为 {protected.plans[0].headway} 分钟。",
        (_corridor_timeline(problem, result.best, (0, 2, 6), "S1、S2、S3 各看一班 · 最少等待"), *timelines),
        (DataTable("方案对照", ("方案", "名义班次", "每次上车平均等待（分钟）", "A 间隔（分钟）", "客流 3 最坏等待（分钟）"),
                   tuple((name, plan.rate * problem.trip_period, plan.mean_wait, plan.plans[0].headway,
                          plan.waiting[2].maximum) for name, plan in compared)),
         DataTable("开行班次与平均等待的取舍", ("名义班次", "平均等待（分钟）", "A 间隔（分钟）"),
                   tuple((point.rate * problem.trip_period, point.mean_wait, point.plans[0].headway)
                         for point in result.frontier)),
         DataTable("各候选主线间隔的结果", ("A 间隔（分钟）", "最少平均等待（分钟）或不可行原因"),
                   tuple((row.headway, row.evaluation.mean_wait if row.evaluation else reasons[row.infeasibility])
                         for row in result.by_headway)),
         DataTable("各股客流的站台等待", ("客流", "方向", "基线平均（分钟）", "优化平均（分钟）", "优化最长（分钟）"),
                   tuple((i, flow.description(problem.routes), before.mean, after.mean, after.maximum)
                         for i, (flow, before, after) in enumerate(zip(problem.flows, result.baseline.waiting, result.best.waiting), 1)))),
    )


def _choice_view():
    problem = read_scenario(example_path("choice.json"), ChoiceProblem)
    result = optimize_choice(problem)
    compared = (("基线", result.baseline), ("优化", result.best))
    timelines = []
    tables = []
    for name, plan in compared:
        events = []
        rows = []
        for i, cohort in enumerate(plan.decisions, 1):
            line = "B+" if cohort.takes_b else "A+"
            events.append(TimelineEvent(cohort.arrival, "S1", "A+", f"第 {i} 组到达，{cohort.size} 人，选择 {line}"))
            if cohort.takes_b:
                events.append(TimelineEvent(cohort.ready, "S1", line, f"第 {i} 组走到换乘站台"))
                events.append(TimelineEvent(cohort.b_departure, "S1", line, f"第 {i} 组搭乘 B"))
            events.append(TimelineEvent(cohort.arrival + cohort.duration, "S2", line, f"第 {i} 组到达目的站"))
            rows.append((i, cohort.arrival, cohort.size, cohort.stay_duration, cohort.transfer_duration, line))
        timelines.append(_ordered(name, events))
        tables.append(DataTable(f"{name}下的路径选择", ("组", "到达 S1（分钟）", "人数", "留在 A 的剩余时间", "换 B 的剩余时间", "选择"), tuple(rows)))
    return View(
        "choice", "同一起讫点的两条路径",
        f"比较留在 A 和在 S1 换乘 B 到 S2。调整 B 的时刻后，换乘比例从 {result.baseline.transfer_share} "
        f"变为 {result.best.transfer_share}，两种方案均开 {result.best.trips} 班 B。",
        tuple(timelines),
        (DataTable("方案对照", ("方案", "B 班次", "平均剩余时间（分钟）", "转乘比例"),
                   tuple((name, plan.trips, plan.mean_duration, plan.transfer_share) for name, plan in compared)), *tables),
    )


def _chain_view():
    problem = read_scenario(example_path("four_lines.json"), Schedule)
    result = optimize(problem)
    compared = (("基线", result.baseline), ("优化", result.best))
    timelines = []
    for name, plan in compared:
        events = [TimelineEvent(plan.phases[0] + i * problem.periods[0], "S0", "A+", f"第 {i + 1} 组乘上 A")
                  for i in range(min(4, plan.first_departures))]
        stops = {name: f"S{i}" for i, name in enumerate(problem.names)}
        for row in trace(problem, plan.phases, limit=4):
            events.append(TimelineEvent(row.ready, stops[row.line], row.line + "+",
                                         f"第 {row.cohort} 组完成行驶及步行，准备乘 {row.line}"))
            events.append(TimelineEvent(row.departure, stops[row.line], row.line + "+",
                                         f"第 {row.cohort} 组上车，等待 {row.wait} 分钟"))
        timelines.append(_ordered(name, events))
    return View("chain", "附例 固定顺序换乘链",
                "同一批乘客依次乘 A、B、C、D。步进时序跟踪 A 前四班的乘客。",
                tuple(timelines),
                (DataTable("逐线平均等待", ("线路", "基线（分钟）", "优化（分钟）"),
                           tuple((line, before.mean, after.mean) for line, before, after in
                                 zip(problem.names, result.baseline.waiting, result.best.waiting))),))


def built_in_views():
    """Return representative topology panels in modeling order."""
    return (_dispatch_view(), _connection_view(), _corridor_view(), _choice_view(), _chain_view())
