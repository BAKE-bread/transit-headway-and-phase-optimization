"""Engineering deliverables exporter: timetable/headway/rotation CSVs and Markdown comparison report (CR-011)."""

from __future__ import annotations

import csv
from pathlib import Path
from typing import Any, Dict, List, Mapping, Sequence

from ..eval.cyclic_template import inspect_rotations
from ..schema import OperatingScenario
from ..solvers.constrained import run_eval_v2


def _fmt_mmss(minutes: float) -> str:
    tot_s = int(round(minutes * 60))
    sign = "-" if tot_s < 0 else ""
    tot_s = abs(tot_s)
    mm, ss = divmod(tot_s, 60)
    return f"{sign}{mm:02d}:{ss:02d}"


def export_deliverables(
    *,
    output_dir: Path,
    variants: Sequence[Mapping[str, Any]],
    formats: Sequence[str] = ("timetable_csv", "rotations_csv", "comparison_md"),
) -> Dict[str, Any]:
    """Generate engineering deliverables from one or more desktop variants into output_dir."""
    out_dir = output_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    files_written: List[str] = []

    if "rotations_csv" in formats:
        rot_path = out_dir / "rotations.csv"
        with rot_path.open("w", newline="", encoding="utf-8-sig") as fh:
            writer = csv.writer(fh)
            writer.writerow(
                [
                    "variant_id",
                    "vehicle_id",
                    "pool",
                    "pattern_id",
                    "origin",
                    "terminus",
                    "fwd_start",
                    "fwd_end",
                    "tb_end_min",
                    "tb_end_buffer",
                    "bwd_start",
                    "bwd_end",
                    "tb_start_buffer",
                ]
            )
            for v in variants:
                scen_raw = v.get("scenario")
                if not isinstance(scen_raw, Mapping):
                    continue
                scen = OperatingScenario.from_dict(dict(scen_raw))
                draft = v.get("draft") or {}
                rot = inspect_rotations(
                    scen,
                    draft,
                    pool_mode="endpoint_pool" if draft.get("sharedPool") else "independent",
                )
                for veh in rot["vehicles"]:
                    for leg in veh["legs"]:
                        writer.writerow(
                            [
                                v.get("id", ""),
                                veh["vehicle_id"],
                                veh["pool"],
                                leg["pattern_id"],
                                leg["origin"],
                                leg["terminus"],
                                _fmt_mmss(leg["fwd_start"]),
                                _fmt_mmss(leg["fwd_end"]),
                                leg["tb_end_duration"],
                                leg["tb_end_buffer"],
                                _fmt_mmss(leg["bwd_start"]),
                                _fmt_mmss(leg["bwd_end"]),
                                leg["tb_start_buffer"],
                            ]
                        )
        files_written.append(str(rot_path))

    if "timetable_csv" in formats:
        tt_path = out_dir / "timetable.csv"
        with tt_path.open("w", newline="", encoding="utf-8-sig") as fh:
            writer = csv.writer(fh)
            writer.writerow(["variant_id", "vehicle_id", "pattern_id", "dir", "origin", "terminus", "dep_mmss", "arr_mmss"])
            for v in variants:
                scen_raw = v.get("scenario")
                if not isinstance(scen_raw, Mapping):
                    continue
                scen = OperatingScenario.from_dict(dict(scen_raw))
                draft = v.get("draft") or {}
                rot = inspect_rotations(scen, draft)
                for veh in rot["vehicles"]:
                    for leg in veh["legs"]:
                        writer.writerow([v.get("id", ""), veh["vehicle_id"], leg["pattern_id"], "+", leg["origin"], leg["terminus"], _fmt_mmss(leg["fwd_start"]), _fmt_mmss(leg["fwd_end"])])
                        writer.writerow([v.get("id", ""), veh["vehicle_id"], leg["pattern_id"], "-", leg["terminus"], leg["origin"], _fmt_mmss(leg["bwd_start"]), _fmt_mmss(leg["bwd_end"])])
        files_written.append(str(tt_path))

    if "comparison_md" in formats:
        md_path = out_dir / "comparison_report.md"
        lines: List[str] = ["# 多方案比选与工程审计报告", "", "| 变体 | 可行性 | 主指标 | 车底数 | 正向 CV | 返程 CV |", "| --- | --- | ---: | ---: | ---: | ---: |"]
        for v in variants:
            scen_raw = v.get("scenario")
            if not isinstance(scen_raw, Mapping):
                continue
            ev = run_eval_v2(dict(scen_raw), v.get("draft") or {}, objective_profile=v.get("objective_profile"))
            m = ev.get("metrics", {})
            lines.append(
                f"| {v.get('name', v.get('id', ''))} | {'可行' if ev['feasible'] else '冲突'} | "
                f"{float(m.get('primary_value', 0)):.2f} | {int(m.get('fleet_active', 0))} 列 | "
                f"{float(m.get('cv_fwd', 0)):.3f} | {float(m.get('cv_bwd', 0)):.3f} |"
            )
        md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        files_written.append(str(md_path))

    return {"output_dir": str(out_dir), "files": files_written}
