import React, { useMemo } from "react";
import type { EvalOutput, OperatingScenario } from "../evaluator/types";
import { t } from "../locales";

export const CLASS_STYLE: Record<string, { color: string; dash: string; label: string }> = {
  full: { color: "#124f40", dash: "", label: "全程 / 主线" },
  local: { color: "#124f40", dash: "", label: "慢车（站站停）" },
  branch_primary: { color: "#124f40", dash: "", label: "主支全程" },
  short_turn: { color: "#1d5e8a", dash: "9 4", label: "小交路" },
  branch_secondary: { color: "#1d5e8a", dash: "9 4", label: "辅支全程" },
  trunk_core_short: { color: "#b45309", dash: "4 3", label: "干线核心小交路" },
  express: { color: "#b45309", dash: "4 3", label: "跨站快车" },
  junction_turnback: { color: "#6d3b47", dash: "8 3 2 3", label: "分叉站区间车" },
  branch_shuttle: { color: "#b91c1c", dash: "8 3 2 3", label: "辅支穿梭车" },
};

interface Props {
  scenario: OperatingScenario;
  evalOut: EvalOutput;
  simTime: number;
}

export const SchematicView: React.FC<Props> = ({ scenario, evalOut, simTime }) => {
  const infra = scenario.infrastructure;
  const W = 820;
  const H = infra.topology_type === "y_branch" ? 230 : 175;

  // Compute clean station 2D coordinates for linear / turnback / y_branch / overtaking / single_station
  const coords = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const sts = infra.stations;
    if (infra.topology_type === "y_branch") {
      // S0..S10 trunk, S11..S15 upper branch, S16..S20 lower branch
      const jIdx = sts.findIndex((s) => s.roles.includes("junction"));
      const trunkCount = jIdx >= 0 ? jIdx + 1 : 11;
      const midY = 115;
      const padL = 42;
      const jX = 480;
      for (let i = 0; i < trunkCount; i++) {
        const x = padL + (i / Math.max(1, trunkCount - 1)) * (jX - padL);
        map.set(sts[i].id, { x, y: midY });
      }
      const rest = sts.slice(trunkCount);
      const half = Math.ceil(rest.length / 2);
      const b1 = rest.slice(0, half);
      const b2 = rest.slice(half);
      b1.forEach((s, i) => {
        const frac = (i + 1) / Math.max(1, b1.length);
        map.set(s.id, { x: jX + frac * (W - 42 - jX), y: midY - 62 * Math.min(1, frac * 1.4) });
      });
      b2.forEach((s, i) => {
        const frac = (i + 1) / Math.max(1, b2.length);
        map.set(s.id, { x: jX + frac * (W - 42 - jX), y: midY + 62 * Math.min(1, frac * 1.4) });
      });
    } else if (infra.topology_type === "single_station") {
      map.set("S0", { x: 240, y: 92 });
      map.set("S1", { x: 420, y: 92 });
      map.set("S2", { x: 600, y: 92 });
    } else {
      const n = sts.length;
      const padL = 42;
      const span = W - 84;
      sts.forEach((s, i) => {
        map.set(s.id, { x: n > 1 ? padL + (i / (n - 1)) * span : W / 2, y: 92 });
      });
    }
    return map;
  }, [infra]);

  // Interpolate active train positions at current periodic/aperiodic simTime
  const activeTrains = useMemo(() => {
    const T = Math.max(1, evalOut.cycleOrHorizon);
    const out: { id: string; x: number; y: number; color: string; dir: "+" | "-"; label: string }[] = [];
    for (const run of evalOut.trainRuns) {
      if (run.points.length < 2) continue;
      // Check run shifted by 0 or -T so periodic cycle wraps smoothly
      const shifts = scenario.timetable.mode === "periodic" ? [-T, 0, T] : [0];
      for (const sh of shifts) {
        const t = simTime - sh;
        const first = run.points[0];
        const last = run.points[run.points.length - 1];
        if (t < first.departure || t > last.arrival) continue;
        for (let i = 0; i < run.points.length - 1; i++) {
          const a = run.points[i];
          const b = run.points[i + 1];
          if (t >= a.arrival && t <= b.arrival) {
            const pa = coords.get(a.station);
            const pb = coords.get(b.station);
            if (!pa || !pb) break;
            const frac = t <= a.departure ? 0 : (t - a.departure) / Math.max(0.01, b.arrival - a.departure);
            const offsetY = run.direction === "+" ? -6 : 6;
            const style = CLASS_STYLE[run.serviceClass] ?? CLASS_STYLE.full;
            out.push({
              id: `${run.id}_${sh}`,
              x: pa.x + frac * (pb.x - pa.x),
              y: pa.y + frac * (pb.y - pa.y) + offsetY,
              color: style.color,
              dir: run.direction,
              label: run.direction,
            });
            break;
          }
        }
      }
    }
    return out;
  }, [evalOut, simTime, coords, scenario.timetable.mode]);

  // Visual passenger dot queues per station (count & color reflect current wait pressure)
  const waitRatio = Math.min(1, evalOut.meanWait / Math.max(4, evalOut.cycleOrHorizon * 0.45));
  const dotColor = waitRatio < 0.35 ? "#15803d" : waitRatio < 0.65 ? "#d97706" : "#b91c1c";
  const dotCount = Math.max(1, Math.min(7, Math.round(1 + waitRatio * 6)));

  return (
    <div className="rounded-xl border border-[#ccd8d1] bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[#172822]">{t("views.schematicTitle")}</h3>
        <div className="flex flex-wrap items-center gap-3 text-xs text-[#4b6158]">
          <span className="tabular-nums font-medium">t = {simTime.toFixed(1)} min</span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: dotColor }} />
            站台候车压力
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full select-none"
        role="img"
        aria-label={t("views.schematicTitle")}
      >
        {/* Segments */}
        {infra.segments.map((seg) => {
          const p1 = coords.get(seg.from);
          const p2 = coords.get(seg.to);
          if (!p1 || !p2) return null;
          return (
            <line
              key={`${seg.from}-${seg.to}`}
              x1={p1.x}
              y1={p1.y}
              x2={p2.x}
              y2={p2.y}
              stroke="#124f40"
              strokeWidth={4}
              strokeLinecap="round"
              opacity={0.75}
            />
          );
        })}

        {/* Single-station track stub */}
        {infra.topology_type === "single_station" && (
          <g>
            <line x1={180} y1={92} x2={660} y2={92} stroke="#124f40" strokeWidth={4} opacity={0.75} />
            {scenario.meta.problem_type === "P6" && (
              <line x1={420} y1={28} x2={420} y2={152} stroke="#1d5e8a" strokeWidth={3.5} strokeDasharray="7 4" />
            )}
          </g>
        )}

        {/* External transfer line stubs at hubs */}
        {(infra.external_lines ?? []).map((ext) => {
          const hubs = Array.from(new Set((ext.hub_calls ?? ext.last_departures ?? []).map((c) => c.station)));
          return hubs.map((hb) => {
            const p = coords.get(hb);
            if (!p) return null;
            return (
              <g key={`${ext.id}-${hb}`}>
                <line x1={p.x} y1={p.y - 46} x2={p.x} y2={p.y + 46} stroke="#1d5e8a" strokeWidth={2.5} strokeDasharray="6 4" opacity={0.7} />
                <text x={p.x + 6} y={p.y - 36} fontSize={11} fontWeight={700} fill="#1d5e8a">
                  {ext.id}
                </text>
              </g>
            );
          });
        })}

        {/* Stations & role markers + passenger dots */}
        {infra.stations.map((st, idx) => {
          const p = coords.get(st.id);
          if (!p) return null;
          const isHub = st.roles.includes("hub");
          const isJunc = st.roles.includes("junction");
          const isTb = st.roles.includes("turnback");
          const isOv = st.roles.includes("overtaking");
          const isTerm = st.roles.includes("terminal");
          const showLabel = isTerm || isHub || isJunc || isTb || isOv || idx % 2 === 0;
          const showDots = isHub || isJunc || isTb || idx === 0 || idx === Math.floor(infra.stations.length / 3);
          return (
            <g key={st.id}>
              {isOv && (
                <path
                  d={`M ${p.x - 16} ${p.y} Q ${p.x} ${p.y - 18} ${p.x + 16} ${p.y}`}
                  fill="none"
                  stroke="#b45309"
                  strokeWidth={2}
                />
              )}
              {isTb && (
                <rect x={p.x - 9} y={p.y - 9} width={18} height={18} rx={3} fill="none" stroke="#1d5e8a" strokeWidth={1.8} />
              )}
              <circle
                cx={p.x}
                cy={p.y}
                r={isJunc || isHub ? 6.5 : isTerm ? 5.5 : 4}
                fill={isJunc ? "#fef3c7" : "#ffffff"}
                stroke={isJunc ? "#b45309" : isHub ? "#124f40" : "#2f4f44"}
                strokeWidth={isHub || isJunc ? 2.6 : 1.8}
              />
              {showLabel && (
                <text
                  x={p.x}
                  y={p.y + (infra.topology_type === "y_branch" && p.y < 115 ? -13 : 20)}
                  textAnchor="middle"
                  fontSize={10.5}
                  fontWeight={isHub || isJunc || isTb ? 700 : 500}
                  fill="#172822"
                >
                  {st.id}
                </text>
              )}
              {showDots && (
                <g>
                  {Array.from({ length: dotCount }).map((_, di) => (
                    <circle
                      key={di}
                      cx={p.x - ((dotCount - 1) * 4.5) / 2 + di * 4.5}
                      cy={p.y - 15 - (isOv ? 8 : 0)}
                      r={2.1}
                      fill={dotColor}
                      opacity={0.85}
                    />
                  ))}
                </g>
              )}
            </g>
          );
        })}

        {/* Animated trains */}
        {activeTrains.map((tr) => (
          <g key={tr.id} transform={`translate(${tr.x}, ${tr.y})`}>
            <rect x={-7} y={-4} width={14} height={8} rx={2.5} fill={tr.color} stroke="#ffffff" strokeWidth={1.2} />
          </g>
        ))}
      </svg>
    </div>
  );
};
