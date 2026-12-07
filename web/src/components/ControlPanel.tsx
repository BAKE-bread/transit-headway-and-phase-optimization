import React, { useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Sparkles, Pin, Trash2, Download, Upload, GitCompare, X, Cpu, Square } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import {
  autoChooseP4Layovers,
  autoStaggerP4Departures,
  buildP3CoreUniformPlan,
  formatClockTime,
  getP2LayoverBounds,
  getP5DepartureBounds,
  parseTime,
} from "../evaluator/core";
import type { RuntimeCapabilities } from "../bridge/client";
import type { ActiveDesktopTask, PinnedSnapshot } from "../store/useAppStore";
import { t } from "../locales";

/** Top-level stable slider component (NEVER recreated inside parent render, guaranteeing smooth 60fps native drag). */
const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  displayValue?: string;
  subHint?: string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step, displayValue, subHint, onChange }) => (
  <label className="block space-y-1 text-xs">
    <div className="flex items-baseline justify-between gap-2">
      <span className="font-medium text-[#172822]">{label}</span>
      <span className="shrink-0 font-mono font-semibold text-[#124f40] tabular-nums">
        {displayValue ?? value.toFixed(step < 1 ? (step <= 0.25 ? 2 : 1) : 0)}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={Math.max(min, Math.min(max, value))}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-full cursor-pointer accent-[#124f40]"
    />
    {subHint && <div className="text-[10.5px] text-[#4b6158]">{subHint}</div>}
  </label>
);

/** Buffered numeric input so typing multi-digit custom cycles never clamps mid-keystroke (U12). */
const BufferedNumberInput: React.FC<{
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onCommit: (v: number) => void;
}> = ({ ariaLabel, value, min, max, step = 1, onCommit }) => {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(String(value));
  }, [value]);

  const commit = () => {
    const num = Number(text);
    if (!Number.isFinite(num)) {
      setText(String(value));
      return;
    }
    const clamped = Math.max(min, Math.min(max, Math.round(num / step) * step));
    setText(String(clamped));
    if (Math.abs(clamped - value) > 1e-9) onCommit(clamped);
  };

  return (
    <input
      type="number"
      aria-label={ariaLabel}
      min={min}
      max={max}
      step={step}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          setText(String(value));
          (e.target as HTMLInputElement).blur();
        }
      }}
      className="w-16 rounded border border-[#ccd8d1] px-1.5 py-0.5 text-right font-mono text-xs tabular-nums"
    />
  );
};

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  baselineDraft: DraftControls;
  optimalDraft: DraftControls;
  evalOut: EvalOutput;
  optimalOut: EvalOutput;
  snapshot: PinnedSnapshot | null;
  personalBest?: number;
  canUndo: boolean;
  importError: string | null;
  isCustomScenario: boolean;
  hasValidReferenceOptimal: boolean;
  capabilities: RuntimeCapabilities;
  activeTask: ActiveDesktopTask | null;
  taskError: string | null;
  lastSolveNotice: string | null;
  onStartLiveSolve: () => void;
  onCancelActiveTask: () => void;
  onOpenNativeProject: () => void;
  onSaveNativeProject: () => void;
  onClearTaskNotices: () => void;
  onClearImportError: () => void;
  onUpdateDraft: (patch: Partial<DraftControls>) => void;
  onUndo: () => void;
  onApplyOptimal: () => void;
  onApplyOptimalForHeadway: () => void;
  onApplyBaseline: () => void;
  onPinSnapshot: () => void;
  onClearSnapshot: () => void;
  onClearPersonalBests: () => void;
  onCompareOptimal: () => void;
  onImportScenario: (raw: unknown) => { ok: boolean; error?: string };
}

const P3_INTERLEAVING_PRESETS: { label: string; seq: ("full" | "short")[] }[] = [
  { label: "(大、小)", seq: ["full", "short"] },
  { label: "(大、大、小)", seq: ["full", "full", "short"] },
  { label: "(大、小、小)", seq: ["full", "short", "short"] },
  { label: "(大、大、小、大、小)", seq: ["full", "full", "short", "full", "short"] },
  { label: "(大、小、大、小、小)", seq: ["full", "short", "full", "short", "short"] },
];

const P4_CLASS_LABELS: Record<string, string> = {
  branch_primary: "主支全程 (S0-S15)",
  branch_secondary: "辅支全程 (S0-S20)",
  trunk_core_short: "干线核心小交路",
  junction_turnback: "分叉站区间车 (S0-S10)",
  branch_shuttle: "辅支穿梭车 (S10-S20)",
};

function fmtTph(trips: number, T: number): string {
  const tph = (60 * trips) / Math.max(1, T);
  return Number.isInteger(tph) ? `${tph} 列/h` : `${tph.toFixed(1)} 列/h`;
}

export const ControlPanel: React.FC<Props> = ({
  scenario,
  draft,
  baselineDraft,
  optimalDraft,
  evalOut,
  optimalOut,
  snapshot,
  personalBest,
  canUndo,
  importError,
  isCustomScenario,
  hasValidReferenceOptimal,
  capabilities,
  activeTask,
  taskError,
  lastSolveNotice,
  onStartLiveSolve,
  onCancelActiveTask,
  onOpenNativeProject,
  onSaveNativeProject,
  onClearTaskNotices,
  onClearImportError,
  onUpdateDraft,
  onUndo,
  onApplyOptimal,
  onApplyOptimalForHeadway,
  onApplyBaseline,
  onPinSnapshot,
  onClearSnapshot,
  onClearPersonalBests,
  onCompareOptimal,
  onImportScenario,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [localImportErr, setLocalImportErr] = useState<string | null>(null);
  const pt = scenario.meta.problem_type;

  // Decoupled P0/P1 blend & shift stored cleanly on draft (U01)
  const inferredBlend = useMemo(() => {
    if (draft.p01Blend !== undefined) return draft.p01Blend;
    if (pt !== "P0" && pt !== "P1") return 0;
    const b = baselineDraft.departures ?? [];
    const o = optimalDraft.departures ?? [];
    const c = draft.departures ?? [];
    if (b.length !== o.length || b.length !== c.length || b.length < 2) return 0;
    let num = 0;
    let den = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const diff = o[i] - b[i];
      num += (c[i] - b[i]) * diff;
      den += diff * diff;
    }
    if (den < 1e-6) return 0;
    return Math.max(0, Math.min(100, Math.round((num / den) * 100)));
  }, [pt, draft.p01Blend, baselineDraft.departures, optimalDraft.departures, draft.departures]);

  const curP01Shift = draft.p01Shift ?? 0;

  const applyP01Transform = (blendPct: number, shiftMin: number) => {
    const b = baselineDraft.departures ?? [];
    const o = optimalDraft.departures ?? [];
    const horizon = evalOut.cycleOrHorizon;
    const alpha = blendPct / 100;
    const next: number[] = [];
    for (let i = 0; i < b.length; i++) {
      if (i === b.length - 1) {
        next.push(horizon);
      } else {
        const baseVal = b[i];
        const optVal = o[i] ?? baseVal;
        const raw = baseVal + alpha * (optVal - baseVal) + shiftMin;
        const snapped = Math.round(raw * 2) / 2;
        const lo = i === 0 ? 1 : next[i - 1] + 1;
        const hi = horizon - (b.length - 1 - i);
        next.push(Math.max(lo, Math.min(hi, snapped)));
      }
    }
    onUpdateDraft({ departures: next, p01Blend: blendPct, p01Shift: shiftMin });
  };

  const p01GapSummary = useMemo(() => {
    if (pt !== "P0" && pt !== "P1") return "";
    const gaps = evalOut.headwayStrip.map((s) => s.gap);
    if (gaps.length === 0) return "";
    const baseAvg = (evalOut.cycleOrHorizon / Math.max(1, (baselineDraft.departures ?? []).length)).toFixed(1);
    return `当前最短间隔 ${Math.min(...gaps).toFixed(1)}m · 最长 ${Math.max(...gaps).toFixed(1)}m（0%=均匀每 ${baseAvg}m）`;
  }, [pt, evalOut.headwayStrip, evalOut.cycleOrHorizon, baselineDraft.departures]);

  const p2LayBounds = getP2LayoverBounds(scenario, draft.mainHeadway);

  const p3LayMax = useMemo(() => {
    const T = draft.cyclePeriod ?? 12;
    if (draft.p3InterleavingMode === "core_uniform") {
      return Math.round((2.5 + Math.min(24, T)) * 2) / 2;
    }
    const hEff = T / Math.max(1, draft.kShort ?? 1);
    return Math.round((2.5 + Math.min(16, hEff)) * 2) / 2;
  }, [draft.cyclePeriod, draft.kShort, draft.p3InterleavingMode]);

  const applyP3InterleavingSeq = (seq: ("full" | "short")[], alignLayover = true) => {
    const T = draft.cyclePeriod ?? 12;
    const plan = buildP3CoreUniformPlan(
      scenario,
      T,
      seq,
      draft.shortPatternId ?? p3ShortPats[0]?.id ?? null,
      0,
      draft.layoverFullEnd,
    );
    const snappedLay = Math.round(plan.idealShortLayover * 100) / 100;
    onUpdateDraft({
      p3InterleavingMode: "core_uniform",
      p3InterleavingSeq: seq,
      p3CoreShift: 0,
      kFull: plan.kFull,
      kShort: plan.kShort,
      ...(alignLayover && plan.kShort > 0 ? { layoverShortEnd: snappedLay } : {}),
    });
  };

  const p4LayMax = useMemo(() => {
    const b2Pat = scenario.service_plan.patterns.find((p) => p.service_class === "branch_secondary");
    const trips = b2Pat ? Math.max(1, draft.p4PatternTrips?.[b2Pat.id] ?? 1) : 1;
    const hEff = (draft.cyclePeriod ?? 20) / trips;
    return Math.round((2.5 + Math.min(16, hEff)) * 2) / 2;
  }, [draft.cyclePeriod, draft.p4PatternTrips, scenario.service_plan.patterns]);

  const p3ShortPats = useMemo(
    () => scenario.service_plan.patterns.filter((p) => p.service_class === "short_turn"),
    [scenario.service_plan.patterns],
  );

  const p6Walk = parseTime(scenario.timetable.perturbation?.walk, 1.5);
  const p6H = parseTime(scenario.timetable.perturbation?.headway, 10);
  const p6PhaseBounds = useMemo(() => {
    const pert = scenario.timetable.perturbation ?? {};
    const H = parseTime(pert.headway, 10);
    const walk = parseTime(pert.walk, 1.5);
    const scens = (pert.delay_scenarios as { delay: number | string }[] | undefined) ?? [];
    const maxDelay = Math.max(0, ...scens.map((s) => parseTime(s.delay, 0)));
    return { min: walk, max: Math.min(H - 1, Math.max(6, walk + maxDelay)) };
  }, [scenario]);
  const p6CurPhase = Math.min(p6PhaseBounds.max, Math.max(p6PhaseBounds.min, draft.plannedPhase ?? p6PhaseBounds.min));
  const p6CapMax = Math.min(6, Math.max(0, p6H - p6CurPhase));

  const ovStations = useMemo(
    () => scenario.infrastructure.stations.filter((s) => s.roles.includes("overtaking")).map((s) => s.id),
    [scenario.infrastructure.stations],
  );

  const p5MaxHold = parseTime(scenario.timetable.aperiodic?.max_station_hold, 4);
  const p5DepartureBounds = getP5DepartureBounds(scenario);
  const p5SharedBounds = draft.p5Symmetric ? p5DepartureBounds.shared : undefined;
  const p5FwdBounds = p5SharedBounds ?? p5DepartureBounds.fwd;
  const p5DepFwd = draft.depFwd ?? p5DepartureBounds.fwd.baseline;
  const p5DepBwd = draft.depBwd ?? p5DepartureBounds.bwd.baseline;
  const optVal = optimalOut.primaryMetricValue;
  const curVal = evalOut.primaryMetricValue;
  const beatsRef =
    evalOut.feasible &&
    hasValidReferenceOptimal &&
    (evalOut.lowerIsBetter ? curVal < optVal - 1e-4 : curVal > optVal + 1e-4);
  const leadPct =
    beatsRef && Math.abs(optVal) > 1e-9 ? (Math.abs(curVal - optVal) / Math.abs(optVal)) * 100 : 0;
  const gapPct =
    Math.abs(optVal) > 1e-9
      ? evalOut.lowerIsBetter
        ? Math.max(0, ((curVal - optVal) / Math.abs(optVal)) * 100)
        : Math.max(0, ((optVal - curVal) / Math.abs(optVal)) * 100)
      : 0;
  const isNearOpt = evalOut.feasible && (beatsRef || gapPct <= 1.0);
  const refButtonLabel =
    pt === "P5" ? "当前天窗参考" : pt === "P4" || pt === "P7" ? "当前约束参考" : pt === "P3" ? "最优方案" : "预计算参考";

  const handleExport = () => {
    const blob = new Blob([JSON.stringify({ scenario, draft }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${scenario.meta.id}_draft.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setLocalImportErr(null);
    onClearImportError();
    if (file.size > 2 * 1024 * 1024) {
      setLocalImportErr("导入文件超过 2 MB 安全上限，请精简后重试。");
      return;
    }
    file.text().then((txt) => {
      try {
        const parsed = JSON.parse(txt);
        const res = onImportScenario(parsed);
        if (!res.ok && res.error) setLocalImportErr(res.error);
      } catch {
        setLocalImportErr("JSON 语法解析失败，请检查文件格式。");
      }
    });
  };

  const activeErr = localImportErr ?? importError;
  const p7LocDeps = useMemo(() => {
    if (pt !== "P7") return [];
    const T = draft.cyclePeriod ?? 20;
    const kLoc = Math.max(1, Math.round(draft.kLocal ?? 2));
    return draft.localDepartures && draft.localDepartures.length === kLoc
      ? draft.localDepartures
      : Array.from({ length: kLoc }, (_, i) => Math.round(((i * T) / kLoc) * 2) / 2);
  }, [pt, draft.cyclePeriod, draft.kLocal, draft.localDepartures]);

  return (
    <section className="flex flex-col gap-3">
      {/* Decision Controls */}
      <div id="controls-section" className="rounded-xl border border-[#ccd8d1] bg-white p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-sm font-bold text-[#172822]">{t("controls.title")}</h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title={t("controls.undo")}
              aria-label={t("controls.undo")}
              className="rounded border border-[#ccd8d1] p-1 text-[#4b6158] hover:bg-[#f4f6f4] disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={capabilities.features.native_dialogs ? onSaveNativeProject : handleExport}
              title={t("controls.exportJson")}
              aria-label={t("controls.exportJson")}
              className="rounded border border-[#ccd8d1] p-1 text-[#4b6158] hover:bg-[#f4f6f4]"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={capabilities.features.native_dialogs ? onOpenNativeProject : () => fileRef.current?.click()}
              title={t("controls.importJson")}
              aria-label={t("controls.importJson")}
              className="rounded border border-[#ccd8d1] p-1 text-[#4b6158] hover:bg-[#f4f6f4]"
            >
              <Upload className="h-3.5 w-3.5" />
            </button>
            <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={handleFileImport} />
          </div>
        </div>

        {/* Inline JSON import validation error banner (S01 / R04) */}
        {activeErr && (
          <div role="alert" className="mb-2.5 flex items-start justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-800">
            <span>导入失败：{activeErr}</span>
            <button
              type="button"
              aria-label="关闭导入提示"
              onClick={() => {
                setLocalImportErr(null);
                onClearImportError();
              }}
              className="shrink-0 rounded p-0.5 hover:bg-red-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        <div className="space-y-3">
          {(pt === "P0" || pt === "P1") && (
            <>
              <SliderRow
                label="高峰班次贴合度"
                value={inferredBlend}
                min={0}
                max={100}
                step={5}
                displayValue={`${inferredBlend}%`}
                subHint={p01GapSummary}
                onChange={(v) => applyP01Transform(v, curP01Shift)}
              />
              <SliderRow
                label="发车整体提前 / 推迟"
                value={curP01Shift}
                min={-4}
                max={4}
                step={0.5}
                displayValue={`${curP01Shift > 0 ? "+" : ""}${curP01Shift.toFixed(1)}m`}
                onChange={(v) => applyP01Transform(inferredBlend, v)}
              />
            </>
          )}

          {pt === "P2" && (
            <>
              <div className="text-xs">
                <span className="mb-1 block font-medium text-[#172822]">{t("controls.mainHeadway")}</span>
                <div className="flex gap-1.5">
                  {[8, 10, 12, 15].map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => {
                        if (draft.mainHeadway === h) return;
                        const { min, max } = getP2LayoverBounds(scenario, h);
                        const clampedLay = Math.max(min, Math.min(max, draft.layoverEnd ?? min));
                        const clampedPhase = Math.min(h - 0.25, draft.mainPhase ?? 0);
                        onUpdateDraft({ mainHeadway: h, layoverEnd: clampedLay, mainPhase: clampedPhase });
                      }}
                      className={`flex-1 rounded py-1 font-mono text-xs font-semibold ${
                        draft.mainHeadway === h ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#172822]"
                      }`}
                    >
                      {h}m
                    </button>
                  ))}
                </div>
              </div>
              <SliderRow
                label={t("controls.mainPhase")}
                value={draft.mainPhase ?? 0}
                min={0}
                max={(draft.mainHeadway ?? 10) - 0.25}
                step={0.25}
                onChange={(v) => onUpdateDraft({ mainPhase: v })}
              />
              <SliderRow
                label={t("controls.layoverEnd")}
                value={draft.layoverEnd ?? p2LayBounds.min}
                min={p2LayBounds.min}
                max={p2LayBounds.max}
                step={0.5}
                subHint={`自适应范围 ${p2LayBounds.min}–${p2LayBounds.max}m`}
                onChange={(v) => onUpdateDraft({ layoverEnd: v })}
              />
              <SliderRow
                label={t("controls.runSupplement")}
                value={draft.runSupplements?.["S3-S4"] ?? 0}
                min={0}
                max={1}
                step={0.25}
                onChange={(v) => onUpdateDraft({ runSupplements: v > 0 ? { "S3-S4": v, "S4-S3": v } : {} })}
              />
            </>
          )}

          {pt === "P3" && (
            <>
              <div className="text-xs">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium text-[#172822]">{t("controls.cyclePeriod")}</span>
                  <BufferedNumberInput
                    ariaLabel="自定义节拍周期"
                    value={draft.cyclePeriod ?? 12}
                    min={6}
                    max={60}
                    onCommit={(c) => {
                      const nextShortMax =
                        draft.p3InterleavingMode === "core_uniform"
                          ? Math.round((2.5 + Math.min(24, c)) * 2) / 2
                          : Math.round((2.5 + Math.min(16, c / Math.max(1, draft.kShort ?? 1))) * 2) / 2;
                      const nextFullMax = Math.round((2.5 + Math.min(16, c / Math.max(1, draft.kFull ?? 1))) * 2) / 2;
                      onUpdateDraft({
                        cyclePeriod: c,
                        offsetShort: Math.min(c - 0.5, draft.offsetShort ?? c / 2),
                        layoverShortEnd: Math.min(nextShortMax, draft.layoverShortEnd ?? 4),
                        layoverFullEnd: Math.min(nextFullMax, draft.layoverFullEnd ?? 4),
                      });
                    }}
                  />
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[10, 12, 15, 18, 20, 24, 30, 60].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        if (draft.cyclePeriod === c) return;
                        const nextShortMax =
                          draft.p3InterleavingMode === "core_uniform"
                            ? Math.round((2.5 + Math.min(24, c)) * 2) / 2
                            : Math.round((2.5 + Math.min(16, c / Math.max(1, draft.kShort ?? 1))) * 2) / 2;
                        const nextFullMax = Math.round((2.5 + Math.min(16, c / Math.max(1, draft.kFull ?? 1))) * 2) / 2;
                        onUpdateDraft({
                          cyclePeriod: c,
                          offsetShort: Math.min(c - 0.5, draft.offsetShort ?? c / 2),
                          layoverShortEnd: Math.min(nextShortMax, draft.layoverShortEnd ?? 4),
                          layoverFullEnd: Math.min(nextFullMax, draft.layoverFullEnd ?? 4),
                        });
                      }}
                      className={`rounded py-1 font-mono text-[11px] font-semibold ${
                        draft.cyclePeriod === c ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#172822]"
                      }`}
                    >
                      {c}m
                    </button>
                  ))}
                </div>
              </div>
              {p3ShortPats.length > 1 && (
                <div className="text-xs">
                  <span className="mb-1 block font-medium text-[#172822]">小交路折返区段</span>
                  <div className="flex gap-1.5">
                    {p3ShortPats.map((sp) => {
                      const lbl = `${sp.stops[0]}–${sp.stops[sp.stops.length - 1]}`;
                      const active = (draft.shortPatternId ?? p3ShortPats[0].id) === sp.id;
                      return (
                        <button
                          key={sp.id}
                          type="button"
                          onClick={() => onUpdateDraft({ shortPatternId: sp.id })}
                          className={`flex-1 rounded py-1 font-mono text-[11px] font-semibold ${
                            active ? "bg-[#1d5e8a] text-white" : "bg-[#f4f6f4] text-[#172822]"
                          }`}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {capabilities.features.advanced_interleaving && p3ShortPats.length > 0 && (
                <div className="space-y-2 rounded-lg border border-[#ccd8d1] bg-[#f7faf8] p-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#124f40]">发车编排模式（桌面高级）</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => onUpdateDraft({ p3InterleavingMode: "independent", p3CoreShift: 0 })}
                      className={`rounded py-1 text-[11px] font-semibold ${
                        (draft.p3InterleavingMode ?? "independent") === "independent"
                          ? "bg-[#124f40] text-white"
                          : "border border-[#ccd8d1] bg-white text-[#172822]"
                      }`}
                    >
                      各交路独立等间隔
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const existing =
                          draft.p3InterleavingSeq && draft.p3InterleavingSeq.length >= 2
                            ? draft.p3InterleavingSeq
                            : (["full", "full", "short", "full", "short"] as ("full" | "short")[]);
                        applyP3InterleavingSeq(existing, true);
                      }}
                      className={`rounded py-1 text-[11px] font-semibold ${
                        draft.p3InterleavingMode === "core_uniform"
                          ? "bg-[#124f40] text-white"
                          : "border border-[#ccd8d1] bg-white text-[#172822]"
                      }`}
                    >
                      核心段等间隔交错
                    </button>
                  </div>

                  {draft.p3InterleavingMode === "core_uniform" && (
                    <div className="space-y-2 pt-1">
                      <div className="text-[11px] text-[#4b6158]">
                        周期内全部列车在核心段按等间隔发车（正向不均系数 = 0），点击下方预设或槽位可自由编排比例：
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {P3_INTERLEAVING_PRESETS.map((preset) => {
                          const curSeq = draft.p3InterleavingSeq ?? [];
                          const active =
                            curSeq.length === preset.seq.length &&
                            curSeq.every((v, idx) => v === preset.seq[idx]);
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => applyP3InterleavingSeq(preset.seq, true)}
                              className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                                active
                                  ? "bg-[#1d5e8a] text-white"
                                  : "border border-[#ccd8d1] bg-white text-[#172822] hover:bg-[#e9f2ec]"
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1 text-[11px]">
                          <span className="min-w-0 font-medium text-[#172822]">
                            周期序列（{(draft.p3InterleavingSeq ?? []).length} 槽，点击切换）
                          </span>
                          <div className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              disabled={(draft.p3InterleavingSeq?.length ?? 0) >= 10}
                              onClick={() => {
                                const cur = [...(draft.p3InterleavingSeq ?? ["full", "short"]), "short" as const];
                                applyP3InterleavingSeq(cur, false);
                              }}
                              className="whitespace-nowrap rounded border border-[#ccd8d1] bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-[#124f40] disabled:opacity-40"
                            >
                              +槽位
                            </button>
                            <button
                              type="button"
                              disabled={(draft.p3InterleavingSeq?.length ?? 0) <= 2}
                              onClick={() => {
                                const cur = [...(draft.p3InterleavingSeq ?? ["full", "short"])];
                                cur.pop();
                                if (!cur.includes("full")) cur[0] = "full";
                                applyP3InterleavingSeq(cur, false);
                              }}
                              className="whitespace-nowrap rounded border border-[#ccd8d1] bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4b6158] disabled:opacity-40"
                            >
                              -槽位
                            </button>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {(draft.p3InterleavingSeq ?? []).map((slot, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                const cur = [...(draft.p3InterleavingSeq ?? [])];
                                const nextVal = slot === "full" ? "short" : "full";
                                if (nextVal === "short" && cur.filter((x) => x === "full").length <= 1) return;
                                cur[idx] = nextVal;
                                applyP3InterleavingSeq(cur, false);
                              }}
                              className={`rounded px-2 py-1 font-mono text-[11px] font-bold transition ${
                                slot === "full"
                                  ? "bg-[#124f40] text-white"
                                  : "bg-[#1d5e8a] text-white"
                              }`}
                            >
                              {idx + 1}:{slot === "full" ? "大" : "小"}
                            </button>
                          ))}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => applyP3InterleavingSeq(draft.p3InterleavingSeq ?? ["full", "short"], true)}
                        className="w-full rounded border border-[#124f40]/40 bg-white py-1 text-[11px] font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
                      >
                        对齐双向等间隔折返停留
                      </button>
                    </div>
                  )}
                </div>
              )}

              {draft.p3InterleavingMode === "core_uniform" && capabilities.features.advanced_interleaving ? (
                <>
                  <SliderRow
                    label="小交路核心微调 (min)"
                    value={draft.p3CoreShift ?? 0}
                    min={-Math.max(0.5, Math.round(((draft.cyclePeriod ?? 12) / (2 * Math.max(1, draft.p3InterleavingSeq?.length ?? 2))) * 4) / 4)}
                    max={Math.max(0.5, Math.round(((draft.cyclePeriod ?? 12) / (2 * Math.max(1, draft.p3InterleavingSeq?.length ?? 2))) * 4) / 4)}
                    step={0.25}
                    subHint="0.00m 时核心段正向发车严格等间隔"
                    onChange={(v) => onUpdateDraft({ p3CoreShift: v })}
                  />
                  {(draft.kShort ?? 0) > 0 && (
                    <SliderRow
                      label={t("controls.shortLayover")}
                      value={Math.min(p3LayMax, draft.layoverShortEnd ?? 4)}
                      min={2.5}
                      max={p3LayMax}
                      step={0.25}
                      subHint={`自适应范围 2.5–${p3LayMax}m`}
                      onChange={(v) => onUpdateDraft({ layoverShortEnd: v })}
                    />
                  )}
                </>
              ) : (
                <>
                  <SliderRow
                    label="每周期全程大交路班次"
                    value={draft.kFull ?? 2}
                    min={1}
                    max={(draft.cyclePeriod ?? 12) >= 60 ? 12 : 6}
                    step={1}
                    displayValue={`${draft.kFull ?? 2} 班 (${fmtTph(draft.kFull ?? 2, draft.cyclePeriod ?? 12)})`}
                    onChange={(v) => onUpdateDraft({ kFull: v })}
                  />
                  <SliderRow
                    label="每周期小交路班次"
                    value={draft.kShort ?? 0}
                    min={0}
                    max={(draft.cyclePeriod ?? 12) >= 60 ? 12 : 6}
                    step={1}
                    displayValue={`${draft.kShort ?? 0} 班 (${fmtTph(draft.kShort ?? 0, draft.cyclePeriod ?? 12)})`}
                    onChange={(v) => {
                      const nextMax = Math.round((2.5 + Math.min(16, (draft.cyclePeriod ?? 12) / Math.max(1, v))) * 2) / 2;
                      onUpdateDraft({ kShort: v, layoverShortEnd: Math.min(nextMax, draft.layoverShortEnd ?? 4) });
                    }}
                  />
                  {(draft.kShort ?? 0) > 0 && (
                    <>
                      <SliderRow
                        label={t("controls.offsetShort")}
                        value={draft.offsetShort ?? 6}
                        min={0}
                        max={(draft.cyclePeriod ?? 12) - 0.5}
                        step={0.5}
                        onChange={(v) => onUpdateDraft({ offsetShort: v })}
                      />
                      <SliderRow
                        label={t("controls.shortLayover")}
                        value={Math.min(p3LayMax, draft.layoverShortEnd ?? 4)}
                        min={2.5}
                        max={p3LayMax}
                        step={0.5}
                        subHint={`自适应范围 2.5–${p3LayMax}m`}
                        onChange={(v) => onUpdateDraft({ layoverShortEnd: v })}
                      />
                    </>
                  )}
                </>
              )}
            </>
          )}

          {pt === "P4" && (
            <>
              <div className="text-xs">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium text-[#172822]">{t("controls.cyclePeriod")}</span>
                  <BufferedNumberInput
                    ariaLabel="自定义节拍周期"
                    value={draft.cyclePeriod ?? 20}
                    min={10}
                    max={60}
                    onCommit={(c) => {
                      const deps = autoStaggerP4Departures(scenario, c, draft.p4PatternTrips ?? {});
                      const lays = autoChooseP4Layovers(scenario, c, draft.p4PatternTrips ?? {}, deps, draft.p4BranchLayovers ?? {});
                      onUpdateDraft({ cyclePeriod: c, p4PatternDepartures: deps, p4BranchLayovers: lays });
                    }}
                  />
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {[12, 15, 20, 30, 60].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        if (draft.cyclePeriod === c) return;
                        const deps = autoStaggerP4Departures(scenario, c, draft.p4PatternTrips ?? {});
                        const lays = autoChooseP4Layovers(scenario, c, draft.p4PatternTrips ?? {}, deps, draft.p4BranchLayovers ?? {});
                        onUpdateDraft({ cyclePeriod: c, p4PatternDepartures: deps, p4BranchLayovers: lays });
                      }}
                      className={`rounded py-1 font-mono text-[11px] font-semibold ${
                        draft.cyclePeriod === c ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#172822]"
                      }`}
                    >
                      {c}m
                    </button>
                  ))}
                </div>
              </div>
              {scenario.service_plan.patterns.map((p) => {
                const cnt = draft.p4PatternTrips?.[p.id] ?? 0;
                const T = draft.cyclePeriod ?? 20;
                return (
                  <SliderRow
                    key={p.id}
                    label={
                      p.service_class === "trunk_core_short"
                        ? `干线核心小交路 (${p.stops[0]}-${p.stops[p.stops.length - 1]})`
                        : (P4_CLASS_LABELS[p.service_class] ?? p.id)
                    }
                    value={cnt}
                    min={0}
                    max={T >= 60 ? 12 : 6}
                    step={1}
                    displayValue={`${cnt} 班 (${fmtTph(cnt, T)})`}
                    onChange={(v) => {
                      const nextTrips = { ...(draft.p4PatternTrips ?? {}), [p.id]: v };
                      const deps = autoStaggerP4Departures(scenario, T, nextTrips);
                      const lays = autoChooseP4Layovers(scenario, T, nextTrips, deps, draft.p4BranchLayovers ?? {});
                      onUpdateDraft({ p4PatternTrips: nextTrips, p4PatternDepartures: deps, p4BranchLayovers: lays });
                    }}
                  />
                );
              })}
              <SliderRow
                label="辅支终点折返停留 (min)"
                value={Math.min(p4LayMax, draft.p4BranchLayovers?.branch_secondary ?? 4)}
                min={2.5}
                max={p4LayMax}
                step={0.5}
                subHint={`自适应范围 2.5–${p4LayMax}m（其余交路折返可在运行图拖返程点）`}
                onChange={(v) =>
                  onUpdateDraft({ p4BranchLayovers: { ...(draft.p4BranchLayovers ?? {}), branch_secondary: v } })
                }
              />
              <div className="space-y-2 border-t border-[#e5ece8] pt-2">
                <div className="text-[11px] font-semibold text-[#4b6158]">可调系统约束边界</div>
                <SliderRow
                  label="最大车底上限"
                  value={draft.fleetMaxOverride ?? scenario.service_plan.fleet?.max_trains ?? 22}
                  min={12}
                  max={36}
                  step={1}
                  displayValue={`${draft.fleetMaxOverride ?? scenario.service_plan.fleet?.max_trains ?? 22} 列`}
                  onChange={(v) => onUpdateDraft({ fleetMaxOverride: v })}
                />
                <SliderRow
                  label="最高开行频率上限"
                  value={draft.maxTphLimit ?? 30}
                  min={12}
                  max={36}
                  step={2}
                  displayValue={`${draft.maxTphLimit ?? 30} 列/h`}
                  onChange={(v) => onUpdateDraft({ maxTphLimit: v })}
                />
              </div>
            </>
          )}

          {pt === "P5" && (
            <>
              <label className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#172822]">双向对称同时发末班</span>
                <input
                  type="checkbox"
                  checked={Boolean(p5SharedBounds)}
                  disabled={!p5DepartureBounds.shared}
                  onChange={(e) => {
                    const shared = p5DepartureBounds.shared;
                    if (e.target.checked && shared) {
                      const departure = Math.max(shared.min, Math.min(shared.max, p5DepFwd));
                      onUpdateDraft({ p5Symmetric: true, depFwd: departure, depBwd: departure });
                    } else {
                      onUpdateDraft({ p5Symmetric: false });
                    }
                  }}
                  className="h-4 w-4 accent-[#124f40]"
                />
              </label>
              <SliderRow
                label={p5SharedBounds ? "双向末班始发时刻" : "上行末班始发时刻"}
                value={p5DepFwd}
                min={p5FwdBounds.min}
                max={p5FwdBounds.max}
                step={0.5}
                displayValue={formatClockTime(p5DepFwd, 1380, true)}
                onChange={(v) => onUpdateDraft(p5SharedBounds ? { depFwd: v, depBwd: v } : { depFwd: v })}
              />
              {!p5SharedBounds && (
                <SliderRow
                  label="下行末班始发时刻"
                  value={p5DepBwd}
                  min={p5DepartureBounds.bwd.min}
                  max={p5DepartureBounds.bwd.max}
                  step={0.5}
                  displayValue={formatClockTime(p5DepBwd, 1380, true)}
                  onChange={(v) => onUpdateDraft({ depBwd: v })}
                />
              )}
              <SliderRow
                label="维修天窗截止时刻"
                value={draft.curfew ?? 36}
                min={30}
                max={44}
                step={0.5}
                displayValue={formatClockTime(draft.curfew ?? 36, 1380, true)}
                onChange={(v) => onUpdateDraft({ curfew: v })}
              />
              {/* P5 user-adjustable hub extra holds respecting scenario max_station_hold! */}
              <div className="space-y-2 border-t border-[#e5ece8] pt-2">
                <div className="text-[11px] font-semibold text-[#4b6158]">枢纽站延长停站 (0–{p5MaxHold} min，用于中途待客)</div>
                <div className="grid grid-cols-1 gap-2">
                  {(["S2", "S5", "S8"] as const).map((hub) => (
                    <SliderRow
                      key={`fwd-${hub}`}
                      label={`上行 ${hub} 加停`}
                      value={draft.extraHoldsFwd?.[hub] ?? 0}
                      min={0}
                      max={p5MaxHold}
                      step={0.5}
                      displayValue={`+${(draft.extraHoldsFwd?.[hub] ?? 0).toFixed(1)}m`}
                      onChange={(v) => {
                        const next = { ...(draft.extraHoldsFwd ?? {}) };
                        if (v > 0) next[hub] = v;
                        else delete next[hub];
                        onUpdateDraft({ extraHoldsFwd: next });
                      }}
                    />
                  ))}
                  {(["S8", "S5", "S2"] as const).map((hub) => (
                    <SliderRow
                      key={`bwd-${hub}`}
                      label={`下行 ${hub} 加停`}
                      value={draft.extraHoldsBwd?.[hub] ?? 0}
                      min={0}
                      max={p5MaxHold}
                      step={0.5}
                      displayValue={`+${(draft.extraHoldsBwd?.[hub] ?? 0).toFixed(1)}m`}
                      onChange={(v) => {
                        const next = { ...(draft.extraHoldsBwd ?? {}) };
                        if (v > 0) next[hub] = v;
                        else delete next[hub];
                        onUpdateDraft({ extraHoldsBwd: next });
                      }}
                    />
                  ))}
                </div>
              </div>
            </>
          )}

          {pt === "P6" && (
            <>
              <SliderRow
                label="B 车图定发车 (A 车图定后)"
                value={p6CurPhase}
                min={p6PhaseBounds.min}
                max={p6PhaseBounds.max}
                step={0.25}
                displayValue={`+${p6CurPhase.toFixed(2)}m（缓冲 +${(p6CurPhase - p6Walk).toFixed(2)}m）`}
                subHint={`下限 ${p6Walk}m = 换乘步行耗时；上限 ${p6PhaseBounds.max}m = 覆盖最大晚点`}
                onChange={(v) => {
                  const nextCapMax = Math.min(6, Math.max(0, p6H - v));
                  const curCap = draft.holdCap ?? 0;
                  onUpdateDraft(curCap > nextCapMax ? { plannedPhase: v, holdCap: nextCapMax } : { plannedPhase: v });
                }}
              />
              <SliderRow
                label="B 车最多晚发等候上限"
                value={Math.min(p6CapMax, draft.holdCap ?? 0)}
                min={0}
                max={p6CapMax}
                step={0.25}
                displayValue={`${Math.min(p6CapMax, draft.holdCap ?? 0).toFixed(2)}m`}
                subHint={`当前最多接住晚点 +${(p6CurPhase - p6Walk + Math.min(p6CapMax, draft.holdCap ?? 0)).toFixed(2)}m`}
                onChange={(v) => onUpdateDraft({ holdCap: v })}
              />
            </>
          )}

          {pt === "P7" && (
            <>
              {/* Unidirectional vs Bidirectional Optimization Mode Toggle */}
              <div className="text-xs">
                <span className="mb-1 block font-medium text-[#172822]">越行优化范围</span>
                <div className="grid grid-cols-2 gap-1" role="group" aria-label="越行优化范围">
                  {(
                    [
                      [false, "单方向优化 (推荐入门)"],
                      [true, "双向协同优化"],
                    ] as const
                  ).map(([isBi, lbl]) => (
                    <button
                      key={String(isBi)}
                      type="button"
                      aria-pressed={Boolean(draft.p7Bidirectional) === isBi}
                      onClick={() => onUpdateDraft({ p7Bidirectional: isBi })}
                      className={`rounded py-1 text-[11px] font-semibold transition ${
                        Boolean(draft.p7Bidirectional) === isBi ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#172822]"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="text-xs">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium text-[#172822]">{t("controls.cyclePeriod")}</span>
                  <BufferedNumberInput
                    ariaLabel="自定义节拍周期"
                    value={draft.cyclePeriod ?? 20}
                    min={10}
                    max={60}
                    onCommit={(c) => {
                      const kE = c >= 60 ? 4 : Math.min(2, draft.kExpress ?? 1);
                      const kL = c >= 60 ? 8 : Math.min(3, draft.kLocal ?? 2);
                      onUpdateDraft({ cyclePeriod: c, kExpress: kE, kLocal: kL, localDepartures: undefined });
                    }}
                  />
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[15, 20, 30, 60].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
                        if (draft.cyclePeriod === c) return;
                        const kE = c >= 60 ? 4 : Math.min(2, draft.kExpress ?? 1);
                        const kL = c >= 60 ? 8 : Math.min(3, draft.kLocal ?? 2);
                        onUpdateDraft({ cyclePeriod: c, kExpress: kE, kLocal: kL, localDepartures: undefined });
                      }}
                      className={`rounded py-1 font-mono text-xs font-semibold ${
                        draft.cyclePeriod === c ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#172822]"
                      }`}
                    >
                      {c}m
                    </button>
                  ))}
                </div>
              </div>
              <SliderRow
                label="每周期快车班次"
                value={draft.kExpress ?? 0}
                min={0}
                max={(draft.cyclePeriod ?? 20) >= 60 ? 6 : 3}
                step={1}
                displayValue={`${draft.kExpress ?? 0} 班 (${fmtTph(draft.kExpress ?? 0, draft.cyclePeriod ?? 20)})`}
                onChange={(v) => onUpdateDraft({ kExpress: v })}
              />
              <SliderRow
                label="每周期慢车班次"
                value={draft.kLocal ?? 2}
                min={1}
                max={(draft.cyclePeriod ?? 20) >= 60 ? 10 : 4}
                step={1}
                displayValue={`${draft.kLocal ?? 2} 班 (${fmtTph(draft.kLocal ?? 2, draft.cyclePeriod ?? 20)})`}
                onChange={(v) => onUpdateDraft({ kLocal: v, localDepartures: undefined })}
              />
              <SliderRow
                label="小站最大候车间隔上限"
                value={draft.maxLocalWait ?? 12}
                min={6}
                max={18}
                step={1}
                displayValue={`${(draft.maxLocalWait ?? 12).toFixed(0)}m`}
                onChange={(v) => onUpdateDraft({ maxLocalWait: v })}
              />
              {(draft.kExpress ?? 0) > 0 && (
                <>
                  <SliderRow
                    label={t("controls.expressOffset")}
                    value={draft.expressOffset ?? 0}
                    min={0}
                    max={(draft.cyclePeriod ?? 20) - 0.5}
                    step={0.5}
                    onChange={(v) => onUpdateDraft({ expressOffset: v })}
                  />
                  {draft.p7Bidirectional && (
                    <>
                      <SliderRow
                        label="S14 快车折返对准附加 (min)"
                        value={draft.p7ExpTurnbackExtra ?? 0}
                        min={0}
                        max={10}
                        step={0.5}
                        subHint="利用快车周转余量微调返程出发相位"
                        onChange={(v) => onUpdateDraft({ p7ExpTurnbackExtra: v })}
                      />
                      <SliderRow
                        label="S14 慢车折返对准附加 (min)"
                        value={draft.p7LocTurnbackExtra ?? 0}
                        min={0}
                        max={10}
                        step={0.5}
                        subHint="同步微调返程慢车出发相位（也可直接在运行图拖动）"
                        onChange={(v) => onUpdateDraft({ p7LocTurnbackExtra: v })}
                      />
                    </>
                  )}
                  {ovStations.map((stId) => {
                    const extra = draft.overtakeDwell?.[stId] ?? 0;
                    const ovCnt = evalOut.overtakeCounts?.[stId] ?? 0;
                    return (
                      <div key={stId} className="space-y-1">
                        <SliderRow
                          label={`${stId} 越行待避加停 (总停 ${(0.5 + extra).toFixed(1)}m)`}
                          value={extra}
                          min={0}
                          max={6}
                          step={0.5}
                          onChange={(v) => {
                            const next = { ...(draft.overtakeDwell ?? {}) };
                            if (v > 0) next[stId] = v;
                            else delete next[stId];
                            onUpdateDraft({ overtakeDwell: next });
                          }}
                        />
                        <div className="flex items-center justify-between text-[10.5px]">
                          <span className="text-[#4b6158]">安全越行需总停 ≥ 4.5m</span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-semibold ${
                              ovCnt > 0 ? "bg-[#e9f2ec] text-[#15803d]" : "bg-[#f4f6f4] text-[#4b6158]"
                            }`}
                          >
                            {ovCnt > 0 ? `${stId} 已触发 ${ovCnt} 次越行` : `${stId} 未触发越行 · 无需加停`}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                  {/* Keyboard-accessible local departure fine-tuning (U09) */}
                  {p7LocDeps.length <= 4 && (
                    <div className="rounded-lg border border-[#e5ece8] bg-[#f9fbfa] p-2 text-[11px]">
                      <div className="mb-1 font-semibold text-[#172822]">各慢车始发时刻（可键盘微调）</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {p7LocDeps.map((dep, li) => (
                          <label key={li} className="flex items-center justify-between gap-1 text-[#4b6158]">
                            <span>慢车 #{li + 1}</span>
                            <BufferedNumberInput
                              ariaLabel={`慢车 ${li + 1} 始发时刻`}
                              value={dep}
                              min={0}
                              max={(draft.cyclePeriod ?? 20) - 0.5}
                              step={0.5}
                              onCommit={(nv) => {
                                const next = [...p7LocDeps];
                                next[li] = nv;
                                onUpdateDraft({ localDepartures: next });
                              }}
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
              <div className="space-y-2 border-t border-[#e5ece8] pt-2">
                <div className="text-[11px] font-semibold text-[#4b6158]">可调系统约束边界</div>
                <SliderRow
                  label="最大车底上限"
                  value={draft.fleetMaxOverride ?? scenario.service_plan.fleet?.max_trains ?? 22}
                  min={14}
                  max={30}
                  step={1}
                  displayValue={`${draft.fleetMaxOverride ?? scenario.service_plan.fleet?.max_trains ?? 22} 列`}
                  onChange={(v) => onUpdateDraft({ fleetMaxOverride: v })}
                />
                <SliderRow
                  label="最高开行频率上限"
                  value={draft.maxTphLimit ?? 24}
                  min={8}
                  max={30}
                  step={2}
                  displayValue={`${draft.maxTphLimit ?? 24} 列/h`}
                  onChange={(v) => onUpdateDraft({ maxTphLimit: v })}
                />
              </div>
            </>
          )}

          {/* Passenger Behavior Assumptions */}
          {["P2", "P3", "P4", "P7"].includes(pt) && (
            <div className="space-y-1.5 border-t border-[#e5ece8] pt-2.5 text-xs">
              <div className="font-semibold text-[#172822]">{t("controls.behaviorTitle")}</div>
              <label className="flex items-center justify-between gap-2">
                <span className="text-[#4b6158]">{t("controls.arrivalMixture")}</span>
                <input
                  type="checkbox"
                  checked={draft.arrivalMode === "mixture"}
                  onChange={(e) => onUpdateDraft({ arrivalMode: e.target.checked ? "mixture" : "uniform" })}
                  className="h-4 w-4 accent-[#124f40]"
                />
              </label>
              {pt === "P4" && (
                <label className="flex items-center justify-between gap-2">
                  <span className="text-[#4b6158]">{t("controls.choiceTransfer")}</span>
                  <input
                    type="checkbox"
                    checked={draft.allowBranchTransfer}
                    onChange={(e) => onUpdateDraft({ allowBranchTransfer: e.target.checked })}
                    className="h-4 w-4 accent-[#124f40]"
                  />
                </label>
              )}
            </div>
          )}

          {/* Separate Fleet Turnaround Rule */}
          {["P3", "P4"].includes(pt) && (
            <div className="space-y-1.5 border-t border-[#e5ece8] pt-2.5 text-xs">
              <div className="font-semibold text-[#172822]">{t("controls.fleetRuleTitle")}</div>
              <label className="flex items-center justify-between gap-2">
                <span className="text-[#4b6158]">{t("controls.sharedPool")}</span>
                <input
                  type="checkbox"
                  checked={draft.sharedPool}
                  onChange={(e) => onUpdateDraft({ sharedPool: e.target.checked })}
                  className="h-4 w-4 accent-[#124f40]"
                />
              </label>
            </div>
          )}
        </div>

        {/* Declarative Action Buttons */}
        <div className="mt-3 grid grid-cols-2 gap-1.5">
          {pt === "P2" && !isCustomScenario ? (
            <>
              <button
                type="button"
                onClick={onApplyOptimalForHeadway}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#124f40] px-2 py-1.5 text-xs font-semibold text-white hover:bg-[#0d3c30]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                当前间隔参考
              </button>
              <button
                type="button"
                onClick={onApplyOptimal}
                className="rounded-lg border border-[#124f40] bg-white px-2 py-1.5 text-xs font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
              >
                全局参考 (10m)
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={!hasValidReferenceOptimal}
                title={hasValidReferenceOptimal ? "载入满足当前约束条件的预计算参考方案" : "当前自定义约束或导入场景下无预计算可行参考解"}
                onClick={onApplyOptimal}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#124f40] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0d3c30] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {refButtonLabel}
              </button>
              <button
                type="button"
                onClick={onApplyBaseline}
                className="rounded-lg border border-[#ccd8d1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#172822] hover:bg-[#f4f6f4]"
              >
                {t("controls.applyBaseline")}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={snapshot ? onClearSnapshot : onPinSnapshot}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#ccd8d1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#172822] hover:bg-[#f4f6f4]"
          >
            <Pin className="h-3.5 w-3.5" />
            {snapshot ? t("controls.clearSnapshot") : t("controls.pinSnapshot")}
          </button>
          <button
            type="button"
            onClick={onCompareOptimal}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#124f40]/40 bg-[#e9f2ec] px-2.5 py-1.5 text-xs font-semibold text-[#124f40] hover:bg-[#d8ebdf]"
          >
            <GitCompare className="h-3.5 w-3.5" />
            {t("controls.compareOptimal")}
          </button>
          {pt === "P2" && !isCustomScenario && (
            <button
              type="button"
              onClick={onApplyBaseline}
              className="col-span-2 rounded-lg border border-[#ccd8d1] bg-white px-2.5 py-1 text-xs font-medium text-[#4b6158] hover:bg-[#f4f6f4]"
            >
              {t("controls.applyBaseline")}
            </button>
          )}
          {capabilities.features.live_milp && (
            <button
              type="button"
              disabled={Boolean(activeTask)}
              onClick={onStartLiveSolve}
              className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#1d5e8a] bg-[#eef5fa] px-2.5 py-1.5 text-xs font-semibold text-[#1d5e8a] hover:bg-[#dfedf7] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Cpu className="h-3.5 w-3.5" />
              本地 Python 精确求解（含当前约束）
            </button>
          )}
        </div>

        {/* Desktop Worker Progress & Status Strip */}
        {activeTask && (
          <div className="mt-2.5 rounded-lg border border-[#b9d4e6] bg-[#f4f9fc] p-2.5 text-xs">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-[#1d5e8a]">{activeTask.message}</span>
              <span className="shrink-0 font-mono text-[11px] font-bold text-[#1d5e8a] tabular-nums">
                {activeTask.pct.toFixed(0)}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#dbe9f3]">
              <div className="h-full bg-[#1d5e8a] transition-all" style={{ width: `${Math.min(100, activeTask.pct)}%` }} />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#4b6158]">
              <span>耗时 {(activeTask.elapsedMs / 1000).toFixed(1)}s</span>
              <button
                type="button"
                onClick={onCancelActiveTask}
                className="inline-flex items-center gap-1 rounded border border-red-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-red-700 hover:bg-red-50"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                取消计算
              </button>
            </div>
          </div>
        )}
        {(taskError || lastSolveNotice) && !activeTask && (
          <div
            className={`mt-2 flex items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
              taskError
                ? "border-red-200 bg-red-50 text-red-800"
                : "border-[#cce2d6] bg-[#f2f9f5] text-[#124f40]"
            }`}
          >
            <span>{taskError ?? lastSolveNotice}</span>
            <button type="button" aria-label="关闭提示" onClick={onClearTaskNotices} className="shrink-0 rounded p-0.5 hover:bg-black/5">
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {/* Live Metrics */}
      <div id="results-section" className="rounded-xl border border-[#ccd8d1] bg-white p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-bold text-[#172822]">{t("metrics.title")}</h2>
          <span
            className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
              evalOut.feasible ? "bg-[#e9f2ec] text-[#124f40]" : "bg-red-100 text-red-800"
            }`}
          >
            {evalOut.feasible ? t("metrics.feasible") : t("metrics.infeasible")}
          </span>
        </div>

        {/* Primary KPI & Honest Distance bar */}
        <div className={`rounded-lg p-2.5 tabular-nums ${evalOut.feasible ? "bg-[#f4f6f4]" : "border border-red-200 bg-red-50"}`}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs text-[#4b6158]">{evalOut.primaryMetricLabel}</span>
            <span className={`text-xl font-bold ${evalOut.feasible ? "text-[#172822]" : "text-red-800"}`}>
              {evalOut.primaryMetricValue.toFixed(2)}
            </span>
          </div>
          {evalOut.feasible ? (
            hasValidReferenceOptimal ? (
              <>
                <div className="mt-1.5 flex items-center justify-between text-[11px]">
                  <span className="text-[#4b6158]">{beatsRef ? "对比预计算参考" : t("metrics.distanceToOptimal")}</span>
                  <span className={`font-semibold ${beatsRef || isNearOpt ? "text-[#15803d]" : "text-[#b45309]"}`}>
                    {beatsRef
                      ? `优于参考 +${leadPct.toFixed(1)}%（参考 ${optVal.toFixed(2)}）`
                      : isNearOpt
                        ? t("metrics.nearOptimal")
                        : `差距 +${gapPct.toFixed(1)}%（参考 ${optVal.toFixed(2)}）`}
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-[#dce6e0]">
                  <div
                    className={`h-full rounded-full transition-all ${beatsRef || isNearOpt ? "bg-[#15803d]" : "bg-[#b45309]"}`}
                    style={{ width: `${beatsRef ? 100 : Math.max(8, Math.min(100, 100 - gapPct * 1.5))}%` }}
                  />
                </div>
              </>
            ) : (
              <div className="mt-1.5 text-[11px] text-[#4b6158]">
                {isCustomScenario ? "自定义导入场景：无预计算参考对照。" : "当前收紧约束下无可用预计算参考，已停用一键套用。"}
              </div>
            )
          ) : (
            <div className="mt-1.5 text-[11px] font-semibold text-red-700">
              当前方案违反约束，请查看顶部状态栏中的具体冲突原因。
            </div>
          )}
        </div>

        {/* Snapshot comparison */}
        {snapshot && (
          <div className="mt-2 rounded-lg border border-[#1d5e8a]/30 bg-[#eef5fa] p-2 text-xs tabular-nums">
            <div className="flex justify-between font-medium text-[#1d5e8a]">
              <span>{t("metrics.snapshot")}</span>
              <span>
                {snapshot.output.primaryMetricValue.toFixed(2)}（{snapshot.output.fleetActive} {pt === "P0" ? "班" : "列"}）
              </span>
            </div>
          </div>
        )}

        {/* Secondary KPI grid (U01: P0 displays 开行班次 instead of 占用车底!) */}
        <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs tabular-nums">
          <div className="rounded border border-[#e5ece8] p-2">
            <div className="text-[#4b6158]">{pt === "P0" ? "开行班次" : t("metrics.fleet")}</div>
            <div className="font-bold text-[#172822]">
              {evalOut.fleetActive} {pt === "P0" ? "班" : "列"}
              {evalOut.fleetMax ? ` / ${evalOut.fleetMax}` : ""}
            </div>
            {evalOut.fleetPooled !== evalOut.fleetIndependent && (
              <div className="text-[10px] text-[#124f40]">共池 {evalOut.fleetPooled} · 独立 {evalOut.fleetIndependent}</div>
            )}
          </div>
          <div className="rounded border border-[#e5ece8] p-2">
            <div className="text-[#4b6158]">{t("metrics.maxTph")}</div>
            <div className="font-bold text-[#172822]">{evalOut.maxTph.toFixed(1)} 列/h</div>
          </div>
          {evalOut.catchProbability !== undefined && (
            <div className="rounded border border-[#e5ece8] p-2">
              <div className="text-[#4b6158]">{t("metrics.catchProb")}</div>
              <div className="font-bold text-[#172822]">{(evalOut.catchProbability * 100).toFixed(1)}%</div>
            </div>
          )}
          {evalOut.reachRate !== undefined && (
            <>
              <div className="rounded border border-[#e5ece8] p-2">
                <div className="text-[#4b6158]">末班可达人数</div>
                <div className="font-bold text-[#172822]">
                  {Math.round(evalOut.reachedWeight ?? 0)} / {Math.round(evalOut.totalWeight ?? 0)} ({(evalOut.reachRate * 100).toFixed(1)}%)
                </div>
              </div>
              <div className="rounded border border-[#e5ece8] p-2" title="综合得分 = 可达人数 − 始发推迟×1 − 枢纽加停×2">
                <div className="text-[#4b6158]">推迟与加停扣分</div>
                <div className="font-bold text-[#172822]">
                  -{(Number(evalOut.extraMetrics.depShift ?? 0) + 2 * Number(evalOut.extraMetrics.extraHoldSum ?? 0)).toFixed(1)} 分
                </div>
                <div className="text-[10px] text-[#4b6158]">
                  推迟 {Number(evalOut.extraMetrics.depShift ?? 0).toFixed(1)}m · 加停 {Number(evalOut.extraMetrics.extraHoldSum ?? 0).toFixed(1)}m
                </div>
              </div>
            </>
          )}
        </div>

        {/* Group breakdown */}
        {evalOut.groups.length > 0 && (
          <div className="mt-2.5 border-t border-[#e5ece8] pt-2">
            <div className="mb-1 text-xs font-semibold text-[#172822]">{t("metrics.groupBreakdown")}</div>
            <div className="space-y-1 text-[11px] tabular-nums">
              {evalOut.groups.map((g, i) => (
                <div key={i} className="flex items-center justify-between gap-2 text-[#2f453c]">
                  <span className="truncate">{g.name}</span>
                  <span className="shrink-0 font-mono text-[#172822]">
                    {pt === "P5"
                      ? g.meanWait < 90
                        ? `余量 +${g.meanWait.toFixed(1)}m`
                        : "未接上"
                      : pt === "P2"
                        ? `等 ${g.meanWait.toFixed(1)}m · 占 ${(g.share * 100).toFixed(0)}%`
                        : pt === "P6"
                          ? `均 ${g.meanWait.toFixed(2)}m · 代价 ${g.meanGeneralized.toFixed(1)}`
                          : `人均等 ${g.meanWait.toFixed(1)}m · 综合 ${g.meanGeneralized.toFixed(1)}m`}
                  </span>
                </div>
              ))}
            </div>
            {pt === "P5" && (draft.curfew ?? 36) < 37.5 && (
              <div className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-[10.5px] leading-snug text-amber-900">
                提示：S8 D+→A+ 乘客 23:33 才到位，驶至 S10 需 4.5m（最早 23:37:30 终到）；放宽天窗至 ≥ 23:37:30 方可全接。
              </div>
            )}
          </div>
        )}

        {/* Personal best footer (isolated from custom imported scenarios) */}
        {!isCustomScenario && personalBest !== undefined && (
          <div className="mt-2.5 flex items-center justify-between border-t border-[#e5ece8] pt-2 text-[11px] text-[#4b6158]">
            <span>
              {t("metrics.personalBest")}：<b className="font-mono text-[#124f40]">{personalBest.toFixed(2)}</b>
            </span>
            <button
              type="button"
              onClick={onClearPersonalBests}
              className="inline-flex items-center gap-0.5 text-[#4b6158] hover:text-red-700"
              title="清除最佳记录"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
};
