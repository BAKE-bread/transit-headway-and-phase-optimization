import React, { useEffect, useMemo } from "react";
import { Play, Pause } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import { parseTime } from "../evaluator/core";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  activeScenarioIdx: number;
  onSelectScenario: (idx: number) => void;
  simTime: number;
  playing: boolean;
  onTogglePlaying: () => void;
  onSeekTime: (t: number) => void;
  onPauseForScrub: () => void;
}

export const P6HubSchematic: React.FC<Props> = ({
  scenario,
  draft,
  activeScenarioIdx,
  onSelectScenario,
  simTime,
  playing,
  onTogglePlaying,
  onSeekTime,
  onPauseForScrub,
}) => {
  const pert = scenario.timetable.perturbation ?? {};
  const H = parseTime(pert.headway, 10);
  const walk = parseTime(pert.walk, 1.5);
  const ph = draft.plannedPhase ?? walk;
  const cap = draft.holdCap ?? 0;
  const ob = scenario.demand.onboard_and_downstream ?? {};
  const nOn = parseTime(ob.onboard_passengers, 180);
  const rec = parseTime(ob.recovery_budget, 1);
  const nT = parseTime(scenario.demand.transfer_flows?.[0]?.weight, 45);

  const scenarios = useMemo(() => {
    const raw = (pert.delay_scenarios as { delay: number | string; probability: number | string }[] | undefined) ?? [];
    return raw.map((sc, idx) => {
      const delay = parseTime(sc.delay, 0);
      const prob = parseTime(sc.probability, 0);
      const ready = delay + walk;
      const hold = ready <= ph + 1e-9 ? 0 : ready <= ph + cap + 1e-9 ? ready - ph : cap;
      const caught = ready <= ph + cap + 1e-9;
      const tw = caught ? Math.max(0, ph - ready) : ph + H - ready;
      const netDelay = Math.max(0, hold - rec);
      return { idx, delay, prob, ready, hold, caught, tw, netDelay };
    });
  }, [pert.delay_scenarios, walk, ph, cap, H, rec]);

  const activeSc = scenarios[Math.min(activeScenarioIdx, Math.max(0, scenarios.length - 1))] ?? {
    idx: 0,
    delay: 2,
    prob: 0.2,
    ready: 3.5,
    hold: 0,
    caught: false,
    tw: 8,
    netDelay: 0,
  };

  // Playback window spans 0 .. max(14, H + ph + 2) so both B1 downstream run and B2 pickup are visible
  const maxT = Math.max(14, Math.ceil(H + ph + 1.5));
  const t = Math.min(maxT, Math.max(0, simTime));

  // Auto-wrap simTime within [0, maxT] cleanly when P6 is active
  useEffect(() => {
    if (simTime > maxT) onSeekTime(0);
  }, [simTime, maxT, onSeekTime]);

  // Coordinates (820 x 206 matching SchematicView.tsx)
  const yA = 46;
  const yB = 122;
  const xS1 = 316;
  const xS2 = 472;
  const xS3 = 626;
  const xS4 = 772;
  const xALeft = 44;
  const xAEnd = 266;

  // Delay axis along Feeder A (0..8m maps right-to-left or left-to-right; left=0m on-time -> right=8m late for direct reading)
  const delayToX = (d: number) => 56 + (Math.min(8, Math.max(0, d)) / 8) * 194;
  const maxCatchDelay = Math.max(0, ph + cap - walk);
  const cutoffX = delayToX(Math.min(8, maxCatchDelay));

  // Animated Train A on Feeder A: arrives at S1-top (x=xS1, y=yA) at t = activeSc.delay
  const trainAFrac = Math.min(1, Math.max(0, (t - (activeSc.delay - 2.2)) / 2.2));
  const trainAX = xALeft + trainAFrac * (xS1 - xALeft);
  const showTrainA = t >= activeSc.delay - 2.5 && t <= activeSc.delay + 2.2;

  // Animated Transferring Passengers (marching blue dots down walkway from yA to yB during [delay, delay + walk])
  const walkProgress = (t - activeSc.delay) / Math.max(0.1, walk);
  const walkingNow = walkProgress >= 0 && walkProgress <= 1;
  const waitingAtS1 =
    t > activeSc.ready &&
    (activeSc.caught ? t < ph + activeSc.hold + 0.15 : t < ph + H + 0.15);

  // Train B1 departure from S1
  const b1Dep = ph + activeSc.hold;
  const segRun = 2.6; // visual segment run between S1-S2-S3-S4
  const b1Holding = t >= ph && t < b1Dep;
  const holdArcFrac = cap > 0.01 ? Math.min(1, Math.max(0, (t - ph) / Math.max(0.01, cap))) : 0;

  // Compute Train B1 x position (actual with recovery vs scheduled ghost)
  const computeLineBX = (depTime: number, recoveryAmt: number): number | null => {
    if (t < depTime - 2.5) return null;
    if (t <= depTime) {
      // Approaching S1 from left stub (x=228 -> xS1)
      const f = Math.min(1, Math.max(0, (t - (depTime - 1.8)) / 1.8));
      return 228 + f * (xS1 - 228);
    }
    const elapsed = t - depTime;
    // Apply recovery smoothly across S1->S2->S3->S4
    const seg1 = Math.max(1.2, segRun - recoveryAmt * 0.5);
    const seg2 = Math.max(1.2, segRun - recoveryAmt * 0.35);
    const seg3 = Math.max(1.2, segRun - recoveryAmt * 0.15);
    if (elapsed <= seg1) return xS1 + (elapsed / seg1) * (xS2 - xS1);
    if (elapsed <= seg1 + seg2) return xS2 + ((elapsed - seg1) / seg2) * (xS3 - xS2);
    if (elapsed <= seg1 + seg2 + seg3) return xS3 + ((elapsed - seg1 - seg2) / seg3) * (xS4 - xS3);
    return null;
  };

  const b1ActualX = computeLineBX(b1Dep, Math.min(activeSc.hold, rec));
  const b1GhostX = activeSc.hold > 0.05 ? computeLineBX(ph, 0) : null;
  const b2X = computeLineBX(ph + H, 0);

  // Downstream station waiting dots (grow until B1 passes, color turns amber/red if netDelay > 0)
  const downstreamStations = [
    { id: "S2", x: xS2, arrSched: ph + segRun, arrAct: b1Dep + Math.max(1.2, segRun - Math.min(activeSc.hold, rec) * 0.5) },
    { id: "S3", x: xS3, arrSched: ph + 2 * segRun, arrAct: b1Dep + Math.max(1.2, segRun - Math.min(activeSc.hold, rec) * 0.5) + Math.max(1.2, segRun - Math.min(activeSc.hold, rec) * 0.35) },
    { id: "S4", x: xS4, arrSched: ph + 3 * segRun, arrAct: b1Dep + 3 * segRun - Math.min(activeSc.hold, rec) },
  ];

  // Onboard tension color while B1 waits
  const onboardColor = b1Holding || (t >= b1Dep && activeSc.hold > 0.1) ? (activeSc.hold > rec ? "#b91c1c" : "#d97706") : "#15803d";

  return (
    <div className="rounded-xl border border-[#ccd8d1] bg-white p-3">
      {/* Header matching SchematicView.tsx */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-[#172822]">S1 枢纽现场推演</h3>
          <span className="rounded bg-[#f4f6f4] px-2 py-0.5 font-mono text-xs font-semibold text-[#124f40] tabular-nums">
            +{t.toFixed(1)} / {maxT.toFixed(0)} min
          </span>
          <span
            className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
              activeSc.caught ? "bg-[#e9f2ec] text-[#15803d]" : "bg-red-50 text-red-700"
            }`}
          >
            {activeSc.delay === 0 ? "A 车准点" : `A 车晚点 +${activeSc.delay}m`} ·{" "}
            {activeSc.caught
              ? activeSc.hold > 0.05
                ? `B1 晚发 ${activeSc.hold.toFixed(1)}m 接上`
                : "准点接上 B1"
              : `错过 B1 · 等下班 ${activeSc.tw.toFixed(1)}m`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={onTogglePlaying}
            className="inline-flex items-center gap-1 rounded-lg border border-[#ccd8d1] px-2 py-0.5 text-xs font-medium text-[#172822] hover:bg-[#f4f6f4]"
          >
            {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {playing ? "暂停" : "播放"}
          </button>
          <div className="flex items-center gap-1">
            {scenarios.map((sc) => (
              <button
                key={sc.idx}
                type="button"
                onClick={() => {
                  onSelectScenario(sc.idx);
                  onSeekTime(0);
                }}
                className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold transition ${
                  sc.idx === activeSc.idx
                    ? sc.caught
                      ? "bg-[#15803d] text-white"
                      : "bg-[#b91c1c] text-white"
                    : sc.caught
                      ? "bg-[#e9f2ec] text-[#15803d] hover:bg-[#d8ebdf]"
                      : "bg-red-50 text-red-700 hover:bg-red-100"
                }`}
              >
                {sc.delay === 0 ? "准点" : `+${sc.delay}m`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Scrubber bar (auto-pauses on pointer or keyboard interaction) */}
      <div className="mb-2 flex items-center gap-2">
        <input
          type="range"
          aria-label="S1 枢纽推演时刻"
          min={0}
          max={maxT}
          step={0.25}
          value={t}
          onPointerDown={onPauseForScrub}
          onKeyDown={onPauseForScrub}
          onChange={(e) => onSeekTime(Number(e.target.value))}
          className="h-1.5 w-full cursor-pointer accent-[#124f40]"
        />
      </div>

      {/* Pure visual-first T-Junction Live Hub Schematic (zero prose blocks!) */}
      <svg viewBox="0 0 820 206" className="h-auto w-full" role="img" aria-label="S1 枢纽晚点等车实时推演图">
        {/* Feeder Line A (upper-left dashed blue) */}
        <line x1={xALeft} y1={yA} x2={xS1} y2={yA} stroke="#1d5e8a" strokeWidth={3.6} strokeDasharray="7 4" opacity={0.85} />
        <text x={xALeft} y={24} fontSize={10} fontWeight={700} fill="#1d5e8a">
          A 线换入（{nT}人）
        </text>

        {/* Delay cutoff marker on Feeder A */}
        <line x1={cutoffX} y1={32} x2={cutoffX} y2={62} stroke="#d97706" strokeWidth={2} strokeDasharray="3 2" />
        <text x={cutoffX} y={74} textAnchor="middle" fontSize={9} fontWeight={700} fill="#b45309">
          最多接 +{maxCatchDelay.toFixed(1)}m
        </text>

        {/* 6 clickable delay ticks along Feeder A */}
        {scenarios.map((sc) => {
          const sx = delayToX(sc.delay);
          const isSel = sc.idx === activeSc.idx;
          const col = sc.caught ? "#15803d" : "#b91c1c";
          return (
            <g
              key={sc.idx}
              className="cursor-pointer"
              onClick={() => {
                onSelectScenario(sc.idx);
                onSeekTime(0);
              }}
            >
              <circle cx={sx} cy={yA} r={isSel ? 6.5 : 4.2} fill={col} stroke="#ffffff" strokeWidth={isSel ? 2 : 1.3} />
              <text x={sx} y={yA - 10} textAnchor="middle" fontSize={8.5} fontWeight={isSel ? 700 : 500} fill={col}>
                {sc.delay === 0 ? "0" : `+${sc.delay}`}
              </text>
            </g>
          );
        })}

        {/* Vertical Transfer Walkway S1-A -> S1-B */}
        <line x1={xS1} y1={yA + 6} x2={xS1} y2={yB - 8} stroke="#4b6158" strokeWidth={2.2} strokeDasharray="3 3" />
        <polygon points={`${xS1 - 4},${yB - 14} ${xS1 + 4},${yB - 14} ${xS1},${yB - 7}`} fill="#4b6158" />
        <rect x={xS1 + 10} y={71} width={58} height={17} rx={4} fill="#f4f6f4" stroke="#ccd8d1" strokeWidth={1} />
        <text x={xS1 + 39} y={83} textAnchor="middle" fontSize={9.5} fontWeight={600} fill="#2f453c">
          步行 {walk}m
        </text>

        {/* Marching blue transfer passenger dots */}
        {walkingNow &&
          [0, 1, 2, 3].map((di) => {
            const p = Math.min(1, Math.max(0, walkProgress - di * 0.08));
            const dy = yA + 8 + p * (yB - yA - 22);
            const dx = xS1 + (di % 2 === 0 ? -5 : 5);
            return <circle key={di} cx={dx} cy={dy} r={3} fill="#1d5e8a" stroke="#ffffff" strokeWidth={0.8} />;
          })}

        {/* Waiting transfer dots at S1 platform */}
        {waitingAtS1 && (
          <g>
            {[0, 1, 2, 3, 4].map((di) => (
              <circle
                key={di}
                cx={xS1 - 12 + di * 6}
                cy={yB - 16}
                r={2.8}
                fill={activeSc.caught ? "#1d5e8a" : "#b91c1c"}
              />
            ))}
            <text x={xS1} y={yB - 24} textAnchor="middle" fontSize={9} fontWeight={700} fill={activeSc.caught ? "#1d5e8a" : "#b91c1c"}>
              {activeSc.caught ? "候车上 B1" : "错过 B1 · 等 B2"}
            </text>
          </g>
        )}

        {/* Main Line B Track (horizontal solid green) */}
        <line x1={210} y1={yB} x2={790} y2={yB} stroke="#124f40" strokeWidth={4} strokeLinecap="round" opacity={0.78} />
        <text x={210} y={yB - 12} fontSize={9.5} fontWeight={600} fill="#124f40">
          B 线 (每 {H}m)
        </text>

        {/* Recovery Zone bracket between S1 and S4 */}
        <line x1={xS1 + 18} y1={174} x2={xS4 - 8} y2={174} stroke="#367e65" strokeWidth={1.3} strokeDasharray="4 3" />
        <rect x={496} y={165} width={112} height={18} rx={4} fill="#e9f2ec" stroke="#367e65" strokeWidth={1} />
        <text x={552} y={177.5} textAnchor="middle" fontSize={9.5} fontWeight={600} fill="#124f40">
          区间可追回 {rec}m
        </text>

        {/* Station S1 Hub + Live Hold Ring */}
        <circle cx={xS1} cy={yA} r={4.5} fill="#ffffff" stroke="#1d5e8a" strokeWidth={2} />
        {b1Holding && (
          <circle
            cx={xS1}
            cy={yB}
            r={13}
            fill="none"
            stroke="#d97706"
            strokeWidth={3}
            strokeDasharray={`${Math.max(4, holdArcFrac * 82)} 82`}
            transform={`rotate(-90 ${xS1} ${yB})`}
          />
        )}
        <circle cx={xS1} cy={yB} r={7} fill="#ffffff" stroke="#124f40" strokeWidth={2.6} />
        <text x={xS1} y={yB + 22} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#172822">
          S1 枢纽
        </text>
        <text x={xS1} y={yB + 36} textAnchor="middle" fontSize={9} fill="#4b6158" className="tabular-nums">
          图定 +{ph.toFixed(1)}m · 上限 +{cap.toFixed(1)}m
        </text>

        {/* Downstream Stations S2, S3, S4 with live waiting dot queues */}
        {downstreamStations.map((ds) => {
          const passed = t >= ds.arrAct;
          const lateWait = t > ds.arrSched && !passed;
          const waitSpan = passed ? Math.max(0, t - ds.arrAct) : Math.max(0, t);
          const dotCount = passed ? Math.min(3, Math.floor(waitSpan / 2.5)) : Math.min(7, Math.max(1, Math.round(waitSpan / 1.4)));
          const dotCol = lateWait && activeSc.netDelay > 0.05 ? "#b91c1c" : lateWait ? "#d97706" : "#15803d";
          return (
            <g key={ds.id}>
              <circle cx={ds.x} cy={yB} r={4.5} fill="#ffffff" stroke="#2f4f44" strokeWidth={1.8} />
              <text x={ds.x} y={yB + 22} textAnchor="middle" fontSize={10} fontWeight={600} fill="#172822">
                {ds.id}
              </text>
              {dotCount > 0 && (
                <g>
                  {Array.from({ length: dotCount }).map((_, di) => {
                    const row = di < 4 ? 0 : 1;
                    const inRow = row === 0 ? Math.min(4, dotCount) : dotCount - 4;
                    const ci = di % 4;
                    return (
                      <circle
                        key={di}
                        cx={ds.x - ((inRow - 1) * 5.6) / 2 + ci * 5.6}
                        cy={yB - 18 - row * 6.5}
                        r={2.4}
                        fill={dotCol}
                      />
                    );
                  })}
                </g>
              )}
              {lateWait && activeSc.netDelay > 0.05 && (
                <text x={ds.x} y={yB - 34} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#b91c1c">
                  晚 +{activeSc.netDelay.toFixed(1)}m
                </text>
              )}
            </g>
          );
        })}

        {/* Animated Train A Pill */}
        {showTrainA && (
          <g transform={`translate(${trainAX}, ${yA})`}>
            <rect x={-11} y={-5.5} width={22} height={11} rx={3} fill="#1d5e8a" stroke="#ffffff" strokeWidth={1.4} />
            <text x={0} y={3} textAnchor="middle" fontSize={8} fontWeight={700} fill="#ffffff">
              A
            </text>
          </g>
        )}

        {/* Scheduled Ghost B1 (shows delay gap vs actual B1!) */}
        {b1GhostX !== null && (
          <g transform={`translate(${b1GhostX}, ${yB - 8})`} opacity={0.42}>
            <rect x={-11} y={-5} width={22} height={10} rx={3} fill="none" stroke="#124f40" strokeWidth={1.5} strokeDasharray="3 2" />
            <text x={0} y={-8} textAnchor="middle" fontSize={8} fill="#4b6158">
              图定
            </text>
          </g>
        )}

        {/* Actual Train B1 + Onboard 180-pax visual dots */}
        {b1ActualX !== null && (
          <g transform={`translate(${b1ActualX}, ${yB})`}>
            <rect
              x={-14}
              y={-6.5}
              width={28}
              height={13}
              rx={3.5}
              fill={b1Holding ? "#d97706" : "#124f40"}
              stroke="#ffffff"
              strokeWidth={1.5}
            />
            <text x={0} y={3} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#ffffff">
              B1
            </text>
            {/* Onboard passengers cluster */}
            <g transform="translate(0, -14)">
              {[-10, -5, 0, 5, 10].map((ox, oi) => (
                <circle key={oi} cx={ox} cy={0} r={2} fill={onboardColor} />
              ))}
              <text x={0} y={-6} textAnchor="middle" fontSize={8.5} fontWeight={600} fill={onboardColor}>
                车上 {nOn}人
              </text>
            </g>
          </g>
        )}

        {/* Next-cycle Train B2 (picks up missed passengers!) */}
        {b2X !== null && (
          <g transform={`translate(${b2X}, ${yB})`}>
            <rect x={-12} y={-6} width={24} height={12} rx={3} fill="#3b8272" stroke="#ffffff" strokeWidth={1.4} />
            <text x={0} y={3} textAnchor="middle" fontSize={8} fontWeight={700} fill="#ffffff">
              B2
            </text>
          </g>
        )}
      </svg>
    </div>
  );
};
