import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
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
  const [showBreakdown, setShowBreakdown] = useState(true);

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
  const pt = activeEntry?.variant.scenario.meta.problem_type ?? "";

  // Highlight ALL tied best feasible variants equally (fixes misleading single-winner highlight on tied fleet!)
  const bestPrimaryIds = useMemo(() => {
    const feas = evaluated.filter((e) => e.out.feasible);
    if (feas.length === 0) return new Set<string>();
    const lb = feas[0].out.lowerIsBetter;
    const bestVal = feas.reduce(
      (acc, cur) => (lb ? Math.min(acc, cur.out.primaryMetricValue) : Math.max(acc, cur.out.primaryMetricValue)),
      feas[0].out.primaryMetricValue,
    );
    return new Set(feas.filter((e) => Math.abs(e.out.primaryMetricValue - bestVal) <= 1e-4).map((e) => e.variant.id));
  }, [evaluated]);

  const bestFleetIds = useMemo(() => {
    const feas = evaluated.filter((e) => e.out.feasible);
    if (feas.length === 0) return new Set<string>();
    const minF = Math.min(...feas.map((e) => e.out.fleetActive));
    return new Set(feas.filter((e) => e.out.fleetActive === minF).map((e) => e.variant.id));
  }, [evaluated]);

  // Union of all group / transfer flow names across compared variants for expandable delta breakdown
  const groupNames = useMemo(() => {
    const set = new Set<string>();
    for (const e of evaluated) {
      for (const g of e.out.groups) set.add(g.name);
    }
    return Array.from(set);
  }, [evaluated]);

  const metricFormulaNote =
    pt === "P2"
      ? "口径：换乘与出行总耗时 = 换乘等待加权成本 + 进站候车成本 + 区间附加运行时分代价（越小越优）"
      : pt === "P6"
        ? "口径：期望综合代价 = 六种晚点情景概率加权的（换乘候车 + 车上延误 + 下游传导）总代价"
        : pt === "P5"
          ? "口径：末班综合得分 = 可达换乘客流人数 − 始发推迟扣分 − 枢纽加停扣分（越大越优）"
          : "口径：绿底表示该行最优（含并列最优），红底表示违反约束";

  return (
    <div className="flex h-full min-h-0 flex-col divide-y divide-[#dce6e0] overflow-auto bg-white text-xs text-[#172822]">
      {/* Upper: Horizontal KPI Comparison Matrix */}
      <div className="p-3">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-[#172822]">多变体横向比选矩阵 ({evaluated.length}/5)</span>
          <span className="text-[11px] text-[#4b6158]">{metricFormulaNote}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
            <thead>
              <tr className="border-b border-[#ccd8d1] bg-[#f4f6f4]">
                <th className="w-40 px-2.5 py-1.5 font-sans text-[#4b6158]">评价维度</th>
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
                        <span className="shrink-0 rounded bg-[#1d5e8a] px-1 text-[9.5px] font-sans text-white">基准Δ</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSetBaseline(variant.id)}
                          className="shrink-0 text-[9.5px] font-sans text-[#4b6158] hover:text-[#124f40]"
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
                  const isBest = bestPrimaryIds.has(variant.id);
                  return (
                    <td
                      key={variant.id}
                      className={`px-2.5 py-1.5 font-bold ${
                        !out.feasible ? "bg-[#fef2f2] text-[#b91c1c]" : isBest ? "bg-[#e9f2ec] text-[#124f40]" : ""
                      }`}
                    >
                      {out.primaryMetricValue.toFixed(2)}
                      {isBest && bestPrimaryIds.size > 1 && <span className="ml-1 font-sans text-[9.5px] font-normal">(并列)</span>}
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
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">{pt === "P0" ? "开行班次" : "所需车底数"}</td>
                {evaluated.map(({ variant, out }) => {
                  const isBest = bestFleetIds.has(variant.id);
                  const diffF = baseEntry ? out.fleetActive - baseEntry.out.fleetActive : 0;
                  return (
                    <td key={variant.id} className={`px-2.5 py-1.5 ${isBest ? "bg-[#e9f2ec] font-bold text-[#124f40]" : ""}`}>
                      {out.fleetActive} {pt === "P0" ? "班" : "列"}
                      {isBest && bestFleetIds.size > 1 && <span className="ml-1 font-sans text-[9.5px] font-normal text-[#4b6158]">(相同)</span>}
                      {variant.id !== baselineVariantId && diffF !== 0 && (
                        <span className="ml-1 text-[10px] text-[#4b6158]">
                          ({diffF > 0 ? "+" : ""}
                          {diffF})
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">实测最高开行频率</td>
                {evaluated.map(({ variant, out }) => (
                  <td key={variant.id} className="px-2.5 py-1.5">
                    {out.maxTph.toFixed(1)} {pt === "P0" ? "班/h" : "列/h"}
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
                <td className="px-2.5 py-1.5 font-sans text-[#4b6158]">关键参数 / 修订号</td>
                {evaluated.map(({ variant, out }) => {
                  const d = variant.draft;
                  let summary = `T=${d.cyclePeriod ?? d.mainHeadway ?? "-"}m`;
                  if (pt === "P0" || pt === "P1") {
                    summary = `${out.fleetActive}${pt === "P0" ? "班" : "列"} · 贴合${d.p01Blend ?? 0}%`;
                  } else if (pt === "P2") {
                    summary = `h=${d.mainHeadway ?? 10}m · φ=${d.mainPhase ?? 0}m`;
                  } else if (pt === "P5") {
                    summary = `上+${d.depFwd ?? 0}m / 下+${d.depBwd ?? 0}m · 天窗+${d.curfew ?? 36}m`;
                  } else if (pt === "P6") {
                    summary = `B1+${d.plannedPhase ?? 1.5}m · 上限${d.holdCap ?? 0}m`;
                  }
                  return (
                    <td key={variant.id} className="px-2.5 py-1.5 text-[#4b6158]">
                      {summary} · r{variant.revision}
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>

        {/* Expandable Component / Hub-Direction / Group Breakdown (traces WHERE every Δ comes from!) */}
        {groupNames.length > 0 && (
          <div className="mt-2.5 rounded border border-[#dce6e0]">
            <button
              type="button"
              onClick={() => setShowBreakdown((v) => !v)}
              className="flex w-full items-center justify-between bg-[#f8faf9] px-2.5 py-1.5 text-[11px] font-semibold text-[#172822]"
            >
              <span>
                {pt === "P2"
                  ? "分站 / 分方向换乘等待明细（差值溯源）"
                  : pt === "P6"
                    ? "期望成本分项对比"
                    : "分群体候车与综合耗时对比"}
              </span>
              {showBreakdown ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            {showBreakdown && (
              <div className="overflow-x-auto border-t border-[#e5ece8]">
                <table className="w-full border-collapse text-left font-mono text-[10.5px] tabular-nums">
                  <tbody className="divide-y divide-[#eef2f0]">
                    {pt === "P2" && (
                      <>
                        {[
                          { key: "transferCost", label: "分项：换乘等待总成本" },
                          { key: "entryCost", label: "分项：进站候车总成本" },
                          { key: "supplementCost", label: "分项：区间附加运时代价" },
                        ].map((row) => (
                          <tr key={row.key} className="bg-[#fafcfb]">
                            <td className="w-40 px-2.5 py-1 font-sans font-medium text-[#2f453c]">{row.label}</td>
                            {evaluated.map(({ variant, out }) => {
                              const val = Number(out.extraMetrics[row.key] ?? 0);
                              const bVal = Number(baseEntry?.out.extraMetrics[row.key] ?? 0);
                              const d = val - bVal;
                              return (
                                <td key={variant.id} className="px-2.5 py-1">
                                  {val.toFixed(1)}
                                  {variant.id !== baselineVariantId && Math.abs(d) > 0.05 && (
                                    <span className={`ml-1 text-[10px] ${d < 0 ? "text-[#15803d]" : "text-[#b45309]"}`}>
                                      ({d > 0 ? "+" : ""}
                                      {d.toFixed(1)})
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </>
                    )}
                    {groupNames.map((gName) => {
                      const baseG = baseEntry?.out.groups.find((g) => g.name === gName);
                      return (
                        <tr key={gName}>
                          <td className="w-40 px-2.5 py-1 font-sans text-[#4b6158]">{gName}</td>
                          {evaluated.map(({ variant, out }) => {
                            const g = out.groups.find((x) => x.name === gName);
                            if (!g) return <td key={variant.id} className="px-2.5 py-1 text-[#94a3b8]">—</td>;
                            const isP2WaitRow = pt === "P2" && !gName.includes("多乘耗时");
                            const val = isP2WaitRow ? g.meanWait : g.meanGeneralized;
                            const bVal = baseG ? (isP2WaitRow ? baseG.meanWait : baseG.meanGeneralized) : val;
                            const d = val - bVal;
                            return (
                              <td key={variant.id} className="px-2.5 py-1">
                                {val.toFixed(2)}
                                {isP2WaitRow ? "m" : ""}
                                {variant.id !== baselineVariantId && Math.abs(d) > 0.005 && (
                                  <span className={`ml-1 text-[10px] ${d < 0 ? "text-[#15803d]" : "text-[#b45309]"}`}>
                                    ({d > 0 ? "+" : ""}
                                    {d.toFixed(2)})
                                  </span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Lower: Dual-Variant Overlay Operating Diagram (or P6 6-Scenario Cross-Variant Matrix) */}
      {activeEntry && pt === "P6" && (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <div className="mb-2 flex items-center justify-between text-[11px]">
            <span className="font-bold text-[#172822]">
              六种晚点情景跨变体接续对照矩阵
            </span>
            <span className="text-[10.5px] text-[#4b6158]">
              对比各变体在每一种 A 车晚点情景下的接上/错过判定、换乘候车与 B1 晚发时长
            </span>
          </div>
          <div className="overflow-x-auto rounded border border-[#dce6e0]">
            <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
              <thead className="bg-[#f4f8f5] text-[#4b6158]">
                <tr className="border-b border-[#dce6e0]">
                  <th className="px-2.5 py-1.5 font-sans font-semibold">A 车晚点情景</th>
                  {evaluated.map(({ variant }) => (
                    <th key={variant.id} className="px-2.5 py-1.5 font-sans font-semibold text-[#172822]">
                      {variant.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef2f0]">
                {activeEntry.out.flows.map((flRow, sIdx) => (
                  <tr key={flRow.id}>
                    <td className="px-2.5 py-1.5 font-sans font-medium text-[#172822]">
                      {flRow.id} · 概率 {flRow.weight.toFixed(0)}%
                    </td>
                    {evaluated.map(({ variant, out }) => {
                      const s = out.flows[sIdx];
                      if (!s) return <td key={variant.id} className="px-2.5 py-1.5 text-[#94a3b8]">—</td>;
                      return (
                        <td key={variant.id} className={`px-2.5 py-1.5 ${s.connected ? "bg-[#f3fbf6]" : "bg-[#fff8f8]"}`}>
                          <span className={`mr-1.5 inline-block rounded px-1 py-0.5 font-sans text-[10px] font-semibold ${s.connected ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-700"}`}>
                            {s.connected ? "接上" : "错过"}
                          </span>
                          <span>等 {s.meanWait.toFixed(1)}m / 晚发 {(s.margin ?? 0).toFixed(1)}m</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {activeEntry && pt !== "P6" && (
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
