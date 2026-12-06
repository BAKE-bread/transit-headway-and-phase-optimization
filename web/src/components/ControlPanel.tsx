import React, { useRef } from "react";
import { RotateCcw, Sparkles, Pin, Trash2, Download, Upload, HelpCircle } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import type { PinnedSnapshot } from "../store/useAppStore";
import { t } from "../locales";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  optimalOut: EvalOutput;
  snapshot: PinnedSnapshot | null;
  personalBest?: number;
  canUndo: boolean;
  onUpdateDraft: (patch: Partial<DraftControls>) => void;
  onUndo: () => void;
  onApplyOptimal: () => void;
  onApplyBaseline: () => void;
  onPinSnapshot: () => void;
  onClearSnapshot: () => void;
  onClearPersonalBests: () => void;
  onWhyOptimal: () => void;
  onImportScenario: (raw: OperatingScenario) => void;
}

export const ControlPanel: React.FC<Props> = ({
  scenario,
  draft,
  evalOut,
  optimalOut,
  snapshot,
  personalBest,
  canUndo,
  onUpdateDraft,
  onUndo,
  onApplyOptimal,
  onApplyBaseline,
  onPinSnapshot,
  onClearSnapshot,
  onClearPersonalBests,
  onWhyOptimal,
  onImportScenario,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pt = scenario.meta.problem_type;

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

  const SliderRow = ({
    label,
    value,
    min,
    max,
    step,
    onChange,
  }: {
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    onChange: (v: number) => void;
  }) => (
    <label className="block space-y-1 text-xs">
      <div className="flex justify-between">
        <span className="font-medium text-[#172822]">{label}</span>
        <span className="font-mono font-semibold text-[#124f40] tabular-nums">{value.toFixed(step < 1 ? 2 : 0)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#124f40]"
      />
    </label>
  );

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
          {pt === "P2" && (
            <>
              <div className="text-xs">
                <span className="mb-1 block font-medium text-[#172822]">{t("controls.mainHeadway")}</span>
                <div className="flex gap-1.5">
                  {[8, 10, 12, 15].map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => onUpdateDraft({ mainHeadway: h })}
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
                min={4}
                max={14}
                step={0.5}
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
                <span className="mb-1 block font-medium text-[#172822]">{t("controls.cyclePeriod")}</span>
                <div className="flex gap-1.5">
                  {[10, 12, 15, 20].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onUpdateDraft({ cyclePeriod: c })}
                      className={`flex-1 rounded py-1 font-mono text-xs font-semibold ${
                        draft.cyclePeriod === c ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#172822]"
                      }`}
                    >
                      {c}m
                    </button>
                  ))}
                </div>
              </div>
              <SliderRow label="每周期全程大交路班次 k_F" value={draft.kFull ?? 2} min={1} max={3} step={1} onChange={(v) => onUpdateDraft({ kFull: v })} />
              <SliderRow label="每周期小交路班次 k_S" value={draft.kShort ?? 0} min={0} max={2} step={1} onChange={(v) => onUpdateDraft({ kShort: v })} />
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
                    min={4}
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
                <span className="mb-1 block font-medium text-[#172822]">{t("controls.cyclePeriod")}</span>
                <div className="flex gap-1.5">
                  {[15, 20, 30].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onUpdateDraft({ cyclePeriod: c, p4PatternDepartures: {} })}
                      className={`flex-1 rounded py-1 font-mono text-xs font-semibold ${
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
                  label={`${p.id} 班次/节拍`}
                  value={draft.p4PatternTrips?.[p.id] ?? 0}
                  min={0}
                  max={4}
                  step={1}
                  onChange={(v) =>
                    onUpdateDraft({
                      p4PatternTrips: { ...(draft.p4PatternTrips ?? {}), [p.id]: v },
                      p4PatternDepartures: {},
                    })
                  }
                />
              ))}
            </>
          )}

          {pt === "P5" && (
            <>
              <SliderRow label={t("controls.depFwd")} value={draft.depFwd ?? 5} min={0} max={16} step={0.5} onChange={(v) => onUpdateDraft({ depFwd: v })} />
              <SliderRow label={t("controls.depBwd")} value={draft.depBwd ?? 5} min={0} max={16} step={0.5} onChange={(v) => onUpdateDraft({ depBwd: v })} />
              <SliderRow label={t("controls.curfew")} value={draft.curfew ?? 36} min={30} max={44} step={0.5} onChange={(v) => onUpdateDraft({ curfew: v })} />
            </>
          )}

          {pt === "P6" && (
            <>
              <SliderRow label={t("controls.plannedPhase")} value={draft.plannedPhase ?? 1.5} min={1.5} max={5} step={0.25} onChange={(v) => onUpdateDraft({ plannedPhase: v })} />
              <SliderRow label={t("controls.holdCap")} value={draft.holdCap ?? 0} min={0} max={6} step={0.25} onChange={(v) => onUpdateDraft({ holdCap: v })} />
            </>
          )}

          {pt === "P7" && (
            <>
              <div className="text-xs">
                <span className="mb-1 block font-medium text-[#172822]">{t("controls.cyclePeriod")}</span>
                <div className="flex gap-1.5">
                  {[15, 20, 30].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onUpdateDraft({ cyclePeriod: c })}
                      className={`flex-1 rounded py-1 font-mono text-xs font-semibold ${
                        draft.cyclePeriod === c ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#172822]"
                      }`}
                    >
                      {c}m
                    </button>
                  ))}
                </div>
              </div>
              <SliderRow label="每周期快车班次 k_E" value={draft.kExpress ?? 0} min={0} max={2} step={1} onChange={(v) => onUpdateDraft({ kExpress: v })} />
              <SliderRow label="每周期慢车班次 k_L" value={draft.kLocal ?? 2} min={1} max={3} step={1} onChange={(v) => onUpdateDraft({ kLocal: v })} />
              {(draft.kExpress ?? 0) > 0 && (
                <>
                  <SliderRow label={t("controls.expressOffset")} value={draft.expressOffset ?? 0} min={0} max={(draft.cyclePeriod ?? 20) - 0.5} step={0.5} onChange={(v) => onUpdateDraft({ expressOffset: v })} />
                  <SliderRow
                    label={t("controls.overtakeDwell")}
                    value={draft.overtakeDwell?.["S7"] ?? 0}
                    min={0}
                    max={6}
                    step={0.5}
                    onChange={(v) => onUpdateDraft({ overtakeDwell: v > 0 ? { S7: v } : {} })}
                  />
                </>
              )}
            </>
          )}

          {(pt === "P0" || pt === "P1") && (
            <div className="space-y-2 text-xs text-[#4b6158]">
              <p>当前发车时刻序列（共 {draft.departures?.length ?? 0} 班）：</p>
              <div className="rounded bg-[#f4f6f4] p-2 font-mono text-[11px] text-[#172822] tabular-nums">
                {(draft.departures ?? []).join(", ")}
              </div>
              <p className="text-[11px]">点击下方“载入参考最优”与“重置基线”即可在运行图与间隔条中直观对照高峰加密偏移。</p>
            </div>
          )}

          {/* Behavior Overlay B + Fleet Pool toggles */}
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
              {["P3", "P4"].includes(pt) && (
                <>
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[#4b6158]">{t("controls.choiceTransfer")}</span>
                    <input
                      type="checkbox"
                      checked={draft.allowBranchTransfer}
                      onChange={(e) => onUpdateDraft({ allowBranchTransfer: e.target.checked })}
                      className="h-4 w-4 accent-[#124f40]"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[#4b6158]">{t("controls.sharedPool")}</span>
                    <input
                      type="checkbox"
                      checked={draft.sharedPool}
                      onChange={(e) => onUpdateDraft({ sharedPool: e.target.checked })}
                      className="h-4 w-4 accent-[#124f40]"
                    />
                  </label>
                </>
              )}
            </div>
          )}
        </div>

        {/* Action buttons */}
        <div className="mt-3 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onApplyOptimal}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#124f40] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0d3c30]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t("controls.applyOptimal")}
          </button>
          <button
            type="button"
            onClick={onApplyBaseline}
            className="rounded-lg border border-[#ccd8d1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#172822] hover:bg-[#f4f6f4]"
          >
            {t("controls.applyBaseline")}
          </button>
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
            onClick={onWhyOptimal}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#124f40]/40 bg-[#e9f2ec] px-2.5 py-1.5 text-xs font-semibold text-[#124f40] hover:bg-[#d8ebdf]"
          >
            <HelpCircle className="h-3.5 w-3.5" />
            {t("controls.whyOptimal")}
          </button>
        </div>
      </div>

      {/* Live Metrics & Distance-to-Optimal */}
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

        {/* Primary KPI & Distance bar */}
        <div className="rounded-lg bg-[#f4f6f4] p-2.5 tabular-nums">
          <div className="flex items-baseline justify-between">
            <span className="text-xs text-[#4b6158]">{evalOut.primaryMetricLabel}</span>
            <span className="text-xl font-bold text-[#172822]">{evalOut.primaryMetricValue.toFixed(2)}</span>
          </div>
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
        </div>

        {/* Snapshot side-by-side comparison */}
        {snapshot && (
          <div className="mt-2 rounded-lg border border-[#1d5e8a]/30 bg-[#eef5fa] p-2 text-xs tabular-nums">
            <div className="flex justify-between font-medium text-[#1d5e8a]">
              <span>{t("metrics.snapshot")}</span>
              <span>{snapshot.output.primaryMetricValue.toFixed(2)}（车底 {snapshot.output.fleetActive} 列）</span>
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

        {/* Group breakdown */}
        {evalOut.groups.length > 0 && (
          <div className="mt-2.5 border-t border-[#e5ece8] pt-2">
            <div className="mb-1 text-xs font-semibold text-[#172822]">{t("metrics.groupBreakdown")}</div>
            <div className="space-y-1 text-[11px] tabular-nums">
              {evalOut.groups.slice(0, 5).map((g, i) => (
                <div key={i} className="flex items-center justify-between text-[#2f453c]">
                  <span className="truncate pr-2">{g.name}</span>
                  <span className="shrink-0 font-mono">
                    等 {g.meanWait < 90 ? `${g.meanWait.toFixed(2)}m` : "滞留"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Local personal best transparency */}
        <div className="mt-2.5 flex items-center justify-between border-t border-[#e5ece8] pt-2 text-[11px] text-[#4b6158]">
          <span className="tabular-nums">
            {t("metrics.personalBest")}: <b>{personalBest !== undefined ? personalBest.toFixed(2) : "—"}</b>（{t("metrics.storageNote")}）
          </span>
          <button type="button" onClick={onClearPersonalBests} title={t("metrics.clearRecords")} className="text-[#4b6158] hover:text-[#b91c1c]">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </section>
  );
};
