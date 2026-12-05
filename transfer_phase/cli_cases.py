"""Terminal and exact JSON output for the additional modeling exercises."""

import json

from .scenario_files import read_scenario


def print_json(payload):
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def decimal(value, digits=4):
    scale = 10 ** digits
    whole, remainder = divmod(round(abs(value) * scale), scale)
    sign = "−" if value < 0 else ""
    return f"{sign}{whole}.{remainder:0{digits}d}"


def _plan_json(plan, metrics):
    if plan is None:
        return None
    return {"departures": list(map(str, plan.departures)), "trips": plan.trips,
            "passengers": str(plan.passenger_arrivals), **metrics}


def run_dispatch(args):
    from .dispatch import DispatchProblem, optimize_dispatch

    problem = read_scenario(args.scenario, DispatchProblem)
    result = optimize_dispatch(problem, max_work=args.max_work)
    baseline, best = result.baseline, result.best

    def plan_json(plan):
        return _plan_json(plan, {"mean_wait": str(plan.mean_wait), "total_wait": str(plan.total_wait)}) if plan else None

    if args.json:
        print_json({"unit": problem.unit, "horizon": str(problem.horizon), "trip_budget": problem.trip_budget,
                    "baseline": plan_json(baseline), "best": plan_json(best),
                    "by_trips": [plan_json(plan) for plan in result.by_trips],
                    "frontier": [plan_json(plan) for plan in result.frontier]})
        return

    print(f"A+ 在 S0 发车 · {problem.horizon} {problem.unit}内客流 {best.passenger_arrivals}")
    if baseline:
        status = "（班次超限）" if problem.trip_budget is not None and baseline.trips > problem.trip_budget else ""
        print(f"基线 {baseline.trips} 班，平均等待 {decimal(baseline.mean_wait)} {problem.unit}{status}")
    print(f"最少等待方案 {best.trips} 班，平均等待 {decimal(best.mean_wait)} {problem.unit}")
    print("发车时刻 " + ", ".join(map(str, best.departures)))
    print("有效方案的班次数与平均等待")
    for point in result.frontier:
        print(f"  {point.trips} 班  |  {decimal(point.mean_wait)} {problem.unit}")


def _connection_json(evaluation):
    return {
        "phase": str(evaluation.plan.phase), "hold_cap": str(evaluation.plan.hold_cap),
        "mean_wait": str(evaluation.mean_wait), "max_wait": str(evaluation.max_wait),
        "mean_hold": str(evaluation.mean_hold), "catch_share": str(evaluation.catch_share),
        "feasible": evaluation.feasible,
        "events": [
            {"caught": event.caught, **{field: str(getattr(event, field)) for field in (
                "probability", "arrival", "ready", "planned_departure", "actual_departure", "boarded", "wait", "hold"
            )}}
            for event in evaluation.events
        ],
    }


def run_connection(args):
    from .connection import Connection, optimize_connection

    problem = read_scenario(args.scenario, Connection)
    result = optimize_connection(problem)
    if args.json:
        print_json({"unit": problem.unit, "evaluated_count": result.evaluated_count,
                    "baseline": _connection_json(result.baseline), "best": _connection_json(result.best),
                    "frontier": [_connection_json(row) for row in result.frontier]})
        return

    print(f"S1 接续 A+ → B+ · B 间隔 {problem.headway} {problem.unit}")
    for name, row in (("基线", result.baseline), ("优化", result.best)):
        status = "" if row.feasible else "（平均晚发超限）"
        print(f"{name} 相位 {row.plan.phase}，最多等候来客 {row.plan.hold_cap} {problem.unit}{status}")
        print(f"  平均等待 {decimal(row.mean_wait)}，最长 {row.max_wait}，平均晚发 {decimal(row.mean_hold)} {problem.unit}")
        print(f"  接上原定 B 班次的概率 {row.catch_share}")
    print("有效方案的平均晚发与平均等待")
    for row in result.frontier:
        status = "" if row.feasible else "（平均晚发超限）"
        print(f"  {decimal(row.mean_hold)}  |  {decimal(row.mean_wait)} {problem.unit}{status}")


def run_choice(args):
    from .choice import ChoiceProblem, optimize_choice

    problem = read_scenario(args.scenario, ChoiceProblem)
    result = optimize_choice(problem, max_work=args.max_work)
    baseline, best = result.baseline, result.best

    def plan_json(plan):
        if plan is None:
            return None
        return _plan_json(plan, {
            "mean_duration": str(plan.mean_duration), "total_duration": str(plan.total_duration),
            "transfer_share": str(plan.transfer_share), "transfer_passengers": str(plan.transfer_passengers),
            "decisions": [
                {"arrival": str(row.arrival), "size": str(row.size), "b_departure": str(row.b_departure),
                 "stay_duration": str(row.stay_duration), "transfer_duration": str(row.transfer_duration),
                 "route": "B" if row.takes_b else "A", "duration": str(row.duration)}
                for row in plan.decisions
            ],
        })

    if args.json:
        print_json({"unit": problem.unit, "horizon": str(problem.horizon), "trip_budget": problem.trip_budget,
                    "baseline": plan_json(baseline), "best": plan_json(best),
                    "by_trips": [plan_json(plan) for plan in result.by_trips],
                    "frontier": [plan_json(plan) for plan in result.frontier]})
        return

    print(f"S1 到 S2 · 可留在 A+ 或步行换乘 B+，时间单位为{problem.unit}")
    for name, plan in (("基线", baseline), ("优化", best)):
        if plan is None:
            continue
        status = "（班次超限）" if problem.trip_budget is not None and plan.trips > problem.trip_budget else ""
        print(f"{name} B {plan.trips} 班，到 S2 的平均剩余时间 {decimal(plan.mean_duration)}，换乘比例 {plan.transfer_share}{status}")
        print("  B 发车时刻 " + ", ".join(map(str, plan.departures)))
    print("优化方案各组乘客的选择")
    for row in best.decisions:
        print(f"  {row.arrival} 时刻到达  |  {row.size} 人  |  {'换乘 B+' if row.takes_b else '留在 A+'}  |  {row.duration} {problem.unit}")
