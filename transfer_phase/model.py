"""Validate inputs and represent all supplied times on one integer clock."""

from dataclasses import dataclass
from fractions import Fraction
from math import gcd


def lcm(a, b):
    return a // gcd(a, b) * b


def time_value(value, field):
    if isinstance(value, bool) or not isinstance(value, (int, float, str, Fraction)):
        raise ValueError(f"{field} 需要整数、小数或分数，例如 6.5 或 '13/2'")
    try:
        return Fraction(str(value))
    except (ValueError, ZeroDivisionError) as exc:
        raise ValueError(f"{field} 需要有效的有限时间值") from exc


def read_phases(values, periods, field="baseline_phases"):
    if not isinstance(values, (list, tuple)) or len(values) != len(periods):
        raise ValueError(f"{field} 需要给出全部 {len(periods)} 条线路的相位")
    phases = tuple(time_value(value, f"{field}[{i}]") for i, value in enumerate(values))
    for i, (phase, period) in enumerate(zip(phases, periods)):
        if not 0 <= phase < period:
            raise ValueError(f"{field}[{i}] 需要满足 0 ≤ 相位 < {period}")
    return phases


@dataclass(frozen=True)
class Clock:
    scale: int
    periods: tuple
    transfers: tuple
    phases: tuple
    cycles: tuple

    def in_units(self, value):
        return Fraction(value) / self.scale


@dataclass(frozen=True)
class Schedule:
    unit: str
    names: tuple
    periods: tuple
    transfers: tuple
    baseline_phases: tuple

    @classmethod
    def from_dict(cls, data):
        if not isinstance(data, dict):
            raise ValueError("方案需要用 JSON 对象表示")
        unknown = data.keys() - {"unit", "lines", "baseline_phases"}
        if unknown:
            raise ValueError(f"方案包含未知字段 {', '.join(sorted(unknown))}")
        unit = data.get("unit", "分钟")
        if not isinstance(unit, str) or not unit.strip():
            raise ValueError("unit 需要非空字符串")
        rows = data.get("lines")
        if not isinstance(rows, list) or len(rows) < 2:
            raise ValueError("lines 至少需要两条线路")

        names, periods, transfers = [], [], []
        for i, row in enumerate(rows):
            field = f"lines[{i}]"
            if not isinstance(row, dict) or "period" not in row:
                raise ValueError(f"{field} 需要提供 period")
            unknown = row.keys() - {"name", "period", "transfer"}
            if unknown:
                raise ValueError(f"{field} 包含未知字段 {', '.join(sorted(unknown))}")
            name = row.get("name", f"L{i + 1}")
            if not isinstance(name, str) or not name.strip() or name.strip() in names:
                raise ValueError(f"{field}.name 需要唯一的非空名称")
            period = time_value(row["period"], f"{field}.period")
            transfer = time_value(row.get("transfer", 0), f"{field}.transfer")
            if period <= 0 or transfer < 0 or (i == 0 and transfer != 0):
                raise ValueError(f"{field} 的周期须大于 0、换乘耗时须非负，首线换乘耗时为 0")
            names.append(name.strip())
            periods.append(period)
            transfers.append(transfer)

        phases = read_phases(data.get("baseline_phases", [0] * len(rows)), periods)
        return cls(unit.strip(), tuple(names), tuple(periods), tuple(transfers), phases)

    def clock(self, phases=None):
        if phases is None:
            phases = self.baseline_phases
        else:
            phases = read_phases(phases, self.periods, "phases")
        scale = 1
        for value in self.periods + self.transfers + phases:
            scale = lcm(scale, value.denominator)
        periods, transfers, phases = (
            tuple(int(value * scale) for value in values)
            for values in (self.periods, self.transfers, phases)
        )
        cycles = [periods[0]]
        for period in periods[1:]:
            cycles.append(lcm(cycles[-1], period))
        return Clock(scale, periods, transfers, phases, tuple(cycles))
