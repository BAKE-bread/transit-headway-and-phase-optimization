"""Render offline, topology-linked reports from the example results."""

from dataclasses import dataclass
from fractions import Fraction
from html import escape
from pathlib import Path


@dataclass(frozen=True)
class TimelineEvent:
    time: object
    station: str
    line: str
    label: str


@dataclass(frozen=True)
class Timeline:
    title: str
    events: tuple
    unit: str = "分钟"


@dataclass(frozen=True)
class DataTable:
    caption: str
    columns: tuple
    rows: tuple


@dataclass(frozen=True)
class View:
    topology: str
    title: str
    description: str
    timelines: tuple
    tables: tuple = ()


@dataclass(frozen=True)
class _Route:
    line: str
    path: str
    arrow: str
    label: tuple


@dataclass(frozen=True)
class _Stop:
    name: str
    lines: str
    point: tuple
    label: tuple


@dataclass(frozen=True)
class _Topology:
    title: str
    directions: tuple
    size: tuple
    routes: tuple
    stops: tuple
    note: str = ""
    walk: tuple = ()


_COLORS = {
    "A": ("#17634f", ""),
    "B": ("#235387", "14 5"),
    "C": ("#79521c", "5 5"),
    "D": ("#713967", "14 4 3 4"),
}

_TOPOLOGIES = {
    "dispatch": _Topology(
        "单线发车拓扑",
        ("A+ 从 S0 开往 S1。",),
        (540, 174),
        (_Route("A", "M 64 95 H 476", "M 271 95 H 315", (270, 62)),),
        (
            _Stop("S0", "A", (64, 95), (64, 139)),
            _Stop("S1", "A", (476, 95), (476, 139)),
        ),
        "本题在 S0 安排发车，图中距离为示意。",
    ),
    "connection": _Topology(
        "单站接续拓扑",
        ("A+ 依次经过 S0、S1、S2。", "B+ 从 S1 开往 S3。"),
        (540, 227),
        (
            _Route("A", "M 58 71 H 482", "M 337 71 H 373", (354, 44)),
            _Route("B", "M 255 159 H 482", "M 337 159 H 373", (354, 132)),
        ),
        (
            _Stop("S0", "A", (58, 71), (58, 114)),
            _Stop("S1", "A", (255, 71), (255, 40)),
            _Stop("S2", "A", (482, 71), (482, 114)),
            _Stop("S1", "B", (255, 159), (255, 204)),
            _Stop("S3", "B", (482, 159), (482, 204)),
        ),
        "S1 的两个圆点是同一换乘站的不同站台，竖向虚线表示步行。",
        ("M 255 86 V 143", (200, 123)),
    ),
    "corridor": _Topology(
        "多站接续拓扑",
        (
            "A+ 依次经过 S0、S1、S2、S3、S4。",
            "B+ 依次经过 S5、S1、S2、S6。",
            "C+ 依次经过 S7、S2、S8。",
            "D+ 依次经过 S9、S3、S10。",
        ),
        (600, 320),
        (
            _Route("A", "M 46 136 H 554", "M 480 136 H 516", (499, 107)),
            _Route("B", "M 72 246 L 157 136 L 200 212 H 261 L 302 136 L 365 64", "M 213 212 H 240", (228, 254)),
            _Route("C", "M 236 58 L 302 136 L 346 246", "M 316 171 L 332 210", (369, 217)),
            _Route("D", "M 479 57 L 440 136 L 506 245", "M 463 174 L 485 210", (526, 215)),
        ),
        (
            _Stop("S0", "A", (46, 136), (46, 179)),
            _Stop("S1", "AB", (157, 136), (157, 104)),
            _Stop("S2", "ABC", (302, 136), (302, 103)),
            _Stop("S3", "AD", (440, 136), (427, 107)),
            _Stop("S4", "A", (554, 136), (554, 179)),
            _Stop("S5", "B", (72, 246), (70, 286)),
            _Stop("S6", "B", (365, 64), (383, 39)),
            _Stop("S7", "C", (236, 58), (216, 33)),
            _Stop("S8", "C", (346, 246), (349, 290)),
            _Stop("S9", "D", (479, 57), (491, 34)),
            _Stop("S10", "D", (506, 245), (512, 286)),
        ),
        "各线的 − 方向沿相同站序反向行驶。图中距离为示意。",
    ),
    "chain": _Topology(
        "换乘链拓扑",
        ("A+ 从 S0 到 S1，B+ 从 S1 到 S2，C+ 从 S2 到 S3，D+ 从 S3 到 S4。",),
        (540, 174),
        (
            _Route("A", "M 43 95 H 156", "M 83 95 H 109", (97, 62)),
            _Route("B", "M 156 95 H 270", "M 197 95 H 223", (211, 62)),
            _Route("C", "M 270 95 H 384", "M 311 95 H 337", (325, 62)),
            _Route("D", "M 384 95 H 497", "M 425 95 H 451", (439, 62)),
        ),
        (
            _Stop("S0", "A", (43, 95), (43, 138)),
            _Stop("S1", "AB", (156, 95), (156, 138)),
            _Stop("S2", "BC", (270, 95), (270, 138)),
            _Stop("S3", "CD", (384, 95), (384, 138)),
            _Stop("S4", "D", (497, 95), (497, 138)),
        ),
        "边上的字母是线路，圆点是同一站内的换乘位置。",
    ),
    "choice": _Topology(
        "单对起讫点的路径选择拓扑",
        ("A+ 依次经过 S0、S1、S2。", "B+ 从 S1 开往 S2。"),
        (540, 230),
        (
            _Route("A", "M 58 77 H 476", "M 325 77 H 361", (343, 48)),
            _Route("B", "M 241 166 H 387 Q 450 166 476 77", "M 313 166 H 349", (331, 139)),
        ),
        (
            _Stop("S0", "A", (58, 77), (58, 121)),
            _Stop("S1", "A", (241, 77), (241, 46)),
            _Stop("S1", "B", (241, 166), (241, 209)),
            _Stop("S2", "AB", (476, 77), (476, 46)),
        ),
        "在 S1 继续乘 A 或步行换乘 B，均可到达 S2。竖向虚线表示 S1 的站内步行。",
        ("M 241 93 V 150", (186, 130)),
    ),
}


def _html(value):
    return escape(str(value))


def _svg(topology, namespace):
    width, height = topology.size
    description = "".join(topology.directions) + topology.note
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
           f'viewBox="0 0 {width} {height}" role="img" '
           f'aria-labelledby="{namespace}-title {namespace}-desc" class="topology" data-topology="">',
           f'<title id="{namespace}-title">{_html(topology.title)}</title>',
           f'<desc id="{namespace}-desc">{_html(description)}</desc>',
           '<defs>']
    for route in topology.routes:
        color, _ = _COLORS[route.line]
        svg.extend((
            f'<marker id="{namespace}-arrow-{route.line}" markerUnits="userSpaceOnUse" '
            'viewBox="-2 -2 16 16" refX="10" refY="6" markerWidth="22" markerHeight="22" orient="auto">',
            f'<path d="M 0 0 L 12 6 L 0 12 Z" fill="{color}" stroke="#f1f5f2" '
            'stroke-width="1.2" stroke-linejoin="round" class="topology-arrowhead"/>',
            '</marker>',
        ))
    svg.append('</defs>')
    svg.append(f'<rect width="{width}" height="{height}" rx="19" fill="#f1f5f2" class="topology-backdrop"/>')
    for route in topology.routes:
        color, dash = _COLORS[route.line]
        pattern = f' stroke-dasharray="{dash}"' if dash else ''
        svg.append(f'<path d="{route.path}" fill="none" stroke="{color}" stroke-width="5" '
                   f'stroke-linecap="round" stroke-linejoin="round"{pattern} '
                   f'class="topology-track" data-track="{route.line}"/>')
    if topology.walk:
        path, (x, y) = topology.walk
        svg.append(f'<path d="{path}" stroke="#53635b" stroke-width="3" '
                   'stroke-dasharray="3 6" class="topology-walk"/>')
        svg.append(f'<text x="{x}" y="{y}" text-anchor="middle" fill="#334d42" font-size="28" '
                   'class="topology-label" font-family="system-ui, sans-serif">步行</text>')
    for route in topology.routes:
        color, _ = _COLORS[route.line]
        x, y = route.label
        svg.append(f'<path d="{route.arrow}" fill="none" stroke="{color}" stroke-width="3" '
                   f'class="topology-arrow" marker-end="url(#{namespace}-arrow-{route.line})"/>')
        svg.append(f'<text x="{x}" y="{y}" text-anchor="middle" fill="{color}" font-size="27" '
                   'font-family="system-ui, sans-serif" font-weight="700" class="topology-label" '
                   f'stroke="#f1f5f2" stroke-width="4" paint-order="stroke fill">{route.line}+</text>')
    for stop in topology.stops:
        x, y = stop.point
        tx, ty = stop.label
        svg.extend((
            f'<g data-stop="{stop.name}" data-lines="{" ".join(stop.lines)}">',
            f'<circle cx="{x}" cy="{y}" r="30" fill="transparent" class="topology-hit"/>',
            f'<circle cx="{x}" cy="{y}" r="17" fill="none" stroke="none" class="topology-ring"/>',
            f'<circle cx="{x}" cy="{y}" r="8.5" fill="#ffffff" stroke="#17352c" '
            'stroke-width="3" class="topology-dot"/>',
            f'<text x="{tx}" y="{ty}" text-anchor="middle" fill="#18352c" font-size="28" '
            'font-family="system-ui, sans-serif" font-weight="650" class="topology-label" '
            f'stroke="#f1f5f2" stroke-width="4" paint-order="stroke fill">{stop.name}</text>',
            '</g>',
        ))
    svg.append('</svg>')
    return '\n'.join(svg)


def topology_svg(name):
    """Return the same vector diagram used in the offline report as standalone SVG."""
    return _svg(_TOPOLOGIES[name], f'topology-{name}') + '\n'


def _table(data, *, event_unit=None, positions=()):
    if not data.columns:
        raise ValueError("表格至少须有一列")
    marker = f' data-events="" data-unit="{_html(event_unit)}"' if event_unit is not None else ''
    headers = ''.join(f'<th scope="col">{_html(col)}</th>' for col in data.columns)
    rows = []
    for i, row in enumerate(data.rows):
        if len(row) != len(data.columns):
            raise ValueError("表格各行与列名的列数须一致")
        position = f' data-position="{positions[i]:.8f}"' if positions else ''
        cells = ''.join(f'<td>{_html(cell)}</td>' for cell in row[1:])
        rows.append(f'<tr{position}><th scope="row">{_html(row[0])}</th>{cells}</tr>')
    return '\n'.join((
        '<div class="table-wrap" tabindex="0" role="region" aria-label="' + _html(data.caption) + '">',
        f'<table{marker}><caption>{_html(data.caption)}</caption>',
        f'<thead><tr>{headers}</tr></thead><tbody>',
        *rows,
        '</tbody></table></div>',
    ))


def _timeline_rows(timeline):
    rows = tuple((i, event.time, event.station, event.line, event.label) for i, event in enumerate(timeline.events, 1))
    positions = ()
    try:
        times = tuple(Fraction(str(event.time)) for event in timeline.events)
    except (ValueError, ZeroDivisionError):
        times = ()
    if times:
        start, end = min(times), max(times)
        if start != end:
            positions = tuple(float((time - start) / (end - start)) for time in times)
    time_header = f"时刻（{timeline.unit}）" if timeline.unit else "时刻"
    return _table(DataTable(timeline.title, ("步", time_header, "车站", "线路", "事件"), rows),
                  event_unit=timeline.unit, positions=positions)


def _controls(timelines, namespace):
    if not timelines:
        return ''
    choices = '\n'.join(f'<option value="{i}">{_html(timeline.title)}</option>'
                        for i, timeline in enumerate(timelines))
    picker = ''
    if len(timelines) > 1:
        picker = (f'<label for="{namespace}-timeline">时序方案</label>'
                  f'<select id="{namespace}-timeline" data-select="">{choices}</select>')
    return f'''
<div class="player" data-player="" hidden>
  <h3>逐步查看时序</h3>
  <div class="selectors">
    {picker}
    <label for="{namespace}-station">跳到车站</label>
    <select id="{namespace}-station" data-station=""><option value="">选择车站</option></select>
  </div>
  <label for="{namespace}-step" class="range-label">事件进度</label>
  <input id="{namespace}-step" data-step="" type="range" min="1" max="1" value="1" step="1">
  <div class="step-buttons">
    <button type="button" data-prev="">上一步</button>
    <button type="button" data-next="">下一步</button>
  </div>
  <p class="current" role="status" aria-atomic="true">
    <strong data-current-step=""></strong><span data-current-event=""></span>
  </p>
  <div class="time-strip" data-time-strip="" aria-hidden="true" hidden>
    <div class="time-strip-label">事件在时间轴上的位置</div>
    <div class="time-rail"><div data-time-ticks=""></div><span data-time-mark=""></span></div>
    <div class="time-labels"><span data-time-first=""></span><span data-time-last=""></span></div>
  </div>
</div>'''


def _section(view, index):
    topology = _TOPOLOGIES[view.topology]
    namespace = f"view-{index}"
    timelines = tuple(view.timelines)
    if any(not timeline.events for timeline in timelines):
        raise ValueError("每套时序至少须有一步事件")
    directions = '\n'.join(f'<li>{_html(direction)}</li>' for direction in topology.directions)
    tables = '\n'.join(_table(table) for table in view.tables)
    events = '\n'.join(_timeline_rows(timeline) for timeline in timelines)
    details = ''
    if tables or events:
        details = f'<details><summary>查看数值与事件表</summary><div class="data">{tables}{events}</div></details>'
    return f'''
<section class="case" id="{namespace}" data-view="" aria-labelledby="{namespace}-heading">
  <header class="case-heading">
    <h2 id="{namespace}-heading">{_html(view.title)}</h2>
    <p>{_html(view.description)}</p>
  </header>
  <div class="case-content">
    <figure class="map">
      {_svg(topology, namespace)}
      <figcaption>
        <strong>站序与方向</strong>
        <ul>{directions}</ul>
        <p>{_html(topology.note)}</p>
      </figcaption>
    </figure>
    {_controls(timelines, namespace)}
  </div>
  {details}
</section>'''


def render_viewer(views):
    """Build a self-contained UTF-8 HTML document without loading external assets."""
    views = tuple(views)
    if not views:
        raise ValueError("报告至少须有一个问题")
    navigation = '\n'.join(f'<li><a href="#view-{i}">{_html(view.title)}</a></li>'
                           for i, view in enumerate(views, 1))
    sections = '\n'.join(_section(view, i) for i, view in enumerate(views, 1))
    template = Path(__file__).with_name('viewer_template.html').read_text(encoding='utf-8')
    return template.replace('<!-- NAVIGATION -->', navigation).replace('<!-- VIEWS -->', sections)


def write_viewer(path, views):
    """Save the generated document where it can be opened directly in a browser."""
    Path(path).write_text(render_viewer(views), encoding='utf-8')
