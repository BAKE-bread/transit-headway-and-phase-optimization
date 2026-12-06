import React, { useRef, useState } from "react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import { CLASS_STYLE } from "./SchematicView";
import { t } from "../locales";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  onDraftChange: (patch: Partial<DraftControls>, record?: boolean) => void;
}

export const ClockAndStripView: React.FC<Props> = ({ scenario, draft, evalOut, onDraftChange }) => {
  const dialRef = useRef<SVGSVGElement | null>(null);
  const [draggingDial, setDraggingDial] = useState(false);

  const T = Math.max(1, evalOut.cycleOrHorizon);
  const cx = 130;
  const cy = 130;
  const R = 94;

  const updatePhaseFromPointer = (clientX: number, clientY: number) => {
    if (!dialRef.current) return;
    const rect = dialRef.current.getBoundingClientRect();
    const dx = clientX - (rect.left + rect.width / 2);
    const dy = clientY - (rect.top + rect.height / 2);
    let ang = Math.atan2(dy, dx) + Math.PI / 2;
    if (ang < 0) ang += Math.PI * 2;
    const val = Math.round(((ang / (Math.PI * 2)) * T) * 4) / 4;
    if (scenario.meta.problem_type === "P2") onDraftChange({ mainPhase: val % T }, false);
    else if (scenario.meta.problem_type === "P3") onDraftChange({ offsetShort: val % T }, false);
    else if (scenario.meta.problem_type === "P6") onDraftChange({ plannedPhase: val % T }, false);
    else if (scenario.meta.problem_type === "P7") onDraftChange({ expressOffset: val % T }, false);
  };

  const fleetLoad = evalOut.turnaroundTime && evalOut.cycleOrHorizon > 0 ? evalOut.turnaroundTime / evalOut.cycleOrHorizon : null;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* V3 Clock-Face Phase Dial */}
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
        <h3 className="mb-1 text-sm font-semibold text-[#172822]">{t("views.clockTitle")}</h3>
        <p className="mb-3 text-xs text-[#4b6158]">周期 T = {T} min（圆周一圈为一个节拍周期，按住圆盘拖拽即可旋转相位）</p>
        <div className="flex flex-col items-center sm:flex-row sm:items-start sm:gap-5">
          <svg
            ref={dialRef}
            viewBox="0 0 260 260"
            className="h-56 w-56 shrink-0 cursor-grab select-none active:cursor-grabbing"
            onPointerDown={(e) => {
              (e.target as Element).setPointerCapture(e.pointerId);
              setDraggingDial(true);
              updatePhaseFromPointer(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (draggingDial) updatePhaseFromPointer(e.clientX, e.clientY);
            }}
            onPointerUp={() => setDraggingDial(false)}
          >
            <circle cx={cx} cy={cy} r={R} fill="#f7faf8" stroke="#124f40" strokeWidth={2.5} />
            <circle cx={cx} cy={cy} r={R - 22} fill="none" stroke="#dce6e0" strokeWidth={1} strokeDasharray="3 3" />
            {Array.from({ length: 12 }).map((_, i) => {
              const ang = (i / 12) * Math.PI * 2 - Math.PI / 2;
              const x1 = cx + (R - 6) * Math.cos(ang);
              const y1 = cy + (R - 6) * Math.sin(ang);
              const x2 = cx + R * Math.cos(ang);
              const y2 = cy + R * Math.sin(ang);
              const lx = cx + (R + 16) * Math.cos(ang);
              const ly = cy + (R + 16) * Math.sin(ang) + 3.5;
              const minute = Math.round(((i / 12) * T) * 10) / 10;
              return (
                <g key={i}>
                  <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#4b6158" strokeWidth={1.3} />
                  {i % 3 === 0 && (
                    <text x={lx} y={ly} textAnchor="middle" fontSize={10} fill="#4b6158" className="tabular-nums">
                      {minute}m
                    </text>
                  )}
                </g>
              );
            })}
            {evalOut.clockMarkers.map((mk, idx) => {
              const ang = (mk.minuteInCycle / T) * Math.PI * 2 - Math.PI / 2;
              const isMain = mk.kind === "main_arr" || mk.kind === "main_dep";
              const r = isMain ? R - 4 : R - 24;
              const x = cx + r * Math.cos(ang);
              const y = cy + r * Math.sin(ang);
              const col = isMain ? "#124f40" : "#b45309";
              return (
                <g key={`${mk.label}-${idx}`}>
                  <line x1={cx} y1={cy} x2={x} y2={y} stroke={col} strokeWidth={1.6} opacity={0.55} />
                  <circle cx={x} cy={y} r={5} fill={col} stroke="#fff" strokeWidth={1.4} />
                </g>
              );
            })}
            <circle cx={cx} cy={cy} r={4} fill="#172822" />
          </svg>

          <div className="mt-3 w-full space-y-1.5 text-xs sm:mt-0">
            {evalOut.clockMarkers.slice(0, 8).map((mk, i) => (
              <div key={i} className="flex items-center justify-between rounded bg-[#f4f6f4] px-2 py-1 tabular-nums">
                <span className="font-medium text-[#172822]">{mk.label}</span>
                <span className="text-[#4b6158]">{mk.minuteInCycle.toFixed(2)} min</span>
              </div>
            ))}
            {evalOut.clockMarkers.length === 0 && (
              <p className="text-[#4b6158]">当前非周期模式不使用固定周期时钟盘。</p>
            )}
          </div>
        </div>
      </div>

      {/* V4 Shared-Corridor Headway Strip + V5 Fleet Step & Transfer Matrix */}
      <div className="flex flex-col gap-4">
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#172822]">{t("views.stripTitle")}</h3>
            <span className="rounded bg-[#e9f2ec] px-2 py-0.5 text-xs font-semibold text-[#124f40] tabular-nums">
              CV = {evalOut.cv.toFixed(3)} · 1+CV² = {(1 + evalOut.cv * evalOut.cv).toFixed(3)}
            </span>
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
                    title={`${seg.patternId}: 间隔 ${seg.gap.toFixed(2)} min`}
                  >
                    {seg.gap.toFixed(1)}m
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-[#4b6158]">单发班次情景无共线段合成间隔条带。</p>
          )}
        </div>

        {/* V5 Transfer Matrix & Integer Fleet Step Bar */}
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
          <h3 className="mb-2 text-sm font-semibold text-[#172822]">{t("views.matrixTitle")}</h3>
          {fleetLoad !== null && (
            <div className="mb-3 rounded-lg bg-[#f4f6f4] p-2.5 text-xs">
              <div className="mb-1 flex justify-between tabular-nums">
                <span className="font-medium text-[#172822]">
                  车底阶跃进度：周转 / 间隔 = {fleetLoad.toFixed(2)} → 需 {evalOut.fleetActive} 列
                </span>
                {evalOut.fleetSlack !== undefined && (
                  <span className="text-[#124f40]">距增车余量 {evalOut.fleetSlack.toFixed(2)} min</span>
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
            <div className="max-h-44 overflow-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[#ccd8d1] text-[#4b6158]">
                    <th className="py-1">客流/情景</th>
                    <th className="py-1">方向</th>
                    <th className="py-1 text-right">等待 / 余量</th>
                    <th className="py-1 text-right">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {evalOut.flows.map((f) => (
                    <tr key={f.id} className="border-b border-[#edf2ee]">
                      <td className="py-1 font-medium text-[#172822]">{f.id}</td>
                      <td className="py-1 text-[#4b6158]">{f.hub} {f.from}→{f.to}</td>
                      <td className="py-1 text-right">{f.meanWait < 90 ? `${f.meanWait.toFixed(2)}m` : "滞留"}</td>
                      <td className="py-1 text-right">
                        {f.connected === undefined ? (
                          <span className={f.meanWait <= 2 ? "text-[#15803d]" : "text-[#b45309]"}>
                            最坏 {(f.maxWait ?? f.meanWait).toFixed(1)}m
                          </span>
                        ) : f.connected ? (
                          <span className="font-semibold text-[#15803d]">接上</span>
                        ) : (
                          <span className="font-semibold text-[#b91c1c]">错过</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-[#4b6158]">当前场景以 OD 分组评价为主，详见右侧“分群体得失对照”。</p>
          )}
        </div>
      </div>
    </div>
  );
};
