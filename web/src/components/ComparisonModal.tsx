import React from "react";
import { X, Sparkles, ArrowRight } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  optimalDraft: DraftControls;
  evalOut: EvalOutput;
  optimalOut: EvalOutput;
  onApplyOptimal: () => void;
  onOpenAnalysis: () => void;
  onClose: () => void;
}

function buildDiffPoints(
  scenario: OperatingScenario,
  cur: DraftControls,
  opt: DraftControls,
  curOut: EvalOutput,
  optOut: EvalOutput,
): string[] {
  const pt = scenario.meta.problem_type;
  const pts: string[] = [];

  if (pt === "P0" || pt === "P1") {
    const diff = curOut.meanWait - optOut.meanWait;
    if (diff > 0.02) {
      pts.push(`最优方案把班次向高峰期加密，平均候车减少 ${diff.toFixed(2)} 分钟。`);
    } else {
      pts.push("当前发车分布已接近最优高峰加密形态。");
    }
    if (pt === "P1") {
      pts.push(`占用车底：当前 ${curOut.fleetActive} 列，最优 ${optOut.fleetActive} 列（始发端已按上游行车时间提前加车）。`);
    }
  } else if (pt === "P2") {
    if (cur.mainHeadway !== opt.mainHeadway) {
      pts.push(`主线发车间隔：当前 ${cur.mainHeadway}m，最优 ${opt.mainHeadway}m。`);
    }
    if (Math.abs((cur.mainPhase ?? 0) - (opt.mainPhase ?? 0)) > 0.05 || Math.abs((cur.layoverEnd ?? 4) - (opt.layoverEnd ?? 4)) > 0.05) {
      pts.push(
        `正向相位 ${cur.mainPhase?.toFixed(2)}m → ${opt.mainPhase?.toFixed(2)}m，终点折返 ${cur.layoverEnd?.toFixed(1)}m → ${opt.layoverEnd?.toFixed(1)}m，S3 与 S7 换乘平均候车由 ${curOut.meanWait.toFixed(2)}m 降至 ${optOut.meanWait.toFixed(2)}m。`,
      );
    }
    pts.push(`占用车底：当前 ${curOut.fleetActive} 列，最优 ${optOut.fleetActive} 列。`);
  } else if (pt === "P3") {
    pts.push(`周期与配比：当前 T=${cur.cyclePeriod}m（大 ${cur.kFull} : 小 ${cur.kShort}），最优 T=${opt.cyclePeriod}m（大 ${opt.kFull} : 小 ${opt.kShort}）。`);
    pts.push(`发车不均多等比例：当前 +${(curOut.cv * curOut.cv * 100).toFixed(1)}%，最优 +${(optOut.cv * optOut.cv * 100).toFixed(1)}%。`);
    pts.push(`占用车底：当前 ${curOut.fleetActive} 列，最优 ${optOut.fleetActive} 列。`);
  } else if (pt === "P4") {
    pts.push(`节拍周期：当前 ${cur.cyclePeriod}m，最优 ${opt.cyclePeriod}m；占用车底当前 ${curOut.fleetActive} 列，最优 ${optOut.fleetActive} 列。`);
    pts.push(`人均综合耗时：当前 ${curOut.primaryMetricValue.toFixed(2)}m，最优 ${optOut.primaryMetricValue.toFixed(2)}m。`);
  } else if (pt === "P5") {
    pts.push(`上/下行末班发车：当前 ${cur.depFwd?.toFixed(1)}m / ${cur.depBwd?.toFixed(1)}m，最优 ${opt.depFwd?.toFixed(1)}m / ${opt.depBwd?.toFixed(1)}m。`);
    pts.push(`末班可达人数：当前 ${curOut.primaryMetricValue.toFixed(0)} 人，最优 ${optOut.primaryMetricValue.toFixed(0)} 人。`);
  } else if (pt === "P6") {
    pts.push(`计划发车与等候上限：当前 (${cur.plannedPhase?.toFixed(2)}m, 等 ${cur.holdCap?.toFixed(2)}m)，最优 (${opt.plannedPhase?.toFixed(2)}m, 等 ${opt.holdCap?.toFixed(2)}m)。`);
    pts.push(`换乘接上率：当前 ${((curOut.catchProbability ?? 0) * 100).toFixed(0)}%，最优 ${((optOut.catchProbability ?? 0) * 100).toFixed(0)}%。`);
  } else if (pt === "P7") {
    const ovStr = Object.entries(opt.overtakeDwell ?? {})
      .map(([k, v]) => `${k} 加停 ${v}m`)
      .join("、") || "无越行加停";
    pts.push(`快慢配比与待避：当前快 ${cur.kExpress} : 慢 ${cur.kLocal}，最优快 ${opt.kExpress} : 慢 ${opt.kLocal}（${ovStr}）。`);
    pts.push(`人均综合耗时：当前 ${curOut.primaryMetricValue.toFixed(2)}m，最优 ${optOut.primaryMetricValue.toFixed(2)}m。`);
  }

  return pts;
}

export const ComparisonModal: React.FC<Props> = ({
  scenario,
  draft,
  optimalDraft,
  evalOut,
  optimalOut,
  onApplyOptimal,
  onOpenAnalysis,
  onClose,
}) => {
  const points = buildDiffPoints(scenario, draft, optimalDraft, evalOut, optimalOut);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4" role="dialog" aria-modal="true" aria-label="方案对比">
      <div className="w-full max-w-lg rounded-xl border border-[#ccd8d1] bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-bold text-[#172822]">当前方案与最优方案对比</h3>
          <button type="button" onClick={onClose} aria-label="关闭" className="rounded p-1 text-[#4b6158] hover:bg-[#f4f6f4]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 rounded-lg bg-[#f4f6f4] p-3 text-xs tabular-nums">
          <div>
            <div className="text-[#4b6158]">当前方案（{evalOut.primaryMetricLabel}）</div>
            <div className="mt-0.5 text-lg font-bold text-[#172822]">{evalOut.primaryMetricValue.toFixed(2)}</div>
            <div className="text-[#4b6158]">车底 {evalOut.fleetActive} 列 · {evalOut.feasible ? "可行" : "有冲突"}</div>
          </div>
          <div className="border-l border-[#dce6e0] pl-3">
            <div className="text-[#124f40]">参考最优</div>
            <div className="mt-0.5 text-lg font-bold text-[#124f40]">{optimalOut.primaryMetricValue.toFixed(2)}</div>
            <div className="text-[#4b6158]">车底 {optimalOut.fleetActive} 列 · 可行</div>
          </div>
        </div>

        <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[#2f453c]">
          {points.map((line, i) => (
            <li key={i} className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#124f40]" />
              <span>{line}</span>
            </li>
          ))}
        </ul>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#e5ece8] pt-3">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenAnalysis();
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#124f40] hover:underline"
          >
            查看参数相图与规律
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#ccd8d1] px-3 py-1.5 text-xs font-medium text-[#172822] hover:bg-[#f4f6f4]"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={() => {
                onApplyOptimal();
                onClose();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#124f40] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d3c30]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              应用最优方案
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
