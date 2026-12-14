import React, { useEffect, useMemo } from "react";
import { Play, Pause } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import { getP6PlaybackWindow, parseTime } from "../evaluator/core";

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
      const kNext = caught ? 0 : Math.max(1, Math.ceil((ready - ph - 1e-9) / H));
      const nextDep = ph + kNext * H;
      const tw = caught ? Math.max(0, ph - ready) : nextDep - ready;
      const netDelay = Math.max(0, hold - rec);
      return { idx, delay, prob, ready, hold, caught, kNext, nextDep, tw, netDelay };
    });
  }, [pert.delay_scenarios, walk, ph, cap, H, rec]);

  const activeSc = scenarios[Math.min(activeScenarioIdx, Math.max(0, scenarios.length - 1))] ?? {
    idx: 0,
    delay: 2,
    prob: 0.2,
    ready: 3.5,
    hold: 0,
    caught: false,
    kNext: 1,
    nextDep: ph + H,
    tw: 8,
    netDelay: 0,
  };

  // Shared playback window synchronized with App.tsx global RAF clock
  const maxT = getP6PlaybackWindow(scenario, draft, activeScenarioIdx);
  const t = Math.min(maxT, Math.max(0, simTime));

  useEffect(() => {
    if (simTime > maxT) onSeekTime(0);
  }, [simTime, maxT, onSeekTime]);

  // Coordinates (820 x 206 consistent with SchematicView.tsx)
  const yA = 46;
  const yB = 122;
  const xS1 = 316;
  const xS2 = 472;
  const xS3 = 626;
  const xS4 = 772;
  const xALeft = 44;
  const xBStart = 188;

  const maxCatchDelay = Math.max(0, ph - walk + cap);

  // Pure spatial Feeder Train A: enters from xALeft at delay-2.2, reaches S1-A at delay, discharges until delay+1.4
  const aApproachStart = activeSc.delay - 2.2;
  const aWaitingOutside = t < aApproachStart;
  const trainAFrac = Math.min(1, Math.max(0, (t - aApproachStart) / 2.2));
  const trainAX = xALeft + trainAFrac * (xS1 - xALeft);
  const showTrainA = t >= aApproachStart && t <= activeSc.delay + 1.8;

  // Continuous 5-phase B1 kinematics anchored to SCHEDULED arrival b1Arr = ph - dwell (B1 NEVER vanishes!)
  const dwell = 0.6;
  const b1Arr = ph - dwell;
  const b1Dep = ph + activeSc.hold;
  const segRun = 2.6;
  const recUsed = Math.min(activeSc.hold, rec);
  const seg1 = Math.max(1.2, segRun - recUsed * 0.5);
  const seg2 = Math.max(1.2, segRun - recUsed * 0.35);
  const seg3 = Math.max(1.2, segRun - recUsed * 0.15);
  const b1ArrS2 = b1Dep + seg1;
  const b1ArrS3 = b1ArrS2 + seg2;
  const b1ArrS4 = b1ArrS3 + seg3;

  // Next-cycle train B2 (or B(kNext+1) if delay spans >1 cycle)
  const b2Dep = activeSc.caught ? ph + H : activeSc.nextDep;
  const b2Arr = b2Dep - dwell;
  const b2Label = activeSc.kNext > 1 ? `B${activeSc.kNext + 1}` : "B2";

  // Boarding timestamps & dynamic passenger counts (180 -> 225!)
  const b1BoardTime = activeSc.caught ? Math.max(activeSc.ready, b1Arr) : Infinity;
  const b2BoardTime = !activeSc.caught ? Math.max(activeSc.ready, b2Arr) : Infinity;
  const b1Boarded = activeSc.caught && t >= b1BoardTime;
  const b2Boarded = !activeSc.caught && t >= b2BoardTime;
  const b1Pax = b1Boarded ? nOn + nT : nOn;
  const b2Pax = b2Boarded ? nOn + nT : nOn;

  // Walking & S1 platform waiting dots (clears the instant passengers board!)
  const walkProgress = (t - activeSc.delay) / Math.max(0.1, walk);
  const walkingNow = walkProgress >= 0 && walkProgress <= 1;
  const waitingAtS1 = t > activeSc.ready && (activeSc.caught ? t < b1BoardTime : t < b2BoardTime);

  // B1 live position & visual state (always visible!)
  const b1State = useMemo(() => {
    if (t < b1Arr - 1.8) {
      return { x: xBStart, phase: "staged" as const, opacity: 0.72 };
    }
    if (t < b1Arr) {
      const f = (t - (b1Arr - 1.8)) / 1.8;
      return { x: xBStart + f * (xS1 - xBStart), phase: "approaching" as const, opacity: 1 };
    }
    if (t <= b1Dep) {
      const isHolding = activeSc.hold > 0.01 && t >= ph;
      return { x: xS1, phase: isHolding ? ("holding" as const) : ("dwelling" as const), opacity: 1 };
    }
    if (t <= b1ArrS2) {
      return { x: xS1 + ((t - b1Dep) / seg1) * (xS2 - xS1), phase: "running" as const, opacity: 1 };
    }
    if (t <= b1ArrS3) {
      return { x: xS2 + ((t - b1ArrS2) / seg2) * (xS3 - xS2), phase: "running" as const, opacity: 1 };
    }
    if (t <= b1ArrS4) {
      return { x: xS3 + ((t - b1ArrS3) / seg3) * (xS4 - xS3), phase: "running" as const, opacity: 1 };
    }
    return { x: xS4 + 14, phase: "passed" as const, opacity: 0.42 };
  }, [t, b1Arr, b1Dep, ph, activeSc.hold, seg1, seg2, seg3, b1ArrS2, b1ArrS3, b1ArrS4]);

  const b1Holding = b1State.phase === "holding";
  const holdArcFrac = cap > 0.01 ? Math.min(1, Math.max(0, (t - ph) / Math.max(0.01, cap))) : 0;

  // Scheduled Ghost B1 (only when B1 actually holds > 0.05m and has left S1)
  const b1GhostX = useMemo(() => {
    if (activeSc.hold <= 0.05 || t < ph) return null;
    const el = t - ph;
    if (el <= segRun) return xS1 + (el / segRun) * (xS2 - xS1);
    if (el <= 2 * segRun) return xS2 + ((el - segRun) / segRun) * (xS3 - xS2);
    if (el <= 3 * segRun) return xS3 + ((el - 2 * segRun) / segRun) * (xS4 - xS3);
    return null;
  }, [activeSc.hold, t, ph]);

  // Next-cycle Train B2 position
  const b2X = useMemo(() => {
    if (t < b2Arr - 1.8) return null;
    if (t < b2Arr) return xBStart + ((t - (b2Arr - 1.8)) / 1.8) * (xS1 - xBStart);
    if (t <= b2Dep) return xS1;
    const el = t - b2Dep;
    if (el <= segRun) return xS1 + (el / segRun) * (xS2 - xS1);
    if (el <= 2 * segRun) return xS2 + ((el - segRun) / segRun) * (xS3 - xS2);
    if (el <= 3 * segRun) return xS3 + ((el - 2 * segRun) / segRun) * (xS4 - xS3);
    return null;
  }, [t, b2Arr, b2Dep]);

  // Downstream S2/S3/S4 with PER-STATION actual lateness (shows progressive recovery along S1->S4!)
  const downstreamStations = [
    { id: "S2", x: xS2, arrSched: ph + segRun, arrAct: b1ArrS2, late: Math.max(0, b1ArrS2 - (ph + segRun)) },
    { id: "S3", x: xS3, arrSched: ph + 2 * segRun, arrAct: b1ArrS3, late: Math.max(0, b1ArrS3 - (ph + 2 * segRun)) },
    { id: "S4", x: xS4, arrSched: ph + 3 * segRun, arrAct: b1ArrS4, late: Math.max(0, b1ArrS4 - (ph + 3 * segRun)) },
  ];

  const onboardColor =
    b1Holding || (t >= b1Dep && activeSc.hold > 0.1)
      ? activeSc.hold > rec + 1e-6
        ? "#b91c1c"
        : "#d97706"
      : "#15803d";

  const recoveryBanner =
    activeSc.hold <= 0.05
      ? `S1–S4 全段合计最多追回 ${rec.toFixed(1)}m`
      : activeSc.netDelay <= 0.05
        ? `S1–S4 全段共追回 ${activeSc.hold.toFixed(1)}m / 上限 ${rec.toFixed(1)}m（至 S4 无净晚点）`
        : `S1–S4 全段共追回 ${rec.toFixed(1)}m · 至 S4 仍晚 +${activeSc.netDelay.toFixed(1)}m`;

  // Last caught index for placing the orange threshold divider between caught & missed pills
  const lastCaughtIdx = scenarios.reduce((acc, sc, i) => (sc.caught ? i : acc), -1);

  // Ordered key events for stepping & live current-frame narration (separates current frame vs fixed scenario verdict!)
  const keyEvents = useMemo(() => {
    const raw: { time: number; label: string; desc: string }[] = [
      { time: 0, label: "起点", desc: "A 线基准时刻 0.0m" },
      { time: activeSc.delay, label: "A 车到站", desc: `A 车抵达 S1 (+${activeSc.delay.toFixed(1)}m)，${nT} 名换乘乘客开始步行` },
      { time: ph, label: "B1 图定", desc: `B1 图定发车时刻 (+${ph.toFixed(1)}m)` },
      { time: activeSc.ready, label: "乘客抵台", desc: `换乘乘客步行 ${walk}m 抵达 B 站台 (+${activeSc.ready.toFixed(1)}m)` },
      {
        time: b1Dep,
        label: "B1 实发",
        desc: activeSc.caught
          ? `B1 实际发车 (+${b1Dep.toFixed(1)}m)，成功接走 ${nT} 名换乘客`
          : `B1 等候上限已满实际发车 (+${b1Dep.toFixed(1)}m)，错过 ${nT} 名换乘客`,
      },
    ];
    if (!activeSc.caught) {
      raw.push({
        time: Math.min(maxT, b2Dep),
        label: `${b2Label} 发车`,
        desc: `下一班 ${b2Label} 于 +${b2Dep.toFixed(1)}m 发车接走错失乘客（等 ${activeSc.tw.toFixed(1)}m）`,
      });
    }
    raw.sort((a, b) => a.time - b.time);
    return raw;
  }, [activeSc, nT, ph, walk, b1Dep, b2Dep, b2Label, maxT]);

  const currentFrameNote = useMemo(() => {
    if (t < activeSc.delay - 0.05) return `A 车晚点接近中（距 S1 还有 ${(activeSc.delay - t).toFixed(1)}m）`;
    if (t < activeSc.ready - 0.05) {
      if (t >= b1Dep - 0.05 && !activeSc.caught) return `B1 已于 +${b1Dep.toFixed(1)}m 驶离，换乘客仍在通道步行`;
      if (t >= ph - 0.05 && activeSc.hold > 0.05) return `B1 在 S1 站台等候换乘（已晚发 ${(t - ph).toFixed(1)}m / 上限 ${cap.toFixed(1)}m）`;
      return `A 车已到站，${nT} 名乘客沿换乘通道步行（+${activeSc.ready.toFixed(1)}m 抵台）`;
    }
    if (activeSc.caught) {
      if (t < b1Dep + 0.05) return `乘客抵达 B 站台并登乘 B1（车上 ${nOn} → ${nOn + nT} 人）`;
      return `B1 已载 ${nOn + nT} 人驶向下游 S2–S4（${recoveryBanner}）`;
    }
    if (t < b2Dep - 0.05) return `错过 B1，${nT} 名乘客在 S1 站台等候下一班 ${b2Label}（+${b2Dep.toFixed(1)}m）`;
    return `${b2Label} 已载 ${nOn + nT} 人发车离站`;
  }, [t, activeSc, b1Dep, ph, cap, nT, nOn, b2Dep, b2Label, recoveryBanner]);

  const jumpPrevEvent = () => {
    onPauseForScrub();
    const prev = [...keyEvents].reverse().find((ev) => ev.time < t - 0.05);
    onSeekTime(prev ? prev.time : 0);
  };
  const jumpNextEvent = () => {
    onPauseForScrub();
    const next = keyEvents.find((ev) => ev.time > t + 0.05);
    onSeekTime(next ? next.time : keyEvents[keyEvents.length - 1]?.time ?? maxT);
  };

  return (
    <div className="rounded-xl border border-[#ccd8d1] bg-white p-3">
      {/* Header + Clearly Separated Scenario Verdict vs Current Frame Time */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-[#172822]">S1 枢纽现场推演</h3>
          <span className="rounded bg-[#f4f6f4] px-2 py-0.5 font-mono text-xs font-semibold text-[#124f40] tabular-nums">
            当前帧 +{t.toFixed(1)} / {maxT.toFixed(0)}m
          </span>
          <span
            title="本情景全过程固定结论（不随回放进度改变）"
            className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
              activeSc.caught
                ? "border-[#b9dec8] bg-[#e9f2ec] text-[#15803d]"
                : "border-red-200 bg-red-50 text-red-700"
            }`}
          >
            本情景结果（{activeSc.delay === 0 ? "A 准点" : `A 晚+${activeSc.delay}m`}）：
            {activeSc.caught
              ? activeSc.hold > 0.05
                ? `B1 晚发 ${activeSc.hold.toFixed(1)}m 接上`
                : "准点接上 B1"
              : `错过 B1 · 等 ${b2Label} ${activeSc.tw.toFixed(1)}m`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={jumpPrevEvent}
            className="whitespace-nowrap rounded border border-[#ccd8d1] px-2 py-0.5 text-[11px] font-medium text-[#172822] hover:bg-[#f4f6f4]"
          >
            上一事件
          </button>
          <button
            type="button"
            onClick={jumpNextEvent}
            className="whitespace-nowrap rounded border border-[#ccd8d1] px-2 py-0.5 text-[11px] font-medium text-[#172822] hover:bg-[#f4f6f4]"
          >
            下一事件
          </button>
          <button
            type="button"
            onClick={onTogglePlaying}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-[#ccd8d1] px-2 py-0.5 text-[11px] font-semibold text-[#172822] hover:bg-[#f4f6f4]"
          >
            {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {playing ? "暂停" : "播放"}
          </button>
        </div>
      </div>

      {/* Live Current-Frame Event Narration + Key Event Jump Chips */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-[#e5ece8] bg-[#fafcfb] px-2.5 py-1 text-[11px]">
        <span className="font-medium text-[#172822]">
          <b className="text-[#1d5e8a]">当前帧状态：</b>
          {currentFrameNote}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {keyEvents.map((ev, ei) => {
            const active = Math.abs(t - ev.time) <= 0.15;
            return (
              <button
                key={`${ev.label}-${ei}`}
                type="button"
                title={ev.desc}
                onClick={() => {
                  onPauseForScrub();
                  onSeekTime(ev.time);
                }}
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition tabular-nums ${
                  active
                    ? "bg-[#124f40] font-bold text-white"
                    : "border border-[#dce6e0] bg-white text-[#4b6158] hover:bg-[#e9f2ec]"
                }`}
              >
                {ev.label} +{ev.time.toFixed(1)}m
              </button>
            );
          })}
        </div>
      </div>

      {/* Dedicated Delay Scenario Selector Bar with Cutoff Divider */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#f7faf8] px-2.5 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 font-semibold text-[#2f453c]">模拟 A 车晚点：</span>
          {scenarios.map((sc, i) => (
            <React.Fragment key={sc.idx}>
              <button
                type="button"
                onClick={() => {
                  onSelectScenario(sc.idx);
                  onSeekTime(0);
                }}
                className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold transition ${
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
              {i === lastCaughtIdx && i < scenarios.length - 1 && (
                <span className="mx-0.5 inline-block h-4 w-0.5 rounded bg-[#d97706]" title="接上 / 错过分界" />
              )}
            </React.Fragment>
          ))}
        </div>
        <span className="rounded bg-amber-50 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-amber-800 tabular-nums">
          当前最多接 +{maxCatchDelay.toFixed(1)}m
        </span>
      </div>

      {/* Scrubber bar */}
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

      {/* Pure Spatial T-Junction Live Hub Schematic */}
      <svg viewBox="0 0 820 206" preserveAspectRatio="xMidYMid meet" className="mx-auto block h-auto max-h-[250px] w-full" role="img" aria-label="S1 枢纽晚点等车实时推演图">
        {/* Feeder Line A (pure spatial track, zero time ticks!) */}
        <line x1={xALeft} y1={yA} x2={xS1} y2={yA} stroke="#1d5e8a" strokeWidth={3.6} strokeDasharray="7 4" opacity={0.85} />
        <text x={xALeft} y={24} fontSize={10} fontWeight={700} fill="#1d5e8a">
          A 线进站（换乘 {nT} 人）→
        </text>

        {/* Inbound countdown badge while delayed Train A is still approaching upstream */}
        {aWaitingOutside && (
          <g transform={`translate(${xALeft + 4}, ${yA - 12})`}>
            <rect x={0} y={0} width={144} height={24} rx={6} fill="#eef5fa" stroke="#1d5e8a" strokeWidth={1.2} />
            <text x={72} y={15.5} textAnchor="middle" fontSize={9.5} fontWeight={600} fill="#1d5e8a" className="tabular-nums">
              A 车晚点中 · 还有 {Math.max(0, activeSc.delay - t).toFixed(1)}m
            </text>
          </g>
        )}

        {/* Vertical Transfer Walkway S1-A -> S1-B */}
        <line x1={xS1} y1={yA + 6} x2={xS1} y2={yB - 8} stroke="#4b6158" strokeWidth={2.2} strokeDasharray="3 3" />
        <polygon points={`${xS1 - 4},${yB - 14} ${xS1 + 4},${yB - 14} ${xS1},${yB - 7}`} fill="#4b6158" />
        <rect x={xS1 + 10} y={71} width={60} height={17} rx={4} fill="#f4f6f4" stroke="#ccd8d1" strokeWidth={1} />
        <text x={xS1 + 40} y={83} textAnchor="middle" fontSize={9.5} fontWeight={600} fill="#2f453c">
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

        {/* Waiting transfer dots at S1 platform (placed cleanly left of S1 to avoid colliding with B1 onboard badge!) */}
        {waitingAtS1 && (
          <g>
            {[0, 1, 2, 3, 4].map((di) => (
              <circle
                key={di}
                cx={xS1 - 46 + di * 6}
                cy={yB - 18}
                r={2.8}
                fill={activeSc.caught ? "#1d5e8a" : "#b91c1c"}
              />
            ))}
            <text x={xS1 - 34} y={yB - 27} textAnchor="middle" fontSize={9} fontWeight={700} fill={activeSc.caught ? "#1d5e8a" : "#b91c1c"}>
              {activeSc.caught ? `台候 ${nT}人` : `错过 · 等${b2Label} (${nT}人)`}
            </text>
          </g>
        )}

        {/* Main Line B Track */}
        <line x1={174} y1={yB} x2={792} y2={yB} stroke="#124f40" strokeWidth={4} strokeLinecap="round" opacity={0.78} />
        <text x={174} y={yB + 22} fontSize={9.5} fontWeight={600} fill="#124f40">
          B 线（每 {H}m）
        </text>

        {/* Full-corridor S1–S4 Recovery Bracket with clear end caps */}
        <path
          d={`M ${xS1} 166 L ${xS1} 178 L ${xS4} 178 L ${xS4} 166`}
          fill="none"
          stroke="#367e65"
          strokeWidth={1.4}
          strokeDasharray="4 3"
        />
        <rect x={422} y={168} width={244} height={19} rx={4} fill="#e9f2ec" stroke="#367e65" strokeWidth={1} />
        <text x={544} y={181} textAnchor="middle" fontSize={9.5} fontWeight={600} fill="#124f40" className="tabular-nums">
          {recoveryBanner}
        </text>

        {/* Station S1 Hub + Live Hold Ring (ONLY illuminates while B1 is physically holding AT S1!) */}
        <circle cx={xS1} cy={yA} r={4.5} fill="#ffffff" stroke="#1d5e8a" strokeWidth={2} />
        {b1Holding && (
          <circle
            cx={xS1}
            cy={yB}
            r={14}
            fill="none"
            stroke="#d97706"
            strokeWidth={3}
            strokeDasharray={`${Math.max(4, holdArcFrac * 88)} 88`}
            transform={`rotate(-90 ${xS1} ${yB})`}
          />
        )}
        <circle cx={xS1} cy={yB} r={7} fill="#ffffff" stroke="#124f40" strokeWidth={2.6} />
        <text x={xS1} y={yB + 22} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#172822">
          S1 枢纽
        </text>
        <text x={xS1} y={yB + 35} textAnchor="middle" fontSize={9} fill="#4b6158" className="tabular-nums">
          图定 +{ph.toFixed(1)}m · 上限 +{cap.toFixed(1)}m
        </text>

        {/* Downstream Stations S2, S3, S4 with PER-STATION actual lateness */}
        {downstreamStations.map((ds) => {
          const passed = t >= ds.arrAct;
          const lateNow = t > ds.arrSched && !passed;
          const waitSpan = passed ? Math.max(0, t - ds.arrAct) : Math.max(0, t);
          const dotCount = passed ? Math.min(3, Math.floor(waitSpan / 2.5)) : Math.min(7, Math.max(1, Math.round(waitSpan / 1.4)));
          const dotCol = lateNow && ds.late > 0.05 ? "#b91c1c" : lateNow ? "#d97706" : "#15803d";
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
              {lateNow && ds.late > 0.05 && (
                <text x={ds.x} y={yB - 35} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#b91c1c" className="tabular-nums">
                  {ds.id} 晚 +{ds.late.toFixed(1)}m
                </text>
              )}
            </g>
          );
        })}

        {/* Animated Train A Pill */}
        {showTrainA && (
          <g transform={`translate(${trainAX}, ${yA})`}>
            <rect x={-12} y={-6} width={24} height={12} rx={3} fill="#1d5e8a" stroke="#ffffff" strokeWidth={1.4} />
            <text x={0} y={3} textAnchor="middle" fontSize={8} fontWeight={700} fill="#ffffff">
              A
            </text>
          </g>
        )}

        {/* Scheduled Ghost B1 (shows delay gap vs actual B1) */}
        {b1GhostX !== null && (
          <g transform={`translate(${b1GhostX}, ${yB - 9})`} opacity={0.45}>
            <rect x={-11} y={-5} width={22} height={10} rx={3} fill="none" stroke="#124f40" strokeWidth={1.5} strokeDasharray="3 2" />
            <text x={0} y={-8} textAnchor="middle" fontSize={8} fill="#4b6158">
              图定
            </text>
          </g>
        )}

        {/* Actual Train B1 (continuous 5-phase kinematics, ALWAYS visible, live 180 -> 225 passenger count!) */}
        <g transform={`translate(${b1State.x}, ${yB})`} opacity={b1State.opacity}>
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
          {/* Onboard passenger dots + live count (shifted cleanly right when sitting at S1 to prevent badge collision!) */}
          <g transform={`translate(${Math.abs(b1State.x - xS1) < 20 ? 30 : 0}, -16)`}>
            {[-10, -5, 0, 5, 10].map((ox, oi) => (
              <circle key={oi} cx={ox} cy={0} r={2} fill={onboardColor} />
            ))}
            {b1Boarded && (
              <>
                <circle cx={15} cy={0} r={2.2} fill="#1d5e8a" />
                <circle cx={20} cy={0} r={2.2} fill="#1d5e8a" />
              </>
            )}
            <text
              x={b1Boarded ? 4 : 0}
              y={-6}
              textAnchor="middle"
              fontSize={8.5}
              fontWeight={700}
              fill={b1Boarded ? "#1d5e8a" : onboardColor}
              className="tabular-nums"
            >
              {b1State.phase === "staged"
                ? `待进站 · ${b1Pax}人`
                : b1State.phase === "passed"
                  ? `已过 S4 · ${b1Pax}人`
                  : b1Boarded
                    ? `车上 ${b1Pax}人 (+${nT})`
                    : b1Holding
                      ? `等换乘 +${Math.max(0, t - ph).toFixed(1)}m · ${b1Pax}人`
                      : `车上 ${b1Pax}人`}
            </text>
          </g>
        </g>

        {/* Next-cycle Train B2 (picks up missed passengers and updates 180 -> 225!) */}
        {b2X !== null && (
          <g transform={`translate(${b2X}, ${yB})`}>
            <rect x={-13} y={-6} width={26} height={12} rx={3} fill="#3b8272" stroke="#ffffff" strokeWidth={1.4} />
            <text x={0} y={3} textAnchor="middle" fontSize={8} fontWeight={700} fill="#ffffff">
              {b2Label}
            </text>
            <g transform="translate(0, -14)">
              {b2Boarded && (
                <>
                  <circle cx={-3} cy={0} r={2} fill="#1d5e8a" />
                  <circle cx={3} cy={0} r={2} fill="#1d5e8a" />
                </>
              )}
              <text x={0} y={-5} textAnchor="middle" fontSize={8.5} fontWeight={600} fill={b2Boarded ? "#1d5e8a" : "#3b8272"} className="tabular-nums">
                {b2Boarded ? `车上 ${b2Pax}人 (+${nT})` : `车上 ${b2Pax}人`}
              </text>
            </g>
          </g>
        )}
      </svg>
    </div>
  );
};
