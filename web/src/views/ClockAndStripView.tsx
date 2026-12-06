import React, { useMemo, useRef, useState } from "react";
import { HelpCircle } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import { parseTime, posMod } from "../evaluator/core";
import { CLASS_STYLE } from "./SchematicView";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  onDraftChange: (patch: Partial<DraftControls>, record?: boolean) => void;
}

interface DialDragState {
  axis: "primary" | "secondary";
  startMin: number;
  baseVal: number;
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

export const ClockAndStripView: React.FC<Props> = ({ scenario, draft, evalOut, onDraftChange }) => {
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

  const p6PhaseBounds = useMemo(() => {
    const raw = (scenario.timetable.perturbation?.phases as (number | string)[] | undefined) ?? [1.5, 3];
    const nums = raw.map((v) => parseTime(v, 1.5));
    return { min: Math.min(...nums), max: Math.max(...nums) };
  }, [scenario]);

  const p6Scenarios = useMemo(() => {
    if (pt !== "P6") return [];
    const pert = scenario.timetable.perturbation ?? {};
    const walk = parseTime(pert.walk, 1.5);
    const ph = draft.plannedPhase ?? 1.5;
    const cap = draft.holdCap ?? 0;
    return ((pert.delay_scenarios as { delay: number | string; probability: number | string }[] | undefined) ?? []).map((sc, i) => {
      const delay = parseTime(sc.delay, 0);
      const prob = parseTime(sc.probability, 0);
      const ready = delay + walk;
      const caught = ready <= ph + cap + 1e-9;
      return { id: `晚点 ${delay}m`, delay, prob, ready, caught, idx: i };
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
    e.stopPropagation();
    dialRef.current?.setPointerCapture(e.pointerId);
    const startMin = pointerMinute(e.clientX, e.clientY);
    setDragState({ axis, startMin, baseVal });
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
        const clamped = Math.max(4, Math.min(14, snapH(dragState.baseVal + delta)));
        onDraftChange({ layoverEnd: clamped }, false);
      }
    } else if (pt === "P6") {
      if (dragState.axis === "primary") {
        const clamped = Math.max(p6PhaseBounds.min, Math.min(p6PhaseBounds.max, snapQ(dragState.baseVal + delta)));
        onDraftChange({ plannedPhase: clamped }, false);
      } else {
        const clamped = Math.max(0, Math.min(6, snapQ(dragState.baseVal + delta)));
        onDraftChange({ holdCap: clamped }, false);
      }
    } else if (pt === "P3") {
      onDraftChange({ offsetShort: snapQ(posMod(dragState.baseVal + delta, T)) }, false);
    } else if (pt === "P7") {
      onDraftChange({ expressOffset: snapH(posMod(dragState.baseVal + delta, T)) }, false);
    } else if (pt === "P4") {
      const clamped = Math.max(3, Math.min(15, snapH(dragState.baseVal + delta)));
      onDraftChange({ p4BranchLayovers: { ...(draft.p4BranchLayovers ?? {}), branch_secondary: clamped } }, false);
    }
  };

  const fleetLoad = evalOut.turnaroundTime && evalOut.cycleOrHorizon > 0 ? evalOut.turnaroundTime / evalOut.cycleOrHorizon : null;
  const extraWaitPct = evalOut.cv * evalOut.cv * 100;

  const handles = useMemo(() => {
    if (pt === "P2") {
      const fwdMk = evalOut.clockMarkers.find((m) => m.kind === "main_arr");
      const bwdMk = evalOut.clockMarkers.find((m) => m.kind === "main_dep");
      return {
        primary: {
          min: draft.mainPhase ?? fwdMk?.minuteInCycle ?? 0,
          baseVal: draft.mainPhase ?? 0,
          r: R,
          color: "#124f40",
          shortLabel: `A+ 相位 ${(draft.mainPhase ?? 0).toFixed(2)}m`,
        },
        secondary: {
          min: bwdMk?.minuteInCycle ?? posMod(draft.layoverEnd ?? 4, T),
          baseVal: draft.layoverEnd ?? 4,
          r: RInner,
          color: "#1d5e8a",
          shortLabel: `A- 折返 ${(draft.layoverEnd ?? 4).toFixed(1)}m`,
        },
      };
    }
    if (pt === "P6") {
      const ph = draft.plannedPhase ?? 1.5;
      const cap = draft.holdCap ?? 0;
      return {
        primary: {
          min: ph,
          baseVal: ph,
          r: R,
          color: "#1d5e8a",
          shortLabel: `计划发车 ${ph.toFixed(2)}m`,
        },
        secondary: {
          min: posMod(ph + cap, T),
          baseVal: cap,
          r: RMid,
          color: "#d97706",
          shortLabel: `等车上限 ${cap.toFixed(2)}m`,
        },
      };
    }
    if (pt === "P3") {
      return {
        primary: {
          min: draft.offsetShort ?? 0,
          baseVal: draft.offsetShort ?? 0,
          r: R,
          color: "#1d5e8a",
          shortLabel: `小交路偏移 ${(draft.offsetShort ?? 0).toFixed(1)}m`,
        },
        secondary: null,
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
  }, [pt, draft, evalOut.clockMarkers, T]);

  const dialHint =
    pt === "P2"
      ? "拖外圈绿点调 A+ 正向相位，拖内圈蓝点调 A- 终点折返"
      : pt === "P6"
        ? "拖外圈蓝点调计划发车，拖中圈橙点调等车上限（绿点=接上，红点=错过）"
        : pt === "P3"
          ? "拖动蓝色手柄调整小交路错位，让各班发车间隔尽量均匀"
          : pt === "P7"
            ? "拖动橙色手柄调整快车始发时刻"
            : "圆周一圈为一个发车周期";

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Interactive Dual-Axis Clock Dial (vertical stack prevents any legend clipping at all widths) */}
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
        <div className="mb-1 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#172822]">周期相位时钟盘</h3>
          <span className="rounded bg-[#f4f6f4] px-2 py-0.5 font-mono text-xs font-semibold text-[#124f40] tabular-nums">
            周期 {T} min
          </span>
        </div>
        <p className="mb-3 text-xs text-[#4b6158]">{dialHint}</p>

        <div className="flex flex-col items-center gap-3">
          <svg
            ref={dialRef}
            viewBox="0 0 280 280"
            className="h-60 w-60 shrink-0 select-none touch-none"
            onPointerMove={handleDialMove}
            onPointerUp={() => setDragState(null)}
            onPointerCancel={() => setDragState(null)}
          >
            {/* Outer & inner rings */}
            <circle cx={cx} cy={cy} r={R} fill="#f7faf8" stroke="#124f40" strokeWidth={2} />
            <circle cx={cx} cy={cy} r={pt === "P6" ? RMid : RInner} fill="none" stroke="#c8d9d0" strokeWidth={1.3} strokeDasharray="4 3" />

            {/* P6 shaded walk+catch window arcs */}
            {pt === "P6" && (
              <g>
                <path
                  d={describeArc(cx, cy, R - 8, 0, draft.plannedPhase ?? 1.5, T)}
                  fill="none"
                  stroke="#15803d"
                  strokeWidth={10}
                  opacity={0.22}
                />
                {(draft.holdCap ?? 0) > 0.01 && (
                  <path
                    d={describeArc(cx, cy, RMid, draft.plannedPhase ?? 1.5, draft.holdCap ?? 0, T)}
                    fill="none"
                    stroke="#d97706"
                    strokeWidth={10}
                    opacity={0.35}
                  />
                )}
              </g>
            )}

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
                      {minute}m
                    </text>
                  )}
                </g>
              );
            })}

            {/* P6 delay scenario arrival dots on inner ring */}
            {pt === "P6" &&
              p6Scenarios.map((sc) => {
                const pos = polarToXY(cx, cy, 52, sc.ready, T);
                const col = sc.caught ? "#15803d" : "#b91c1c";
                return (
                  <g key={sc.id}>
                    <line x1={cx} y1={cy} x2={pos.x} y2={pos.y} stroke={col} strokeWidth={1.1} opacity={0.3} />
                    <circle cx={pos.x} cy={pos.y} r={4.8} fill={col} stroke="#ffffff" strokeWidth={1.3} />
                    <text x={pos.x} y={pos.y - 8} textAnchor="middle" fontSize={8.5} fontWeight={700} fill={col}>
                      +{sc.delay}m
                    </text>
                  </g>
                );
              })}

            {/* Non-P6 reference markers */}
            {pt !== "P6" &&
              evalOut.clockMarkers.map((mk, idx) => {
                const isMain = mk.kind === "main_arr" || mk.kind === "main_dep";
                const r = mk.kind === "main_dep" && pt === "P2" ? RInner : isMain ? R - 10 : RInner - 16;
                const pos = polarToXY(cx, cy, r, mk.minuteInCycle, T);
                const col = mk.kind === "main_arr" ? "#124f40" : mk.kind === "main_dep" ? "#1d5e8a" : "#b45309";
                return (
                  <g key={`${mk.label}-${idx}`}>
                    <line x1={cx} y1={cy} x2={pos.x} y2={pos.y} stroke={col} strokeWidth={1.4} opacity={0.45} />
                    <circle cx={pos.x} cy={pos.y} r={4.5} fill={col} stroke="#ffffff" strokeWidth={1.2} />
                  </g>
                );
              })}

            {/* Draggable Primary Handle */}
            {handles.primary && (() => {
              const pos = polarToXY(cx, cy, handles.primary.r, handles.primary.min, T);
              return (
                <g
                  className="cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => beginDialDrag(e, "primary", handles.primary!.baseVal)}
                >
                  <line x1={cx} y1={cy} x2={pos.x} y2={pos.y} stroke={handles.primary.color} strokeWidth={2.4} />
                  <circle cx={pos.x} cy={pos.y} r={14} fill="transparent" />
                  <circle cx={pos.x} cy={pos.y} r={9.5} fill={handles.primary.color} stroke="#ffffff" strokeWidth={2.4} />
                  <circle cx={pos.x} cy={pos.y} r={3} fill="#ffffff" />
                </g>
              );
            })()}

            {/* Draggable Secondary Handle (radially separated, never collides!) */}
            {handles.secondary && (() => {
              const pos = polarToXY(cx, cy, handles.secondary.r, handles.secondary.min, T);
              return (
                <g
                  className="cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => beginDialDrag(e, "secondary", handles.secondary!.baseVal)}
                >
                  <line x1={cx} y1={cy} x2={pos.x} y2={pos.y} stroke={handles.secondary.color} strokeWidth={2.2} strokeDasharray="4 2" />
                  <circle cx={pos.x} cy={pos.y} r={14} fill="transparent" />
                  <circle cx={pos.x} cy={pos.y} r={8.5} fill={handles.secondary.color} stroke="#ffffff" strokeWidth={2.2} />
                  <circle cx={pos.x} cy={pos.y} r={2.6} fill="#ffffff" />
                </g>
              );
            })()}

            <circle cx={cx} cy={cy} r={4} fill="#172822" />
          </svg>

          {/* Full-width Clean Legend & Readout Grid */}
          <div className="w-full space-y-1.5 text-xs">
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {handles.primary && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#dce6e0] bg-[#f4f8f6] px-2.5 py-1.5">
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold text-[#172822]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: handles.primary.color }} />
                    外圈手柄
                  </span>
                  <span className="whitespace-nowrap font-mono font-semibold text-[#124f40] tabular-nums">{handles.primary.shortLabel}</span>
                </div>
              )}
              {handles.secondary && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#dce6e0] bg-[#f4f8f6] px-2.5 py-1.5">
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold text-[#172822]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: handles.secondary.color }} />
                    内圈手柄
                  </span>
                  <span className="whitespace-nowrap font-mono font-semibold text-[#1d5e8a] tabular-nums">{handles.secondary.shortLabel}</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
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
                  const col = mk.kind === "main_arr" ? "#124f40" : mk.kind === "main_dep" ? "#1d5e8a" : "#b45309";
                  return (
                    <div key={i} className="flex items-center justify-between gap-2 rounded bg-[#f7faf8] px-2.5 py-1 tabular-nums">
                      <span className="inline-flex items-center gap-1.5 truncate font-medium text-[#172822]">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: col }} />
                        {mk.label}
                      </span>
                      <span className="shrink-0 whitespace-nowrap font-mono text-[#4b6158]">{mk.minuteInCycle.toFixed(2)}m</span>
                    </div>
                  );
                })
              ) : (
                <p className="col-span-2 text-[#4b6158]">当前为单时段非周期排班，请查看列车运行图。</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Headway Uniformity Strip + Transfer Catch Table & Fleet Step */}
      <div className="flex flex-col gap-4">
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#172822]">发车间隔均匀度</h3>
            <div className="relative flex items-center gap-1.5">
              <span
                className={`rounded px-2 py-0.5 text-xs font-semibold tabular-nums ${
                  extraWaitPct < 1 ? "bg-[#e9f2ec] text-[#124f40]" : extraWaitPct < 10 ? "bg-amber-50 text-amber-800" : "bg-red-50 text-red-700"
                }`}
              >
                {extraWaitPct < 0.1 ? "完全均匀（无额外等待）" : `发车不均多等 +${extraWaitPct.toFixed(1)}%`}
              </span>
              <button
                type="button"
                aria-label="均匀度说明"
                onClick={() => setShowCvTip((v) => !v)}
                className="rounded p-0.5 text-[#4b6158] hover:bg-[#f4f6f4]"
              >
                <HelpCircle className="h-3.5 w-3.5" />
              </button>
              {showCvTip && (
                <div className="absolute right-0 top-7 z-20 w-64 rounded-lg border border-[#ccd8d1] bg-white p-2.5 text-[11px] leading-relaxed text-[#2f453c] shadow-lg">
                  同样平均 5 分钟一班车，如果变成“2 分 + 8 分”交替，大部分乘客会落在长间隔里，平均多等约 36%。数学上用间隔变异系数 CV 衡量，等待放大倍数为 1 + CV²（当前 CV = {evalOut.cv.toFixed(3)}）。
                </div>
              )}
            </div>
          </div>
          {evalOut.headwayStrip.length > 0 ? (
            <div className="flex h-11 w-full overflow-hidden rounded-lg border border-[#ccd8d1]">
              {evalOut.headwayStrip.map((seg, idx) => {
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
          ) : (
            <p className="text-xs text-[#4b6158]">当前为单次衔接场景，发车间隔固定为 {T} min。</p>
          )}
        </div>

        {/* Transfer Matrix & Fleet Step */}
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
          <h3 className="mb-2 text-sm font-semibold text-[#172822]">换乘接续与车底占用</h3>
          {fleetLoad !== null && (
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
            <div className="max-h-56 overflow-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[#ccd8d1] text-[#4b6158]">
                    <th className="py-1.5 pr-2">换乘方向</th>
                    <th className="py-1.5 pr-2 text-right">{pt === "P6" ? "候车 / 晚发" : "平均候车"}</th>
                    <th className="py-1.5 text-right">接续状态</th>
                  </tr>
                </thead>
                <tbody>
                  {evalOut.flows.map((f) => {
                    const p2Status =
                      f.meanWait <= 1.5
                        ? { text: "衔接顺畅", cls: "bg-[#e9f2ec] text-[#15803d]" }
                        : f.meanWait <= 4.0
                          ? { text: `需等 ${f.meanWait.toFixed(1)}m`, cls: "bg-amber-50 text-amber-800" }
                          : { text: "等待偏长", cls: "bg-red-50 text-red-700" };
                    return (
                      <tr key={f.id} className="border-b border-[#edf2ee]">
                        <td className="py-1.5 pr-2 font-medium text-[#172822]">
                          {pt === "P6" ? f.id.replace("Δ=", "晚点 ") : `${f.hub} 站 ${f.from} → ${f.to}`}
                        </td>
                        <td className="py-1.5 pr-2 text-right font-mono text-[#2f453c]">
                          {pt === "P6"
                            ? `${f.meanWait.toFixed(1)}m / 晚发 ${(f.margin ?? 0).toFixed(1)}m`
                            : f.meanWait < 90
                              ? `${f.meanWait.toFixed(2)}m`
                              : "未接上"}
                        </td>
                        <td className="py-1.5 text-right">
                          {f.connected === undefined ? (
                            <span className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold ${p2Status.cls}`}>
                              {p2Status.text}
                            </span>
                          ) : f.connected ? (
                            <span className="inline-block rounded bg-[#e9f2ec] px-1.5 py-0.5 text-[11px] font-semibold text-[#15803d]">
                              接上
                            </span>
                          ) : (
                            <span className="inline-block rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-700">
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
            <p className="text-xs text-[#4b6158]">各区段乘客的候车变化见右侧“分群体对照”。</p>
          )}
        </div>
      </div>
    </div>
  );
};
