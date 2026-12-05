"""Matplotlib figures for phase decisions and individual transfer events."""

from itertools import groupby
from textwrap import wrap

from .network import transfer_events
from .solver import trace


INK = "#102725"
MUTED = "#52635e"
BASELINE = "#dce4df"
BEST = "#087b65"
WALK = "#b67925"


def _matplotlib():
    try:
        from matplotlib import font_manager, rc_context
        from matplotlib.backends.backend_agg import FigureCanvasAgg
        from matplotlib.figure import Figure
        from matplotlib.lines import Line2D
        from matplotlib.patches import Patch
        from matplotlib.ticker import MaxNLocator
    except ImportError as exc:
        raise ValueError("绘图需要 Matplotlib，请在当前 Python 环境安装 matplotlib") from exc
    available = {font.name for font in font_manager.fontManager.ttflist}
    preferred = ["Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "SimHei", "WenQuanYi Micro Hei"]
    font = next((name for name in preferred if name in available), "DejaVu Sans")
    style = {"font.family": font, "axes.unicode_minus": False, "font.size": 10.5,
             "axes.edgecolor": "#d2dad5", "axes.labelcolor": MUTED, "axes.titlecolor": INK,
             "text.color": INK, "xtick.color": MUTED, "ytick.color": MUTED,
             "axes.spines.top": False, "axes.spines.right": False, "grid.color": "#e1e8e4",
             "grid.linewidth": 0.7, "figure.facecolor": "white", "svg.fonttype": "path"}
    return Figure, FigureCanvasAgg, rc_context(style), MaxNLocator, Line2D, Patch


def _title(ax, label):
    ax.set_title(label, loc="left", weight="bold", pad=10)
    ax.set_axisbelow(True)


def _comparison(ax, labels, baseline, best, unit, title):
    positions = list(range(len(labels)))
    ax.barh([i - 0.18 for i in positions], baseline, height=0.31, color=BASELINE,
            edgecolor=MUTED, linewidth=0.5, hatch="//", label="基线")
    ax.barh([i + 0.18 for i in positions], best, height=0.31, color=BEST, label="优化")
    ax.set_yticks(positions, labels=labels)
    ax.invert_yaxis()
    ax.set_xlim(left=0, right=max(max(baseline + best) * 1.21, 0.1))
    for i, (before, after) in enumerate(zip(baseline, best)):
        for dx, value in ((-0.18, before), (0.18, after)):
            ax.annotate(f"{value:.2f}", (value, i + dx), xytext=(5, 0), textcoords="offset points",
                        va="center", color=MUTED, fontsize=8.5)
    _title(ax, title)
    ax.grid(axis="x")
    ax.set_xlabel(f"平均等待（{unit}）")
    ax.legend(loc="lower right", bbox_to_anchor=(1, 1), ncol=2, frameon=False)


def _headways(ax, network, result, locator):
    x = [float(case.headway) for case in result.by_headway]
    y = [float(case.evaluation.mean_wait) if case.evaluation is not None else float("nan")
         for case in result.by_headway]
    ax.plot(x, y, color=INK, marker="o", markersize=4, linewidth=1.8)
    for candidate in result.by_headway:
        if candidate.evaluation is None:
            label = "班次超限" if candidate.infeasibility == "rate_limit" else "等待超限"
            ax.annotate(label, (float(candidate.headway), 0), xytext=(0, 5), textcoords="offset points",
                        ha="center", color=MUTED, fontsize=8.5)
    chosen = float(result.best.plans[0].headway)
    score = float(result.best.mean_wait)
    ax.scatter([chosen], [score], zorder=5, marker="*", s=190, color=BEST, edgecolor="white", linewidth=0.9)
    ax.set_xticks(x, [str(case.headway) for case in result.by_headway], rotation=35 if len(x) > 14 else 0)
    padding = (max(x) - min(x)) * 0.085 if len(x) > 1 else x[0] * 0.2
    ax.set_xlim(min(x) - padding, max(x) + padding)
    ax.margins(y=0.15)
    ax.set_ylim(bottom=0)
    ax.set_xlabel(f"{network.routes[0].name} 发车间隔（{network.unit}）")
    ax.set_ylabel(f"平均等待（{network.unit}）")
    ax.yaxis.set_major_locator(locator(5))
    ax.grid(axis="y")
    _title(ax, "候选主线间隔与平均等待")


def _trip_frontier(ax, network, result, locator):
    period = network.trip_period
    x = [float(point.rate * period) for point in result.frontier]
    y = [float(point.mean_wait) for point in result.frontier]
    ax.plot(x, y, color=BEST, marker="o", label="有效方案", linewidth=1.8)
    ax.scatter([float(result.baseline.rate * period)], [float(result.baseline.mean_wait)],
               color=MUTED, marker="x", label="基线", s=58)
    ax.scatter([float(result.best.rate * period)], [float(result.best.mean_wait)],
               color=BEST, marker="*", label="最少等待", edgecolor="white", linewidth=0.9, s=150, zorder=4)
    ax.set_xlabel(f"每 {period} {network.unit}的名义班次（{network.routes[0].name} 及接续线）")
    ax.set_ylabel(f"平均等待（{network.unit}）")
    ax.yaxis.set_major_locator(locator(5))
    ax.xaxis.set_major_locator(locator(6))
    ax.grid(axis="both")
    ax.legend(frameon=False, loc="best", fontsize=9)
    _title(ax, "开行班次与等待的取舍")


def _timing(ax, network, result, index, trips, locator, line_2d):
    flow = network.flows[index]
    labels = []
    for group, (label, evaluation) in enumerate((("基线", result.baseline), ("优化", result.best))):
        for trip, event in enumerate(transfer_events(flow, evaluation.plans, trips), 1):
            row = group * (trips + 1) + trip - 1
            a, r, d = map(float, (event.arrival, event.ready, event.departure))
            ax.hlines(row, a, r, color=WALK, linewidth=3)
            ax.hlines(row, r, d, color=BEST, linewidth=3)
            ax.scatter(a, row, color=WALK, s=15, zorder=3)
            ax.scatter(r, row, facecolors="white", edgecolors=INK, s=19, zorder=4)
            ax.scatter(d, row, color=BEST, marker="D", s=22, zorder=5)
            labels.append((row, f"{label} {trip}"))
    ax.axhline(trips, color="#d2dad5", linewidth=0.8)
    ax.set_yticks([row for row, _ in labels], [label for _, label in labels])
    ax.set_ylim(-0.6, trips * 2 + 0.6)
    ax.invert_yaxis()
    ax.set_xlabel(f"相对于时刻表原点的时间（{network.unit}）")
    ax.xaxis.set_major_locator(locator(8))
    ax.grid(axis="x")
    description = flow.description(network.routes)
    _title(ax, "接续时序\n" + "\n".join(wrap(description, 45)))
    marks = [line_2d([], [], color=WALK, lw=3, label="到站后步行"),
             line_2d([], [], color=INK, marker="o", markerfacecolor="white", linestyle="none", label="走到站台"),
             line_2d([], [], color=BEST, lw=3, label="站台等待"),
             line_2d([], [], color=BEST, marker="D", linestyle="none", label="接续车发出")]
    ax.legend(handles=marks, loc="lower right", bbox_to_anchor=(1, 1), ncol=4, frameon=False, fontsize=9)


def plot_network(network, result, path, *, flow_number=None, trips=4):
    """Save a cost, wait and transfer-timeline comparison."""
    if not 1 <= trips <= 12:
        raise ValueError("走廊时序图显示 1 至 12 个来车班次")
    by_weight = sorted(range(len(network.flows)), key=lambda i: -network.flows[i].weight)
    if flow_number is not None and not 1 <= flow_number <= len(by_weight):
        raise ValueError(f"--flow 需要是 1 至 {len(by_weight)} 的客流编号")
    chosen = by_weight[0] if flow_number is None else flow_number - 1
    displayed = sorted(by_weight[:12])
    if chosen not in displayed:
        displayed = sorted(by_weight[:11] + [chosen])
    figure, canvas, style, locator, line_2d, _ = _matplotlib()
    with style:
        heights = [3.2, max(2.5, 0.37 * len(displayed) + 1.15), max(2.4, 0.25 * trips * 2 + 1.32)]
        fig = figure(figsize=(12, sum(heights) + 0.5), constrained_layout=True)
        canvas(fig)
        panels = fig.add_gridspec(3, 2, height_ratios=heights)
        top = fig.add_subplot(panels[0, 0] if result.frontier else panels[0, :])
        middle = fig.add_subplot(panels[1, :])
        bottom = fig.add_subplot(panels[2, :])
        fig.suptitle(f"{network.routes[0].name} 沿线接续 · 平均等待 {float(result.baseline.mean_wait):.2f} → "
                     f"{float(result.best.mean_wait):.2f} {network.unit}", color=INK, weight="bold", fontsize=17)
        _headways(top, network, result, locator)
        if result.frontier:
            _trip_frontier(fig.add_subplot(panels[0, 1]), network, result, locator)
        _comparison(middle, ["\n".join(wrap(network.flows[i].description(network.routes), 28)) for i in displayed],
                    [float(result.baseline.waiting[i].mean) for i in displayed],
                    [float(result.best.waiting[i].mean) for i in displayed], network.unit,
                    f"分客流等待 · 显示 {len(displayed)} / {len(network.flows)} 股")
        _timing(bottom, network, result, chosen, trips, locator, line_2d)
        fig.savefig(path, dpi=150)


def plot_chain(schedule, result, path, *, trips=4):
    """Save per-line wait and compact journey bars for a chain."""
    if not 1 <= trips <= 12:
        raise ValueError("换乘链时序图显示 1 至 12 个首线班次")
    figure, canvas, style, locator, line_2d, patch = _matplotlib()
    with style:
        fig = figure(figsize=(11, max(7, 0.34 * len(schedule.names) + 6)), constrained_layout=True)
        canvas(fig)
        bars, timing = fig.subplots(2, 1)
        fig.suptitle(f"换乘链 · 平均总等待 {float(result.baseline.total_wait):.2f} → "
                     f"{float(result.best.total_wait):.2f} {schedule.unit}", color=INK, weight="bold", fontsize=17)
        labels = ["\n".join(wrap(name, 25)) for name in schedule.names]
        _comparison(bars, labels, [float(row.mean) for row in result.baseline.waiting],
                    [float(row.mean) for row in result.best.waiting], schedule.unit, "逐线平均等待")
        n = min(trips, result.best.first_departures)
        for cohort, events in groupby(trace(schedule, result.best.phases, limit=n), key=lambda row: row.cohort):
            start = result.best.phases[0] + (cohort - 1) * schedule.periods[0]
            previous = start
            for event in events:
                timing.barh(cohort, float(event.ready - previous), left=float(previous - start),
                            height=0.39, color=WALK, edgecolor="#573b13", linewidth=0, hatch="//")
                timing.barh(cohort, float(event.wait), left=float(event.ready - start), height=0.39, color=BEST)
                timing.scatter(float(event.departure - start), cohort, color=INK, marker="D", s=18, zorder=3)
                previous = event.departure
        timing.set_yticks(range(1, n + 1), [f"首乘班次 {i}" for i in range(1, n + 1)])
        timing.invert_yaxis()
        timing.set_xlim(left=0)
        timing.set_xlabel(f"从乘上 {schedule.names[0]} 起经过的时间（{schedule.unit}）")
        timing.xaxis.set_major_locator(locator(9))
        timing.grid(axis="x")
        _title(timing, f"优化方案 · 前 {n} 班乘客的旅程")
        marks = [patch(facecolor=WALK, edgecolor="#573b13", linewidth=0, hatch="//", label="行驶及步行"),
                 patch(facecolor=BEST, label="候车"),
                 line_2d([], [], color=INK, marker="D", linestyle="none", label="换乘上车")]
        timing.legend(handles=marks, loc="lower right", bbox_to_anchor=(1, 1), ncol=3, frameon=False, fontsize=9)
        fig.savefig(path, dpi=150)
