import React, { useMemo, useRef, useState } from "react";
import * as d3 from "d3";
import type { DraftControls, EvalOutput, OperatingScenario, TrainRunLine } from "../evaluator/types";
import { CLASS_STYLE } from "./SchematicView";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  simTime: number;
  onDraftChange: (patch: Partial<DraftControls>, record?: boolean) => void;
}

interface DragState {
  startX: number;
  baseVal: number;
  kind: string;
  depIndex?: number;
  label: string;
  liveVal: number;
  anchorX: number;
  anchorY: number;
}

const DRAG_HINT_BY_PT: Record<string, string> = {
  P0: "左右拖动圆点移动单班发车时刻",
  P1: "左右拖动起点圆点移动单班发车时刻",
  P2: "拖动起点圆点调正向相位，拖动终点圆点调折返停留",
  P3: "左右拖动蓝色圆点调整小交路错位时刻",
  P4: "左右拖动辅支折返圆点错开 S10 返程汇合",
  P5: "左右拖动首末站圆点或红色天窗线调整末班时刻",
  P7: "左右拖动橙色圆点调整快车发车偏移",
};

export const OperatingDiagramView: React.FC<Props> = ({ scenario, draft, evalOut, simTime, onDraftChange }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragInfo, setDragInfo] = useState<DragState | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const pt = scenario.meta.problem_type;
  const isY = scenario.infrastructure.topology_type === "y_branch";
  const W = 820;
  const H = isY ? 390 : pt === "P0" ? 270 : 320;
  const pad = { top: 22, right: 24, bottom: 34, left: 54 };
  const maxTime = Math.max(10, evalOut.playbackWindow);

  const xScale = useMemo(() => d3.scaleLinear().domain([0, maxTime]).range([pad.left, W - pad.right]), [maxTime]);

  // Station lanes: split Y-branch into upper (trunk + primary branch) and lower (junction + secondary branch)
  const { upperStations, lowerStations, yUpper, yLower, splitY } = useMemo(() => {
    const allSt = evalOut.stationOrder.length > 0 ? evalOut.stationOrder : scenario.infrastructure.stations.map((s) => s.id);
    if (!isY) {
      return {
        upperStations: allSt,
        lowerStations: [] as string[],
        yUpper: d3.scalePoint<string>().domain(allSt).range([pad.top, H - pad.bottom]).padding(0.18),
        yLower: null as d3.ScalePoint<string> | null,
        splitY: H - pad.bottom,
      };
    }
    const jIdx = scenario.infrastructure.stations.findIndex((s) => s.roles.includes("junction"));
    const trunk = allSt.slice(0, jIdx >= 0 ? jIdx + 1 : 11);
    const rest = allSt.slice(trunk.length);
    const half = Math.ceil(rest.length / 2);
    const b1 = rest.slice(0, half);
    const b2 = rest.slice(half);
    const up = [...trunk, ...b1];
    const lo = [trunk[trunk.length - 1], ...b2];
    const upperBottom = 236;
    const lowerTop = 264;
    return {
      upperStations: up,
      lowerStations: lo,
      yUpper: d3.scalePoint<string>().domain(up).range([pad.top, upperBottom]).padding(0.15),
      yLower: d3.scalePoint<string>().domain(lo).range([lowerTop, H - pad.bottom]).padding(0.18),
      splitY: 250,
    };
  }, [evalOut.stationOrder, scenario.infrastructure.stations, isY, H]);

  const isRunDraggable = (run: TrainRunLine, idx: number): { ok: boolean; kind: string; baseVal: number; label: string; depIndex?: number } => {
    if (pt === "P0" || pt === "P1") {
      const deps = draft.departures ?? [];
      if (idx < deps.length - 1) {
        return { ok: true, kind: "p01_dep", baseVal: deps[idx], label: `第 ${idx + 1} 班发车`, depIndex: idx };
      }
      return { ok: false, kind: "", baseVal: 0, label: "" };
    }
    if (pt === "P2") {
      if (run.direction === "+") return { ok: true, kind: "p2_phase", baseVal: draft.mainPhase ?? 0, label: "正向相位" };
      return { ok: true, kind: "p2_layover", baseVal: draft.layoverEnd ?? 4, label: "终点折返" };
    }
    if (pt === "P3" && run.serviceClass === "short_turn" && run.direction === "+") {
      return { ok: true, kind: "p3_offset", baseVal: draft.offsetShort ?? 6, label: "小交路错位" };
    }
    if (pt === "P4" && run.serviceClass === "branch_secondary" && run.direction === "-") {
      return { ok: true, kind: "p4_b2_layover", baseVal: draft.p4BranchLayovers?.branch_secondary ?? 4, label: "辅支折返" };
    }
    if (pt === "P5") {
      return run.direction === "+"
        ? { ok: true, kind: "p5_fwd", baseVal: draft.depFwd ?? 5, label: "上行末班" }
        : { ok: true, kind: "p5_bwd", baseVal: draft.depBwd ?? 5, label: "下行末班" };
    }
    if (pt === "P7" && run.serviceClass === "express") {
      return { ok: true, kind: "p7_offset", baseVal: draft.expressOffset ?? 0, label: "快车偏移" };
    }
    return { ok: false, kind: "", baseVal: 0, label: "" };
  };

  const startDrag = (
    e: React.PointerEvent,
    kind: string,
    baseVal: number,
    label: string,
    anchorX: number,
    anchorY: number,
    depIndex?: number,
  ) => {
    e.stopPropagation();
    const safeBase = Number.isFinite(baseVal) ? baseVal : 0;
    const safeX = Number.isFinite(anchorX) ? anchorX : pad.left + 80;
    const safeY = Number.isFinite(anchorY) ? anchorY : pad.top + 30;
    svgRef.current?.setPointerCapture(e.pointerId);
    setDragInfo({ startX: e.clientX, baseVal: safeBase, kind, depIndex, label, liveVal: safeBase, anchorX: safeX, anchorY: safeY });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragInfo || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const pxPerMin = ((W - pad.left - pad.right) / maxTime) * (rect.width / W);
    const deltaMin = (e.clientX - dragInfo.startX) / Math.max(1, pxPerMin);
    const snapQuarter = (v: number) => Math.round(v * 4) / 4;
    const snapHalf = (v: number) => Math.round(v * 2) / 2;

    if (dragInfo.kind === "p01_dep" && dragInfo.depIndex !== undefined) {
      const deps = [...(draft.departures ?? [])];
      const i = dragInfo.depIndex;
      const lo = i === 0 ? 1 : deps[i - 1] + 1;
      const hi = i < deps.length - 1 ? deps[i + 1] - 1 : maxTime;
      const nv = Math.max(lo, Math.min(hi, snapHalf(dragInfo.baseVal + deltaMin)));
      deps[i] = nv;
      onDraftChange({ departures: deps }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, anchorX: xScale(nv) });
    } else if (dragInfo.kind === "p2_phase") {
      const h = draft.mainHeadway ?? 10;
      const nv = snapQuarter((((dragInfo.baseVal + deltaMin) % h) + h) % h);
      onDraftChange({ mainPhase: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv });
    } else if (dragInfo.kind === "p2_layover") {
      const nv = Math.max(4, Math.min(16, snapHalf(dragInfo.baseVal + deltaMin)));
      onDraftChange({ layoverEnd: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv });
    } else if (dragInfo.kind === "p3_offset") {
      const T = draft.cyclePeriod ?? 12;
      const nv = snapQuarter((((dragInfo.baseVal + deltaMin) % T) + T) % T);
      onDraftChange({ offsetShort: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv });
    } else if (dragInfo.kind === "p4_b2_layover") {
      const nv = Math.max(3, Math.min(15, snapHalf(dragInfo.baseVal + deltaMin)));
      onDraftChange({ p4BranchLayovers: { ...(draft.p4BranchLayovers ?? {}), branch_secondary: nv } }, false);
      setDragInfo({ ...dragInfo, liveVal: nv });
    } else if (dragInfo.kind === "p5_fwd") {
      const nv = Math.max(0, Math.min(18, snapHalf(dragInfo.baseVal + deltaMin)));
      onDraftChange({ depFwd: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, anchorX: xScale(nv) });
    } else if (dragInfo.kind === "p5_bwd") {
      const nv = Math.max(0, Math.min(18, snapHalf(dragInfo.baseVal + deltaMin)));
      onDraftChange({ depBwd: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, anchorX: xScale(nv) });
    } else if (dragInfo.kind === "p5_curfew") {
      const nv = Math.max(30, Math.min(44, snapHalf(dragInfo.baseVal + deltaMin)));
      onDraftChange({ curfew: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, anchorX: xScale(nv) });
    } else if (dragInfo.kind === "p7_offset") {
      const T = draft.cyclePeriod ?? 20;
      const nv = snapHalf((((dragInfo.baseVal + deltaMin) % T) + T) % T);
      onDraftChange({ expressOffset: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv });
    }
  };

  const handlePointerUp = () => setDragInfo(null);

  const ticks = xScale.ticks(10);
  const usedClasses = Array.from(new Set(evalOut.trainRuns.map((r) => r.serviceClass)));

  if (evalOut.trainRuns.length === 0) {
    return null;
  }

  // Helper to build SVG path segments strictly within a given station scale (eliminates Y-branch teleport lines)
  const buildPanelPath = (run: TrainRunLine, scaleY: d3.ScalePoint<string>): { d: string; handlePt: { x: number; y: number } | null } => {
    const parts: string[] = [];
    let handlePt: { x: number; y: number } | null = null;
    let penDown = false;
    for (const p of run.points) {
      const y = scaleY(p.station);
      if (y === undefined) {
        penDown = false;
        continue;
      }
      const xArr = xScale(p.arrival);
      const xDep = xScale(p.departure);
      if (!penDown) {
        parts.push(`M ${xArr} ${y}`);
        penDown = true;
      } else {
        parts.push(`L ${xArr} ${y}`);
      }
      if (Math.abs(xDep - xArr) > 0.2) parts.push(`L ${xDep} ${y}`);
      // Anchor handle at the first station (or S1 for P0) that lies cleanly within visible [0, maxTime]
      const isHandleStation = pt === "P0" ? p.station === "S1" : p === run.points[0];
      if (isHandleStation && p.departure >= 0.2 && p.departure <= maxTime - 0.2) {
        handlePt = { x: xDep, y };
      }
    }
    return { d: parts.join(" "), handlePt };
  };

  const maxDemandRate = evalOut.demandProfile ? Math.max(1, ...evalOut.demandProfile.map((b) => b.rate)) : 1;

  return (
    <div className="rounded-xl border border-[#ccd8d1] bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-[#172822]">列车运行图</h3>
          <span className="text-xs text-[#4b6158]">{DRAG_HINT_BY_PT[pt] ?? ""}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-[#4b6158]">
          {usedClasses.map((cls) => {
            const st = CLASS_STYLE[cls] ?? CLASS_STYLE.full;
            return (
              <span key={cls} className="inline-flex items-center gap-1.5">
                <svg width="20" height="8">
                  <line x1="0" y1="4" x2="20" y2="4" stroke={st.color} strokeWidth="2.5" strokeDasharray={st.dash} />
                </svg>
                {st.label}
              </span>
            );
          })}
          {evalOut.demandProfile && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-3 rounded-sm bg-[#e76f51]/30 border border-[#e76f51]/60" />
              客流到达率
            </span>
          )}
        </div>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full select-none"
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        role="img"
        aria-label="列车运行图"
      >
        <defs>
          <clipPath id="diagram-plot-clip">
            <rect x={pad.left} y={pad.top - 10} width={W - pad.left - pad.right} height={H - pad.top - pad.bottom + 20} />
          </clipPath>
        </defs>

        {/* P0 / P1 Demand Arrival Rate Profile Overlay */}
        {evalOut.demandProfile && (
          <g clipPath="url(#diagram-plot-clip)">
            {evalOut.demandProfile.map((blk, i) => {
              const x1 = xScale(blk.tStart);
              const x2 = xScale(blk.tEnd);
              const barMaxH = (H - pad.bottom - pad.top) * 0.55;
              const barH = (blk.rate / maxDemandRate) * barMaxH;
              const yTop = H - pad.bottom - barH;
              return (
                <rect
                  key={i}
                  x={x1}
                  y={yTop}
                  width={Math.max(1, x2 - x1)}
                  height={barH}
                  fill="#e76f51"
                  opacity={0.14 + 0.16 * (blk.rate / maxDemandRate)}
                />
              );
            })}
            <text x={W - pad.right - 4} y={H - pad.bottom - 6} textAnchor="end" fontSize={9.5} fill="#b45309">
              阴影越高表示进站客流越集中
            </text>
          </g>
        )}

        {/* Upper panel station lines */}
        {upperStations.map((st, idx) => {
          const y = yUpper(st) ?? 0;
          const stObj = scenario.infrastructure.stations.find((s) => s.id === st);
          const special =
            (pt === "P0" && st === "S1") ||
            Boolean(stObj && (stObj.roles.includes("hub") || stObj.roles.includes("junction") || stObj.roles.includes("turnback") || stObj.roles.includes("overtaking")));
          const showText = special || idx === 0 || idx === upperStations.length - 1 || upperStations.length <= 14 || idx % 2 === 0;
          return (
            <g key={`u-${st}`}>
              <line x1={pad.left} y1={y} x2={W - pad.right} y2={y} stroke={special ? "#9fb9ab" : "#e6ece8"} strokeWidth={special ? 1.25 : 0.8} />
              {showText && (
                <text x={pad.left - 8} y={y + 3.5} textAnchor="end" fontSize={10} fontWeight={special ? 700 : 400} fill={special ? "#124f40" : "#4b6158"}>
                  {pt === "P0" ? (st === "S1" ? "站台" : st === "S0" ? "进站" : "出站") : st}
                </text>
              )}
            </g>
          );
        })}

        {/* Y-branch divider & lower panel stations (S10..S20) */}
        {isY && yLower && (
          <g>
            <line x1={pad.left} y1={splitY} x2={W - pad.right} y2={splitY} stroke="#124f40" strokeWidth={1} strokeDasharray="4 4" opacity={0.4} />
            <text x={pad.left + 6} y={splitY - 4} fontSize={9.5} fontWeight={600} fill="#124f40">
              干线与主支（S0–S15）
            </text>
            <text x={pad.left + 6} y={splitY + 11} fontSize={9.5} fontWeight={600} fill="#1d5e8a">
              辅支线（S10–S20）
            </text>
            {lowerStations.map((st, idx) => {
              const y = yLower(st) ?? 0;
              const isJ = idx === 0;
              return (
                <g key={`l-${st}`}>
                  <line x1={pad.left} y1={y} x2={W - pad.right} y2={y} stroke={isJ ? "#9fb9ab" : "#e6ece8"} strokeWidth={isJ ? 1.2 : 0.8} />
                  <text x={pad.left - 8} y={y + 3.5} textAnchor="end" fontSize={10} fontWeight={isJ ? 700 : 400} fill={isJ ? "#1d5e8a" : "#4b6158"}>
                    {st}
                  </text>
                </g>
              );
            })}
          </g>
        )}

        {/* Vertical time grid & labels */}
        {ticks.map((tk) => {
          const x = xScale(tk);
          return (
            <g key={tk}>
              <line x1={x} y1={pad.top} x2={x} y2={H - pad.bottom} stroke="#edf2ee" strokeWidth={0.9} />
              <text x={x} y={H - 11} textAnchor="middle" fontSize={10} fill="#4b6158" className="tabular-nums">
                {tk}m
              </text>
            </g>
          );
        })}

        {/* P5 curfew draggable vertical red line */}
        {pt === "P5" && draft.curfew !== undefined && (
          <g>
            <line x1={xScale(draft.curfew)} y1={pad.top} x2={xScale(draft.curfew)} y2={H - pad.bottom} stroke="#b91c1c" strokeWidth={2.2} strokeDasharray="5 3" />
            <circle
              cx={xScale(draft.curfew)}
              cy={pad.top}
              r={6.5}
              fill="#b91c1c"
              stroke="#ffffff"
              strokeWidth={2}
              className="cursor-ew-resize"
              onPointerDown={(e) => startDrag(e, "p5_curfew", draft.curfew ?? 36, "天窗截止", xScale(draft.curfew ?? 36), pad.top)}
            />
            <text x={xScale(draft.curfew) + 9} y={pad.top + 4} fontSize={10} fontWeight={700} fill="#b91c1c">
              天窗 {draft.curfew.toFixed(1)}m
            </text>
          </g>
        )}

        {/* Current simulation time vertical needle spanning full diagram */}
        <line
          x1={xScale(Math.min(maxTime, simTime))}
          y1={pad.top}
          x2={xScale(Math.min(maxTime, simTime))}
          y2={H - pad.bottom}
          stroke="#15803d"
          strokeWidth={1.6}
          opacity={0.55}
        />

        {/* Train trajectories & explicit grab handles */}
        <g clipPath="url(#diagram-plot-clip)">
          {evalOut.trainRuns.map((run, idx) => {
            const st = CLASS_STYLE[run.serviceClass] ?? CLASS_STYLE.full;
            const dragMeta = isRunDraggable(run, idx);
            const isHovered = hoveredId === run.id;
            const upper = buildPanelPath(run, yUpper);
            const lower = isY && yLower ? buildPanelPath(run, yLower) : { d: "", handlePt: null };
            const handlePt = isY && run.serviceClass === "branch_secondary" && run.direction === "-" ? lower.handlePt : upper.handlePt;

            return (
              <g key={run.id}>
                {upper.d && (
                  <path
                    d={upper.d}
                    fill="none"
                    stroke={st.color}
                    strokeWidth={isHovered && dragMeta.ok ? 3.2 : 2.1}
                    strokeDasharray={st.dash}
                    opacity={dragMeta.ok ? 0.95 : 0.78}
                  />
                )}
                {lower.d && (
                  <path
                    d={lower.d}
                    fill="none"
                    stroke={st.color}
                    strokeWidth={isHovered && dragMeta.ok ? 3.2 : 2.1}
                    strokeDasharray={st.dash}
                    opacity={dragMeta.ok ? 0.95 : 0.78}
                  />
                )}
                {dragMeta.ok && upper.d && (
                  <path
                    d={upper.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12}
                    className="cursor-ew-resize"
                    onPointerEnter={() => setHoveredId(run.id)}
                    onPointerLeave={() => setHoveredId(null)}
                    onPointerDown={(e) =>
                      startDrag(
                        e,
                        dragMeta.kind,
                        dragMeta.baseVal,
                        dragMeta.label,
                        handlePt?.x ?? xScale(0),
                        handlePt?.y ?? pad.top,
                        dragMeta.depIndex,
                      )
                    }
                  />
                )}
                {dragMeta.ok && lower.d && (
                  <path
                    d={lower.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12}
                    className="cursor-ew-resize"
                    onPointerEnter={() => setHoveredId(run.id)}
                    onPointerLeave={() => setHoveredId(null)}
                    onPointerDown={(e) =>
                      startDrag(
                        e,
                        dragMeta.kind,
                        dragMeta.baseVal,
                        dragMeta.label,
                        handlePt?.x ?? xScale(0),
                        handlePt?.y ?? splitY,
                        dragMeta.depIndex,
                      )
                    }
                  />
                )}
                {dragMeta.ok && handlePt && (
                  <g
                    className="cursor-ew-resize"
                    onPointerEnter={() => setHoveredId(run.id)}
                    onPointerLeave={() => setHoveredId(null)}
                    onPointerDown={(e) =>
                      startDrag(e, dragMeta.kind, dragMeta.baseVal, dragMeta.label, handlePt.x, handlePt.y, dragMeta.depIndex)
                    }
                  >
                    <circle cx={handlePt.x} cy={handlePt.y} r={isHovered ? 8 : 6} fill={st.color} stroke="#ffffff" strokeWidth={2} />
                    <circle cx={handlePt.x} cy={handlePt.y} r={2} fill="#ffffff" />
                  </g>
                )}
              </g>
            );
          })}
        </g>

        {/* Live floating value pill while dragging */}
        {dragInfo && Number.isFinite(dragInfo.anchorX) && Number.isFinite(dragInfo.anchorY) && Number.isFinite(dragInfo.liveVal) && (
          <g transform={`translate(${Math.min(W - 140, Math.max(70, dragInfo.anchorX))}, ${Math.max(26, dragInfo.anchorY - 16)})`}>
            <rect x={-56} y={-14} width={112} height={22} rx={6} fill="#12372e" opacity={0.94} />
            <text x={0} y={1} textAnchor="middle" fontSize={10.5} fontWeight={600} fill="#ffffff" className="tabular-nums">
              {dragInfo.label} {dragInfo.liveVal.toFixed(2)}m
            </text>
          </g>
        )}
      </svg>
    </div>
  );
};
