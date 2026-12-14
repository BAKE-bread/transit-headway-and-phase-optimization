import React, { useEffect, useRef } from "react";
import { X, Sparkles, ArrowRight } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import type { PinnedSnapshot } from "../store/useAppStore";
import { formatClockTime } from "../evaluator/core";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  optimalDraft: DraftControls;
  evalOut: EvalOutput;
  optimalOut: EvalOutput;
  snapshot?: PinnedSnapshot | null;
  hasValidReferenceOptimal: boolean;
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
    if (pt === "P0") {
      pts.push(
        "为何第 5 班在 07:42 而非对称的 07:41：07:40 起客流到达率从 8 激增至 18 人/分，将纯高峰段 07:42–07:45 压缩至 3m（而非 4m），可比 07:41 方案多省 4.0 人·分（总候车 1951.5 vs 1955.5）。",
      );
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
    const curfew = cur.curfew ?? 36;
    pts.push(`当前维修天窗截止：${formatClockTime(curfew, 1380, true)}（应用参考方案将保持此天窗不变）。`);
    pts.push(
      `综合得分（可达人数 − 推迟×1 − 加停×2）：当前 ${curOut.primaryMetricValue.toFixed(1)}（可达 ${Math.round(curOut.reachedWeight ?? 0)} 人，推迟 ${Number(curOut.extraMetrics.depShift ?? 0).toFixed(1)}m，加停 ${Number(curOut.extraMetrics.extraHoldSum ?? 0).toFixed(1)}m），参考 ${optOut.primaryMetricValue.toFixed(1)}（可达 ${Math.round(optOut.reachedWeight ?? 0)} 人）。`,
    );
    pts.push(
      `上/下行终到时刻：当前 ${formatClockTime(Number(curOut.extraMetrics.termArrFwd ?? 0), 1380, true)} / ${formatClockTime(Number(curOut.extraMetrics.termArrBwd ?? 0), 1380, true)}。`,
    );
    if (curfew < 37.5) {
      pts.push("S8 D+→A+（55人）23:33 到位、驶至终点 S10 最早 23:37:30，在当前天窗下物理不可达；放宽天窗至 23:38 可全部接上（420人）。");
    }
  } else if (pt === "P6") {
    pts.push(`计划发车与等候上限：当前 (+${cur.plannedPhase?.toFixed(2)}m, 等 ${cur.holdCap?.toFixed(2)}m)，最优 (+${opt.plannedPhase?.toFixed(2)}m, 等 ${opt.holdCap?.toFixed(2)}m)。`);
    pts.push(`换乘接上率：当前 ${((curOut.catchProbability ?? 0) * 100).toFixed(0)}%，最优 ${((optOut.catchProbability ?? 0) * 100).toFixed(0)}%。`);
  } else if (pt === "P7") {
    const ovStr =
      Object.entries(optOut.overtakeCounts ?? {})
        .map(([k, cnt]) => (cnt > 0 ? `${k} 越行 ${cnt} 次` : `${k} 未越行`))
        .join("、") || "无越行加停";
    pts.push(`快慢配比与越行：当前快 ${cur.kExpress} : 慢 ${cur.kLocal}，最优快 ${opt.kExpress} : 慢 ${opt.kLocal}（${ovStr}）。`);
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
  snapshot,
  hasValidReferenceOptimal,
  onApplyOptimal,
  onOpenAnalysis,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const beatsRef =
    evalOut.feasible &&
    hasValidReferenceOptimal &&
    (evalOut.lowerIsBetter
      ? evalOut.primaryMetricValue < optimalOut.primaryMetricValue - 1e-4
      : evalOut.primaryMetricValue > optimalOut.primaryMetricValue + 1e-4);
  const points = hasValidReferenceOptimal
    ? [
        ...(beatsRef ? ["当前手调方案已优于预计算网格参考，您可以直接保留当前方案。"] : []),
        ...buildDiffPoints(scenario, draft, optimalDraft, evalOut, optimalOut),
      ]
    : ["当前自定义场景或已收紧的约束边界下无可用预计算参考方案；您可以继续手动调参或适当放宽约束。"];
  const unit = scenario.meta.problem_type === "P0" ? "班" : "列";
  const fleetLabel = scenario.meta.problem_type === "P0" ? "班次" : "车底";

  // Accessible Escape close, initial focus ONCE on mount (never steals focus on playback ticks!), focus trap & restore
  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      prevFocus?.focus();
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="compare-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} className="w-full max-w-lg rounded-xl border border-[#ccd8d1] bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 id="compare-modal-title" className="text-base font-bold text-[#172822]">
            {snapshot ? "方案对照（当前 / 已记录 / 参考）" : "当前方案与预计算参考对比"}
          </h3>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="rounded p-1 text-[#4b6158] hover:bg-[#f4f6f4]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className={`grid gap-3 rounded-lg bg-[#f4f6f4] p-3 text-xs tabular-nums ${snapshot ? "grid-cols-3" : "grid-cols-2"}`}>
          <div>
            <div className="text-[#4b6158]">当前方案 · {evalOut.primaryMetricLabel}</div>
            <div className="mt-0.5 text-lg font-bold text-[#172822]">{evalOut.primaryMetricValue.toFixed(2)}</div>
            <div className="text-[#4b6158]">
              {fleetLabel} {evalOut.fleetActive} {unit} · {evalOut.feasible ? "可行" : "有冲突"}
            </div>
          </div>
          {snapshot && (
            <div className="border-l border-[#dce6e0] pl-3">
              <div className="text-[#1d5e8a]">已记录方案</div>
              <div className="mt-0.5 text-lg font-bold text-[#1d5e8a]">{snapshot.output.primaryMetricValue.toFixed(2)}</div>
              <div className="text-[#4b6158]">
                {fleetLabel} {snapshot.output.fleetActive} {unit} · {snapshot.output.feasible ? "可行" : "有冲突"}
              </div>
            </div>
          )}
          <div className="border-l border-[#dce6e0] pl-3">
            <div className="text-[#124f40]">预计算参考</div>
            {hasValidReferenceOptimal ? (
              <>
                <div className="mt-0.5 text-lg font-bold text-[#124f40]">{optimalOut.primaryMetricValue.toFixed(2)}</div>
                <div className="text-[#4b6158]">
                  {fleetLabel} {optimalOut.fleetActive} {unit} · {optimalOut.feasible ? "可行" : "超约束"}
                </div>
              </>
            ) : (
              <>
                <div className="mt-1 text-sm font-semibold text-[#4b6158]">当前条件下无可用参考</div>
                <div className="mt-0.5 text-[11px] text-[#4b6158]">请放宽约束或继续手动优化</div>
              </>
            )}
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
              disabled={!hasValidReferenceOptimal}
              onClick={() => {
                onApplyOptimal();
                onClose();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#124f40] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0d3c30] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5" />
              套用预计算参考
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
