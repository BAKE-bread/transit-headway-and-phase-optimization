import React, { useMemo } from "react";
import type { EvalOutput, OperatingScenario } from "../evaluator/types";

export const CLASS_STYLE: Record<string, { color: string; dash: string; label: string }> = {
  full: { color: "#124f40", dash: "", label: "全程车" },
  local: { color: "#124f40", dash: "", label: "站站停慢车" },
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
  onSeekTime: (t: number) => void;
}

export const SchematicView: React.FC<Props> = ({ scenario, evalOut, simTime, onSeekTime }) => {
  const infra = scenario.infrastructure;
  const pt = scenario.meta.problem_type;
  const W = 820;
  const H = infra.topology_type === "y_branch" ? 236 : 184;

  // Compute clean station 2D coordinates
  const coords = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const sts = infra.stations;
    if (infra.topology_type === "y_branch") {
      const jIdx = sts.findIndex((s) => s.roles.includes("junction"));
      const trunkCount = jIdx >= 0 ? jIdx + 1 : 11;
      const midY = 118;
      const padL = 44;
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
        map.set(s.id, { x: jX + frac * (W - 44 - jX), y: midY - 64 * Math.min(1, frac * 1.4) });
      });
      b2.forEach((s, i) => {
        const frac = (i + 1) / Math.max(1, b2.length);
        map.set(s.id, { x: jX + frac * (W - 44 - jX), y: midY + 64 * Math.min(1, frac * 1.4) });
      });
    } else if (infra.topology_type === "single_station") {
      map.set("S0", { x: 180, y: 102 });
      map.set("S1", { x: 410, y: 102 });
      map.set("S2", { x: 640, y: 102 });
    } else {
      const n = sts.length;
      const padL = 44;
      const span = W - 88;
      sts.forEach((s, i) => {
        map.set(s.id, { x: n > 1 ? padL + (i / (n - 1)) * span : W / 2, y: 102 });
      });
    }
    return map;
  }, [infra]);

  // Pre-index all station arrival/departure intervals for dynamic queue calculation
  const stationPassages = useMemo(() => {
    const map = new Map<string, { arr: number; dep: number }[]>();
    for (const run of evalOut.trainRuns) {
      for (const p of run.points) {
        const list = map.get(p.station) ?? [];
        list.push({ arr: p.arrival, dep: p.departure });
        map.set(p.station, list);
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.dep - b.dep);
    }
    return map;
  }, [evalOut.trainRuns]);

  // Current instantaneous arrival intensity factor (for P0/P1 time-varying peak ramp)
  const peakRateMax = useMemo(() => {
    const prof = evalOut.demandProfile;
    if (!prof || prof.length === 0) return 1;
    return Math.max(1, ...prof.map((b) => b.rate));
  }, [evalOut.demandProfile]);

  const currentDemandFactor = useMemo(() => {
    const prof = evalOut.demandProfile;
    if (!prof || prof.length === 0) return 1;
    const hit = prof.find((b) => simTime >= b.tStart && simTime <= b.tEnd);
    return hit ? hit.rate / peakRateMax : 0.25;
  }, [evalOut.demandProfile, simTime, peakRateMax]);

  // Compute continuous train positions across the full playbackWindow (zero mid-route vanishing)
  const activeTrains = useMemo(() => {
    const out: { id: string; x: number; y: number; color: string; dir: "+" | "-" }[] = [];
    for (const run of evalOut.trainRuns) {
      if (run.points.length < 2) continue;
      const first = run.points[0];
      const last = run.points[run.points.length - 1];
      if (simTime < first.arrival || simTime > last.departure) continue;
      for (let i = 0; i < run.points.length - 1; i++) {
        const a = run.points[i];
        const b = run.points[i + 1];
        if (simTime >= a.arrival && simTime <= b.arrival) {
          const pa = coords.get(a.station);
          const pb = coords.get(b.station);
          if (!pa || !pb) break;
          const frac = simTime <= a.departure ? 0 : (simTime - a.departure) / Math.max(0.01, b.arrival - a.departure);
          const offsetY = run.direction === "+" ? -7 : 7;
          const style = CLASS_STYLE[run.serviceClass] ?? CLASS_STYLE.full;
          out.push({
            id: run.id,
            x: pa.x + frac * (pb.x - pa.x),
            y: pa.y + frac * (pb.y - pa.y) + offsetY,
            color: style.color,
            dir: run.direction,
          });
          break;
        }
      }
    }
    return out;
  }, [evalOut.trainRuns, simTime, coords]);

  // Compute live per-station waiting queue count & color at current simTime
  const stationQueue = (stId: string): { count: number; color: string; elapsed: number } => {
    const passages = stationPassages.get(stId) ?? [];
    let lastDep = -Infinity;
    let trainAtPlatform = false;
    for (const ps of passages) {
      if (simTime >= ps.arr - 0.15 && simTime <= ps.dep + 0.1) {
        trainAtPlatform = true;
        break;
      }
      if (ps.dep <= simTime) {
        lastDep = ps.dep;
      } else {
        break;
      }
    }
    if (trainAtPlatform) return { count: 0, color: "#15803d", elapsed: 0 };

    // Before first recorded train at this station, treat queue as accumulating from t=0 (or previous cycle)
    const elapsed = lastDep === -Infinity ? Math.min(simTime, evalOut.cycleOrHorizon) : Math.max(0, simTime - lastDep);
    const stRate = evalOut.stationDemandRates?.[stId] ?? 1.0;
    const rateFactor = evalOut.demandProfile ? currentDemandFactor * 1.45 : Math.min(1.6, Math.max(0.55, stRate));
    // Normalize pressure against typical comfortable headway (~6–8 min)
    const refGap = pt === "P0" || pt === "P1" ? 6.5 : Math.max(5.5, Math.min(12, evalOut.cycleOrHorizon * 0.75));
    const pressure = Math.min(1.3, (elapsed / refGap) * rateFactor);

    const count = elapsed < 0.35 ? 0 : Math.max(1, Math.min(8, Math.round(pressure * 6.5)));
    const color = pressure < 0.38 ? "#15803d" : pressure < 0.72 ? "#d97706" : "#b91c1c";
    return { count, color, elapsed };
  };

  // Visual stations list (include virtual S1 for single_station P0)
  const displayStations = useMemo(() => {
    if (infra.topology_type === "single_station") {
      return [
        { id: "S0", roles: ["entry"], label: "进站区间" },
        { id: "S1", roles: ["hub"], label: "S1 候车站台" },
        { id: "S2", roles: ["exit"], label: "出站区间" },
      ];
    }
    return infra.stations.map((s) => ({ id: s.id, roles: s.roles, label: s.id }));
  }, [infra]);

  const maxT = Math.max(10, evalOut.playbackWindow);

  return (
    <div className="rounded-xl border border-[#ccd8d1] bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold text-[#172822]">线路实时运行</h3>
          <span className="rounded bg-[#f4f6f4] px-2 py-0.5 font-mono text-xs font-semibold text-[#124f40] tabular-nums">
            {simTime.toFixed(1)} / {maxT.toFixed(0)} min
          </span>
          {evalOut.demandProfile && (
            <span
              className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                currentDemandFactor >= 0.7
                  ? "bg-red-50 text-red-700"
                  : currentDemandFactor >= 0.4
                    ? "bg-amber-50 text-amber-800"
                    : "bg-[#e9f2ec] text-[#124f40]"
              }`}
            >
              {currentDemandFactor >= 0.7 ? "高峰客流" : currentDemandFactor >= 0.4 ? "客流攀升" : "平峰客流"}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#4b6158]">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-[#15803d]" />
            候车少
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-[#d97706]" />
            候车增加
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-[#b91c1c]" />
            站台积压
          </span>
        </div>
      </div>

      {/* Scrubbable playback progress bar */}
      <div className="mb-2 flex items-center gap-2">
        <input
          type="range"
          aria-label="播放时刻进度"
          min={0}
          max={maxT}
          step={0.5}
          value={Math.min(maxT, simTime)}
          onChange={(e) => onSeekTime(Number(e.target.value))}
          className="h-1.5 w-full cursor-pointer accent-[#124f40]"
        />
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full select-none"
        role="img"
        aria-label="线路实时运行示意图"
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
              opacity={0.7}
            />
          );
        })}

        {/* Single-station track stub */}
        {infra.topology_type === "single_station" && (
          <g>
            <line x1={140} y1={102} x2={680} y2={102} stroke="#124f40" strokeWidth={4} opacity={0.75} />
            <rect x={356} y={114} width={108} height={18} rx={4} fill="#e9f2ec" stroke="#124f40" strokeWidth={1} />
            <text x={410} y={126} textAnchor="middle" fontSize={10} fontWeight={600} fill="#124f40">
              站台候车区
            </text>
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
                <line x1={p.x} y1={p.y - 48} x2={p.x} y2={p.y + 48} stroke="#1d5e8a" strokeWidth={2.5} strokeDasharray="6 4" opacity={0.7} />
                <text x={p.x + 7} y={p.y - 38} fontSize={11} fontWeight={700} fill="#1d5e8a">
                  {ext.id} 线
                </text>
              </g>
            );
          });
        })}

        {/* Stations & live dynamic waiting dots */}
        {displayStations.map((st, idx) => {
          const p = coords.get(st.id);
          if (!p) return null;
          const isHub = st.roles.includes("hub");
          const isJunc = st.roles.includes("junction");
          const isTb = st.roles.includes("turnback");
          const isOv = st.roles.includes("overtaking");
          const isTerm = st.roles.includes("terminal");
          const isSingleCenter = infra.topology_type === "single_station" && st.id === "S1";
          const showLabel = isSingleCenter || isTerm || isHub || isJunc || isTb || isOv || (infra.topology_type !== "single_station" && idx % 2 === 0);
          const showDots =
            isSingleCenter ||
            (infra.topology_type !== "single_station" &&
              (isHub || isJunc || isTb || idx === 0 || idx === Math.floor(displayStations.length / 3) || idx === Math.floor((displayStations.length * 2) / 3)));
          const q = showDots ? stationQueue(st.id) : null;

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
              {infra.topology_type !== "single_station" || isSingleCenter ? (
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isJunc || isHub ? 6.5 : isTerm ? 5.5 : 4}
                  fill={isJunc ? "#fef3c7" : "#ffffff"}
                  stroke={isJunc ? "#b45309" : isHub ? "#124f40" : "#2f4f44"}
                  strokeWidth={isHub || isJunc ? 2.6 : 1.8}
                />
              ) : null}
              {showLabel && (
                <text
                  x={p.x}
                  y={p.y + (isSingleCenter ? 46 : infra.topology_type === "y_branch" && p.y < 118 ? -14 : 22)}
                  textAnchor="middle"
                  fontSize={10.5}
                  fontWeight={isHub || isJunc || isTb ? 700 : 500}
                  fill="#172822"
                >
                  {st.label}
                </text>
              )}
              {q && q.count > 0 && (
                <g>
                  {Array.from({ length: q.count }).map((_, di) => {
                    const row = di < 4 ? 0 : 1;
                    const inRow = row === 0 ? Math.min(4, q.count) : q.count - 4;
                    const colIdx = di % 4;
                    const spacing = isSingleCenter ? 8 : 5.5;
                    const r = isSingleCenter ? 3.5 : 2.4;
                    const baseY = p.y - (isOv ? 26 : 18) - row * (isSingleCenter ? 9 : 6.5);
                    return (
                      <circle
                        key={di}
                        cx={p.x - ((inRow - 1) * spacing) / 2 + colIdx * spacing}
                        cy={baseY}
                        r={r}
                        fill={q.color}
                      />
                    );
                  })}
                </g>
              )}
            </g>
          );
        })}

        {/* Animated trains with direction chevron */}
        {activeTrains.map((tr) => (
          <g key={tr.id} transform={`translate(${tr.x}, ${tr.y})`}>
            <rect x={-9} y={-5} width={18} height={10} rx={3} fill={tr.color} stroke="#ffffff" strokeWidth={1.3} />
            <path
              d={tr.dir === "+" ? "M -2 -2.2 L 3 0 L -2 2.2 Z" : "M 2 -2.2 L -3 0 L 2 2.2 Z"}
              fill="#ffffff"
              opacity={0.9}
            />
          </g>
        ))}
      </svg>
    </div>
  );
};
