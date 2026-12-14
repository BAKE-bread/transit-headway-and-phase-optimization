import React, { useMemo, useRef, useState } from "react";
import { HelpCircle } from "lucide-react";
import type { DraftControls, EvalOutput, HeadwayStripSegment, OperatingScenario } from "../evaluator/types";
import { getP2LayoverBounds, parseTime, posMod } from "../evaluator/core";
import { CLASS_STYLE } from "./SchematicView";
import { P6HubSchematic } from "./P6HubSchematic";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  simTime: number;
  p6ActiveIdx: number;
  onSelectP6Scenario: (idx: number) => void;
  playing: boolean;
  onTogglePlaying: () => void;
  onSeekTime: (t: number) => void;
  onPauseForScrub: () => void;
  onDraftChange: (patch: Partial<DraftControls>, record?: boolean) => void;
  onCommitHistory?: (prevDraft: DraftControls) => void;
  compact?: boolean;
}

interface DialDragState {
  axis: "primary" | "secondary";
  startMin: number;
  baseVal: number;
  draftBefore: DraftControls;
  changed: boolean;
}

function polarToXY(cx: number, cy: number, r: number, minute: number, T: number): { x: number; y: number } {
  const ang = (posMod(minute, T) / T) * Math.PI * 2 - Math.PI / 2;
  return { x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) };
}

function describeArc(cx: number, cy: number, r: number, startMin: number, spanMin: number, T: number): string {
  const clamped = Math.max(0.01, Math.min(T - 0.01, spanMin));
  const p1 = polarToXY(cx, cy, r, startMin, T);
  const p2 = polarToXY(cx, cy, r, startMin + clamped, T);
  const largeArc = clamped > T / 2 ? 1 : 0;
  return `M ${p1.x} ${p1.y} A ${r} ${r} 0 ${largeArc} 1 ${p2.x} ${p2.y}`;
}

const HeadwayStripBar: React.FC<{ title: string; strip: HeadwayStripSegment[]; cv: number; T: number }> = ({ title, strip, cv, T }) => {
  const extraPct = cv * cv * 100;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[#2f453c]">{title}</span>
        <span
          className={`rounded px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
            extraPct < 0.5 ? "bg-[#e9f2ec] text-[#124f40]" : extraPct < 10 ? "bg-amber-50 text-amber-800" : "bg-red-50 text-red-700"
          }`}
        >
          {extraPct < 0.1 ? "完全均匀（无额外等待）" : `发车不均多等 +${extraPct.toFixed(1)}%`}
        </span>
      </div>
      <div className="flex h-9 w-full overflow-hidden rounded-lg border border-[#ccd8d1]">
        {strip.map((seg, idx) => {
          const pct = (seg.gap / T) * 100;
          const st = CLASS_STYLE[seg.serviceClass] ?? CLASS_STYLE.full;
          return (
            <div
              key={idx}
              style={{ width: `${Math.max(4, pct)}%`, backgroundColor: st.color }}
              className="flex items-center justify-center border-r border-white/70 text-[11px] font-semibold text-white tabular-nums"
              title={`${st.label}: 间隔 ${seg.gap.toFixed(2)} min`}
            >
              {seg.gap.toFixed(1)}m
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const ClockAndStripView: React.FC<Props> = ({
  scenario,
  draft,
  evalOut,
  simTime,
  p6ActiveIdx,
  onSelectP6Scenario,
  playing,
  onTogglePlaying,
  onSeekTime,
  onPauseForScrub,
  onDraftChange,
  onCommitHistory,
  compact = false,
}) => {
  const dialRef = useRef<SVGSVGElement | null>(null);
  const [dragState, setDragState] = useState<DialDragState | null>(null);
  const [showCvTip, setShowCvTip] = useState(false);

  const pt = scenario.meta.problem_type;
  const T = Math.max(1, evalOut.cycleOrHorizon);
  const cx = 140;
  const cy = 140;
  const R = 98;
  const RMid = 78;
  const RInner = 64;

  const p2LayBounds = getP2LayoverBounds(scenario, draft.mainHeadway);

  const p3LayMax = useMemo(() => {
    const hEff = (draft.cyclePeriod ?? 12) / Math.max(1, draft.kShort ?? 1);
    return Math.round((2.5 + Math.min(16, hEff)) * 2) / 2;
  }, [draft.cyclePeriod, draft.kShort]);

  const p4LayMax = useMemo(() => {
    const b2Pat = scenario.service_plan.patterns.find((p) => p.service_class === "branch_secondary");
    const trips = b2Pat ? Math.max(1, draft.p4PatternTrips?.[b2Pat.id] ?? 1) : 1;
    const hEff = (draft.cyclePeriod ?? 20) / trips;
    return Math.round((2.5 + Math.min(16, hEff)) * 2) / 2;
  }, [draft.cyclePeriod, draft.p4PatternTrips, scenario.service_plan.patterns]);

  const p6Walk = parseTime(scenario.timetable.perturbation?.walk, 1.5);
  const p6PhaseBounds = useMemo(() => {
    const pert = scenario.timetable.perturbation ?? {};
    const H = parseTime(pert.headway, 10);
    const walk = parseTime(pert.walk, 1.5);
    const scens = (pert.delay_scenarios as { delay: number | string }[] | undefined) ?? [];
    const maxDelay = Math.max(0, ...scens.map((s) => parseTime(s.delay, 0)));
    return { min: walk, max: Math.min(H - 1, Math.max(6, walk + maxDelay)) };
  }, [scenario]);

  const p6Scenarios = useMemo(() => {
    if (pt !== "P6") return [];
    const pert = scenario.timetable.perturbation ?? {};
    const walk = parseTime(pert.walk, 1.5);
    const ph = draft.plannedPhase ?? walk;
    const cap = draft.holdCap ?? 0;
    return ((pert.delay_scenarios as { delay: number | string; probability: number | string }[] | undefined) ?? []).map((sc, i) => {
      const delay = parseTime(sc.delay, 0);
      const prob = parseTime(sc.probability, 0);
      const ready = delay + walk;
      const caught = ready <= ph + cap + 1e-9;
      return { id: delay === 0 ? "准点" : `晚点 +${delay}m`, delay, prob, ready, caught, idx: i };
    });
  }, [pt, scenario, draft.plannedPhase, draft.holdCap]);

  const pointerMinute = (clientX: number, clientY: number): number => {
    if (!dialRef.current) return 0;
    const rect = dialRef.current.getBoundingClientRect();
    const dx = clientX - (rect.left + rect.width / 2);
    const dy = clientY - (rect.top + rect.height / 2);
    let ang = Math.atan2(dy, dx) + Math.PI / 2;
    if (ang < 0) ang += Math.PI * 2;
    return (ang / (Math.PI * 2)) * T;
  };

  const beginDialDrag = (e: React.PointerEvent, axis: "primary" | "secondary", baseVal: number) => {
    e.preventDefault();
    e.stopPropagation();
    onPauseForScrub();
    dialRef.current?.setPointerCapture(e.pointerId);
    const startMin = pointerMinute(e.clientX, e.clientY);
    setDragState({ axis, startMin, baseVal, draftBefore: draft, changed: false });
  };

  const handleDialMove = (e: React.PointerEvent) => {
    if (!dragState) return;
    const curMin = pointerMinute(e.clientX, e.clientY);
    let delta = curMin - dragState.startMin;
    if (delta > T / 2) delta -= T;
    if (delta < -T / 2) delta += T;

    const snapQ = (v: number) => Math.round(v * 4) / 4;
    const snapH = (v: number) => Math.round(v * 2) / 2;

    if (pt === "P2") {
      if (dragState.axis === "primary") {
        onDraftChange({ mainPhase: snapQ(posMod(dragState.baseVal + delta, T)) }, false);
      } else {
        const clamped = Math.max(p2LayBounds.min, Math.min(p2LayBounds.max, snapH(dragState.baseVal + delta)));
        onDraftChange({ layoverEnd: clamped }, false);
      }
    } else if (pt === "P6") {
      if (dragState.axis === "primary") {
        const clamped = Math.max(p6PhaseBounds.min, Math.min(p6PhaseBounds.max, snapQ(dragState.baseVal + delta)));
        const capMax = Math.min(6, Math.max(0, T - clamped));
        const curCap = draft.holdCap ?? 0;
        onDraftChange(curCap > capMax ? { plannedPhase: clamped, holdCap: capMax } : { plannedPhase: clamped }, false);
      } else {
        const ph = draft.plannedPhase ?? p6Walk;
        const capMax = Math.min(6, Math.max(0, T - ph));
        const clamped = Math.max(0, Math.min(capMax, snapQ(dragState.baseVal + delta)));
        onDraftChange({ holdCap: clamped }, false);
      }
    } else if (pt === "P3") {
      if (dragState.axis === "primary") {
        onDraftChange({ offsetShort: snapQ(posMod(dragState.baseVal + delta, T)) }, false);
      } else {
        const clamped = Math.max(2.5, Math.min(p3LayMax, snapH(dragState.baseVal + delta)));
        onDraftChange({ layoverShortEnd: clamped }, false);
      }
    } else if (pt === "P7") {
      onDraftChange({ expressOffset: snapH(posMod(dragState.baseVal + delta, T)) }, false);
    } else if (pt === "P4") {
      const clamped = Math.max(2.5, Math.min(p4LayMax, snapH(dragState.baseVal + delta)));
      onDraftChange({ p4BranchLayovers: { ...(draft.p4BranchLayovers ?? {}), branch_secondary: clamped } }, false);
    }
    if (!dragState.changed && Math.abs(delta) > 0.05) {
      setDragState((prev) => (prev ? { ...prev, changed: true } : null));
    }
  };

  const endDialDrag = (cancelled = false) => {
    if (dragState) {
      if (cancelled) {
        onDraftChange(dragState.draftBefore, false);
      } else if (dragState.changed && onCommitHistory) {
        onCommitHistory(dragState.draftBefore);
      }
    }
    setDragState(null);
  };

  const fleetLoad = evalOut.turnaroundTime && evalOut.cycleOrHorizon > 0 ? evalOut.turnaroundTime / evalOut.cycleOrHorizon : null;

  const handles = useMemo(() => {
    if (pt === "P2") {
      const layover = draft.layoverEnd ?? p2LayBounds.min;
      const bwdDep0 = Number(evalOut.extraMetrics.bwdDep0 ?? posMod(layover, T));
      return {
        primary: {
          min: draft.mainPhase ?? 0,
          baseVal: draft.mainPhase ?? 0,
          r: R,
          color: "#124f40",
          shortLabel: `A+ 相位 ${(draft.mainPhase ?? 0).toFixed(2)}m`,
        },
        secondary: {
          min: bwdDep0,
          baseVal: layover,
          r: RInner,
          color: "#1d5e8a",
          shortLabel: `A- 折返 ${layover.toFixed(1)}m`,
        },
      };
    }
    if (pt === "P6") {
      const ph = draft.plannedPhase ?? p6Walk;
      const cap = draft.holdCap ?? 0;
      const buf = Math.max(0, ph - p6Walk);
      return {
        primary: {
          min: posMod(buf, T),
          baseVal: ph,
          r: R,
          color: "#1d5e8a",
          shortLabel: `预留缓冲 +${buf.toFixed(2)}m（图定 +${ph.toFixed(2)}m）`,
        },
        secondary: {
          min: posMod(buf + cap, T),
          baseVal: cap,
          r: RMid,
          color: "#d97706",
          shortLabel: `等车上限 +${cap.toFixed(2)}m（最多接 +${(buf + cap).toFixed(2)}m）`,
        },
      };
    }
    if (pt === "P3") {
      if ((draft.kShort ?? 0) <= 0) return { primary: null, secondary: null };
      return {
        primary: {
          min: draft.offsetShort ?? 0,
          baseVal: draft.offsetShort ?? 0,
          r: R,
          color: "#1d5e8a",
          shortLabel: `小交路错位 ${(draft.offsetShort ?? 0).toFixed(1)}m`,
        },
        secondary: {
          min: posMod(draft.layoverShortEnd ?? 4, T),
          baseVal: draft.layoverShortEnd ?? 4,
          r: RInner,
          color: "#b45309",
          shortLabel: `小交路折返 ${(draft.layoverShortEnd ?? 4).toFixed(1)}m`,
        },
      };
    }
    if (pt === "P7") {
      return {
        primary: {
          min: draft.expressOffset ?? 0,
          baseVal: draft.expressOffset ?? 0,
          r: R,
          color: "#b45309",
          shortLabel: `快车偏移 ${(draft.expressOffset ?? 0).toFixed(1)}m`,
        },
        secondary: null,
      };
    }
    return { primary: null, secondary: null };
  }, [pt, draft, evalOut.extraMetrics, T, p2LayBounds.min]);

  const dialHint =
    pt === "P2"
      ? "实心圆为可调主线（外圈 A+ 相位，内圈 A- 折返），空心菱形为固定外线时刻"
      : pt === "P6"
        ? `12 点 = 准点乘客步抵 B 站台（A 车准点 + 步行 ${p6Walk}m）；拖蓝点调预留缓冲，拖橙点调等车上限`
        : pt === "P3"
          ? (draft.kShort ?? 0) > 0
            ? "外圈蓝点调小交路错位，内圈橙点调小交路折返停留"
            : "当前未开行小交路（在右侧增加小交路班次后可拖动相位）"
          : pt === "P7"
            ? "拖动橙色手柄调整快车始发时刻"
            : "圆周一圈为一个发车周期，详细相位请在运行图拖动各交路圆点";

  return (
    <div className="space-y-4">
      {/* P6 Visual-First Live T-Junction Hub Replay (consistent with SchematicView.tsx) */}
      {pt === "P6" && (
        <P6HubSchematic
          scenario={scenario}
          draft={draft}
          evalOut={evalOut}
          activeScenarioIdx={p6ActiveIdx}
          onSelectScenario={onSelectP6Scenario}
          simTime={simTime}
          playing={playing}
          onTogglePlaying={onTogglePlaying}
          onSeekTime={onSeekTime}
          onPauseForScrub={onPauseForScrub}
        />
      )}

      <div className={`grid grid-cols-1 gap-4 ${pt === "P6" ? "2xl:grid-cols-2" : "xl:grid-cols-2"}`}>
        {/* Interactive Dual-Axis Clock Dial */}
        <div className={`min-w-0 rounded-xl border border-[#ccd8d1] bg-white ${compact ? "p-3" : "p-4"}`}>
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#172822]">
              {pt === "P6" ? "晚点到达与等候窗口盘" : "周期相位时钟盘"}
            </h3>
            <span className="rounded bg-[#f4f6f4] px-2 py-0.5 font-mono text-xs font-semibold text-[#124f40] tabular-nums">
              {pt === "P6" ? `B 线每 ${T} min 一班` : `周期 ${T} min`}
            </span>
          </div>
          <p className={`${compact ? "mb-2" : "mb-3"} text-xs text-[#4b6158]`}>{dialHint}</p>

          <div className={`flex ${compact ? "flex-row flex-wrap items-center justify-center" : "flex-col items-center"} gap-3`}>
            <svg
              ref={dialRef}
              viewBox="0 0 280 280"
              className={`${compact ? "h-44 w-44" : "h-60 w-60"} shrink-0 touch-none ${dragState ? "select-none" : ""}`}
              onPointerMove={handleDialMove}
              onPointerUp={() => endDialDrag(false)}
              onPointerCancel={() => endDialDrag(true)}
            >
              <circle cx={cx} cy={cy} r={R} fill="#f7faf8" stroke="#124f40" strokeWidth={2} />
              <circle cx={cx} cy={cy} r={pt === "P6" ? RMid : RInner} fill="none" stroke="#c8d9d0" strokeWidth={1.3} strokeDasharray="4 3" />

              {pt === "P6" && (() => {
                const buf = Math.max(0, (draft.plannedPhase ?? p6Walk) - p6Walk);
                const cap = draft.holdCap ?? 0;
                return (
                  <g>
                    {buf > 0.01 && (
                      <path d={describeArc(cx, cy, R - 8, 0, buf, T)} fill="none" stroke="#15803d" strokeWidth={10} opacity={0.24} />
                    )}
                    {cap > 0.01 && (
                      <path d={describeArc(cx, cy, RMid, buf, cap, T)} fill="none" stroke="#d97706" strokeWidth={10} opacity={0.35} />
                    )}
                  </g>
                );
              })()}

              {/* Clock ticks */}
              {Array.from({ length: 12 }).map((_, i) => {
                const ang = (i / 12) * Math.PI * 2 - Math.PI / 2;
                const x1 = cx + (R - 6) * Math.cos(ang);
                const y1 = cy + (R - 6) * Math.sin(ang);
                const x2 = cx + R * Math.cos(ang);
                const y2 = cy + R * Math.sin(ang);
                const lx = cx + (R + 18) * Math.cos(ang);
                const ly = cy + (R + 18) * Math.sin(ang) + 3.5;
                const minute = Math.round(((i / 12) * T) * 10) / 10;
                return (
                  <g key={i}>
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#4b6158" strokeWidth={1.2} />
                    {i % 3 === 0 && (
                      <text x={lx} y={ly} textAnchor="middle" fontSize={10} fill="#4b6158" className="tabular-nums">
                        {pt === "P6" ? (i === 0 ? "准点" : `+${minute}m`) : `${minute}m`}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* P6 delay scenario arrival dots aligned with 12 o'clock = 0m on-time arrival! */}
              {pt === "P6" &&
                p6Scenarios.map((sc) => {
                  const pos = polarToXY(cx, cy, 56, sc.delay, T);
                  const lblPos = polarToXY(cx, cy, 40, sc.delay, T);
                  const col = sc.caught ? "#15803d" : "#b91c1c";
                  const isSel = sc.idx === p6ActiveIdx;
                  return (
                    <g
                      key={sc.id}
                      className="cursor-pointer"
                      onClick={() => {
                        onSelectP6Scenario(sc.idx);
                        onSeekTime(0);
                      }}
                    >
                      <line x1={cx} y1={cy} x2={pos.x} y2={pos.y} stroke={col} strokeWidth={isSel ? 2.2 : 1.1} opacity={isSel ? 0.75 : 0.3} />
                      <circle cx={pos.x} cy={pos.y} r={isSel ? 6.2 : 4.6} fill={col} stroke="#ffffff" strokeWidth={isSel ? 2 : 1.3} />
                      <text x={lblPos.x} y={lblPos.y + 3} textAnchor="middle" fontSize={8.5} fontWeight={700} fill={col}>
                        {sc.delay === 0 ? "0" : `+${sc.delay}`}
                      </text>
                    </g>
                  );
                })}

              {/* Non-P6 markers: solid circle = main line, hollow amber diamond = fixed external feeder */}
              {pt !== "P6" &&
                evalOut.clockMarkers.map((mk, idx) => {
                  const isMain = mk.kind === "main_arr" || mk.kind === "main_dep";
                  const r = mk.kind === "main_dep" && pt === "P2" ? RInner : isMain ? R - 11 : RInner - 15;
                  const pos = polarToXY(cx, cy, r, mk.minuteInCycle, T);
                  const col = mk.kind === "main_arr" ? "#124f40" : mk.kind === "main_dep" ? "#1d5e8a" : "#b45309";
                  return (
                    <g key={`${mk.label}-${idx}`}>
                      <line x1={cx} y1={cy} x2={pos.x} y2={pos.y} stroke={col} strokeWidth={1.3} opacity={0.4} />
                      {isMain ? (
                        <circle cx={pos.x} cy={pos.y} r={4.5} fill={col} stroke="#ffffff" strokeWidth={1.2} />
                      ) : (
                        <polygon
                          points={`${pos.x},${pos.y - 5.5} ${pos.x + 5.5},${pos.y} ${pos.x},${pos.y + 5.5} ${pos.x - 5.5},${pos.y}`}
                          fill="#ffffff"
                          stroke={col}
                          strokeWidth={1.8}
                        />
                      )}
                    </g>
                  );
                })}

              {/* Draggable Primary Handle */}
              {handles.primary && (() => {
                const pos = polarToXY(cx, cy, handles.primary.r, handles.primary.min, T);
                return (
                  <g className="cursor-grab active:cursor-grabbing" onPointerDown={(e) => beginDialDrag(e, "primary", handles.primary!.baseVal)}>
                    <line x1={cx} y1={cy} x2={pos.x} y2={pos.y} stroke={handles.primary.color} strokeWidth={2.4} />
                    <circle cx={pos.x} cy={pos.y} r={14} fill="transparent" />
                    <circle cx={pos.x} cy={pos.y} r={9.5} fill={handles.primary.color} stroke="#ffffff" strokeWidth={2.4} />
                    <circle cx={pos.x} cy={pos.y} r={3} fill="#ffffff" />
                  </g>
                );
              })()}

              {/* Draggable Secondary Handle */}
              {handles.secondary && (() => {
                const pos = polarToXY(cx, cy, handles.secondary.r, handles.secondary.min, T);
                return (
                  <g className="cursor-grab active:cursor-grabbing" onPointerDown={(e) => beginDialDrag(e, "secondary", handles.secondary!.baseVal)}>
                    <line x1={cx} y1={cy} x2={pos.x} y2={pos.y} stroke={handles.secondary.color} strokeWidth={2.2} strokeDasharray="4 2" />
                    <circle cx={pos.x} cy={pos.y} r={14} fill="transparent" />
                    <circle cx={pos.x} cy={pos.y} r={8.5} fill={handles.secondary.color} stroke="#ffffff" strokeWidth={2.2} />
                    <circle cx={pos.x} cy={pos.y} r={2.6} fill="#ffffff" />
                  </g>
                );
              })()}

              <circle cx={cx} cy={cy} r={4} fill="#172822" />
            </svg>

            {/* Full-width single-column handle pills (ZERO text truncation or overflow!) */}
            <div className="w-full space-y-1.5 text-xs">
              {handles.primary && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#dce6e0] bg-[#f4f8f6] px-3 py-1.5">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#172822]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: handles.primary.color }} />
                    外圈可拖手柄
                  </span>
                  <span className="font-mono font-semibold text-[#124f40] tabular-nums">{handles.primary.shortLabel}</span>
                </div>
              )}
              {handles.secondary && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#dce6e0] bg-[#f4f8f6] px-3 py-1.5">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#172822]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: handles.secondary.color }} />
                    内圈可拖手柄
                  </span>
                  <span className="font-mono font-semibold text-[#1d5e8a] tabular-nums">{handles.secondary.shortLabel}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-1 pt-1 sm:grid-cols-2">
                {pt === "P6" ? (
                  p6Scenarios.map((sc) => (
                    <div key={sc.id} className="flex items-center justify-between gap-2 rounded bg-[#f7faf8] px-2.5 py-1 tabular-nums">
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[#172822]">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: sc.caught ? "#15803d" : "#b91c1c" }} />
                        {sc.id} ({(sc.prob * 100).toFixed(0)}%)
                      </span>
                      <span className={`whitespace-nowrap font-semibold ${sc.caught ? "text-[#15803d]" : "text-[#b91c1c]"}`}>
                        {sc.caught ? "接上" : "错过"}
                      </span>
                    </div>
                  ))
                ) : evalOut.clockMarkers.length > 0 ? (
                  evalOut.clockMarkers.slice(0, 8).map((mk, i) => {
                    const isMain = mk.kind === "main_arr" || mk.kind === "main_dep";
                    const col = mk.kind === "main_arr" ? "#124f40" : mk.kind === "main_dep" ? "#1d5e8a" : "#b45309";
                    return (
                      <div key={i} className="flex items-center justify-between gap-2 rounded bg-[#f7faf8] px-2.5 py-1 tabular-nums">
                        <span className="inline-flex items-center gap-1.5 truncate font-medium text-[#172822]">
                          <span
                            className={`h-2 w-2 shrink-0 ${isMain ? "rounded-full" : "rotate-45 border border-[#b45309] bg-white"}`}
                            style={isMain ? { backgroundColor: col } : undefined}
                          />
                          {mk.label}
                        </span>
                        <span className="shrink-0 whitespace-nowrap font-mono text-[#4b6158]">{mk.minuteInCycle.toFixed(2)}m</span>
                      </div>
                    );
                  })
                ) : (
                  <p className="col-span-2 text-[#4b6158]">当前为单时段排班，请查看列车运行图。</p>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right Card: Bidirectional Headway Uniformity (hidden on P6!) + Transfer Catch Table & Fleet Step */}
        <div className="flex min-w-0 flex-col gap-4">
          {pt !== "P6" && evalOut.headwayStrip.length > 0 && (
            <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#172822]">正 / 返程发车均匀度</h3>
                <div className="relative">
                  <button
                    type="button"
                    aria-label="均匀度说明"
                    onClick={() => setShowCvTip((v) => !v)}
                    className="rounded p-0.5 text-[#4b6158] hover:bg-[#f4f6f4]"
                  >
                    <HelpCircle className="h-3.5 w-3.5" />
                  </button>
                  {showCvTip && (
                    <div className="absolute right-0 top-6 z-20 w-64 rounded-lg border border-[#ccd8d1] bg-white p-2.5 text-[11px] leading-relaxed text-[#2f453c] shadow-lg">
                      同样平均 5 分钟一班车，若变成「2 分 + 8 分」交替，乘客更容易落在长间隔里，平均多等约 36%。调整折返停留会改变返程发车间隔的均匀度。
                    </div>
                  )}
                </div>
              </div>
              <div className="space-y-3">
                <HeadwayStripBar title="正向 (+)" strip={evalOut.headwayStrip} cv={evalOut.cv} T={T} />
                {evalOut.headwayStripBwd && evalOut.headwayStripBwd.length > 0 && (
                  <HeadwayStripBar
                    title="返程 (-)"
                    strip={evalOut.headwayStripBwd}
                    cv={evalOut.cvBwd ?? 0}
                    T={T}
                  />
                )}
              </div>
            </div>
          )}

          {/* Transfer Matrix & Fleet Step (hidden on P7 where there is no transfer matrix) */}
          {(pt !== "P7" || fleetLoad !== null) && (
          <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
            <h3 className="mb-2 text-sm font-semibold text-[#172822]">
              {pt === "P6" ? "6 种晚点情景结果明细" : pt === "P7" ? "车底周转占用" : "换乘接续与车底占用"}
            </h3>
            {fleetLoad !== null && pt !== "P6" && (
              <div className="mb-3 rounded-lg bg-[#f4f6f4] p-2.5 text-xs">
                <div className="mb-1 flex flex-wrap justify-between gap-2 tabular-nums">
                  <span className="font-medium text-[#172822]">
                    整圈周转 / 间隔 = {fleetLoad.toFixed(2)} → 需配车 <b>{evalOut.fleetActive} 列</b>
                  </span>
                  {evalOut.fleetSlack !== undefined && (
                    <span className="text-[#124f40]">再慢 {evalOut.fleetSlack.toFixed(2)}m 就会多用 1 列</span>
                  )}
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#dce6e0]">
                  <div
                    className="h-full rounded-full bg-[#124f40] transition-all"
                    style={{ width: `${Math.min(100, (fleetLoad - Math.floor(fleetLoad - 1e-9)) * 100)}%` }}
                  />
                </div>
              </div>
            )}

            {evalOut.flows.length > 0 ? (
              <div className={pt === "P6" ? "overflow-x-auto" : "max-h-64 overflow-auto"}>
                <table className="w-full text-left text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-[#ccd8d1] text-[#4b6158]">
                      <th className="whitespace-nowrap py-1.5 pr-2">{pt === "P6" ? "A 车情景" : "换乘方向"}</th>
                      <th className="whitespace-nowrap py-1.5 pr-2 text-right">{pt === "P6" ? "候车 / B1 晚发" : "平均候车"}</th>
                      <th className="whitespace-nowrap py-1.5 text-right">接续</th>
                    </tr>
                  </thead>
                  <tbody>
                    {evalOut.flows.map((f, fIdx) => {
                      const p2Status =
                        f.meanWait <= 1.5
                          ? { text: "衔接顺畅", cls: "bg-[#e9f2ec] text-[#15803d]" }
                          : f.meanWait <= 4.0
                            ? { text: `需等 ${f.meanWait.toFixed(1)}m`, cls: "bg-amber-50 text-amber-800" }
                            : { text: "等待偏长", cls: "bg-red-50 text-red-700" };
                      const isP6Sel = pt === "P6" && fIdx === p6ActiveIdx;
                      return (
                        <tr
                          key={f.id}
                          onClick={
                            pt === "P6"
                              ? () => {
                                  onSelectP6Scenario(fIdx);
                                  onSeekTime(0);
                                }
                              : undefined
                          }
                          className={`border-b border-[#edf2ee] ${pt === "P6" ? "cursor-pointer hover:bg-[#f4f8f6]" : ""} ${
                            isP6Sel ? "bg-[#e9f2ec]/70" : ""
                          }`}
                        >
                          <td className="whitespace-nowrap py-1.5 pr-2 font-medium text-[#172822]">
                            {pt === "P6" ? f.id : `${f.hub} 站 ${f.from} → ${f.to}`}
                          </td>
                          <td className="whitespace-nowrap py-1.5 pr-2 text-right font-mono text-[#2f453c]">
                            {pt === "P6"
                              ? `${f.meanWait.toFixed(1)}m / 晚发 ${(f.margin ?? 0).toFixed(1)}m`
                              : f.meanWait < 90
                                ? `${f.meanWait.toFixed(2)}m`
                                : "未接上"}
                          </td>
                          <td className="whitespace-nowrap py-1.5 text-right">
                            {f.connected === undefined ? (
                              <span className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold ${p2Status.cls}`}>
                                {p2Status.text}
                              </span>
                            ) : f.connected ? (
                              <span className="inline-block whitespace-nowrap rounded bg-[#e9f2ec] px-1.5 py-0.5 text-[11px] font-semibold text-[#15803d]">
                                接上
                              </span>
                            ) : (
                              <span className="inline-block whitespace-nowrap rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-700">
                                错过
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-[#4b6158]">各区段乘客的候车与综合耗时见「分群体对照」。</p>
            )}
          </div>
          )}
        </div>
      </div>
    </div>
  );
};
