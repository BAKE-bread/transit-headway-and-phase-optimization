"""Command-line interface for scenario files and reproducible examples."""

import argparse
import csv
import json
import sys
from dataclasses import replace
from itertools import chain
from pathlib import Path

from . import Network, Schedule, evaluate, optimize, optimize_network, trace
from .cli_cases import decimal, run_choice, run_connection, run_dispatch
from .model import time_value
from .plotting import plot_chain, plot_network
from .scenario_files import example_path, read_scenario


def _positive(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("请输入正整数")
    return number


def _evaluation_json(schedule, evaluation):
    return {
        "mean_wait": str(evaluation.total_wait),
        "common_cycle": str(evaluation.cycle),
        "first_departures": evaluation.first_departures,
        "lines": [
            {
                "name": name,
                "period": str(period),
                "transfer_duration": str(lag),
                "phase": str(phase),
                "mean_wait": str(stats.mean),
                "wait_upper_bound": str(stats.upper_bound),
            }
            for name, period, lag, phase, stats in zip(
                schedule.names, schedule.periods, schedule.transfers,
                evaluation.phases, evaluation.waiting,
            )
        ],
    }


def _decimal(value):
    return decimal(value, 6)


def _show(schedule, evaluation):
    print(f"平均总等待 {_decimal(evaluation.total_wait)} {schedule.unit}")
    print(f"公共周期 {evaluation.cycle} {schedule.unit}，首线班次 {evaluation.first_departures}")
    for name, phase, stats in zip(schedule.names, evaluation.phases, evaluation.waiting):
        print(f"  {name}  相位 {phase}  平均等待 {_decimal(stats.mean)}  等待上界 {stats.upper_bound}")


def _comparison(schedule, result, as_json):
    improvement = result.baseline.total_wait - result.best.total_wait
    if as_json:
        print(json.dumps({
            "unit": schedule.unit,
            "status": "optimal" if result.optimal else "budget_exhausted",
            "baseline": _evaluation_json(schedule, result.baseline),
            "best": _evaluation_json(schedule, result.best),
            "improvement": str(improvement),
            "lower_bound": str(result.lower_bound),
            "gap": str(result.gap),
            "search_work": result.work,
        }, ensure_ascii=False, indent=2))
        return

    print("已证明全局最优" if result.optimal else "搜索预算已用完，以下为当前最佳方案")
    print(f"基线平均总等待 {_decimal(result.baseline.total_wait)} {schedule.unit}，"
          f"减少 {_decimal(improvement)} {schedule.unit}")
    _show(schedule, result.best)
    print(f"全局下界 {result.lower_bound} {schedule.unit}，最优差距至多 {result.gap} {schedule.unit}")
    print(f"搜索工作量 {result.work}")


def _network_scores(network, evaluation):
    scores = {
        "objective": str(evaluation.objective),
        "mean_wait": str(evaluation.mean_wait),
        "weighted_wait": str(evaluation.weighted_wait),
        "boarding_weight": str(evaluation.boarding_weight),
        "rate": str(evaluation.rate),
        "feasible": evaluation.feasible,
        "rate_feasible": evaluation.rate_feasible,
        "wait_feasible": evaluation.wait_feasible,
        "lines": [
            {"name": route.name, "headway": str(plan.headway), "phase": str(plan.phase)}
            for route, plan in zip(network.routes, evaluation.plans)
        ],
    }
    if network.trip_period is None:
        scores.update(transfer_cost=str(evaluation.transfer_cost), entry_cost=str(evaluation.entry_cost),
                      service_cost=str(evaluation.service_cost))
    else:
        scores.update(nominal_trips=str(evaluation.rate * network.trip_period),
                      weighted_transfer_wait=str(evaluation.transfer_cost), weighted_entry_wait=str(evaluation.entry_cost))
    return scores


def _network_wait(wait):
    return {"mean": str(wait.mean), "minimum": str(wait.minimum), "maximum": str(wait.maximum),
            "target_share": str(wait.target_share) if wait.target_share is not None else None}


def _network_command(args):
    network = read_scenario(args.scenario, Network)
    if args.max_wait:
        flows = list(network.flows)
        for number, value in args.max_wait:
            try:
                index = int(number) - 1
            except ValueError as exc:
                raise ValueError("--max-wait 的客流编号需要是整数") from exc
            maximum = time_value(value, "--max-wait 等待上限")
            if not 0 <= index < len(flows) or maximum < 0:
                raise ValueError(f"--max-wait 需要 1 至 {len(flows)} 的客流编号和非负等待上限")
            flows[index] = replace(flows[index], max_wait=maximum)
        network = replace(network, flows=tuple(flows))
    result = optimize_network(network)
    if args.plot:
        plot_network(network, result, args.plot, flow_number=args.flow, trips=args.trips)
    elif args.flow is not None:
        raise ValueError("使用 --flow 时请指定 --plot")
    baseline, best = result.baseline, result.best
    if args.json:
        trip_limit = None
        if network.trip_period is not None and network.max_total_rate is not None:
            trip_limit = str(network.trip_period * network.max_total_rate)
        print(json.dumps({
            "status": "optimal", "unit": network.unit,
            "trip_period": str(network.trip_period) if network.trip_period is not None else None,
            "max_trips": trip_limit,
            "max_total_rate": str(network.max_total_rate) if network.max_total_rate is not None else None,
            "baseline": _network_scores(network, baseline), "best": _network_scores(network, best),
            "by_headway": [
                {"headway": str(case.headway),
                 "infeasibility": case.infeasibility,
                 "best": None if case.evaluation is None else _network_scores(network, case.evaluation)}
                for case in result.by_headway
            ],
            "frontier": [_network_scores(network, point) for point in result.frontier],
            "flows": [
                {"number": i, "description": flow.description(network.routes), "weight": str(flow.weight),
                 "walk": str(flow.walk), "target_wait": str(flow.target_wait) if flow.target_wait is not None else None,
                 "max_wait": str(flow.max_wait) if flow.max_wait is not None else None,
                 "baseline": _network_wait(before), "best": _network_wait(after)}
                for i, (flow, before, after) in enumerate(zip(network.flows, baseline.waiting, best.waiting), 1)
            ],
        }, ensure_ascii=False, indent=2))
        return

    print(f"全部候选间隔与连续相位下的最优方案（时间单位为{network.unit}）")
    baseline_status = "" if baseline.feasible else "（基线超过已配置的上限）"
    print(f"每次上车平均等待 {_decimal(baseline.mean_wait)} → {_decimal(best.mean_wait)}{baseline_status}")
    if network.trip_period is not None:
        period = network.trip_period
        print(f"每 {period} {network.unit}名义开行班次 {baseline.rate * period} → {best.rate * period}")
    elif any(route.service_cost for route in network.routes):
        print(f"旧配置目标值 {_decimal(baseline.objective)} → {_decimal(best.objective)}")
        print(f"班次率合计 {baseline.rate} → {best.rate} / {network.unit}")
    else:
        print(f"班次率合计 {baseline.rate} → {best.rate} / {network.unit}")
    for route, before, after in zip(network.routes, baseline.plans, best.plans):
        print(f"  {route.name}  间隔 {before.headway} → {after.headway}  |  相位 {before.phase} → {after.phase}")
    for i, (flow, before, after) in enumerate(zip(network.flows, baseline.waiting, best.waiting), 1):
        print(f"  {i}. {flow.description(network.routes)}  |  平均等待 {_decimal(before.mean)} → {_decimal(after.mean)}"
              f"  |  优化后最长 {after.maximum}")
        if flow.target_wait is not None:
            print(f"     {flow.target_wait} {network.unit}内接上的比例 {before.target_share} → {after.target_share}")
        if flow.max_wait is not None:
            print(f"     配置的最长等待上限 {flow.max_wait} {network.unit}")
    print("主线间隔与相应最优方案的每次上车平均等待")
    reasons = {"rate_limit": "超过开行上限", "maximum_wait": "无法满足等待上限"}
    for case in result.by_headway:
        wait = reasons[case.infeasibility] if case.evaluation is None else _decimal(case.evaluation.mean_wait)
        print(f"  {case.headway}  |  {wait}")
    if result.frontier:
        print("班次数与平均等待的有效取舍")
        for point in result.frontier:
            print(f"  {point.rate * network.trip_period} 班  |  {_decimal(point.mean_wait)} {network.unit}")
    if args.plot:
        print(f"图已保存到 {args.plot.resolve()}")


def _parser():
    parser = argparse.ArgumentParser(description="小规模发车间隔、换乘相位和路径选择建模")
    commands = parser.add_subparsers(dest="command", required=True)
    exercises = (
        ("dispatch", "在班次限额下安排 A 的分时发车", run_dispatch),
        ("connection", "比较单站接续相位和有限等候方案", run_connection),
        ("choice", "为同起讫点的两条可选路径协调 B 的发车", run_choice),
    )
    for command, description, action in exercises:
        sub = commands.add_parser(command, help=description, description=description)
        sub.add_argument("scenario", type=Path, help="方案 JSON 路径")
        sub.add_argument("--json", action="store_true", help="输出精确分数和各方案指标")
        if command in {"dispatch", "choice"}:
            sub.add_argument("--max-work", type=_positive, default=250_000, help="网格和状态转移的工作预算")
        sub.set_defaults(action=action)
    viewer = commands.add_parser("viewer", help="生成可离线打开的示例拓扑和交互时序")
    viewer.add_argument("output", type=Path, help="本地 HTML 输出路径")

    descriptions = {
        "demo": "运行四线示例",
        "optimize": "从 JSON 读取方案并优化相位",
        "evaluate": "评估给定相位",
        "trace": "以 CSV 输出具体班次的换乘明细",
    }
    for command, description in descriptions.items():
        sub = commands.add_parser(command, help=description, description=description)
        if command != "demo":
            sub.add_argument("scenario", type=Path, help="方案 JSON 路径")
        sub.add_argument("--max-work", type=_positive, default=250_000, help="搜索或单次评估的工作预算")
        if command != "trace":
            sub.add_argument("--json", action="store_true", help="输出包含精确分数的 JSON")
        if command == "evaluate":
            sub.add_argument("--phases", nargs="+", help="各线路的相位，默认使用基线")
        if command == "trace":
            choice = sub.add_mutually_exclusive_group()
            choice.add_argument("--phases", nargs="+", help="各线路的相位，默认使用基线")
            choice.add_argument("--optimized", action="store_true", help="使用预算内找到的最佳相位")
            sub.add_argument("--limit", type=_positive, default=12, help="要追踪的首线班次数")
    network = commands.add_parser("network", help="优化主线各站的双向接续和发车间隔")
    network.add_argument("scenario", type=Path, help="走廊方案 JSON 路径")
    network.add_argument("--json", action="store_true", help="输出包含精确分数的 JSON")
    network.add_argument("--plot", type=Path, help="保存成本、分客流等待和时序图，如 corridor.png")
    network.add_argument("--flow", type=_positive, help="时序图的客流编号，默认选择客流权重最高者")
    network.add_argument("--trips", type=_positive, default=4, help="时序图显示的来车班次数，默认 4")
    network.add_argument("--max-wait", nargs=2, metavar=("客流编号", "时间"), action="append",
                         help="本次运行设置或覆盖最长等待上限，可以重复使用")
    plot = commands.add_parser("plot", help="绘制原换乘链的逐线对比和乘客时序")
    plot.add_argument("scenario", type=Path, help="换乘链方案 JSON 路径")
    plot.add_argument("output", type=Path, help="图表路径，如 chain.png")
    plot.add_argument("--trips", type=_positive, default=4, help="显示的首线班次数，默认 4")
    plot.add_argument("--max-work", type=_positive, default=250_000, help="搜索或单次评估的工作预算")
    return parser


def main():
    parser = _parser()
    args = parser.parse_args()
    try:
        if hasattr(args, "action"):
            args.action(args)
            return
        if args.command == "viewer":
            from .report import built_in_views
            from .viewer import write_viewer

            write_viewer(args.output, built_in_views())
            print(f"离线交互页已保存到 {args.output.resolve()}")
            return
        if args.command == "network":
            _network_command(args)
            return
        if args.command == "demo":
            path = example_path("four_lines.json")
        else:
            path = args.scenario
        schedule = read_scenario(path, Schedule)
        if args.command in {"demo", "optimize"}:
            _comparison(schedule, optimize(schedule, max_work=args.max_work), args.json)
        elif args.command == "plot":
            result = optimize(schedule, max_work=args.max_work)
            plot_chain(schedule, result, args.output, trips=args.trips)
            print(f"图已保存到 {args.output.resolve()}")
            if not result.optimal:
                print(f"图中使用预算内最佳相位，最优差距至多 {result.gap} {schedule.unit}", file=sys.stderr)
        elif args.command == "evaluate":
            result = evaluate(schedule, args.phases, max_work=args.max_work)
            if args.json:
                print(json.dumps({"unit": schedule.unit, **_evaluation_json(schedule, result)}, ensure_ascii=False, indent=2))
            else:
                _show(schedule, result)
        else:
            phases = args.phases
            if args.optimized:
                result = optimize(schedule, max_work=args.max_work)
                phases = result.best.phases
                if not result.optimal:
                    print(f"使用预算内最佳相位，最优差距至多 {result.gap} {schedule.unit}", file=sys.stderr)
            boardings = iter(trace(schedule, phases, limit=args.limit))
            first = next(boardings)
            writer = csv.writer(sys.stdout, lineterminator="\n")
            writer.writerow(("cohort", "line", "ready", "departure", "wait", "unit"))
            for row in chain((first,), boardings):
                writer.writerow((row.cohort, row.line, row.ready, row.departure, row.wait, schedule.unit))
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
