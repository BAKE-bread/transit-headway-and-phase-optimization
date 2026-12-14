import React, { useMemo } from "react";
import type { EvalOutput, OperatingScenario } from "../evaluator/types";
import { formatClockTime } from "../evaluator/core";

export const CLASS_STYLE: Record<string, { color: string; colorBwd: string; dash: string; label: string }> = {
  full: { color: "#124f40", colorBwd: "#3b8272", dash: "", label: "全程车" },
  local: { color: "#124f40", colorBwd: "#3b8272", dash: "", label: "站站停慢车" },
  branch_primary: { color: "#124f40", colorBwd: "#3b8272", dash: "", label: "主支全程" },
  short_turn: { color: "#1d5e8a", colorBwd: "#4b8ab5", dash: "9 4", label: "小交路" },
  branch_secondary: { color: "#1d5e8a", colorBwd: "#4b8ab5", dash: "9 4", label: "辅支全程" },
  trunk_core_short: { color: "#b45309", colorBwd: "#d97706", dash: "4 3", label: "干线核心小交路" },
  express: { color: "#b45309", colorBwd: "#d97706", dash: "4 3", label: "跨站快车" },
  junction_turnback: { color: "#6d3b47", colorBwd: "#9a5b6a", dash: "8 3 2 3", label: "分叉站区间车" },
  branch_shuttle: { color: "#b91c1c", colorBwd: "#dc4c4c", dash: "8 3 2 3", label: "辅支穿梭车" },
};

interface Props {
  scenario: OperatingScenario;
  evalOut: EvalOutput;
  simTime: number;
  onSeekTime: (t: number) => void;
  onPauseForScrub: () => void;
  fillHeight?: boolean;
}

/** Exact piecewise integral of arrival rate over [tFrom, tTo] (strictly non-decreasing, conserves passengers). */
function integrateArrivals(
  blocks: { tStart: number; tEnd: number; rate: number }[],
  tFrom: number,
  tTo: number,
): number {
  if (tTo <= tFrom) return 0;
  let sum = 0;
  for (const b of blocks) {
    const lo = Math.max(tFrom, b.tStart);
    const hi = Math.min(tTo, b.tEnd);
    if (hi > lo) sum += (hi - lo) * b.rate;
  }
  return sum;
}

export const SchematicView: React.FC<Props> = ({
  scenario,
  evalOut,
  simTime,
  onSeekTime,
  onPauseForScrub,
  fillHeight = false,
}) => {
  const infra = scenario.infrastructure;
  const pt = scenario.meta.problem_type;
  const W = 820;
  const H = infra.topology_type === "y_branch" ? 248 : 206;

  // Clean station 2D coordinates
  const coords = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const sts = infra.stations;
    if (infra.topology_type === "y_branch") {
      const jIdx = sts.findIndex((s) => s.roles.includes("junction"));
      const trunkCount = jIdx >= 0 ? jIdx + 1 : 11;
      const midY = 124;
      const padL = 44;
      const jX = 478;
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
        map.set(s.id, { x: jX + frac * (W - 44 - jX), y: midY - 62 * Math.min(1, frac * 1.4) });
      });
      b2.forEach((s, i) => {
        const frac = (i + 1) / Math.max(1, b2.length);
        map.set(s.id, { x: jX + frac * (W - 44 - jX), y: midY + 62 * Math.min(1, frac * 1.4) });
      });
    } else if (infra.topology_type === "single_station") {
      map.set("S0", { x: 180, y: 100 });
      map.set("S1", { x: 410, y: 100 });
      map.set("S2", { x: 640, y: 100 });
    } else {
      const n = sts.length;
      const padL = 44;
      const span = W - 88;
      sts.forEach((s, i) => {
        map.set(s.id, { x: n > 1 ? padL + (i / (n - 1)) * span : W / 2, y: 98 });
      });
    }
    return map;
  }, [infra]);

  // Pre-index all station arrival/departure passages (both combined and per-direction for P5 directional platforms!)
  const { stationPassages, stationPassagesByDir } = useMemo(() => {
    const map = new Map<string, { arr: number; dep: number }[]>();
    const byDir = new Map<string, { arr: number; dep: number }[]>();
    for (const run of evalOut.trainRuns) {
      for (const p of run.points) {
        const list = map.get(p.station) ?? [];
        list.push({ arr: p.arrival, dep: p.departure });
        map.set(p.station, list);
        const dk = `${p.station}|${run.direction}`;
        const dList = byDir.get(dk) ?? [];
        dList.push({ arr: p.arrival, dep: p.departure });
        byDir.set(dk, dList);
      }
    }
    for (const list of map.values()) list.sort((a, b) => a.dep - b.dep);
    for (const list of byDir.values()) list.sort((a, b) => a.dep - b.dep);
    return { stationPassages: map, stationPassagesByDir: byDir };
  }, [evalOut.trainRuns]);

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

  // Station peak reference integral scale (for consistent visual dot scaling across P0/P1)
  const maxStationRate = useMemo(() => {
    const bySt = evalOut.demandBlocksByStation;
    if (!bySt) return 1;
    let mx = 1;
    for (const blks of Object.values(bySt)) {
      for (const b of blks) mx = Math.max(mx, b.rate);
    }
    return mx;
  }, [evalOut.demandBlocksByStation]);

  // Continuous train positions across full playbackWindow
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
            color: run.direction === "+" ? style.color : style.colorBwd,
            dir: run.direction,
          });
          break;
        }
      }
    }
    return out;
  }, [evalOut.trainRuns, simTime, coords]);

  // P5 directional waiting queue: once the last train in that direction arrives, passengers board & platform stays permanently cleared (zero flicker!)
  const stationQueueP5Dir = (stId: string, dir: "+" | "-"): { count: number; color: string; closed: boolean } => {
    const dirCutoff = dir === "+" ? evalOut.p5DirectionalCutoffs?.[stId]?.fwd : evalOut.p5DirectionalCutoffs?.[stId]?.bwd;
    if (dirCutoff === undefined) return { count: 0, color: "#94a3b8", closed: true };
    const passages = stationPassagesByDir.get(`${stId}|${dir}`) ?? [];
    const firstArr = passages.length > 0 ? passages[0].arr : dirCutoff;
    if (simTime >= firstArr - 0.1) return { count: 0, color: "#94a3b8", closed: true };

    const elapsed = Math.max(0, simTime);
    const refGap = Math.max(6, Math.min(14, firstArr * 0.65));
    const clamped = Math.min(1.15, elapsed / refGap);
    const count = clamped < 0.08 ? 0 : Math.max(1, Math.min(4, Math.round(clamped * 3.8)));
    const color = clamped < 0.36 ? "#15803d" : clamped < 0.72 ? "#d97706" : "#b91c1c";
    return { count, color, closed: false };
  };

  // Physically conserving waiting queue: strictly integrates arrivals since last departure; zero dots on zero-demand P1 stations (U02)!
  const stationQueue = (stId: string): { count: number; color: string; closed: boolean } => {
    const passages = stationPassages.get(stId) ?? [];
    let lastDep = 0;
    let hasPrev = false;
    for (const ps of passages) {
      if (simTime >= ps.arr - 0.12 && simTime <= ps.dep + 0.08) {
        return { count: 0, color: "#15803d", closed: false };
      }
      if (ps.dep <= simTime) {
        lastDep = ps.dep;
        hasPrev = true;
      } else {
        break;
      }
    }
    const tFrom = hasPrev ? lastDep : Math.max(0, simTime - Math.min(simTime, evalOut.cycleOrHorizon));

    let pressure = 0;
    if (evalOut.demandBlocksByStation) {
      const stBlocks = evalOut.demandBlocksByStation[stId];
      if (!stBlocks || stBlocks.length === 0) {
        // Explicit station-demand model (P0/P1): zero boarding demand here -> strictly zero waiting dots (U02)
        return { count: 0, color: "#15803d", closed: false };
      }
      const pax = integrateArrivals(stBlocks, tFrom, simTime);
      const refBatch = maxStationRate * 4.8;
      pressure = pax / Math.max(1, refBatch);
    } else {
      const elapsed = Math.max(0, simTime - tFrom);
      const stRate = evalOut.stationDemandRates?.[stId] ?? 1.0;
      const refGap = Math.max(5.5, Math.min(12, evalOut.cycleOrHorizon * 0.72));
      pressure = (elapsed / refGap) * Math.min(1.5, Math.max(0.55, stRate));
    }

    const clamped = Math.min(1.35, Math.max(0, pressure));
    const count = clamped < 0.06 ? 0 : Math.max(1, Math.min(8, Math.round(clamped * 6.5)));
    const color = clamped < 0.36 ? "#15803d" : clamped < 0.7 ? "#d97706" : "#b91c1c";
    return { count, color, closed: false };
  };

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
  const allLastTrainsFinished =
    pt === "P5" &&
    evalOut.lastTrainCutoffByStation !== undefined &&
    simTime > Math.max(...Object.values(evalOut.lastTrainCutoffByStation)) + 0.1;

  return (
    <div
      className={
        fillHeight
          ? "flex h-full min-h-0 flex-col rounded-lg border border-[#ccd8d1] bg-white px-3 py-2"
          : "rounded-xl border border-[#ccd8d1] bg-white p-3"
      }
    >
      <div className={`${fillHeight ? "mb-1.5 shrink-0" : "mb-2"} flex flex-wrap items-center justify-between gap-2 leading-normal`}>
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-sm font-semibold text-[#172822]">线路实时运行</h3>
          <span className="rounded bg-[#f4f6f4] px-2 py-0.5 font-mono text-xs font-semibold text-[#124f40] tabular-nums">
            {evalOut.clockBaseMinute !== undefined
              ? `${formatClockTime(simTime, evalOut.clockBaseMinute)} / ${formatClockTime(maxT, evalOut.clockBaseMinute)}`
              : `${simTime.toFixed(1)} / ${maxT.toFixed(0)} min`}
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
          {allLastTrainsFinished && (
            <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
              末班车已收车 · 车站停止进站
            </span>
          )}
          {pt === "P5" && (
            <span className="rounded bg-[#eef5fa] px-2 py-0.5 text-[11px] font-medium text-[#1d5e8a]">
              轨上=上行(+)候车 · 轨下=下行(-)候车
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-[#4b6158]">
          {/* Active service class train colors (clearly distinguishes red shuttle train from red congestion dots!) */}
          {Array.from(new Set(evalOut.trainRuns.map((r) => r.serviceClass))).map((cls) => {
            const st = CLASS_STYLE[cls];
            if (!st) return null;
            return (
              <span key={cls} className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-3.5 rounded-sm" style={{ backgroundColor: st.color }} />
                <span>{st.label}</span>
              </span>
            );
          })}
          <span
            title="站台圆点表示距上一班车发车后的相对客流积压强度示意（按站点到达率与发车间隔积分归一，非绝对人数）"
            className="inline-flex items-center gap-1.5 border-l border-[#dce6e0] pl-2"
          >
            <span className="text-[10.5px] font-medium text-[#2f453c]">相对候车压力示意：</span>
            <span className="inline-flex items-center gap-0.5">
              <span className="inline-block h-2 w-2 rounded-full bg-[#15803d]" />低
            </span>
            <span className="inline-flex items-center gap-0.5">
              <span className="inline-block h-2 w-2 rounded-full bg-[#d97706]" />中
            </span>
            <span className="inline-flex items-center gap-0.5">
              <span className="inline-block h-2 w-2 rounded-full bg-[#b91c1c]" />高
            </span>
          </span>
        </div>
      </div>

      {/* Scrubbable playback bar (auto-pauses on drag so pointer never fights RAF) */}
      <div className={`${fillHeight ? "mb-1 shrink-0" : "mb-2"} flex items-center gap-2`}>
        <input
          type="range"
          aria-label="播放时刻进度"
          min={0}
          max={maxT}
          step={0.5}
          value={Math.min(maxT, simTime)}
          onPointerDown={onPauseForScrub}
          onKeyDown={onPauseForScrub}
          onChange={(e) => onSeekTime(Number(e.target.value))}
          className="h-1.5 w-full cursor-pointer accent-[#124f40]"
        />
      </div>

      <div className={fillHeight ? "flex min-h-0 flex-1 items-center justify-center overflow-hidden" : "w-full"}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="xMidYMid meet"
          className={fillHeight ? "h-full w-full" : "mx-auto block h-auto max-h-[260px] w-full"}
          role="img"
          aria-label="线路实时运行示意图"
        >
        {/* Track segments */}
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
              opacity={0.72}
            />
          );
        })}

        {/* Single-station track stub */}
        {infra.topology_type === "single_station" && (
          <g>
            <line x1={140} y1={100} x2={680} y2={100} stroke="#124f40" strokeWidth={4} opacity={0.75} />
            <rect x={356} y={114} width={108} height={18} rx={4} fill="#e9f2ec" stroke="#124f40" strokeWidth={1} />
            <text x={410} y={126} textAnchor="middle" fontSize={10} fontWeight={600} fill="#124f40">
              站台候车区
            </text>
          </g>
        )}

        {/* External transfer line stubs placed cleanly BELOW station labels (zero overlap with labels or waiting dots!) */}
        {(infra.external_lines ?? []).map((ext) => {
          const callList = ext.hub_calls && ext.hub_calls.length > 0 ? ext.hub_calls : ext.last_departures ?? [];
          const hubs = Array.from(new Set(callList.map((c) => c.station)));
          return hubs.map((hb) => {
            const p = coords.get(hb);
            if (!p) return null;
            return (
              <g key={`${ext.id}-${hb}`}>
                <line
                  x1={p.x}
                  y1={p.y + 30}
                  x2={p.x}
                  y2={p.y + 62}
                  stroke="#1d5e8a"
                  strokeWidth={2.4}
                  strokeDasharray="5 3"
                  opacity={0.85}
                />
                <rect x={p.x - 19} y={p.y + 62} width={38} height={16} rx={4} fill="#eef5fa" stroke="#1d5e8a" strokeWidth={1} />
                <text x={p.x} y={p.y + 73.5} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#1d5e8a">
                  {ext.id} 线
                </text>
              </g>
            );
          });
        })}

        {/* Stations, 45/135 angular overtaking sidings, labels, and conserving passenger dots */}
        {displayStations.map((st, idx) => {
          const p = coords.get(st.id);
          if (!p) return null;
          const isHub = st.roles.includes("hub");
          const isJunc = st.roles.includes("junction");
          const isTb = st.roles.includes("turnback");
          const isOv = st.roles.includes("overtaking");
          const isTerm = st.roles.includes("terminal");
          const isSingleCenter = infra.topology_type === "single_station" && st.id === "S1";
          const hasExplicitDemand = Boolean(evalOut.demandBlocksByStation?.[st.id]?.length);
          const showLabel =
            isSingleCenter ||
            isTerm ||
            isHub ||
            isJunc ||
            isTb ||
            isOv ||
            hasExplicitDemand ||
            (infra.topology_type !== "single_station" && idx % 2 === 0);
          // For P0/P1, show waiting dots ONLY on stations with actual demand (U02); for P5, directional +/- platforms!
          const showDots =
            pt === "P5"
              ? showLabel
              : evalOut.demandBlocksByStation
                ? hasExplicitDemand
                : isSingleCenter || (infra.topology_type !== "single_station" && showLabel && !st.roles.includes("exit") && idx < displayStations.length - 1);
          const q = pt !== "P5" && showDots ? stationQueue(st.id) : null;
          const qFwd = pt === "P5" && showDots ? stationQueueP5Dir(st.id, "+") : null;
          const qBwd = pt === "P5" && showDots ? stationQueueP5Dir(st.id, "-") : null;

          // Y-branch upper arm keeps labels BELOW track so dots ABOVE track never overlap labels
          const labelY = isSingleCenter
            ? p.y + 46
            : isOv
              ? p.y + 34
              : p.y + 22;

          return (
            <g key={st.id}>
              {/* 45/135-degree angular passing siding offset BELOW the main track (neutral slate so never confused with Express orange!) */}
              {isOv && (
                <g>
                  <polyline
                    points={`${p.x - 24},${p.y} ${p.x - 12},${p.y + 16} ${p.x + 12},${p.y + 16} ${p.x + 24},${p.y}`}
                    fill="none"
                    stroke="#475569"
                    strokeWidth={2.2}
                    strokeLinejoin="miter"
                  />
                  <text x={p.x} y={p.y + 45} textAnchor="middle" fontSize={8.5} fontWeight={600} fill="#475569">
                    慢车待避线
                  </text>
                </g>
              )}
              {isTb && (
                <rect x={p.x - 9} y={p.y - 9} width={18} height={18} rx={3} fill="none" stroke="#1d5e8a" strokeWidth={1.8} />
              )}
              {(infra.topology_type !== "single_station" || isSingleCenter) && (
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isJunc || isHub ? 6.5 : isTerm ? 5.5 : 4}
                  fill={isJunc ? "#fef3c7" : "#ffffff"}
                  stroke={isJunc ? "#b45309" : isHub ? "#124f40" : "#2f4f44"}
                  strokeWidth={isHub || isJunc ? 2.6 : 1.8}
                />
              )}
              {showLabel && (
                <text
                  x={p.x}
                  y={labelY}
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
                    const spacing = isSingleCenter ? 8 : 5.2;
                    const r = isSingleCenter ? 3.5 : 2.3;
                    const baseY = p.y - 18 - row * (isSingleCenter ? 9 : 6.2);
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
              {/* P5 Directional Platform Queues: + upbound ABOVE track, - downbound BELOW label */}
              {qFwd && qFwd.count > 0 && (
                <g>
                  {Array.from({ length: qFwd.count }).map((_, di) => (
                    <circle
                      key={`f-${di}`}
                      cx={p.x - ((qFwd.count - 1) * 5.4) / 2 + di * 5.4}
                      cy={p.y - 18}
                      r={2.4}
                      fill={qFwd.color}
                    />
                  ))}
                </g>
              )}
              {qBwd && qBwd.count > 0 && (
                <g>
                  {Array.from({ length: qBwd.count }).map((_, di) => (
                    <circle
                      key={`b-${di}`}
                      cx={(isHub ? p.x + 18 : p.x) - ((qBwd.count - 1) * 5.4) / 2 + di * 5.4}
                      cy={p.y + (isHub ? 36 : 32)}
                      r={2.4}
                      fill={qBwd.color}
                    />
                  ))}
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
    </div>
  );
};
