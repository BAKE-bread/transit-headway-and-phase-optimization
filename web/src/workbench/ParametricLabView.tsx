import React, { useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { Play, Square, RotateCw, Eye, GitBranch, AlertTriangle } from "lucide-react";
import type { LabParameterDescriptor, LiveSweepPoint, LiveSweepResult, LockMap, ObjectiveProfile } from "../bridge/client";
import type { ActiveDesktopTask } from "../store/useAppStore";
import type { DraftControls, OperatingScenario } from "../evaluator/types";

interface Props {
  scenario: OperatingScenario;
  activeVariantName: string;
  draftRevision: number;
  baselineVariantName: string;
  currentMetricLabel: string;
  currentMetricValue: number;
  locks: LockMap;
  parameters: LabParameterDescriptor[];
  default2D: [string, string];
  labResult: LiveSweepResult | null;
  labHistory: LiveSweepResult[];
  lastCheckpointPath: string | null;
  activeTask: ActiveDesktopTask | null;
  onStartExperiment: (req: {
    experiment_type: "sweep_1d" | "sweep_2d" | "what_if_matrix" | "sobol_gsa" | "rule_refit";
    inherit_locks?: boolean;
    config: Record<string, any>;
    seed?: number;
  }) => void;
  onResumeCheckpoint: () => void;
  onCancelTask: () => void;
  onPreviewDraft: (d: DraftControls | null) => void;
  onSavePointAsVariant: (
    point: {
      best_draft?: DraftControls | null;
      effective_scenario?: OperatingScenario | null;
      effective_objective_profile?: ObjectiveProfile | null;
      effective_params?: Record<string, any>;
    },
    mode: "scenario_and_draft" | "timing_only",
    name?: string,
  ) => void;
}

export const ParametricLabView: React.FC<Props> = ({
  scenario,
  activeVariantName,
  draftRevision,
  baselineVariantName,
  currentMetricLabel,
  currentMetricValue,
  locks,
  parameters,
  default2D,
  labResult,
  labHistory,
  lastCheckpointPath,
  activeTask,
  onStartExperiment,
  onResumeCheckpoint,
  onCancelTask,
  onPreviewDraft,
  onSavePointAsVariant,
}) => {
  const pt = scenario.meta.problem_type;
  const [expType, setExpType] = useState<"sweep_2d" | "sweep_1d" | "what_if_matrix" | "sobol_gsa" | "rule_refit">("sweep_2d");
  const [xKey, setXKey] = useState<string>(default2D[0]);
  const [yKey, setYKey] = useState<string>(default2D[1]);
  const [steps, setSteps] = useState<number>(5);
  const [baseN, setBaseN] = useState<number>(8);
  const [inheritLocks, setInheritLocks] = useState<boolean>(false);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const chartRef = useRef<HTMLDivElement | null>(null);

  const activePinnedLocks = useMemo(
    () => Object.entries(locks).filter(([, v]) => v.mode === "pinned"),
    [locks],
  );

  useEffect(() => {
    if (parameters.length > 0 && !parameters.some((p) => p.key === xKey)) setXKey(default2D[0] ?? parameters[0].key);
    if (parameters.length > 1 && !parameters.some((p) => p.key === yKey)) setYKey(default2D[1] ?? parameters[1].key);
  }, [parameters, default2D, xKey, yKey]);

  // Detect whether current working draft/locks changed AFTER labResult was computed!
  const isStaleLab =
    labResult !== null &&
    labResult.source_revision !== undefined &&
    labResult.source_revision > 0 &&
    labResult.source_revision !== draftRevision;

  const selectedPoint: LiveSweepPoint | null =
    selectedIdx !== null && labResult?.points?.[selectedIdx] ? labResult.points[selectedIdx] : null;

  const xParamDesc = parameters.find((p) => p.key === (labResult?.x_key ?? xKey));

  useEffect(() => {
    if (!chartRef.current || !labResult) return;
    if (labResult.experiment_type === "what_if_matrix") return;

    const chart = echarts.init(chartRef.current);
    const palette = ["#124f40", "#1d5e8a", "#b45309", "#6d3b47", "#0f766e", "#7c3aed", "#4b6158"];

    if (labResult.experiment_type === "sobol_gsa" && labResult.sobol_indices) {
      const items = labResult.sobol_indices;
      chart.setOption({
        animation: false,
        grid: { left: 130, right: 20, top: 28, bottom: 28 },
        legend: { top: 2, right: 12, textStyle: { fontSize: 11 } },
        tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
        xAxis: { type: "value", max: 1 },
        yAxis: { type: "category", data: items.map((i) => parameters.find((p) => p.key === i.param)?.label ?? i.param) },
        series: [
          { name: "主效应 S1", type: "bar", data: items.map((i) => i.s1), itemStyle: { color: "#124f40" } },
          { name: "总效应 ST", type: "bar", data: items.map((i) => i.st), itemStyle: { color: "#b45309" } },
        ],
      });
    } else if (labResult.experiment_type === "sweep_1d") {
      const pts = labResult.points
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => p.objective !== null && p.objective !== undefined);
      const unitStr = xParamDesc?.unit ? ` (${xParamDesc.unit})` : "";
      chart.setOption({
        animation: false,
        grid: { left: 68, right: 24, top: 28, bottom: 44 },
        tooltip: {
          trigger: "axis",
          formatter: (arr: any) => {
            const item = Array.isArray(arr) ? arr[0] : arr;
            const rawIdx = item?.data?.ptIdx;
            const ptObj = rawIdx !== undefined ? labResult.points[rawIdx] : null;
            if (!ptObj) return "";
            const effStr = ptObj.effective_params
              ? Object.entries(ptObj.effective_params)
                  .map(([k, v]) => `${k}=${v}`)
                  .join(", ")
              : `${ptObj.x}`;
            return [
              `<b>${labResult.x_label ?? "X"}: ${ptObj.x}${unitStr}</b>`,
              `实际入算: ${effStr}`,
              `最优${currentMetricLabel}: <b>${ptObj.objective !== null ? Number(ptObj.objective).toFixed(2) : "不可行"}</b>`,
              `车底: ${ptObj.fleet ?? "-"} · 状态: ${ptObj.feasible ? "可行" : "冲突"}`,
            ].join("<br/>");
          },
        },
        xAxis: {
          type: "value",
          name: `${labResult.x_label ?? "X"}${pt === "P5" && labResult.x_key === "p5_curfew" ? " (23:00起+min)" : unitStr}`,
          nameLocation: "middle",
          nameGap: 26,
        },
        yAxis: { type: "value", name: `重求解最优 ${currentMetricLabel}`, scale: true },
        series: [
          {
            type: "line",
            smooth: false,
            symbolSize: 8,
            data: pts.map(({ p, idx }) => ({ value: [p.x, p.objective], ptIdx: idx })),
            lineStyle: { color: "#124f40", width: 2.2 },
            itemStyle: { color: "#124f40" },
            markLine: {
              silent: true,
              symbol: "none",
              lineStyle: { type: "dashed", color: "#1d5e8a", width: 1.4 },
              label: { formatter: `当前草稿 ${currentMetricValue.toFixed(2)}`, fontSize: 10, color: "#1d5e8a" },
              data: [{ yAxis: currentMetricValue }],
            },
          },
        ],
      });
      chart.on("click", (params: any) => {
        if (params?.data?.ptIdx !== undefined) setSelectedIdx(params.data.ptIdx);
      });
    } else if (labResult.points.length > 0 && labResult.y_key) {
      const xs = Array.from(new Set(labResult.points.map((p) => p.x ?? 0))).sort((a, b) => a - b);
      const ys = Array.from(new Set(labResult.points.map((p) => p.y ?? 0))).sort((a, b) => a - b);
      const regimes = Array.from(new Set(labResult.points.map((p) => p.regime)));
      const data = labResult.points.map((p, idx) => [
        xs.indexOf(p.x ?? 0),
        ys.indexOf(p.y ?? 0),
        regimes.indexOf(p.regime),
        p.objective,
        idx,
      ]);
      chart.setOption({
        animation: false,
        grid: { left: 64, right: 20, top: 24, bottom: 72 },
        tooltip: {
          formatter: (p: any) => {
            const [xi, yi, ri, obj, pIdx] = p.value;
            const ptObj = labResult.points[pIdx];
            return `<b>${regimes[ri]}</b> (${ptObj?.feasible ? "可行" : "冲突"})<br/>${labResult.x_label}: ${xs[xi]}<br/>${labResult.y_label}: ${ys[yi]}${
              obj !== null && obj !== undefined ? `<br/>最优${currentMetricLabel}: ${Number(obj).toFixed(2)} · ${ptObj?.fleet ?? "-"}列` : ""
            }`;
          },
        },
        xAxis: { type: "category", data: xs.map(String), name: labResult.x_label, nameLocation: "middle", nameGap: 24 },
        yAxis: { type: "category", data: ys.map(String), name: labResult.y_label },
        visualMap: {
          type: "piecewise",
          orient: "horizontal",
          bottom: 2,
          left: "center",
          textStyle: { fontSize: 10.5 },
          pieces: regimes.map((rg, i) => ({
            value: i,
            label: rg,
            color: rg === "infeasible" ? "#b91c1c" : palette[i % palette.length],
          })),
        },
        series: [{ type: "heatmap", data, itemStyle: { borderColor: "#ffffff", borderWidth: 1 } }],
      });
      chart.on("click", (params: any) => {
        if (Array.isArray(params.value)) setSelectedIdx(params.value[4]);
      });
    }

    let rafResize = 0;
    const onResize = () => {
      if (rafResize) return;
      rafResize = requestAnimationFrame(() => {
        rafResize = 0;
        chart.resize();
      });
    };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    if (chartRef.current) ro?.observe(chartRef.current);
    window.addEventListener("resize", onResize);
    return () => {
      if (rafResize) cancelAnimationFrame(rafResize);
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [labResult, parameters, currentMetricLabel, currentMetricValue, xParamDesc, pt]);

  const handleLaunch = () => {
    setSelectedIdx(null);
    if (expType === "sweep_2d") {
      onStartExperiment({
        experiment_type: "sweep_2d",
        inherit_locks: inheritLocks,
        config: {
          axes: [
            { key: xKey, steps },
            { key: yKey, steps },
          ],
        },
      });
    } else if (expType === "sweep_1d") {
      onStartExperiment({
        experiment_type: "sweep_1d",
        inherit_locks: inheritLocks,
        config: { axes: [{ key: xKey, steps: Math.max(5, steps) }] },
      });
    } else if (expType === "sobol_gsa") {
      const sobAxes = Array.from(new Set([xKey, yKey, ...parameters.slice(0, 3).map((p) => p.key)])).slice(0, 3);
      onStartExperiment({
        experiment_type: "sobol_gsa",
        inherit_locks: inheritLocks,
        config: { base_n: baseN, axes: sobAxes.map((k) => ({ key: k })) },
      });
    } else if (expType === "rule_refit") {
      onStartExperiment({
        experiment_type: "rule_refit",
        inherit_locks: inheritLocks,
        config: { n_train: 20, n_test: 12, axes: [{ key: xKey }, { key: yKey }] },
      });
    } else {
      onStartExperiment({ experiment_type: "what_if_matrix", inherit_locks: inheritLocks, config: {} });
    }
  };

  const fmtParams = (obj?: Record<string, any>) =>
    obj && Object.keys(obj).length > 0
      ? Object.entries(obj)
          .map(([k, v]) => `${parameters.find((p) => p.key === k)?.label ?? k}=${v}`)
          .join(" · ")
      : "零变动重求解";

  return (
    <div className="grid h-full min-h-0 grid-cols-1 divide-y divide-[#dce6e0] bg-white text-xs text-[#172822] md:grid-cols-[276px_minmax(0,1fr)] md:divide-x md:divide-y-0">
      {/* Left config panel with explicit Input Provenance Box */}
      <div className="flex flex-col gap-2.5 overflow-y-auto bg-[#f8faf9] p-3">
        <div className="font-bold text-[#172822]">参数实验台配置</div>

        {/* Explicit Input Provenance Summary (removes all ambiguity between input draft, re-solved point, and baseline!) */}
        <div className="space-y-1 rounded border border-[#dce6e0] bg-white p-2 text-[10.5px] tabular-nums">
          <div className="flex items-center justify-between">
            <span className="text-[#4b6158]">本次实验输入</span>
            <span className="font-mono font-bold text-[#124f40]">
              {activeVariantName} · r{draftRevision}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#4b6158]">当前草稿{currentMetricLabel}</span>
            <span className="font-mono font-semibold text-[#172822]">{currentMetricValue.toFixed(2)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#4b6158]">工程比选基准 Δ</span>
            <span className="font-mono text-[#1d5e8a]">{baselineVariantName}</span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1">
          {(
            [
              ["sweep_2d", "2D 相图"],
              ["sweep_1d", "1D 敏感度"],
              ["what_if_matrix", "What-If 矩阵"],
              ["sobol_gsa", "Sobol 敏感度"],
              ["rule_refit", "规则卡重拟合"],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => setExpType(id)}
              className={`rounded border py-1 text-[11px] font-semibold ${
                expType === id ? "border-[#124f40] bg-[#124f40] text-white" : "border-[#ccd8d1] bg-white text-[#172822]"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {expType !== "what_if_matrix" && parameters.length > 0 && (
          <div className="space-y-2 rounded border border-[#dce6e0] bg-white p-2.5">
            <label className="block text-[11px]">
              <span className="text-[#4b6158]">X 轴参数</span>
              <select value={xKey} onChange={(e) => setXKey(e.target.value)} className="mt-0.5 w-full rounded border border-[#ccd8d1] px-1.5 py-1 text-[11px]">
                {parameters.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label} ({p.default_min}–{p.default_max}{p.unit})
                  </option>
                ))}
              </select>
            </label>
            {expType !== "sweep_1d" && (
              <label className="block text-[11px]">
                <span className="text-[#4b6158]">Y 轴参数</span>
                <select value={yKey} onChange={(e) => setYKey(e.target.value)} className="mt-0.5 w-full rounded border border-[#ccd8d1] px-1.5 py-1 text-[11px]">
                  {parameters.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label} ({p.default_min}–{p.default_max}{p.unit})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(expType === "sweep_2d" || expType === "sweep_1d") && (
              <label className="flex items-center justify-between text-[11px]">
                <span className="text-[#4b6158]">每轴采样点数</span>
                <input type="number" min={3} max={15} value={steps} onChange={(e) => setSteps(Number(e.target.value))} className="w-16 rounded border border-[#ccd8d1] px-1.5 py-0.5 text-right font-mono" />
              </label>
            )}
            {expType === "sobol_gsa" && (
              <label className="flex items-center justify-between text-[11px]">
                <span className="text-[#4b6158]">Sobol 基样本 N₀</span>
                <select value={baseN} onChange={(e) => setBaseN(Number(e.target.value))} className="rounded border border-[#ccd8d1] px-1.5 py-0.5 font-mono">
                  {[4, 8, 16, 32].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        <div className="space-y-1 rounded border border-[#dce6e0] bg-white p-2 text-[10.5px]">
          <label className="flex items-center justify-between">
            <span className="font-medium text-[#172822]">继承当前变量锁 ({activePinnedLocks.length} 项)</span>
            <input type="checkbox" checked={inheritLocks} onChange={(e) => setInheritLocks(e.target.checked)} className="h-3.5 w-3.5 accent-[#124f40]" />
          </label>
          <div className="text-[10px] text-[#4b6158]">
            {inheritLocks
              ? activePinnedLocks.length > 0
                ? `将固定：${activePinnedLocks.map(([k, v]) => `${k}=${v.value}`).join("、")}`
                : "当前无已锁定变量，各点按自由求解"
              : "未继承锁：每个采样点均在无锁下重新寻优"}
          </div>
        </div>

        <div className="flex gap-1.5">
          {activeTask?.kind === "lab" || activeTask?.kind === "sweep" ? (
            <button
              type="button"
              onClick={onCancelTask}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-[#b91c1c] py-1.5 font-semibold text-white"
            >
              <Square className="h-3 w-3 fill-current" /> 暂停/取消 ({activeTask.pct.toFixed(0)}%)
            </button>
          ) : (
            <button
              type="button"
              disabled={Boolean(activeTask)}
              onClick={handleLaunch}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-[#1d5e8a] py-1.5 font-semibold text-white hover:bg-[#16496b] disabled:opacity-45"
            >
              <Play className="h-3 w-3 fill-current" /> 启动实验
            </button>
          )}
          {lastCheckpointPath && !activeTask && (
            <button
              type="button"
              onClick={onResumeCheckpoint}
              title="从上次 JSONL 断点继续计算（仅复用输入签名完全一致的点）"
              className="inline-flex items-center gap-1 rounded border border-[#124f40] bg-white px-2 py-1.5 font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
            >
              <RotateCw className="h-3 w-3" /> 续算
            </button>
          )}
        </div>

        {labHistory.length > 0 && (
          <div className="border-t border-[#e5ece8] pt-2">
            <div className="mb-1 text-[10.5px] font-semibold text-[#4b6158]">近期实验 ({labHistory.length})</div>
            <div className="space-y-1">
              {labHistory.slice(0, 5).map((h, i) => (
                <div key={i} className="rounded border border-[#e5ece8] bg-white px-2 py-1 font-mono text-[10px] text-[#4b6158]">
                  {h.experiment_type ?? "sweep"} · r{h.source_revision ?? "?"} · {h.inherit_locks ? "含锁" : "无锁"} · {h.points.length}点
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Right visualization canvas + Keyboard-accessible Sample Data Table */}
      <div className="flex min-h-0 flex-col overflow-auto p-3">
        {!labResult ? (
          <div className="flex h-full items-center justify-center text-[#4b6158]">
            在左侧选择实验类型与扫描轴，点击「启动实验」在本地求解引擎中计算。
          </div>
        ) : (
          <div className="space-y-3">
            {/* Result Provenance Header + Stale Warning */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-[#172822]">
                  实验结果 ({labResult.experiment_type}) · {labResult.points.length} 样本 ·{" "}
                  {labResult.inherit_locks ? "继承变量锁" : "无锁重寻优"} · 来源 r{labResult.source_revision ?? draftRevision}
                </span>
                {isStaleLab && (
                  <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                    <AlertTriangle className="h-3 w-3" />
                    旧输入结果（当前草稿已变更为 r{draftRevision}）
                  </span>
                )}
              </div>
              {selectedPoint?.best_draft && (
                <div className="flex flex-wrap items-center gap-1.5 rounded border border-[#1d5e8a] bg-[#eef5fa] px-2 py-1 text-[10.5px]">
                  <span className="font-semibold text-[#1d5e8a]">
                    已选样本：{fmtParams(selectedPoint.effective_params)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onPreviewDraft(selectedPoint.best_draft!)}
                    className="inline-flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 font-semibold text-[#1d5e8a]"
                  >
                    <Eye className="h-3 w-3" /> 图上预演
                  </button>
                  <button
                    type="button"
                    title="同时保存该样本修改后的场景参数与最优时刻（可完全复算本点得分）"
                    onClick={() => onSavePointAsVariant(selectedPoint, "scenario_and_draft")}
                    className="inline-flex items-center gap-0.5 rounded bg-[#124f40] px-1.5 py-0.5 font-semibold text-white"
                  >
                    <GitBranch className="h-3 w-3" /> 保存实验情景为变体
                  </button>
                  <button
                    type="button"
                    title="保持当前活动场景参数不变，仅试用该实验点的时刻方案并按当前场景重算得分"
                    onClick={() => onSavePointAsVariant(selectedPoint, "timing_only")}
                    className="rounded border border-[#124f40] bg-white px-1.5 py-0.5 font-semibold text-[#124f40]"
                  >
                    当前场景试用时刻
                  </button>
                </div>
              )}
            </div>

            {/* Chart or What-If Matrix */}
            {labResult.experiment_type === "what_if_matrix" && labResult.matrix_rows ? (
              <div className="space-y-1.5">
                <div className="text-[10.5px] text-[#4b6158]">
                  说明：「基准情景」是在本次实验输入（{activeVariantName} r{labResult.source_revision ?? draftRevision}）上的零变动重求解结果；工程比选基准仍为 {baselineVariantName}。
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                    <thead className="bg-[#f4f6f4] text-[#4b6158]">
                      <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                        <th className="px-2 font-sans">情景名称</th>
                        <th className="px-2 font-sans">实际入算变化</th>
                        <th className="px-2 font-sans">可行</th>
                        <th className="px-2 font-sans">最优结构</th>
                        <th className="px-2 text-right font-sans">重求解{currentMetricLabel}</th>
                        <th className="px-2 text-right font-sans">车底</th>
                        <th className="px-2 text-right font-sans">操作（显式区分情景 / 时刻）</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eef2f0]">
                      {labResult.matrix_rows.map((r, i) => {
                        const fullPt = labResult.points[i];
                        return (
                          <tr key={i} className="leading-normal hover:bg-[#fafcfb] [&>td]:py-1.5">
                            <td className="whitespace-nowrap px-2 font-sans font-semibold">{r.case_name}</td>
                            <td className="px-2 font-sans text-[10px] text-[#4b6158]">{fmtParams(r.effective_params ?? r.params)}</td>
                            <td className={`whitespace-nowrap px-2 font-sans ${r.feasible ? "text-[#15803d]" : "text-[#b91c1c]"}`}>
                              {r.feasible ? "● 可行" : "■ 冲突"}
                            </td>
                            <td className="px-2">{r.regime}</td>
                            <td className="px-2 text-right font-bold">{r.objective !== null ? r.objective.toFixed(2) : "-"}</td>
                            <td className="whitespace-nowrap px-2 text-right">{r.fleet ?? "-"} 列</td>
                            <td className="whitespace-nowrap px-2 text-right">
                              {r.best_draft && (
                                <div className="inline-flex gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onSavePointAsVariant(
                                        {
                                          best_draft: r.best_draft,
                                          effective_scenario: fullPt?.effective_scenario ?? r.effective_scenario,
                                          effective_objective_profile: fullPt?.effective_objective_profile ?? r.effective_objective_profile,
                                          effective_params: r.effective_params ?? r.params,
                                        },
                                        "scenario_and_draft",
                                        `WhatIf_${r.case_name}`,
                                      )
                                    }
                                    className="rounded bg-[#124f40] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-white hover:bg-[#0d3c30]"
                                  >
                                    存实验情景
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onSavePointAsVariant(
                                        { best_draft: r.best_draft, effective_params: r.effective_params ?? r.params },
                                        "timing_only",
                                        `试用时刻_${r.case_name}`,
                                      )
                                    }
                                    className="rounded border border-[#124f40] bg-white px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
                                  >
                                    当前场景试用
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <>
                <div ref={chartRef} className="h-[clamp(280px,46vh,540px)] min-h-[280px] w-full rounded-lg border border-[#e5ece8]" />

                {/* Keyboard-accessible Sample Data Table synchronized with 1D/2D charts (C09/C10 + a11y!) */}
                {(labResult.experiment_type === "sweep_1d" || labResult.experiment_type === "sweep_2d") &&
                  labResult.points.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] font-bold text-[#172822]">
                        逐点采样明细表（支持键盘 Tab 定位与按点保存情景）
                      </div>
                      <div className="max-h-48 overflow-auto rounded border border-[#dce6e0]">
                        <table className="w-full border-collapse text-left font-mono text-[10.5px] tabular-nums">
                          <thead className="sticky top-0 bg-[#f4f6f4] text-[#4b6158]">
                            <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                              <th className="px-2 font-sans">实际入算参数</th>
                              <th className="px-2 font-sans">覆盖说明</th>
                              <th className="px-2 font-sans">可行</th>
                              <th className="px-2 text-right font-sans">最优{currentMetricLabel}</th>
                              <th className="px-2 text-right font-sans">车底</th>
                              <th className="px-2 text-right font-sans">操作</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#eef2f0]">
                            {labResult.points.map((ptRow, idx) => (
                              <tr
                                key={idx}
                                tabIndex={0}
                                onFocus={() => setSelectedIdx(idx)}
                                onClick={() => setSelectedIdx(idx)}
                                className={`cursor-pointer leading-normal [&>td]:py-1.5 ${selectedIdx === idx ? "bg-[#eef5fa]" : "hover:bg-[#fafcfb]"}`}
                              >
                                <td className="px-2 font-sans font-medium">{fmtParams(ptRow.effective_params ?? ptRow.params)}</td>
                                <td className="px-2 font-sans text-[10px] text-[#4b6158]">
                                  {ptRow.override_notes?.length ? ptRow.override_notes.join("；") : "—"}
                                </td>
                                <td className={`whitespace-nowrap px-2 font-sans ${ptRow.feasible ? "text-[#15803d]" : "text-[#b91c1c]"}`}>
                                  {ptRow.feasible ? "● 可行" : "■ 冲突"}
                                </td>
                                <td className="px-2 text-right font-bold">
                                  {ptRow.objective !== null && ptRow.objective !== undefined ? ptRow.objective.toFixed(2) : "—"}
                                </td>
                                <td className="whitespace-nowrap px-2 text-right">{ptRow.fleet ?? "—"} 列</td>
                                <td className="whitespace-nowrap px-2 text-right">
                                  {ptRow.best_draft && (
                                    <div className="inline-flex gap-1">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onSavePointAsVariant(ptRow, "scenario_and_draft");
                                        }}
                                        className="rounded bg-[#124f40] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-white"
                                      >
                                        存情景
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onSavePointAsVariant(ptRow, "timing_only");
                                        }}
                                        className="rounded border border-[#124f40] bg-white px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[#124f40]"
                                      >
                                        试用时刻
                                      </button>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
              </>
            )}

            {/* Rule Refit Cards Table */}
            {labResult.rule_cards && labResult.rule_cards.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-bold text-[#172822]">重拟合规则卡与外样本遗憾值审计 ({labResult.rule_cards.length})</div>
                <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                  <thead className="bg-[#f4f6f4] text-[#4b6158]">
                    <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                      <th className="px-2">规则</th>
                      <th className="px-2">推荐结构</th>
                      <th className="px-2 text-right">覆盖率</th>
                      <th className="px-2 text-right">平均遗憾</th>
                      <th className="px-2 text-right">P95 遗憾</th>
                      <th className="px-2">评级</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eef2f0]">
                    {labResult.rule_cards.map((rc: any) => (
                      <tr key={rc.rule_id} className="leading-normal [&>td]:py-1.5">
                        <td className="px-2 font-sans">{rc.conditions.map((c: any) => `${c.param} ${c.op} ${c.value}`).join(" ∧ ") || "全局"}</td>
                        <td className="px-2 font-bold text-[#124f40]">{rc.recommended_regime}</td>
                        <td className="px-2 text-right">{(rc.validation.coverage * 100).toFixed(1)}%</td>
                        <td className="px-2 text-right">{rc.validation.mean_regret_pct}%</td>
                        <td className="px-2 text-right">{rc.validation.p95_regret_pct}%</td>
                        <td className="px-2 font-sans">{rc.validation.grade === "recommended" ? "● 推荐" : "▲ 弱趋势"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
