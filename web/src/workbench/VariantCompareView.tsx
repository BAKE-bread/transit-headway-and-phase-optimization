import React, { useMemo } from "react";
import { bridge } from "../bridge/client";
import type { WorkspaceVariant } from "../store/useAppStore";
import { OperatingDiagramView } from "../views/OperatingDiagramView";

interface Props {
  variants: WorkspaceVariant[];
  activeVariantId: string;
  baselineVariantId: string;
  compareVariantIds: string[];
  simTime: number;
  onSwitchVariant: (id: string) => void;
  onSetBaseline: (id: string) => void;
  onUpdateDraft: (patch: any) => void;
}

export const VariantCompareView: React.FC<Props> = ({
  variants,
  activeVariantId,
  baselineVariantId,
  compareVariantIds,
  simTime,
  onSwitchVariant,
  onSetBaseline,
  onUpdateDraft,
}) => {
  const activeVars = useMemo(() => {
    const alive = variants.filter((v) => !v.archived);
    const chosen = alive.filter((v) => compareVariantIds.includes(v.id));
    return chosen.length > 0 ? chosen : alive.slice(0, 5);
  }, [variants, compareVariantIds]);

  const evaluated = useMemo(
    () =>
      activeVars.map((v) => ({
        variant: v,
        out: bridge.evalSync(v.scenario, v.draft),
      })),
    [activeVars],
  );

  const baseEntry = evaluated.find((e) => e.variant.id === baselineVariantId) ?? evaluated[0];
  const activeEntry = evaluated.find((e) => e.variant.id === activeVariantId) ?? evaluated[0];

  const bestPrimary = useMemo(() => {
    const feas = evaluated.filter((e) => e.out.feasible);
    if (feas.length === 0) return null;
    const lb = feas[0].out.lowerIsBetter;
    return feas.reduce((best, cur) =>
      lb
        ? cur.out.primaryMetricValue < best.out.primaryMetricValue
          ? cur
          : best
        : cur.out.primaryMetricValue > best.out.primaryMetricValue
          ? cur
          : best,
    ).variant.id;
  }, [evaluated]);

  const bestFleet = useMemo(() => {
    const feas = evaluated.filter((e) => e.out.feasible);
    if (feas.length === 0) return null;
    return feas.reduce((b, c) => (c.out.fleetActive < b.out.fleetActive ? c : b)).variant.id;
  }, [evaluated]);

  return (
    <div className="flex h-full min-h-0 flex-col divide-y divide-[#dce6e0] overflow-auto bg-white text-xs text-[#172822]">
      {/* Upper: Horizontal KPI Comparison Matrix */}
      <div className="p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-bold text-[#172822]">多变体横向比选矩阵 ({evaluated.length}/5)</span>
          <span className="text-[11px] text-[#4b6158]">绿底表示该行最优，红底表示违反约束</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
            <thead>
              <tr className="border-b border-[#ccd8d1] bg-[#f4f6f4]">
                <th className="w-36 px-2.5 py-1.5 font-sans text-[#4b6158]">评价维度</th>
                {evaluated.map(({ variant }) => (
                  <th key={variant.id} className="px-2.5 py-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => onSwitchVariant(variant.id)}
                        className={`truncate font-sans font-bold ${
                          variant.id === activeVariantId ? "text-[#124f40] underline" : "text-[#172822]"
                        }`}
                      >
                        {variant.name}
                      </button>
                      {variant.id === baselineVariantId ? (
                        <span className="rounded bg-[#e5ece8] px-1 text-[9.5px] font-sans text-[#172822]">基准Δ</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSetBaseline(variant.id)}
                          className="text-[9.5px] font-sans text-[#4b6158] hover:text-[#124f40]"
                        >
                          设为基准
                        </button>
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eef2f0]">
              <tr>
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">可行性</td>
                {evaluated.map(({ variant, out }) => (
                  <td key={variant.id} className={`px-2.5 py-1.5 font-sans font-semibold ${out.feasible ? "text-[#15803d]" : "bg-[#fef2f2] text-[#b91c1c]"}`}>
                    {out.feasible ? "● 可行" : `■ 冲突 (${out.infeasibilityReasons.length})`}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">{baseEntry?.out.primaryMetricLabel ?? "主指标"}</td>
                {evaluated.map(({ variant, out }) => {
                  const diff = baseEntry ? out.primaryMetricValue - baseEntry.out.primaryMetricValue : 0;
                  return (
                    <td
                      key={variant.id}
                      className={`px-2.5 py-1.5 font-bold ${
                        !out.feasible ? "bg-[#fef2f2] text-[#b91c1c]" : variant.id === bestPrimary ? "bg-[#e9f2ec] text-[#124f40]" : ""
                      }`}
                    >
                      {out.primaryMetricValue.toFixed(2)}
                      {variant.id !== baselineVariantId && Math.abs(diff) > 0.005 && (
                        <span className={`ml-1 text-[10px] ${diff < 0 === out.lowerIsBetter ? "text-[#15803d]" : "text-[#b45309]"}`}>
                          ({diff > 0 ? "+" : ""}
                          {diff.toFixed(2)})
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">所需车底数</td>
                {evaluated.map(({ variant, out }) => (
                  <td key={variant.id} className={`px-2.5 py-1.5 ${variant.id === bestFleet ? "bg-[#e9f2ec] font-bold text-[#124f40]" : ""}`}>
                    {out.fleetActive} 列
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">最高开行频率</td>
                {evaluated.map(({ variant, out }) => (
                  <td key={variant.id} className="px-2.5 py-1.5">
                    {out.maxTph.toFixed(1)} 列/h
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">核心均匀度 CV⁺ / CV⁻</td>
                {evaluated.map(({ variant, out }) => (
                  <td key={variant.id} className="px-2.5 py-1.5">
                    {out.cv.toFixed(2)} / {(out.cvBwd ?? 0).toFixed(2)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">节拍周期 / 修订号</td>
                {evaluated.map(({ variant }) => (
                  <td key={variant.id} className="px-2.5 py-1.5 text-[#4b6158]">
                    T={variant.draft.cyclePeriod ?? variant.draft.mainHeadway ?? "-"}m · rev#{variant.revision}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Lower: Dual-Variant Overlay Operating Diagram */}
      {activeEntry && (
        <div className="min-h-0 flex-1 p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px]">
            <span className="font-bold text-[#172822]">
              双变体同图叠绘：{activeEntry.variant.name}（实彩） vs {baseEntry?.variant.name}（虚灰基准）
            </span>
          </div>
          <OperatingDiagramView
            scenario={activeEntry.variant.scenario}
            draft={activeEntry.variant.draft}
            evalOut={activeEntry.out}
            simTime={simTime}
            diffRefRuns={baseEntry && baseEntry.variant.id !== activeEntry.variant.id ? baseEntry.out.trainRuns : undefined}
            workbenchMode
            onDraftChange={onUpdateDraft}
          />
        </div>
      )}
    </div>
  );
};
