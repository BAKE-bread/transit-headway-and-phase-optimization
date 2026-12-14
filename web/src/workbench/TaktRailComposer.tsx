import React, { useEffect, useMemo, useState } from "react";
import { Lock, Unlock, SlidersHorizontal, Sparkles, Eye, Check, Plus, Trash2, ChevronDown } from "lucide-react";
import { autoChooseP4Layovers, autoStaggerP4Departures, buildP3CoreUniformPlan, parseTime, posMod } from "../evaluator/core";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import type { CorridorEnumResult, LockMap, VariableLockSpec } from "../bridge/client";
import { CLASS_STYLE } from "../views/SchematicView";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  locks: LockMap;
  corridorEnumResult: CorridorEnumResult | null;
  busy: boolean;
  anchorStation?: string | null;
  onAnchorChange?: (st: string) => void;
  onUpdateDraft: (patch: Partial<DraftControls>) => void;
  onSetLock: (key: string, spec: VariableLockSpec) => void;
  onPreviewGhost: (d: DraftControls | null) => void;
  onRunCorridorEnum: (rules: any[], cycles: number[]) => void;
}

type ParadigmId =
  | "core_uniform"
  | "pattern_uniform"
  | "compromise_balanced"
  | "anchor_and_fill"
  | "corridor_spec_enum"
  | "free_slots";

const PARADIGMS: { id: ParadigmId; label: string }[] = [
  { id: "core_uniform", label: "核心段均匀发车" },
  { id: "pattern_uniform", label: "各交路独立等间隔" },
  { id: "compromise_balanced", label: "核心与外围均衡" },
  { id: "anchor_and_fill", label: "主干定基、支线插空" },
  { id: "corridor_spec_enum", label: "按区段频率筛选" },
  { id: "free_slots", label: "逐班自由微调" },
];

const P3_TEMPLATES: { label: string; seq: ("full" | "short")[] }[] = [
  { label: "1:1 (大、小)", seq: ["full", "short"] },
  { label: "2:1 (大、大、小)", seq: ["full", "full", "short"] },
  { label: "1:2 (大、小、小)", seq: ["full", "short", "short"] },
  { label: "3:2 (大、大、小、大、小)", seq: ["full", "full", "short", "full", "short"] },
  { label: "2:3 (大、小、大、小、小)", seq: ["full", "short", "full", "short", "short"] },
  { label: "3:1 (大、大、大、小)", seq: ["full", "full", "full", "short"] },
];

const CLASS_CODE: Record<string, string> = {
  full: "F",
  short_turn: "S",
  branch_primary: "B1",
  branch_secondary: "B2",
  trunk_core_short: "C",
  junction_turnback: "J",
  branch_shuttle: "Sh",
  express: "E",
  local: "L",
};

function fmtMmSs(minVal: number): string {
  const sec = Math.round(posMod(minVal, 1440) * 60);
  const mm = Math.floor(sec / 60);
  const ss = sec % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

export const TaktRailComposer: React.FC<Props> = ({
  scenario,
  draft,
  evalOut,
  locks,
  corridorEnumResult,
  busy,
  anchorStation: controlledAnchor,
  onAnchorChange,
  onUpdateDraft,
  onSetLock,
  onPreviewGhost,
  onRunCorridorEnum,
}) => {
  const pt = scenario.meta.problem_type;
  const [paradigm, setParadigm] = useState<ParadigmId>(
    pt === "P3" && draft.p3InterleavingMode === "core_uniform" ? "core_uniform" : "pattern_uniform",
  );
  // Sync paradigm selector whenever draft.p3InterleavingMode changes (e.g. after adopting a candidate!)
  useEffect(() => {
    if (pt === "P3") {
      setParadigm(draft.p3InterleavingMode === "core_uniform" ? "core_uniform" : "pattern_uniform");
    }
  }, [pt, draft.p3InterleavingMode]);

  const [quantizeGrid, setQuantizeGrid] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [selectedSlotIdx, setSelectedSlotIdx] = useState<number | null>(null);
  const [previewAlignActive, setPreviewAlignActive] = useState(false);

  const T = draft.cyclePeriod ?? parseTime(scenario.service_plan.periodic_structure?.cycle_headway, 15);
  const patterns = scenario.service_plan.patterns;
  const trunkPatterns = useMemo(
    () => patterns.filter((p) => p.service_class !== "branch_shuttle"),
    [patterns],
  );
  const shuttlePattern = useMemo(
    () => patterns.find((p) => p.service_class === "branch_shuttle") ?? null,
    [patterns],
  );

  // Common anchor stations across active trunk patterns (guarantees valid back-calculation per review-5.md)
  const commonAnchors = useMemo(() => {
    if (trunkPatterns.length === 0) return ["S0"];
    let common = new Set(trunkPatterns[0].stops);
    for (const p of trunkPatterns.slice(1)) {
      const s = new Set(p.stops);
      common = new Set([...common].filter((x) => s.has(x)));
    }
    const ordered = trunkPatterns[0].stops.filter((x) => common.has(x));
    return ordered.length > 0 ? ordered : [trunkPatterns[0].stops[0]];
  }, [trunkPatterns]);

  const [localAnchor, setLocalAnchor] = useState<string>(
    commonAnchors.includes("S4") ? "S4" : commonAnchors[0],
  );
  const rawAnchor = controlledAnchor ?? localAnchor;
  const effAnchor = commonAnchors.includes(rawAnchor) ? rawAnchor : (commonAnchors.includes("S4") ? "S4" : commonAnchors[0]);
  const setAnchor = (nextSt: string) => {
    setLocalAnchor(nextSt);
    onAnchorChange?.(nextSt);
  };

  // Helper: extract TRUE cyclic forward departure events at any station directly from evalOut.trainRuns!
  const extractStationEvents = (stationId: string, includeShuttle = true) => {
    const seen = new Set<string>();
    const evs: {
      patternId: string;
      serviceClass: string;
      code: string;
      time: number;
      originTime: number;
    }[] = [];
    for (const run of evalOut.trainRuns) {
      if (run.direction !== "+") continue;
      if (!includeShuttle && run.serviceClass === "branch_shuttle") continue;
      const ptCall = run.points.find((p) => p.station === stationId);
      if (!ptCall) continue;
      const tMod = Math.round(posMod(ptCall.departure, T) * 100) / 100;
      const key = `${run.patternId}|${tMod.toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      evs.push({
        patternId: run.patternId,
        serviceClass: run.serviceClass,
        code: CLASS_CODE[run.serviceClass] ?? "P",
        time: tMod,
        originTime: Math.round(posMod(run.points[0]?.departure ?? 0, T) * 100) / 100,
      });
    }
    evs.sort((a, b) => a.time - b.time || a.code.localeCompare(b.code));
    return evs;
  };

  // Unified slot array derived from active scenario, draft & TRUE anchor station events!
  const slots = useMemo(() => {
    if (pt === "P3") {
      const fullPat = patterns.find((p) => p.service_class === "full") ?? patterns[0];
      const shortPat =
        patterns.find((p) => p.id === draft.shortPatternId) ??
        patterns.find((p) => p.service_class === "short_turn");
      if (draft.p3InterleavingMode === "core_uniform" && draft.p3InterleavingSeq?.length && shortPat) {
        const seq = draft.p3InterleavingSeq;
        const m = seq.length;
        const step = T / m;
        return seq.map((kind, i) => {
          const rawT = i * step + (kind === "short" ? (draft.p3CoreShift ?? 0) : 0);
          const time = quantizeGrid ? Math.round(rawT * 4) / 4 : rawT;
          return {
            idx: i,
            id: `slot_${i}`,
            kind,
            patternId: kind === "full" ? fullPat.id : shortPat.id,
            serviceClass: kind === "full" ? "full" : "short_turn",
            code: kind === "full" ? "F" : "S",
            time: posMod(time, T),
            delta: kind === "short" ? (draft.p3CoreShift ?? 0) : 0,
            tag: "",
          };
        });
      }
      // Project actual forward departure events at effAnchor so rail matches operating diagram!
      const proj = extractStationEvents(effAnchor, false);
      if (proj.length > 0) {
        return proj.map((ev, i) => ({
          idx: i,
          id: `slot_${i}`,
          kind: ev.serviceClass === "full" ? "full" : "short",
          patternId: ev.patternId,
          serviceClass: ev.serviceClass,
          code: ev.serviceClass === "full" ? "F" : "S",
          time: ev.time,
          delta: 0,
          tag: "",
        }));
      }
      const kf = Math.max(1, draft.kFull ?? 2);
      const ks = Math.max(0, draft.kShort ?? 0);
      const off = draft.offsetShort ?? T / 2;
      const list = [
        ...Array.from({ length: kf }, (_, i) => ({
          idx: i,
          id: `full_${i}`,
          kind: "full",
          patternId: fullPat.id,
          serviceClass: "full",
          code: "F",
          time: posMod((i * T) / kf, T),
          delta: 0,
          tag: "",
        })),
        ...(shortPat
          ? Array.from({ length: ks }, (_, i) => ({
              idx: kf + i,
              id: `short_${i}`,
              kind: "short",
              patternId: shortPat.id,
              serviceClass: "short_turn",
              code: "S",
              time: posMod(off + (i * T) / Math.max(1, ks), T),
              delta: 0,
              tag: "",
            }))
          : []),
      ].sort((a, b) => a.time - b.time);
      return list.map((item, i) => ({ ...item, idx: i }));
    }

    if (pt === "P4") {
      // TRUE anchor-section forward departure projection from evalOut.trainRuns!
      // When effAnchor === "S10", this shows exact S10 departure sequence (including B1, B2, C, AND Shuttle!)
      const includeSh = effAnchor === "S10" || (shuttlePattern?.stops.includes(effAnchor) ?? false);
      const proj = extractStationEvents(effAnchor, includeSh);
      if (proj.length > 0) {
        return proj.map((ev, i) => ({
          idx: i,
          id: `slot_${i}`,
          kind: ev.serviceClass,
          patternId: ev.patternId,
          serviceClass: ev.serviceClass,
          code: ev.code,
          time: ev.time,
          delta: 0,
          tag: "",
        }));
      }
      const trips = draft.p4PatternTrips ?? {};
      const deps = draft.p4PatternDepartures ?? {};
      const list: {
        idx: number;
        id: string;
        kind: string;
        patternId: string;
        serviceClass: string;
        code: string;
        time: number;
        delta: number;
        tag: string;
      }[] = [];
      for (const p of trunkPatterns) {
        const k = trips[p.id] ?? 0;
        if (k <= 0) continue;
        const arr = deps[p.id] ?? Array.from({ length: k }, (_, i) => (i * T) / k);
        arr.slice(0, k).forEach((tVal, j) => {
          list.push({
            idx: list.length,
            id: `${p.id}_${j}`,
            kind: p.service_class,
            patternId: p.id,
            serviceClass: p.service_class,
            code: CLASS_CODE[p.service_class] ?? "P",
            time: posMod(tVal, T),
            delta: 0,
            tag: "",
          });
        });
      }
      list.sort((a, b) => a.time - b.time);
      return list.map((item, i) => ({ ...item, idx: i }));
    }

    if (pt === "P7") {
      const locPat = patterns.find((p) => p.service_class === "local" || p.service_class === "full") ?? patterns[0];
      const expPat = patterns.find((p) => p.service_class === "express");
      const kl = Math.max(1, draft.kLocal ?? 2);
      const ke = Math.max(0, draft.kExpress ?? 0);
      const locDeps =
        draft.localDepartures && draft.localDepartures.length === kl
          ? draft.localDepartures
          : Array.from({ length: kl }, (_, i) => (i * T) / kl);
      const ovActive = Object.entries(draft.overtakeDwell ?? {})
        .filter(([, v]) => v > 0)
        .map(([st, v]) => `${st}+${v}m`)
        .join(",");
      const list = [
        ...locDeps.map((tVal, i) => ({
          idx: i,
          id: `loc_${i}`,
          kind: "local",
          patternId: locPat.id,
          serviceClass: "local",
          code: "L",
          time: posMod(tVal, T),
          delta: 0,
          tag: ovActive && i === 0 ? `∥${ovActive}` : "",
        })),
        ...(expPat && ke > 0
          ? Array.from({ length: ke }, (_, i) => ({
              idx: kl + i,
              id: `exp_${i}`,
              kind: "express",
              patternId: expPat.id,
              serviceClass: "express",
              code: "E",
              time: posMod((draft.expressOffset ?? 0) + (i * T) / ke, T),
              delta: 0,
              tag: ovActive ? `⚡${Object.keys(draft.overtakeDwell ?? {})[0] ?? "S4"}` : "",
            }))
          : []),
      ].sort((a, b) => a.time - b.time);
      return list.map((item, i) => ({ ...item, idx: i }));
    }

    return [];
  }, [pt, patterns, trunkPatterns, draft, T, quantizeGrid]);

  const totalSlots = Math.max(1, slots.length);
  const h0 = T / totalSlots;
  const totalTph = (60 * totalSlots) / Math.max(0.5, T);
  const nonGridWarning = Math.abs((h0 * 4) - Math.round(h0 * 4)) > 1e-4;

  // Compute P3 ideal reverse alignment draft for preview & commit
  const p3AlignedDraft = useMemo((): { draft: DraftControls; deltaLay: number; idealLay: number } | null => {
    if (pt !== "P3" || draft.p3InterleavingMode !== "core_uniform" || !draft.p3InterleavingSeq?.length) return null;
    const plan = buildP3CoreUniformPlan(
      scenario,
      T,
      draft.p3InterleavingSeq,
      draft.shortPatternId,
      0,
      draft.layoverFullEnd,
    );
    const idealLay = Math.round(plan.idealShortLayover * 100) / 100;
    const deltaLay = Math.round((idealLay - (draft.layoverShortEnd ?? 4)) * 100) / 100;
    return {
      draft: { ...draft, p3CoreShift: 0, layoverShortEnd: idealLay },
      deltaLay,
      idealLay,
    };
  }, [pt, scenario, T, draft]);

  const applyP3Sequence = (seq: ("full" | "short")[], alignLay = false) => {
    const plan = buildP3CoreUniformPlan(scenario, T, seq, draft.shortPatternId, 0, draft.layoverFullEnd);
    onUpdateDraft({
      p3InterleavingMode: "core_uniform",
      p3InterleavingSeq: seq,
      p3CoreShift: 0,
      kFull: plan.kFull,
      kShort: plan.kShort,
      ...(alignLay && plan.kShort > 0 ? { layoverShortEnd: Math.round(plan.idealShortLayover * 100) / 100 } : {}),
    });
    setParadigm("core_uniform");
  };

  // Equalize P4 trunk departures strictly uniformly when M1 selected
  const applyP4CoreUniform = (nextT = T, nextTrips = draft.p4PatternTrips ?? {}) => {
    const seqPats: string[] = [];
    for (const p of trunkPatterns) {
      const k = nextTrips[p.id] ?? 0;
      for (let i = 0; i < k; i++) seqPats.push(p.id);
    }
    const m = Math.max(1, seqPats.length);
    const newDeps: Record<string, number[]> = { ...(draft.p4PatternDepartures ?? {}) };
    for (const p of trunkPatterns) newDeps[p.id] = [];
    seqPats.forEach((pid, idx) => {
      newDeps[pid].push(Math.round(((idx * nextT) / m) * 100) / 100);
    });
    onUpdateDraft({ cyclePeriod: nextT, p4PatternTrips: nextTrips, p4PatternDepartures: newDeps });
  };

  const handleCycleChange = (newT: number) => {
    if (!Number.isFinite(newT) || newT < 6 || newT > 60) return;
    if (pt === "P4" && paradigm === "core_uniform") {
      applyP4CoreUniform(newT, draft.p4PatternTrips ?? {});
    } else {
      onUpdateDraft({ cyclePeriod: newT });
    }
  };

  const handleParadigmSwitch = (nextP: ParadigmId) => {
    setParadigm(nextP);
    if (pt === "P3") {
      if (nextP === "core_uniform") {
        const curSeq =
          draft.p3InterleavingSeq && draft.p3InterleavingSeq.length >= 2
            ? draft.p3InterleavingSeq
            : (["full", "full", "short", "full", "short"] as ("full" | "short")[]);
        applyP3Sequence(curSeq, false);
      } else if (nextP === "pattern_uniform") {
        onUpdateDraft({ p3InterleavingMode: "independent", p3CoreShift: 0 });
      }
    } else if (pt === "P4" && nextP === "core_uniform") {
      applyP4CoreUniform(T, draft.p4PatternTrips ?? {});
    }
  };

  // Helper: compute exact cyclic min/avg/max headway at a station for a subset of service classes
  const calcCyclicGaps = (stationId: string, classes: string[]) => {
    const times = extractStationEvents(stationId, true)
      .filter((e) => classes.includes(e.serviceClass))
      .map((e) => e.time);
    if (times.length === 0) return null;
    const gaps = times.map((tVal, i) => (i < times.length - 1 ? times[i + 1] - tVal : times[0] + T - tVal));
    const minG = Math.min(...gaps);
    const maxG = Math.max(...gaps);
    const avgG = T / times.length;
    return { count: times.length, minG, avgG, maxG, tph: (60 * times.length) / T };
  };

  // Build corridor compliance checks for right column (always showing min/avg/max AND global fleet status!)
  const corridorLights = useMemo(() => {
    const gapsFwd = evalOut.headwayStrip.map((s) => s.gap);
    const minF = gapsFwd.length ? Math.min(...gapsFwd) : T;
    const maxF = gapsFwd.length ? Math.max(...gapsFwd) : T;
    const avgF = gapsFwd.length ? T / gapsFwd.length : T;
    const rows: { name: string; stats: string; sub?: string; status: "ok" | "warn" | "error" }[] = [
      {
        name: pt === "P4" ? "干线核心 (S4–S10)" : pt === "P7" ? "全线综合" : "重叠核心段",
        stats: `${minF.toFixed(1)}/${avgF.toFixed(1)}/${maxF.toFixed(1)}m`,
        sub: `最小/均/最长 · CV ${evalOut.cv.toFixed(2)}`,
        status: minF < 2 - 1e-4 ? "error" : evalOut.cv > 0.25 ? "warn" : "ok",
      },
    ];
    if (pt === "P3") {
      const kf = Math.max(1, draft.kFull ?? 1);
      const avgOut = T / kf;
      rows.push({
        name: "外围区段 (仅大交路)",
        stats: `均 ${avgOut.toFixed(1)}m (${((60 * kf) / T).toFixed(1)}/h)`,
        status: minF >= 2 - 1e-4 ? "ok" : "warn",
      });
    } else if (pt === "P4") {
      const b1Stat = calcCyclicGaps("S10", ["branch_primary", "trunk_core_short"]);
      const b2Stat = calcCyclicGaps("S10", ["branch_secondary", "branch_shuttle"]);
      const kSh = shuttlePattern ? (draft.p4PatternTrips?.[shuttlePattern.id] ?? 0) : 0;
      rows.push({
        name: "主支线 (S10–S15)",
        stats: b1Stat ? `${b1Stat.minG.toFixed(1)}/${b1Stat.avgG.toFixed(1)}/${b1Stat.maxG.toFixed(1)}m` : "停开",
        sub: b1Stat ? `${b1Stat.tph.toFixed(1)} 列/h` : undefined,
        status: !b1Stat ? "error" : b1Stat.minG < 2 - 1e-4 ? "error" : "ok",
      });
      rows.push({
        name: kSh > 0 ? "辅支含穿梭 (S10–S20)" : "辅支线 (S10–S20)",
        stats: b2Stat ? `${b2Stat.minG.toFixed(1)}/${b2Stat.avgG.toFixed(1)}/${b2Stat.maxG.toFixed(1)}m` : "停开",
        sub: b2Stat ? `最长 ${b2Stat.maxG.toFixed(1)}m · ${b2Stat.tph.toFixed(1)} 列/h` : undefined,
        status: !b2Stat ? "error" : b2Stat.minG < 2 - 1e-4 ? "error" : b2Stat.maxG > b2Stat.avgG * 1.35 ? "warn" : "ok",
      });
    } else if (pt === "P7") {
      const maxWait = draft.maxLocalWait ?? 12;
      const curMax = Number(evalOut.extraMetrics.maxLocalGap ?? maxF);
      rows.push({
        name: "小站最大等车",
        stats: `${curMax.toFixed(1)}m / ≤${maxWait}m`,
        status: curMax > maxWait + 1e-4 ? "error" : curMax > maxWait - 1 ? "warn" : "ok",
      });
    }
    // Always display global fleet constraint alongside corridor checks so green section lights never mask fleet overflow!
    const flMax = evalOut.fleetMax;
    const flOver = flMax !== undefined && evalOut.fleetActive > flMax;
    rows.push({
      name: "全局车底校核",
      stats: `${evalOut.fleetActive}${flMax ? ` / ${flMax}` : ""} 列`,
      sub: flOver ? `超上限 +${evalOut.fleetActive - flMax!} 列` : "全局资源正常",
      status: flOver ? "error" : "ok",
    });
    return rows;
  }, [pt, evalOut, T, draft, trunkPatterns, shuttlePattern]);

  const handleRunM5 = () => {
    const rules =
      pt === "P4"
        ? [
            { name: "干线核心", from_station: effAnchor, to_station: "S10", direction: "+", min_headway: 2, max_avg_headway: 5, max_headway: 6 },
          ]
        : [
            { name: "重叠核心", from_station: effAnchor, to_station: scenario.infrastructure.stations[Math.floor(scenario.infrastructure.stations.length / 2)].id, direction: "+", min_headway: 2, max_avg_headway: 5, max_headway: 6 },
          ];
    onRunCorridorEnum(rules, [12, 15, 18, 20, 24]);
  };

  if (!["P3", "P4", "P7"].includes(pt)) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-xs text-[#4b6158]">
        当前场景（{pt}）为单交路/非周期结构，周期多交路编排台适用于 P3（大小交路）、P4（Y 形分叉）与 P7（快慢车越行）。
      </div>
    );
  }

  const shuttleTrips = shuttlePattern ? (draft.p4PatternTrips?.[shuttlePattern.id] ?? 0) : 0;

  return (
    <div className="flex h-full flex-col bg-white text-xs text-[#172822]">
      {/* Parameter strip with generous CJK line-height so characters never clip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dce6e0] bg-[#f8faf9] px-3 py-1.5 leading-normal">
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <span className="shrink-0 text-xs leading-normal text-[#4b6158]">排班方式</span>
            <select
              aria-label="排班方式"
              value={paradigm}
              onChange={(e) => handleParadigmSwitch(e.target.value as ParadigmId)}
              className="rounded border border-[#ccd8d1] bg-white px-2 py-1 text-xs font-semibold leading-normal text-[#124f40]"
            >
              {PARADIGMS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <span className="shrink-0 text-xs leading-normal text-[#4b6158]">观测站</span>
            <select
              aria-label="观测站"
              value={effAnchor}
              onChange={(e) => setAnchor(e.target.value)}
              className="rounded border border-[#ccd8d1] bg-white px-2 py-1 font-mono text-xs font-semibold leading-normal"
            >
              {commonAnchors.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </label>

          {/* 3-way linked T / h0 / TPH */}
          <div className="flex items-center gap-1.5 rounded border border-[#dce6e0] bg-white px-2 py-0.5 font-mono text-xs leading-normal tabular-nums">
            <span className="text-[#4b6158]">T</span>
            <input
              aria-label="节拍周期 T"
              type="number"
              min={6}
              max={60}
              step={0.5}
              value={Number(T.toFixed(2))}
              onChange={(e) => handleCycleChange(Number(e.target.value))}
              className="w-14 rounded border border-[#e5ece8] px-1 py-0.5 text-right font-semibold leading-normal text-[#124f40]"
            />
            <span className="text-[#4b6158]">
              m ⇄ h<sub className="text-[9px]">0</sub>
            </span>
            <input
              aria-label="核心平均步长 h0"
              type="number"
              min={1.5}
              max={20}
              step={0.25}
              value={Number(h0.toFixed(2))}
              onChange={(e) => handleCycleChange(Math.round(Number(e.target.value) * totalSlots * 4) / 4)}
              className="w-14 rounded border border-[#e5ece8] px-1 py-0.5 text-right font-semibold leading-normal text-[#1d5e8a]"
            />
            <span className="text-[#4b6158]">m ⇄</span>
            <span className="font-semibold text-[#172822]">{totalTph.toFixed(1)} 列/h</span>
          </div>

          {nonGridWarning && paradigm === "core_uniform" && (
            <label className="flex items-center gap-1 text-[10.5px] text-[#b45309]" title="T/M 无法整除 0.25m 网格">
              <input
                type="checkbox"
                checked={quantizeGrid}
                onChange={(e) => setQuantizeGrid(e.target.checked)}
                className="h-3 w-3 accent-[#b45309]"
              />
              0.25m对齐
            </label>
          )}

          {/* Real executable alignment / coupling actions (no decorative dead toggles!) */}
          {pt === "P4" && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  const deps = autoStaggerP4Departures(scenario, T, draft.p4PatternTrips ?? {});
                  const lays = autoChooseP4Layovers(scenario, T, draft.p4PatternTrips ?? {}, deps, draft.p4BranchLayovers ?? {});
                  onUpdateDraft({ p4PatternDepartures: deps, p4BranchLayovers: lays });
                }}
                title="自动错开各交路正向发车，并微调折返停留以对齐返程间隔"
                className="whitespace-nowrap rounded border border-[#124f40]/40 bg-white px-2 py-1 text-[11px] font-semibold leading-normal text-[#124f40] hover:bg-[#e9f2ec]"
              >
                自动错峰对齐
              </button>
            </div>
          )}
          {pt === "P7" && (
            <button
              type="button"
              onClick={() => onUpdateDraft({ p7Bidirectional: !draft.p7Bidirectional })}
              className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold ${
                draft.p7Bidirectional
                  ? "border-[#124f40] bg-[#124f40] text-white"
                  : "border-[#ccd8d1] bg-white text-[#172822] hover:bg-[#f4f6f4]"
              }`}
            >
              {draft.p7Bidirectional ? "双向耦合运行" : "单向正向优化"}
            </button>
          )}
        </div>

        <div className="relative flex items-center gap-1.5">
          {pt === "P3" && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowTemplates((v) => !v)}
                className="inline-flex items-center gap-1 rounded border border-[#ccd8d1] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#172822] hover:bg-[#f4f6f4]"
              >
                模板
                <ChevronDown className="h-3 w-3" />
              </button>
              {showTemplates && (
                <div className="absolute right-0 top-full z-40 mt-1 w-48 rounded-lg border border-[#ccd8d1] bg-white p-1 shadow-lg">
                  {P3_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      onClick={() => {
                        applyP3Sequence(tpl.seq, false);
                        setShowTemplates(false);
                      }}
                      className="block w-full rounded px-2 py-1 text-left text-[11px] hover:bg-[#e9f2ec]"
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={handleRunM5}
            title="按核心段与支线频率上下限筛选可行周期排班方案"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[#1d5e8a] bg-[#eef5fa] px-2 py-1 text-[11px] font-semibold leading-normal text-[#1d5e8a] hover:bg-[#dfedf7] disabled:opacity-45"
          >
            <Sparkles className="h-3 w-3" />
            筛选可行排班
          </button>
        </div>
      </div>

      {/* Corridor enumeration compact result ribbon (if present) */}
      {corridorEnumResult && corridorEnumResult.plans.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-[#dbe9f3] bg-[#f4f9fc] px-3 py-1 text-[11px]">
          <span className="shrink-0 font-semibold text-[#1d5e8a]">
            可行周期序列 ({corridorEnumResult.total_feasible})：
          </span>
          {corridorEnumResult.plans.slice(0, 6).map((plan, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => {
                if (pt === "P3") {
                  const fullPat = patterns.find((p) => p.service_class === "full")!;
                  const seq = plan.sequence.map((pid) => (pid === fullPat.id ? "full" : "short")) as ("full" | "short")[];
                  onUpdateDraft({ cyclePeriod: plan.cycle_period });
                  applyP3Sequence(seq, false);
                } else if (pt === "P4") {
                  applyP4CoreUniform(plan.cycle_period, plan.pattern_trips);
                }
              }}
              className="shrink-0 rounded border border-[#b9d4e6] bg-white px-2 py-0.5 font-mono text-[10.5px] hover:bg-[#e9f2ec]"
            >
              T={plan.cycle_period}m · {plan.slot_count}槽 · {plan.fleet_estimate}列 · CV {plan.max_corridor_cv.toFixed(2)}
            </button>
          ))}
        </div>
      )}

      {/* Responsive 3-Column Wide Horizontal Body (generous widths so CJK labels never clip!) */}
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[#e5ece8] overflow-y-auto lg:grid-cols-[240px_minmax(0,1fr)_226px] lg:divide-x lg:divide-y-0 lg:overflow-hidden">
        {/* Col 1: Active Patterns & Ratios */}
        <div className="space-y-1 overflow-y-auto p-2 leading-normal">
          <div className="flex items-center justify-between gap-1 text-[11px] font-semibold leading-normal text-[#4b6158]">
            <span className="whitespace-nowrap">交路配比（{slots.length}班/周期）</span>
            {pt === "P3" && draft.p3InterleavingMode === "core_uniform" && (
              <button
                type="button"
                onClick={() => {
                  const cur = [...(draft.p3InterleavingSeq ?? ["full", "short"]), "short" as const];
                  if (cur.length <= 10) applyP3Sequence(cur, false);
                }}
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-[#ccd8d1] px-1.5 py-0.5 text-[10.5px] leading-normal text-[#124f40] hover:bg-[#e9f2ec]"
              >
                <Plus className="h-2.5 w-2.5" />班次
              </button>
            )}
          </div>

          {trunkPatterns.map((p) => {
            const st = CLASS_STYLE[p.service_class] ?? { color: "#124f40", label: p.id };
            const code = CLASS_CODE[p.service_class] ?? "P";
            const cnt =
              pt === "P3"
                ? p.service_class === "full"
                  ? (draft.kFull ?? 2)
                  : p.id === (draft.shortPatternId ?? patterns.find((x) => x.service_class === "short_turn")?.id)
                    ? (draft.kShort ?? 0)
                    : 0
                : pt === "P4"
                  ? (draft.p4PatternTrips?.[p.id] ?? 0)
                  : p.service_class === "express"
                    ? (draft.kExpress ?? 0)
                    : (draft.kLocal ?? 2);
            const tph = (60 * cnt) / Math.max(1, T);
            const changeTrips = (delta: number) => {
              const nv = Math.max(p.service_class === "full" || p.service_class === "local" ? 1 : 0, Math.min(8, cnt + delta));
              if (pt === "P3") {
                if (p.service_class === "full") onUpdateDraft({ kFull: nv, p3InterleavingMode: "independent" });
                else onUpdateDraft({ shortPatternId: p.id, kShort: nv, p3InterleavingMode: "independent" });
              } else if (pt === "P4") {
                const nextT = { ...(draft.p4PatternTrips ?? {}), [p.id]: nv };
                applyP4CoreUniform(T, nextT);
              } else if (pt === "P7") {
                if (p.service_class === "express") onUpdateDraft({ kExpress: nv });
                else onUpdateDraft({ kLocal: nv });
              }
            };
            return (
              <div key={p.id} className="flex items-center justify-between gap-1 rounded border border-[#e5ece8] bg-[#fafcfb] px-1.5 py-1">
                <div className="flex min-w-0 items-center gap-1" title={`${st.label} (${code}) ${p.stops[0]}-${p.stops[p.stops.length - 1]}`}>
                  <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: st.color }} />
                  <span className="shrink-0 text-[10.5px] font-bold text-[#172822]">{st.label.replace("站站停", "").replace("跨站", "").replace("干线核心小交路", "核心")}</span>
                  <span className="font-mono text-[9.5px] text-[#4b6158]">({code})</span>
                </div>
                <div className="flex shrink-0 items-center gap-1 tabular-nums">
                  <button
                    type="button"
                    aria-label={`减少 ${code} 班次`}
                    onClick={() => changeTrips(-1)}
                    className="inline-flex h-5 w-5 items-center justify-center rounded border border-[#ccd8d1] bg-white text-xs leading-none hover:bg-[#f4f6f4]"
                  >
                    -
                  </button>
                  <span className="w-4 text-center font-mono text-xs font-bold">{cnt}</span>
                  <button
                    type="button"
                    aria-label={`增加 ${code} 班次`}
                    onClick={() => changeTrips(1)}
                    className="inline-flex h-5 w-5 items-center justify-center rounded border border-[#ccd8d1] bg-white text-xs leading-none hover:bg-[#f4f6f4]"
                  >
                    +
                  </button>
                  <span className="w-9 text-right font-mono text-[10.5px] text-[#4b6158]">{tph.toFixed(0)}/h</span>
                </div>
              </div>
            );
          })}

          {/* P4 Separate Feeder Shuttle Group */}
          {pt === "P4" && shuttlePattern && (
            <div className="mt-1 border-t border-dashed border-[#ccd8d1] pt-1.5">
              <div className="mb-1 text-[10px] font-semibold text-[#b91c1c]">独立组 · 辅支穿梭 (S10)</div>
              <div className="flex items-center justify-between rounded border border-red-200 bg-red-50/40 px-1.5 py-1">
                <span className="font-mono text-[10.5px] font-bold text-[#b91c1c]">
                  Sh {shuttlePattern.stops[0]}-{shuttlePattern.stops[shuttlePattern.stops.length - 1]}
                </span>
                <div className="flex items-center gap-1 tabular-nums">
                  <button
                    type="button"
                    onClick={() => {
                      const nextT = { ...(draft.p4PatternTrips ?? {}), [shuttlePattern.id]: Math.max(0, shuttleTrips - 1) };
                      onUpdateDraft({ p4PatternTrips: nextT });
                    }}
                    className="inline-flex h-5 w-5 items-center justify-center rounded border border-red-200 bg-white text-xs leading-none hover:bg-red-50"
                  >
                    -
                  </button>
                  <span className="w-4 text-center font-mono text-xs font-bold">{shuttleTrips}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const nextT = { ...(draft.p4PatternTrips ?? {}), [shuttlePattern.id]: Math.min(6, shuttleTrips + 1) };
                      onUpdateDraft({ p4PatternTrips: nextT });
                    }}
                    className="inline-flex h-5 w-5 items-center justify-center rounded border border-red-200 bg-white text-xs leading-none hover:bg-red-50"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Col 2: Proportional Takt-Rail Timeline [0, T) */}
        <div className="flex flex-col justify-between overflow-x-auto px-3 py-2">
          <div>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10.5px] text-[#4b6158] tabular-nums">
              <span>
                断面 <b className="font-mono text-[#124f40]">{effAnchor}</b> 正向离站节拍 [00:00 — {fmtMmSs(T)})
              </span>
              <span className="font-mono" title="CV 为核心段同向发车间隔变异系数（0.00 = 完全均匀）">
                核心间隔 CV⁺ <b className={evalOut.cv <= 0.02 ? "text-[#15803d]" : "text-[#b45309]"}>{evalOut.cv.toFixed(2)}</b>
                {" · "}
                CV⁻{" "}
                <b className={(evalOut.cvBwd ?? 0) <= 0.02 ? "text-[#15803d]" : "text-[#b45309]"}>
                  {(evalOut.cvBwd ?? 0).toFixed(2)}
                </b>
              </span>
            </div>

            {/* Forward + Rail */}
            <div className="relative rounded-lg border border-[#dce6e0] bg-[#fafcfb] px-3 py-2.5">
              {/* Time ticks */}
              <div className="mb-1 flex justify-between font-mono text-[9.5px] text-[#64748b] tabular-nums">
                {[0, 0.25, 0.5, 0.75, 1].map((frac) => (
                  <span key={frac}>{fmtMmSs(T * frac)}</span>
                ))}
              </div>
              {(() => {
                // Keep 00:00 and late-cycle pills strictly inside container bounds (prevents left/right clipping!)
                const pcts = slots.map((sl) => Math.max(8, Math.min(92, (sl.time / Math.max(0.5, T)) * 100)));
                const lanes: number[] = [];
                const lastPctPerLane = [-100, -100];
                for (let idx = 0; idx < pcts.length; idx++) {
                  if (pcts[idx] - lastPctPerLane[0] >= 14) {
                    lanes.push(0);
                    lastPctPerLane[0] = pcts[idx];
                  } else {
                    lanes.push(1);
                    lastPctPerLane[1] = pcts[idx];
                  }
                }
                const hasStagger = lanes.some((l) => l > 0);
                return (
                  <div className={`relative w-full border-t border-[#ccd8d1] ${hasStagger ? "h-[78px]" : "h-12"}`}>
                    {slots.map((sl, i) => {
                      const pct = pcts[i];
                      const lane = lanes[i];
                      const style = CLASS_STYLE[sl.serviceClass] ?? { color: "#124f40" };
                      // Unified slot_{i} lock key consumed by backend across P3, P4, AND P7 (C04!)
                      const lockKey = `slot_${i}`;
                      const lockSpec = locks[lockKey];
                      const isPinned = lockSpec?.mode === "pinned";
                      const isSelected = selectedSlotIdx === i;
                      const nextTime = i < slots.length - 1 ? slots[i + 1].time : slots[0].time + T;
                      const gap = nextTime - sl.time;
                      return (
                        <div
                          key={sl.id}
                          style={{ left: `${pct}%`, top: lane === 0 ? 4 : 40 }}
                          className="absolute -translate-x-1/2"
                        >
                          {lane > 0 && (
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute -top-9 left-1/2 h-9 w-px -translate-x-1/2 bg-[#b5c7be]"
                            />
                          )}
                          <button
                            type="button"
                            aria-label={`槽位 ${i + 1} ${sl.code} ${fmtMmSs(sl.time)} ${isPinned ? "已锁定" : "自由"}`}
                            onClick={() => setSelectedSlotIdx(isSelected ? null : i)}
                            onKeyDown={(e) => {
                              if (e.key === "l" || e.key === "L") {
                                e.preventDefault();
                                onSetLock(lockKey, isPinned ? { mode: "free" } : { mode: "pinned", value: sl.kind });
                              } else if (e.key === "ArrowRight") {
                                setSelectedSlotIdx((i + 1) % slots.length);
                              } else if (e.key === "ArrowLeft") {
                                setSelectedSlotIdx((i - 1 + slots.length) % slots.length);
                              }
                            }}
                            className={`flex items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-white shadow-sm transition ${
                              isSelected ? "ring-2 ring-[#172822] ring-offset-1" : ""
                            }`}
                            style={{ backgroundColor: style.color }}
                          >
                            <span>#{i + 1}</span>
                            <span>{sl.code}</span>
                            {isPinned ? <Lock className="h-2.5 w-2.5" /> : null}
                          </button>
                          <div
                            className="mt-0.5 flex flex-col items-center whitespace-nowrap text-center font-mono text-[9.5px] leading-tight text-[#4b6158] tabular-nums"
                            title={sl.tag ? `${fmtMmSs(sl.time)} · ${sl.tag}` : fmtMmSs(sl.time)}
                          >
                            <span>{fmtMmSs(sl.time)}</span>
                            {sl.tag && (
                              <span className="max-w-[68px] truncate font-sans text-[9px] font-semibold text-[#b45309]">
                                {sl.tag.startsWith("∥") ? "待避" : sl.tag}
                              </span>
                            )}
                          </div>
                          <div className="sr-only">间隔 {gap.toFixed(1)}m</div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Selected slot compact inline editor bar (replaces cramped popover overflow) */}
              {selectedSlotIdx !== null && slots[selectedSlotIdx] && (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded border border-[#124f40]/30 bg-white px-2 py-1 text-[11px]">
                  {(() => {
                    const sl = slots[selectedSlotIdx];
                    const lockKey = `slot_${selectedSlotIdx}`;
                    const isPinned = locks[lockKey]?.mode === "pinned";
                    return (
                      <>
                        <div className="flex items-center gap-2 font-mono">
                          <span className="font-bold text-[#124f40]">
                            槽位 #{selectedSlotIdx + 1} ({sl.code}) · {fmtMmSs(sl.time)}
                          </span>
                          {pt === "P3" && draft.p3InterleavingMode === "core_uniform" && draft.p3InterleavingSeq && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextSeq = [...draft.p3InterleavingSeq!];
                                const nxt = nextSeq[selectedSlotIdx] === "full" ? "short" : "full";
                                if (nxt === "short" && nextSeq.filter((x) => x === "full").length <= 1) return;
                                nextSeq[selectedSlotIdx] = nxt;
                                applyP3Sequence(nextSeq, false);
                              }}
                              className="rounded border border-[#ccd8d1] px-1.5 py-0.5 text-[10.5px] font-semibold hover:bg-[#e9f2ec]"
                            >
                              切换大/小
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              onSetLock(lockKey, isPinned ? { mode: "free" } : { mode: "pinned", value: sl.kind })
                            }
                            className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${
                              isPinned
                                ? "border-[#172822] bg-[#e5ece8] text-[#172822]"
                                : "border-dashed border-[#94a3b8] text-[#4b6158] hover:bg-[#f4f6f4]"
                            }`}
                          >
                            {isPinned ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                            {isPinned ? "已锁槽位" : "锁此槽位"}
                          </button>
                        </div>
                        {pt === "P3" && draft.p3InterleavingMode === "core_uniform" && (draft.p3InterleavingSeq?.length ?? 0) > 2 && (
                          <button
                            type="button"
                            onClick={() => {
                              const nextSeq = [...(draft.p3InterleavingSeq ?? [])];
                              nextSeq.splice(selectedSlotIdx, 1);
                              if (!nextSeq.includes("full")) nextSeq[0] = "full";
                              setSelectedSlotIdx(null);
                              applyP3Sequence(nextSeq, false);
                            }}
                            className="inline-flex items-center gap-0.5 rounded border border-red-200 px-1.5 py-0.5 text-[10.5px] text-red-700 hover:bg-red-50"
                          >
                            <Trash2 className="h-3 w-3" />删槽
                          </button>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* P4 Independent Shuttle Rail using TRUE S10 forward departures from evalOut / draft! */}
            {pt === "P4" && shuttlePattern && shuttleTrips > 0 && (() => {
              const shEvents = extractStationEvents("S10", true).filter((e) => e.serviceClass === "branch_shuttle");
              const shTimes =
                shEvents.length > 0
                  ? shEvents.map((e) => e.time)
                  : (draft.p4PatternDepartures?.[shuttlePattern.id] ?? Array.from({ length: shuttleTrips }, (_, i) => posMod((i * T) / shuttleTrips + 1, T)));
              const nudgeShuttle = (delta: number) => {
                const nextDeps = shTimes.map((tv) => Math.round(posMod(tv + delta, T) * 4) / 4);
                onUpdateDraft({
                  p4PatternDepartures: {
                    ...(draft.p4PatternDepartures ?? {}),
                    [shuttlePattern.id]: nextDeps,
                  },
                });
              };
              return (
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5 rounded border border-red-200 bg-red-50/30 px-2.5 py-1 text-[10.5px] tabular-nums">
                  <span className="font-semibold text-[#b91c1c]">
                    辅支穿梭 (S10 正向离站 · 间隔 {(T / shuttleTrips).toFixed(1)}m)
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[#b91c1c]">
                    {shTimes.map((tv, i) => (
                      <span key={i} className="rounded border border-red-300 bg-white px-1.5 py-0.5 font-bold">
                        Sh#{i + 1} {fmtMmSs(tv)}
                      </span>
                    ))}
                    <button
                      type="button"
                      onClick={() => nudgeShuttle(-0.5)}
                      title="穿梭发车提前 0.5 分钟"
                      className="rounded border border-red-300 bg-white px-1.5 py-0.5 text-[10px] hover:bg-red-50"
                    >
                      -0.5m
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeShuttle(0.5)}
                      title="穿梭发车推迟 0.5 分钟"
                      className="rounded border border-red-300 bg-white px-1.5 py-0.5 text-[10px] hover:bg-red-50"
                    >
                      +0.5m
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Bottom return-alignment bar with hover + keyboard/click preview */}
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 text-[#4b6158] tabular-nums">
              {pt === "P3" && (
                <>
                  <span>小交路折返 {(draft.layoverShortEnd ?? 4).toFixed(2)}m</span>
                  <span>·</span>
                  <span>核心微调 {(draft.p3CoreShift ?? 0).toFixed(2)}m</span>
                </>
              )}
              {pt === "P4" && <span>主支/辅支折返可在右栏「属性」或运行图返程点直接微调</span>}
              {pt === "P7" && <span>模式：{draft.p7Bidirectional ? "双向耦合" : "单向"}</span>}
            </div>
            {p3AlignedDraft && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={previewAlignActive}
                  onMouseEnter={() => onPreviewGhost(p3AlignedDraft.draft)}
                  onMouseLeave={() => {
                    if (!previewAlignActive) onPreviewGhost(null);
                  }}
                  onFocus={() => onPreviewGhost(p3AlignedDraft.draft)}
                  onBlur={() => {
                    if (!previewAlignActive) onPreviewGhost(null);
                  }}
                  onClick={() => {
                    const next = !previewAlignActive;
                    setPreviewAlignActive(next);
                    onPreviewGhost(next ? p3AlignedDraft.draft : null);
                  }}
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] font-semibold ${
                    previewAlignActive
                      ? "border-[#1d5e8a] bg-[#eef5fa] text-[#1d5e8a]"
                      : "border-[#ccd8d1] bg-white text-[#4b6158] hover:bg-[#f4f6f4]"
                  }`}
                >
                  <Eye className="h-3 w-3" />
                  预览对齐 ({p3AlignedDraft.deltaLay >= 0 ? "+" : ""}
                  {p3AlignedDraft.deltaLay.toFixed(2)}m)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewAlignActive(false);
                    onPreviewGhost(null);
                    onUpdateDraft({
                      p3CoreShift: 0,
                      layoverShortEnd: p3AlignedDraft.idealLay,
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded bg-[#124f40] px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-[#0d3c30]"
                >
                  <Check className="h-3 w-3" />
                  对齐返程
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Col 3: Corridor Compliance Lights */}
        <div className="space-y-1 overflow-y-auto p-2 leading-normal">
          <div className="flex items-center gap-1 text-[11px] font-semibold leading-normal text-[#4b6158]">
            <SlidersHorizontal className="h-3 w-3 shrink-0" />
            <span className="whitespace-nowrap">区段间隔 ({corridorLights.length})</span>
          </div>
          {corridorLights.map((row) => (
            <div
              key={row.name}
              className={`rounded border px-2 py-1 text-[10.5px] ${
                row.status === "error"
                  ? "border-red-300 bg-red-50/70"
                  : row.status === "warn"
                    ? "border-amber-200 bg-amber-50/50"
                    : "border-[#e5ece8] bg-[#fafcfb]"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold text-[#172822]">{row.name}</span>
                <span
                  className={`font-mono font-bold ${
                    row.status === "ok"
                      ? "text-[#15803d]"
                      : row.status === "warn"
                        ? "text-[#b45309]"
                        : "text-[#b91c1c]"
                  }`}
                >
                  {row.status === "ok" ? "●" : row.status === "warn" ? "▲" : "■"}
                </span>
              </div>
              <div className="font-mono text-[10px] text-[#172822] tabular-nums">{row.stats}</div>
              {row.sub && (
                <div className={`text-[9.5px] tabular-nums ${row.status === "error" ? "font-semibold text-red-700" : "text-[#4b6158]"}`}>
                  {row.sub}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
