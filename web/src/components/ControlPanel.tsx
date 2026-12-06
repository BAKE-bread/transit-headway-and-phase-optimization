import React, { useMemo, useRef, useState } from "react";
import { RotateCcw, Sparkles, Pin, Trash2, Download, Upload, GitCompare } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import { autoChooseP4Layovers, autoStaggerP4Departures, formatClockTime, parseTime } from "../evaluator/core";
import type { PinnedSnapshot } from "../store/useAppStore";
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
  onUpdateDraft: (patch: Partial<DraftControls>) => void;
  onUndo: () => void;
  onApplyOptimal: () => void;
  onApplyOptimalForHeadway: () => void;
  onApplyBaseline: () => void;
  onPinSnapshot: () => void;
  onClearSnapshot: () => void;
  onClearPersonalBests: () => void;
  onCompareOptimal: () => void;
  onImportScenario: (raw: OperatingScenario) => void;
}

const P4_CLASS_LABELS: Record<string, string> = {
  branch_primary: "主支全程 (S0-S15)",
  branch_secondary: "辅支全程 (S0-S20)",
  trunk_core_short: "干线核心小交路",
  junction_turnback: "分叉站区间车 (S0-S10)",
  branch_shuttle: "辅支穿梭车 (S10-S20)",
};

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
  const pt = scenario.meta.problem_type;
  const [p01Blend, setP01Blend] = useState(0);
  const [p01Shift, setP01Shift] = useState(0);

  const currentBlendDisplay = useMemo(() => {
    if (pt !== "P0" && pt !== "P1") return 0;
    const b = baselineDraft.departures ?? [];
    const o = optimalDraft.departures ?? [];
    const c = draft.departures ?? [];
    if (b.length !== o.length || b.length !== c.length || b.length < 2) return p01Blend;
    let num = 0;
    let den = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const diff = o[i] - b[i];
      num += (c[i] - b[i]) * diff;
      den += diff * diff;
    }
    if (den < 1e-6) return p01Blend;
    return Math.max(0, Math.min(100, Math.round((num / den) * 100)));
  }, [pt, baselineDraft.departures, optimalDraft.departures, draft.departures, p01Blend]);

  const applyP01Transform = (blendPct: number, shiftMin: number) => {
    setP01Blend(blendPct);
    setP01Shift(shiftMin);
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
    onUpdateDraft({ departures: next });
  };

  // Compute P0/P1 current min & max headway for intuitive scale anchor
  const p01GapSummary = useMemo(() => {
    if (pt !== "P0" && pt !== "P1") return "";
    const gaps = evalOut.headwayStrip.map((s) => s.gap);
    if (gaps.length === 0) return "";
    return `当前最短间隔 ${Math.min(...gaps).toFixed(1)}m · 最长 ${Math.max(...gaps).toFixed(1)}m（0%=均匀每 6.0m）`;
  }, [pt, evalOut.headwayStrip]);

  // Dynamic P2 layover bounds synchronized with OperatingDiagramView & ClockAndStripView
  const p2LayBounds = useMemo(() => {
    const h = draft.mainHeadway ?? 10;
    const minTb = Math.min(2.5, parseTime(scenario.infrastructure.stations[scenario.infrastructure.stations.length - 1]?.min_turnback, 4));
    return { min: minTb, max: minTb + h };
  }, [draft.mainHeadway, scenario.infrastructure.stations]);

  const p6PhaseBounds = useMemo(() => {
    const raw = (scenario.timetable.perturbation?.phases as (number | string)[] | undefined) ?? [1.5, 3];
    const nums = raw.map((v) => parseTime(v, 1.5));
    return { min: Math.min(...nums), max: Math.max(...nums) };
  }, [scenario]);

  const ovStations = useMemo(
    () => scenario.infrastructure.stations.filter((s) => s.roles.includes("overtaking")).map((s) => s.id),
    [scenario.infrastructure.stations],
  );

  const optVal = optimalOut.primaryMetricValue;
  const curVal = evalOut.primaryMetricValue;
  const gapPct =
    Math.abs(optVal) > 1e-9
      ? evalOut.lowerIsBetter
        ? Math.max(0, ((curVal - optVal) / Math.abs(optVal)) * 100)
        : Math.max(0, ((optVal - curVal) / Math.abs(optVal)) * 100)
      : 0;
  const isNearOpt = evalOut.feasible && gapPct <= 2.0;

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
    if (!file) return;
    file.text().then((txt) => {
      try {
        const parsed = JSON.parse(txt);
        const scen = parsed.scenario ?? parsed;
        if (scen && scen.meta && scen.infrastructure) onImportScenario(scen);
      } catch {
        // Ignore invalid json
      }
    });
  };

  return (
    <section className="flex flex-col gap-3">
      {/* Decision Controls */}
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-sm font-bold text-[#172822]">{t("controls.title")}</h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title={t("controls.undo")}
              className="rounded border border-[#ccd8d1] p-1 text-[#4b6158] hover:bg-[#f4f6f4] disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleExport}
              title={t("controls.exportJson")}
              className="rounded border border-[#ccd8d1] p-1 text-[#4b6158] hover:bg-[#f4f6f4]"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              title={t("controls.importJson")}
              className="rounded border border-[#ccd8d1] p-1 text-[#4b6158] hover:bg-[#f4f6f4]"
            >
              <Upload className="h-3.5 w-3.5" />
            </button>
            <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={handleFileImport} />
          </div>
        </div>

        <div className="space-y-3">
          {(pt === "P0" || pt === "P1") && (
            <>
              <SliderRow
                label="高峰班次贴合度"
                value={currentBlendDisplay}
                min={0}
                max={100}
                step={5}
                displayValue={`${currentBlendDisplay}%`}
                subHint={p01GapSummary}
                onChange={(v) => applyP01Transform(v, p01Shift)}
              />
              <SliderRow
                label="发车整体提前 / 推迟"
                value={p01Shift}
                min={-4}
                max={4}
                step={0.5}
                displayValue={`${p01Shift > 0 ? "+" : ""}${p01Shift.toFixed(1)}m`}
                onChange={(v) => applyP01Transform(currentBlendDisplay, v)}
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
                        const clampedLay = Math.min(2.5 + h, draft.layoverEnd ?? 4);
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
                value={draft.layoverEnd ?? 4}
                min={p2LayBounds.min}
                max={p2LayBounds.max}
                step={0.5}
                subHint={`随间隔自适应范围 ${p2LayBounds.min}–${p2LayBounds.max}m`}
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
                  <input
                    type="number"
                    aria-label="自定义节拍周期"
                    min={6}
                    max={60}
                    step={1}
                    value={draft.cyclePeriod ?? 12}
                    onChange={(e) => {
                      const c = Math.max(6, Math.min(60, Number(e.target.value) || 12));
                      onUpdateDraft({ cyclePeriod: c, offsetShort: Math.min(c - 0.5, draft.offsetShort ?? 6) });
                    }}
                    className="w-16 rounded border border-[#ccd8d1] px-1.5 py-0.5 text-right font-mono text-xs tabular-nums"
                  />
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[10, 12, 15, 18, 20, 24, 30].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onUpdateDraft({ cyclePeriod: c, offsetShort: Math.min(c - 0.5, draft.offsetShort ?? c / 2) })}
                      className={`rounded py-1 font-mono text-[11px] font-semibold ${
                        draft.cyclePeriod === c ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#172822]"
                      }`}
                    >
                      {c}m
                    </button>
                  ))}
                </div>
              </div>
              <SliderRow label="每周期全程大交路班次" value={draft.kFull ?? 2} min={1} max={4} step={1} onChange={(v) => onUpdateDraft({ kFull: v })} />
              <SliderRow label="每周期小交路班次" value={draft.kShort ?? 0} min={0} max={3} step={1} onChange={(v) => onUpdateDraft({ kShort: v })} />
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
                    value={draft.layoverShortEnd ?? 4}
                    min={2.5}
                    max={12}
                    step={0.5}
                    onChange={(v) => onUpdateDraft({ layoverShortEnd: v })}
                  />
                </>
              )}
            </>
          )}

          {pt === "P4" && (
            <>
              <div className="text-xs">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium text-[#172822]">{t("controls.cyclePeriod")}</span>
                  <input
                    type="number"
                    aria-label="自定义节拍周期"
                    min={10}
                    max={60}
                    step={1}
                    value={draft.cyclePeriod ?? 20}
                    onChange={(e) => {
                      const c = Math.max(10, Math.min(60, Number(e.target.value) || 20));
                      const deps = autoStaggerP4Departures(scenario, c, draft.p4PatternTrips ?? {});
                      const lays = autoChooseP4Layovers(scenario, c, draft.p4PatternTrips ?? {}, deps, draft.p4BranchLayovers ?? {});
                      onUpdateDraft({ cyclePeriod: c, p4PatternDepartures: deps, p4BranchLayovers: lays });
                    }}
                    className="w-16 rounded border border-[#ccd8d1] px-1.5 py-0.5 text-right font-mono text-xs tabular-nums"
                  />
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {[12, 15, 20, 30, 60].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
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
              {scenario.service_plan.patterns.map((p) => (
                <SliderRow
                  key={p.id}
                  label={
                    p.service_class === "trunk_core_short"
                      ? `干线核心小交路 (${p.stops[0]}-${p.stops[p.stops.length - 1]})`
                      : (P4_CLASS_LABELS[p.service_class] ?? p.id)
                  }
                  value={draft.p4PatternTrips?.[p.id] ?? 0}
                  min={0}
                  max={4}
                  step={1}
                  onChange={(v) => {
                    const nextTrips = { ...(draft.p4PatternTrips ?? {}), [p.id]: v };
                    const c = draft.cyclePeriod ?? 20;
                    const deps = autoStaggerP4Departures(scenario, c, nextTrips);
                    const lays = autoChooseP4Layovers(scenario, c, nextTrips, deps, draft.p4BranchLayovers ?? {});
                    onUpdateDraft({ p4PatternTrips: nextTrips, p4PatternDepartures: deps, p4BranchLayovers: lays });
                  }}
                />
              ))}
              <SliderRow
                label="辅支终点折返停留 (min)"
                value={draft.p4BranchLayovers?.branch_secondary ?? 4}
                min={2.5}
                max={15}
                step={0.5}
                onChange={(v) =>
                  onUpdateDraft({ p4BranchLayovers: { ...(draft.p4BranchLayovers ?? {}), branch_secondary: v } })
                }
              />
            </>
          )}

          {pt === "P5" && (
            <>
              <label className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#172822]">双向对称同时发末班</span>
                <input
                  type="checkbox"
                  checked={Boolean(draft.p5Symmetric)}
                  onChange={(e) => {
                    const sym = e.target.checked;
                    onUpdateDraft(sym ? { p5Symmetric: true, depBwd: draft.depFwd ?? 5 } : { p5Symmetric: false });
                  }}
                  className="h-4 w-4 accent-[#124f40]"
                />
              </label>
              <SliderRow
                label={draft.p5Symmetric ? "双向末班始发时刻" : "上行末班 (S0→S10)"}
                value={draft.depFwd ?? 5}
                min={0}
                max={16}
                step={0.5}
                displayValue={formatClockTime(draft.depFwd ?? 5, 1380, true)}
                onChange={(v) => onUpdateDraft(draft.p5Symmetric ? { depFwd: v, depBwd: v } : { depFwd: v })}
              />
              {!draft.p5Symmetric && (
                <SliderRow
                  label="下行末班 (S10→S0)"
                  value={draft.depBwd ?? 5}
                  min={0}
                  max={16}
                  step={0.5}
                  displayValue={formatClockTime(draft.depBwd ?? 5, 1380, true)}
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
            </>
          )}

          {pt === "P6" && (
            <>
              <SliderRow
                label="B 车计划发车时刻 (A 车图定后)"
                value={Math.min(p6PhaseBounds.max, Math.max(p6PhaseBounds.min, draft.plannedPhase ?? p6PhaseBounds.min))}
                min={p6PhaseBounds.min}
                max={p6PhaseBounds.max}
                step={0.25}
                displayValue={`+${(draft.plannedPhase ?? p6PhaseBounds.min).toFixed(2)}m`}
                onChange={(v) => onUpdateDraft({ plannedPhase: v })}
              />
              <SliderRow
                label="B 车最多晚发等候上限"
                value={draft.holdCap ?? 0}
                min={0}
                max={6}
                step={0.25}
                displayValue={`${(draft.holdCap ?? 0).toFixed(2)}m`}
                onChange={(v) => onUpdateDraft({ holdCap: v })}
              />
            </>
          )}

          {pt === "P7" && (
            <>
              <div className="text-xs">
                <span className="mb-1 block font-medium text-[#172822]">{t("controls.cyclePeriod")}</span>
                <div className="grid grid-cols-4 gap-1">
                  {[15, 20, 30, 60].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => {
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
                max={(draft.cyclePeriod ?? 60) >= 60 ? 6 : 2}
                step={1}
                onChange={(v) => onUpdateDraft({ kExpress: v })}
              />
              <SliderRow
                label="每周期慢车班次"
                value={draft.kLocal ?? 8}
                min={1}
                max={(draft.cyclePeriod ?? 60) >= 60 ? 10 : 4}
                step={1}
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
                    max={(draft.cyclePeriod ?? 60) - 0.5}
                    step={0.5}
                    onChange={(v) => onUpdateDraft({ expressOffset: v })}
                  />
                  {ovStations.map((stId) => {
                    const extra = draft.overtakeDwell?.[stId] ?? 0;
                    return (
                      <SliderRow
                        key={stId}
                        label={`${stId} 越行待避加停 (总停 ${(0.5 + extra).toFixed(1)}m)`}
                        value={extra}
                        min={0}
                        max={6}
                        step={0.5}
                        subHint="安全越行需总停 ≥ 4.5m（前2m+停0.5m+后2m）"
                        onChange={(v) => {
                          const next = { ...(draft.overtakeDwell ?? {}) };
                          if (v > 0) next[stId] = v;
                          else delete next[stId];
                          onUpdateDraft({ overtakeDwell: next });
                        }}
                      />
                    );
                  })}
                </>
              )}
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
          {pt === "P2" ? (
            <>
              <button
                type="button"
                onClick={onApplyOptimalForHeadway}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#124f40] px-2 py-1.5 text-xs font-semibold text-white hover:bg-[#0d3c30]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                当前间隔最优
              </button>
              <button
                type="button"
                onClick={onApplyOptimal}
                className="rounded-lg border border-[#124f40] bg-white px-2 py-1.5 text-xs font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
              >
                全局最优 (10m)
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setP01Blend(100);
                  setP01Shift(0);
                  onApplyOptimal();
                }}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#124f40] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0d3c30]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t("controls.applyOptimal")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setP01Blend(0);
                  setP01Shift(0);
                  onApplyBaseline();
                }}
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
          {pt === "P2" && (
            <button
              type="button"
              onClick={onApplyBaseline}
              className="col-span-2 rounded-lg border border-[#ccd8d1] bg-white px-2.5 py-1 text-xs font-medium text-[#4b6158] hover:bg-[#f4f6f4]"
            >
              {t("controls.applyBaseline")}
            </button>
          )}
        </div>
      </div>

      {/* Live Metrics */}
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-3.5">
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
            <>
              <div className="mt-1.5 flex items-center justify-between text-[11px]">
                <span className="text-[#4b6158]">{t("metrics.distanceToOptimal")}</span>
                <span className={`font-semibold ${isNearOpt ? "text-[#15803d]" : "text-[#b45309]"}`}>
                  {isNearOpt ? t("metrics.nearOptimal") : `差距 +${gapPct.toFixed(1)}%（最优 ${optVal.toFixed(2)}）`}
                </span>
              </div>
              <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-[#dce6e0]">
                <div
                  className={`h-full rounded-full transition-all ${isNearOpt ? "bg-[#15803d]" : "bg-[#b45309]"}`}
                  style={{ width: `${Math.max(8, Math.min(100, 100 - gapPct * 1.5))}%` }}
                />
              </div>
            </>
          ) : (
            <div className="mt-1.5 text-[11px] font-semibold text-red-700">
              当前方案违反约束，请先消除顶部红色提示中的冲突。
            </div>
          )}
        </div>

        {/* Snapshot comparison */}
        {snapshot && (
          <div className="mt-2 rounded-lg border border-[#1d5e8a]/30 bg-[#eef5fa] p-2 text-xs tabular-nums">
            <div className="flex justify-between font-medium text-[#1d5e8a]">
              <span>{t("metrics.snapshot")}</span>
              <span>{snapshot.output.primaryMetricValue.toFixed(2)}（{snapshot.output.fleetActive} 列）</span>
            </div>
          </div>
        )}

        {/* Secondary KPI grid */}
        <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs tabular-nums">
          <div className="rounded border border-[#e5ece8] p-2">
            <div className="text-[#4b6158]">{t("metrics.fleet")}</div>
            <div className="font-bold text-[#172822]">
              {evalOut.fleetActive} 列{evalOut.fleetMax ? ` / ${evalOut.fleetMax}` : ""}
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
            <div className="rounded border border-[#e5ece8] p-2">
              <div className="text-[#4b6158]">{t("metrics.reachRate")}</div>
              <div className="font-bold text-[#172822]">{(evalOut.reachRate * 100).toFixed(1)}%</div>
            </div>
          )}
        </div>

        {/* Group breakdown (shows ALL groups with consistent share & per-capita / cost metrics!) */}
        {evalOut.groups.length > 0 && (
          <div className="mt-2.5 border-t border-[#e5ece8] pt-2">
            <div className="mb-1 text-xs font-semibold text-[#172822]">{t("metrics.groupBreakdown")}</div>
            <div className="space-y-1 text-[11px] tabular-nums">
              {evalOut.groups.map((g, i) => (
                <div key={i} className="flex items-center justify-between gap-2 text-[#2f453c]">
                  <span className="truncate">
                    {g.name}
                    {pt !== "P0" && pt !== "P1" && pt !== "P5" && (
                      <span className="ml-1 text-[10px] text-[#6a7f76]">({(g.share * 100).toFixed(0)}%)</span>
                    )}
                  </span>
                  <span className="shrink-0 font-mono">
                    {pt === "P6"
                      ? `代价 ${g.meanGeneralized.toFixed(1)}`
                      : pt === "P2"
                        ? g.meanWait > 0
                          ? `等 ${g.meanWait.toFixed(1)}m · 计 ${g.meanGeneralized.toFixed(0)}`
                          : `计 ${g.meanGeneralized.toFixed(0)}`
                        : pt === "P5"
                          ? g.meanWait < 90
                            ? g.meanWait < 0.05
                              ? "刚好赶上"
                              : `充裕 ${g.meanWait.toFixed(1)}m`
                            : "未接上"
                          : `等 ${g.meanWait.toFixed(1)}m · 均 ${g.meanGeneralized.toFixed(1)}m`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Personal best footer */}
        <div className="mt-2.5 flex items-center justify-between border-t border-[#e5ece8] pt-2 text-[11px] text-[#4b6158]">
          <span className="tabular-nums">
            {t("metrics.personalBest")}：<b>{personalBest !== undefined ? personalBest.toFixed(2) : "—"}</b>
          </span>
          <button type="button" onClick={onClearPersonalBests} title={t("metrics.clearRecords")} className="text-[#4b6158] hover:text-[#b91c1c]">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </section>
  );
};
