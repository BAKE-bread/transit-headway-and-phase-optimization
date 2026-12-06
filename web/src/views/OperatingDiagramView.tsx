import React, { useMemo, useRef, useState } from "react";
import * as d3 from "d3";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import { CLASS_STYLE } from "./SchematicView";
import { t } from "../locales";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  simTime: number;
  onDraftChange: (patch: Partial<DraftControls>, record?: boolean) => void;
}

export const OperatingDiagramView: React.FC<Props> = ({ scenario, draft, evalOut, simTime, onDraftChange }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragInfo, setDragInfo] = useState<{ startX: number; baseVal: number; kind: string } | null>(null);

  const W = 820;
  const H = 310;
  const pad = { top: 20, right: 24, bottom: 32, left: 52 };

  const stations = evalOut.stationOrder.length > 0 ? evalOut.stationOrder : scenario.infrastructure.stations.map((s) => s.id);
  const maxTime = useMemo(() => {
    const pts = evalOut.trainRuns.flatMap((r) => r.points.map((p) => p.departure));
    const maxP = pts.length > 0 ? Math.max(...pts) : evalOut.cycleOrHorizon * 2;
    return Math.max(evalOut.cycleOrHorizon * 1.5, Math.min(140, Math.ceil(maxP / 5) * 5));
  }, [evalOut]);

  const xScale = useMemo(() => d3.scaleLinear().domain([0, maxTime]).range([pad.left, W - pad.right]), [maxTime]);
  const yScale = useMemo(
    () => d3.scalePoint<string>().domain(stations).range([pad.top, H - pad.bottom]).padding(0.2),
    [stations],
  );

  const canDrag = ["P2", "P3", "P5", "P7"].includes(scenario.meta.problem_type);

  const handlePointerDown = (e: React.PointerEvent, serviceClass: string, direction: "+" | "-") => {
    if (!canDrag) return;
    const pt = scenario.meta.problem_type;
    let baseVal = 0;
    let kind = "";
    if (pt === "P2") {
      kind = direction === "+" ? "p2_phase" : "p2_layover";
      baseVal = direction === "+" ? (draft.mainPhase ?? 0) : (draft.layoverEnd ?? 4);
    } else if (pt === "P3" && serviceClass === "short_turn") {
      kind = "p3_offset";
      baseVal = draft.offsetShort ?? 6;
    } else if (pt === "P5") {
      kind = direction === "+" ? "p5_fwd" : "p5_bwd";
      baseVal = direction === "+" ? (draft.depFwd ?? 5) : (draft.depBwd ?? 5);
    } else if (pt === "P7" && serviceClass === "express") {
      kind = "p7_offset";
      baseVal = draft.expressOffset ?? 0;
    } else {
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    setDragInfo({ startX: e.clientX, baseVal, kind });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragInfo || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const pxPerMin = ((W - pad.left - pad.right) / maxTime) * (rect.width / W);
    const deltaMin = (e.clientX - dragInfo.startX) / Math.max(1, pxPerMin);
    const snap = (v: number) => Math.round(v * 4) / 4;

    if (dragInfo.kind === "p2_phase") {
      const h = draft.mainHeadway ?? 10;
      const nv = snap((((dragInfo.baseVal + deltaMin) % h) + h) % h);
      onDraftChange({ mainPhase: nv }, false);
    } else if (dragInfo.kind === "p2_layover") {
      const nv = Math.max(4, Math.min(18, snap(dragInfo.baseVal + deltaMin)));
      onDraftChange({ layoverEnd: nv }, false);
    } else if (dragInfo.kind === "p3_offset") {
      const T = draft.cyclePeriod ?? 12;
      const nv = snap((((dragInfo.baseVal + deltaMin) % T) + T) % T);
      onDraftChange({ offsetShort: nv }, false);
    } else if (dragInfo.kind === "p5_fwd") {
      const nv = Math.max(0, Math.min(20, snap(dragInfo.baseVal + deltaMin)));
      onDraftChange({ depFwd: nv }, false);
    } else if (dragInfo.kind === "p5_bwd") {
      const nv = Math.max(0, Math.min(20, snap(dragInfo.baseVal + deltaMin)));
      onDraftChange({ depBwd: nv }, false);
    } else if (dragInfo.kind === "p7_offset") {
      const T = draft.cyclePeriod ?? 20;
      const nv = snap((((dragInfo.baseVal + deltaMin) % T) + T) % T);
      onDraftChange({ expressOffset: nv }, false);
    }
  };

  const handlePointerUp = () => setDragInfo(null);

  const ticks = xScale.ticks(10);
  const usedClasses = Array.from(new Set(evalOut.trainRuns.map((r) => r.serviceClass)));

  if (evalOut.trainRuns.length === 0) {
    return (
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4 text-sm text-[#4b6158]">
        当前单站情景无区段运行线；请切换上方“时钟盘与间隔条”或“规律相图与规则卡”视图查看等候决策曲面。
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-[#ccd8d1] bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[#172822]">{t("views.diagramTitle")}</h3>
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
        </div>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full select-none"
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        role="img"
        aria-label={t("views.diagramTitle")}
      >
        {/* Horizontal station grid lines */}
        {stations.map((st, idx) => {
          const y = yScale(st) ?? 0;
          const stObj = scenario.infrastructure.stations.find((s) => s.id === st);
          const special = stObj && (stObj.roles.includes("hub") || stObj.roles.includes("junction") || stObj.roles.includes("turnback") || stObj.roles.includes("overtaking"));
          const showText = special || idx === 0 || idx === stations.length - 1 || stations.length <= 14 || idx % 2 === 0;
          return (
            <g key={st}>
              <line
                x1={pad.left}
                y1={y}
                x2={W - pad.right}
                y2={y}
                stroke={special ? "#a7beb2" : "#e6ece8"}
                strokeWidth={special ? 1.2 : 0.8}
              />
              {showText && (
                <text x={pad.left - 8} y={y + 3.5} textAnchor="end" fontSize={10} fontWeight={special ? 700 : 400} fill={special ? "#124f40" : "#4b6158"}>
                  {st}
                </text>
              )}
            </g>
          );
        })}

        {/* Vertical time grid & labels */}
        {ticks.map((tk) => {
          const x = xScale(tk);
          return (
            <g key={tk}>
              <line x1={x} y1={pad.top} x2={x} y2={H - pad.bottom} stroke="#edf2ee" strokeWidth={0.9} />
              <text x={x} y={H - 10} textAnchor="middle" fontSize={10} fill="#4b6158" className="tabular-nums">
                {tk}m
              </text>
            </g>
          );
        })}

        {/* P5 curfew vertical red line */}
        {scenario.meta.problem_type === "P5" && draft.curfew !== undefined && (
          <g>
            <line x1={xScale(draft.curfew)} y1={pad.top} x2={xScale(draft.curfew)} y2={H - pad.bottom} stroke="#b91c1c" strokeWidth={2} strokeDasharray="5 3" />
            <text x={xScale(draft.curfew) + 4} y={pad.top + 11} fontSize={10} fontWeight={700} fill="#b91c1c">
              天窗 {draft.curfew}m
            </text>
          </g>
        )}

        {/* Current simulation time vertical needle */}
        <line x1={xScale(simTime)} y1={pad.top} x2={xScale(simTime)} y2={H - pad.bottom} stroke="#124f40" strokeWidth={1.4} opacity={0.45} />

        {/* Train trajectories */}
        {evalOut.trainRuns.map((run) => {
          const st = CLASS_STYLE[run.serviceClass] ?? CLASS_STYLE.full;
          const dParts: string[] = [];
          for (const p of run.points) {
            const y = yScale(p.station);
            if (y === undefined) continue;
            const xArr = xScale(p.arrival);
            const xDep = xScale(p.departure);
            if (dParts.length === 0) {
              dParts.push(`M ${xArr} ${y}`);
            } else {
              dParts.push(`L ${xArr} ${y}`);
            }
            if (Math.abs(xDep - xArr) > 0.2) dParts.push(`L ${xDep} ${y}`);
          }
          const pathD = dParts.join(" ");
          return (
            <g key={run.id}>
              <path d={pathD} fill="none" stroke={st.color} strokeWidth={2} strokeDasharray={st.dash} opacity={0.9} />
              {canDrag && (
                <path
                  d={pathD}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  className="cursor-ew-resize"
                  onPointerDown={(e) => handlePointerDown(e, run.serviceClass, run.direction)}
                />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};
