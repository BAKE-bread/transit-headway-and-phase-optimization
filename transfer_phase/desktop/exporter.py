"""Engineering deliverables exporter: timetable/headway/rotation CSVs and Markdown comparison report (CR-011 / C01 / C05)."""

from __future__ import annotations

import csv
import io
import os
from pathlib import Path
from typing import Any, Dict, List, Mapping, Sequence, Tuple

from ..eval.cyclic_template import inspect_rotations
from ..schema import OperatingScenario
from ..solvers.constrained import run_eval_v2

VALID_EXPORT_FORMATS = ("timetable_csv", "rotations_csv", "comparison_md")


def _fmt_mmss(minutes: float) -> str:
    tot_s = int(round(minutes * 60))
    sign = "-" if tot_s < 0 else ""
    tot_s = abs(tot_s)
    mm, ss = divmod(tot_s, 60)
    return f"{sign}{mm:02d}:{ss:02d}"


def _atomic_write_text(target: Path, text: str, encoding: str = "utf-8") -> None:
    tmp = target.with_suffix(target.suffix + ".tmp")
    tmp.write_text(text, encoding=encoding)
    os.replace(tmp, target)


def export_deliverables(
    *,
    output_dir: Path,
    variants: Sequence[Mapping[str, Any]],
    formats: Sequence[str] = VALID_EXPORT_FORMATS,
) -> Dict[str, Any]:
    """Generate engineering deliverables atomically from one or more desktop variants into output_dir."""
    req_formats = list(formats)
    if not req_formats:
        raise ValueError("至少需要选择一种导出格式（timetable_csv / rotations_csv / comparison_md）")
    unknown = [f for f in req_formats if f not in VALID_EXPORT_FORMATS]
    if unknown:
        raise ValueError(
            f"存在不支持的导出格式标识: {', '.join(unknown)}（有效标识: {', '.join(VALID_EXPORT_FORMATS)}）"
        )

    out_dir = output_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    # Pre-compute ALL payloads in memory before touching disk so failures never leave partial header-only files!
    buffered: Dict[Path, Tuple[str, str]] = {}

    # Cache rotations per variant so timetable & rotations stay 100% consistent
    rot_cache: List[Tuple[Mapping[str, Any], Dict[str, Any]]] = []
    if "rotations_csv" in req_formats or "timetable_csv" in req_formats:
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
            rot_cache.append((v, rot))

    if "rotations_csv" in req_formats:
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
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
                "tb_end_duration",
                "tb_end_min",
                "tb_end_buffer",
                "bwd_start",
                "bwd_end",
                "tb_start_duration",
                "tb_start_min",
                "tb_start_buffer",
                "note",
            ]
        )
        for v, rot in rot_cache:
            vid = v.get("id", "")
            if not rot.get("applicable", True) or not rot.get("vehicles"):
                writer.writerow([vid, "N/A", rot.get("pool_mode", ""), "", "", "", "", "", "", "", "", "", "", "", "", "", rot.get("note", "不适用周期车底周转")])
                continue
            for veh in rot["vehicles"]:
                for leg in veh["legs"]:
                    writer.writerow(
                        [
                            vid,
                            veh["vehicle_id"],
                            veh["pool"],
                            leg["pattern_id"],
                            leg["origin"],
                            leg["terminus"],
                            _fmt_mmss(leg["fwd_start"]),
                            _fmt_mmss(leg["fwd_end"]),
                            leg["tb_end_duration"],
                            leg["tb_end_min"],
                            leg["tb_end_buffer"],
                            _fmt_mmss(leg["bwd_start"]),
                            _fmt_mmss(leg["bwd_end"]),
                            leg["tb_start_duration"],
                            leg["tb_start_min"],
                            leg["tb_start_buffer"],
                            rot.get("note", ""),
                        ]
                    )
        buffered[out_dir / "rotations.csv"] = (buf.getvalue(), "utf-8-sig")

    if "timetable_csv" in req_formats:
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
        writer.writerow(["variant_id", "vehicle_id", "pattern_id", "dir", "origin", "terminus", "dep_mmss", "arr_mmss", "note"])
        for v, rot in rot_cache:
            vid = v.get("id", "")
            tt_rows = rot.get("timetable_rows")
            if isinstance(tt_rows, list) and tt_rows:
                for r in tt_rows:
                    writer.writerow(
                        [
                            vid,
                            r.get("vehicle_id", ""),
                            r.get("pattern_id", ""),
                            r.get("dir", "+"),
                            r.get("origin", ""),
                            r.get("terminus", ""),
                            _fmt_mmss(float(r.get("dep_min", 0.0))),
                            _fmt_mmss(float(r.get("arr_min", 0.0))),
                            r.get("note", ""),
                        ]
                    )
            else:
                for veh in rot.get("vehicles", []):
                    for leg in veh["legs"]:
                        writer.writerow([vid, veh["vehicle_id"], leg["pattern_id"], "+", leg["origin"], leg["terminus"], _fmt_mmss(leg["fwd_start"]), _fmt_mmss(leg["fwd_end"]), ""])
                        writer.writerow([vid, veh["vehicle_id"], leg["pattern_id"], "-", leg["terminus"], leg["origin"], _fmt_mmss(leg["bwd_start"]), _fmt_mmss(leg["bwd_end"]), ""])
        buffered[out_dir / "timetable.csv"] = (buf.getvalue(), "utf-8-sig")

    if "comparison_md" in req_formats:
        lines: List[str] = [
            "# 多方案比选与工程审计报告",
            "",
            "| 变体 | 场景 | 评价状态 | 可行性 | 主指标 | 车底/班次 | 最高频次 (列/h) | 正向 CV | 返程 CV | 冲突摘要 |",
            "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
        ]
        for v in variants:
            scen_raw = v.get("scenario")
            if not isinstance(scen_raw, Mapping):
                continue
            ev = run_eval_v2(dict(scen_raw), v.get("draft") or {}, objective_profile=v.get("objective_profile"))
            m = ev.get("metrics", {})
            pt = ev.get("problem_type", "")
            fleet_unit = "班" if pt == "P0" else "列"
            viol_txt = "；".join(ev.get("violations") or []) if not ev["feasible"] else "无"
            lines.append(
                f"| {v.get('name', v.get('id', ''))} | {scen_raw.get('meta', {}).get('id', pt)} | "
                f"{'已精确评价' if ev.get('evaluated', True) else '未评价'} | {'可行' if ev['feasible'] else '冲突'} | "
                f"{float(m.get('primary_value', 0)):.2f} | {int(m.get('fleet_active', 0))} {fleet_unit} | "
                f"{float(m.get('max_tph', 0)):.1f} | {float(m.get('cv_fwd', 0)):.3f} | {float(m.get('cv_bwd', 0)):.3f} | {viol_txt} |"
            )
        buffered[out_dir / "comparison_report.md"] = ("\n".join(lines) + "\n", "utf-8")

    # Commit all generated buffers atomically
    files_written: List[str] = []
    for path, (content, enc) in buffered.items():
        _atomic_write_text(path, content, encoding=enc)
        files_written.append(str(path))

    return {"output_dir": str(out_dir), "files": files_written, "file_count": len(files_written)}
