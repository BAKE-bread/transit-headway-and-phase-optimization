import React, { useMemo, useState } from "react";
import { Lock, Unlock, SlidersHorizontal, Sparkles, Eye, Check, Plus, Trash2, ChevronDown } from "lucide-react";
import { buildP3CoreUniformPlan, parseTime, posMod } from "../evaluator/core";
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
  { id: "core_uniform", label: "M1 核心严格等距" },
  { id: "pattern_uniform", label: "M2 各交路独立等距" },
  { id: "compromise_balanced", label: "M3 核心–外围折中" },
  { id: "anchor_and_fill", label: "M4 主干锚定填缝" },
  { id: "corridor_spec_enum", label: "M5 区段标准枚举" },
  { id: "free_slots", label: "M6 全自由单槽" },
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
  onUpdateDraft,
  onSetLock,
  onPreviewGhost,
  onRunCorridorEnum,
}) => {
  const pt = scenario.meta.problem_type;
  const [paradigm, setParadigm] = useState<ParadigmId>(
    pt === "P3" && draft.p3InterleavingMode === "core_uniform" ? "core_uniform" : "pattern_uniform",
  );
  const [returnMode, setReturnMode] = useState<"unified" | "per_slot" | "independent">("unified");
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

  const [anchorStation, setAnchorStation] = useState<string>(
    commonAnchors.includes("S4") ? "S4" : commonAnchors[0],
  );
  const effAnchor = commonAnchors.includes(anchorStation) ? anchorStation : commonAnchors[0];

  // Unified slot array derived from active scenario & draft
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

  // Build corridor compliance checks for right column
  const corridorLights = useMemo(() => {
    const gapsFwd = evalOut.headwayStrip.map((s) => s.gap);
    const minF = gapsFwd.length ? Math.min(...gapsFwd) : T;
    const maxF = gapsFwd.length ? Math.max(...gapsFwd) : T;
    const avgF = gapsFwd.length ? T / gapsFwd.length : T;
    const okCore = minF >= 2 - 1e-4 && evalOut.feasible;
    const rows = [
      {
        name: pt === "P4" ? "干线核心段" : pt === "P7" ? "全线综合" : "重叠核心段",
        stats: `${minF.toFixed(1)}/${avgF.toFixed(1)}/${maxF.toFixed(1)}m`,
        status: minF < 2 - 1e-4 ? "error" : evalOut.cv > 0.25 ? "warn" : "ok",
      },
    ];
    if (pt === "P3") {
      const kf = Math.max(1, draft.kFull ?? 1);
      const avgOut = T / kf;
      rows.push({
        name: "外围区段",
        stats: `均 ${avgOut.toFixed(1)}m (${((60 * kf) / T).toFixed(1)}/h)`,
        status: okCore ? "ok" : "warn",
      });
    } else if (pt === "P4") {
      const b1 = trunkPatterns.find((p) => p.service_class === "branch_primary");
      const b2 = trunkPatterns.find((p) => p.service_class === "branch_secondary");
      const k1 = b1 ? (draft.p4PatternTrips?.[b1.id] ?? 0) : 0;
      const k2 = b2 ? (draft.p4PatternTrips?.[b2.id] ?? 0) : 0;
      const kSh = shuttlePattern ? (draft.p4PatternTrips?.[shuttlePattern.id] ?? 0) : 0;
      rows.push({
        name: "主支线",
        stats: k1 > 0 ? `均 ${(T / k1).toFixed(1)}m` : "停开",
        status: k1 > 0 ? "ok" : "error",
      });
      rows.push({
        name: kSh > 0 ? "辅支(含穿梭)" : "辅支线",
        stats: k2 + kSh > 0 ? `均 ${(T / (k2 + kSh)).toFixed(1)}m` : "停开",
        status: k2 + kSh > 0 ? "ok" : "error",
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
      {/* Single-line 32px parameter strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dce6e0] bg-[#f8faf9] px-3 py-1">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1">
            <span className="text-[11px] text-[#4b6158]">范式</span>
            <select
              aria-label="排布范式"
              value={paradigm}
              onChange={(e) => handleParadigmSwitch(e.target.value as ParadigmId)}
              className="rounded border border-[#ccd8d1] bg-white px-1.5 py-0.5 text-[11px] font-semibold text-[#124f40]"
            >
              {PARADIGMS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1">
            <span className="text-[11px] text-[#4b6158]">基准断面</span>
            <select
              aria-label="基准断面"
              value={effAnchor}
              onChange={(e) => setAnchorStation(e.target.value)}
              className="rounded border border-[#ccd8d1] bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold"
            >
              {commonAnchors.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </label>

          {/* 3-way linked T / h0 / TPH */}
          <div className="flex items-center gap-1 rounded border border-[#dce6e0] bg-white px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
            <span className="text-[#4b6158]">T</span>
            <input
              aria-label="节拍周期 T"
              type="number"
              min={6}
              max={60}
              step={0.5}
              value={Number(T.toFixed(2))}
              onChange={(e) => handleCycleChange(Number(e.target.value))}
              className="w-11 rounded border border-[#e5ece8] px-1 text-right font-semibold text-[#124f40]"
            />
            <span className="text-[#4b6158]">m ⇄ h₀</span>
            <input
              aria-label="核心平均步长 h0"
              type="number"
              min={1.5}
              max={20}
              step={0.25}
              value={Number(h0.toFixed(2))}
              onChange={(e) => handleCycleChange(Math.round(Number(e.target.value) * totalSlots * 4) / 4)}
              className="w-11 rounded border border-[#e5ece8] px-1 text-right font-semibold text-[#1d5e8a]"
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

          <div className="flex items-center rounded border border-[#ccd8d1] bg-white p-0.5 text-[10.5px]">
            {(
              [
                ["unified", "统一返程"],
                ["per_slot", "逐班折返"],
                ["independent", "独立返程"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setReturnMode(k)}
                className={`rounded px-1.5 py-0.5 font-medium ${
                  returnMode === k ? "bg-[#124f40] text-white" : "text-[#4b6158] hover:bg-[#f4f6f4]"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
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
            className="inline-flex items-center gap-1 rounded border border-[#1d5e8a] bg-[#eef5fa] px-2 py-0.5 text-[11px] font-semibold text-[#1d5e8a] hover:bg-[#dfedf7] disabled:opacity-45"
          >
            <Sparkles className="h-3 w-3" />
            M5 枚举
          </button>
        </div>
      </div>

      {/* M5 Enumeration compact result ribbon (if present) */}
      {corridorEnumResult && corridorEnumResult.plans.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-[#dbe9f3] bg-[#f4f9fc] px-3 py-1 text-[11px]">
          <span className="shrink-0 font-semibold text-[#1d5e8a]">
            M5 可行序列 ({corridorEnumResult.total_feasible})：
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

      {/* 3-Column Wide Horizontal Body */}
      <div className="grid min-h-0 flex-1 grid-cols-[204px_minmax(0,1fr)_184px] divide-x divide-[#e5ece8] overflow-hidden">
        {/* Col 1: Active Patterns & Ratios */}
        <div className="overflow-y-auto p-2 space-y-1.5">
          <div className="flex items-center justify-between text-[10.5px] font-semibold text-[#4b6158]">
            <span>交路配比 ({trunkPatterns.length}/4)</span>
            {pt === "P3" && draft.p3InterleavingMode === "core_uniform" && (
              <button
                type="button"
                onClick={() => {
                  const cur = [...(draft.p3InterleavingSeq ?? ["full", "short"]), "short" as const];
                  if (cur.length <= 10) applyP3Sequence(cur, false);
                }}
                className="inline-flex items-center gap-0.5 rounded border border-[#ccd8d1] px-1 py-0.5 text-[10px] text-[#124f40] hover:bg-[#e9f2ec]"
              >
                <Plus className="h-2.5 w-2.5" />槽位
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
                <div className="flex min-w-0 items-center gap-1">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: st.color }} />
                  <span className="font-mono text-[10.5px] font-bold">{code}</span>
                  <span className="truncate font-mono text-[10px] text-[#4b6158]">
                    {p.stops[0]}-{p.stops[p.stops.length - 1]}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1 tabular-nums">
                  <button
                    type="button"
                    aria-label={`减少 ${code} 班次`}
                    onClick={() => changeTrips(-1)}
                    className="h-4 w-4 rounded border border-[#ccd8d1] bg-white text-center text-[10px] leading-none hover:bg-[#f4f6f4]"
                  >
                    -
                  </button>
                  <span className="w-3.5 text-center font-mono text-[11px] font-bold">{cnt}</span>
                  <button
                    type="button"
                    aria-label={`增加 ${code} 班次`}
                    onClick={() => changeTrips(1)}
                    className="h-4 w-4 rounded border border-[#ccd8d1] bg-white text-center text-[10px] leading-none hover:bg-[#f4f6f4]"
                  >
                    +
                  </button>
                  <span className="w-8 text-right font-mono text-[10px] text-[#4b6158]">{tph.toFixed(0)}/h</span>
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
                    className="h-4 w-4 rounded border border-red-200 bg-white text-[10px]"
                  >
                    -
                  </button>
                  <span className="w-3.5 text-center font-mono text-[11px] font-bold">{shuttleTrips}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const nextT = { ...(draft.p4PatternTrips ?? {}), [shuttlePattern.id]: Math.min(6, shuttleTrips + 1) };
                      onUpdateDraft({ p4PatternTrips: nextT });
                    }}
                    className="h-4 w-4 rounded border border-red-200 bg-white text-[10px]"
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
            <div className="mb-1 flex items-center justify-between text-[10.5px] text-[#4b6158] tabular-nums">
              <span>节拍时间轨 [00:00 — {fmtMmSs(T)}) · 基准 {effAnchor}</span>
              <span className="font-mono">
                CV⁺ <b className={evalOut.cv <= 0.02 ? "text-[#15803d]" : "text-[#b45309]"}>{evalOut.cv.toFixed(2)}</b>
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
              <div className="relative h-12 w-full border-t border-[#ccd8d1]">
                {slots.map((sl, i) => {
                  const pct = Math.max(2, Math.min(94, (sl.time / Math.max(0.5, T)) * 100));
                  const style = CLASS_STYLE[sl.serviceClass] ?? { color: "#124f40" };
                  const lockKey = pt === "P3" ? `slot_${i}` : `slot_${sl.id}`;
                  const lockSpec = locks[lockKey];
                  const isPinned = lockSpec?.mode === "pinned";
                  const isSelected = selectedSlotIdx === i;
                  const nextTime = i < slots.length - 1 ? slots[i + 1].time : slots[0].time + T;
                  const gap = nextTime - sl.time;
                  return (
                    <div
                      key={sl.id}
                      style={{ left: `${pct}%` }}
                      className="absolute top-1 -translate-x-1/2"
                    >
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
                        className={`flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-white shadow-sm transition ${
                          isSelected ? "ring-2 ring-[#172822] ring-offset-1" : ""
                        }`}
                        style={{ backgroundColor: style.color }}
                      >
                        <span>#{i + 1}</span>
                        <span>{sl.code}</span>
                        {isPinned ? <Lock className="h-2.5 w-2.5" /> : null}
                      </button>
                      <div className="mt-0.5 text-center font-mono text-[9.5px] text-[#4b6158] tabular-nums">
                        {fmtMmSs(sl.time)}
                        {sl.tag && <span className="ml-0.5 font-semibold text-[#b45309]">{sl.tag}</span>}
                      </div>
                      <div className="sr-only">间隔 {gap.toFixed(1)}m</div>
                    </div>
                  );
                })}
              </div>

              {/* Selected slot compact inline editor bar (replaces cramped popover overflow) */}
              {selectedSlotIdx !== null && slots[selectedSlotIdx] && (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded border border-[#124f40]/30 bg-white px-2 py-1 text-[11px]">
                  {(() => {
                    const sl = slots[selectedSlotIdx];
                    const lockKey = pt === "P3" ? `slot_${selectedSlotIdx}` : `slot_${sl.id}`;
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

            {/* P4 Independent Shuttle Rail */}
            {pt === "P4" && shuttlePattern && shuttleTrips > 0 && (
              <div className="mt-1.5 flex items-center justify-between rounded border border-red-200 bg-red-50/30 px-2.5 py-1 text-[10.5px] tabular-nums">
                <span className="font-semibold text-[#b91c1c]">
                  辅支穿梭独立轨 (T_sh = {(T / shuttleTrips).toFixed(1)}m · 对齐 S10 到站 ▼)
                </span>
                <div className="flex items-center gap-2 font-mono text-[#b91c1c]">
                  {Array.from({ length: shuttleTrips }, (_, i) => (
                    <span key={i} className="rounded border border-red-300 bg-white px-1.5 py-0.5 font-bold">
                      Sh#{i + 1} {fmtMmSs((i * T) / shuttleTrips + 1.5)}
                    </span>
                  ))}
                </div>
              </div>
            )}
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
        <div className="overflow-y-auto p-2 space-y-1.5">
          <div className="flex items-center gap-1 text-[10.5px] font-semibold text-[#4b6158]">
            <SlidersHorizontal className="h-3 w-3" />
            <span>区段合规 ({corridorLights.length})</span>
          </div>
          {corridorLights.map((row) => (
            <div key={row.name} className="rounded border border-[#e5ece8] bg-[#fafcfb] px-2 py-1 text-[10.5px]">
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
              <div className="font-mono text-[10px] text-[#4b6158] tabular-nums">{row.stats}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
