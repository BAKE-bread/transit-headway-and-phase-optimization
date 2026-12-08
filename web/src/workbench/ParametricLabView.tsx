import React, { useEffect, useRef, useState } from "react";
import * as echarts from "echarts";
import { Play, Square, RotateCw, Eye, GitBranch } from "lucide-react";
import type { LabParameterDescriptor, LiveSweepResult } from "../bridge/client";
import type { ActiveDesktopTask } from "../store/useAppStore";
import type { DraftControls } from "../evaluator/types";

interface Props {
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
  onSaveDraftAsVariant: (d: DraftControls, name: string) => void;
}

export const ParametricLabView: React.FC<Props> = ({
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
  onSaveDraftAsVariant,
}) => {
  const [expType, setExpType] = useState<"sweep_2d" | "sweep_1d" | "what_if_matrix" | "sobol_gsa" | "rule_refit">("sweep_2d");
  const [xKey, setXKey] = useState<string>(default2D[0]);
  const [yKey, setYKey] = useState<string>(default2D[1]);
  const [steps, setSteps] = useState<number>(5);
  const [baseN, setBaseN] = useState<number>(8);
  const [inheritLocks, setInheritLocks] = useState<boolean>(false);
  const [selectedCell, setSelectedCell] = useState<{ label: string; draft: DraftControls } | null>(null);
  const chartRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (parameters.length > 0 && !parameters.some((p) => p.key === xKey)) setXKey(default2D[0] ?? parameters[0].key);
    if (parameters.length > 1 && !parameters.some((p) => p.key === yKey)) setYKey(default2D[1] ?? parameters[1].key);
  }, [parameters, default2D, xKey, yKey]);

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
      const pts = labResult.points.filter((p) => p.objective !== null);
      chart.setOption({
        animation: false,
        grid: { left: 60, right: 24, top: 24, bottom: 40 },
        tooltip: { trigger: "axis" },
        xAxis: { type: "value", name: labResult.x_label ?? "X", nameLocation: "middle", nameGap: 24 },
        yAxis: { type: "value", name: "最优指标", scale: true },
        series: [{ type: "line", smooth: false, data: pts.map((p) => [p.x, p.objective]), lineStyle: { color: "#124f40", width: 2.2 }, itemStyle: { color: "#124f40" } }],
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
            const [xi, yi, ri, obj] = p.value;
            return `<b>${regimes[ri]}</b><br/>${labResult.x_label}: ${xs[xi]}<br/>${labResult.y_label}: ${ys[yi]}${
              obj !== null && obj !== undefined ? `<br/>指标: ${Number(obj).toFixed(2)}` : ""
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
        if (Array.isArray(params.value)) {
          const ptIdx = params.value[4];
          const hit = labResult.points[ptIdx];
          if (hit?.best_draft) {
            setSelectedCell({
              label: `${hit.regime} (${labResult.x_label}=${hit.x}, ${labResult.y_label}=${hit.y})`,
              draft: hit.best_draft,
            });
          }
        }
      });
    }

    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [labResult, parameters]);

  const handleLaunch = () => {
    setSelectedCell(null);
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

  return (
    <div className="grid h-full min-h-0 grid-cols-[272px_minmax(0,1fr)] divide-x divide-[#dce6e0] bg-white text-xs text-[#172822]">
      {/* Left config panel */}
      <div className="flex flex-col gap-3 overflow-y-auto bg-[#f8faf9] p-3">
        <div className="font-bold text-[#172822]">参数实验台配置</div>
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

        <label className="flex items-center justify-between text-[11px]">
          <span className="text-[#4b6158]">继承当前变量锁</span>
          <input type="checkbox" checked={inheritLocks} onChange={(e) => setInheritLocks(e.target.checked)} className="h-3.5 w-3.5 accent-[#124f40]" />
        </label>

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
              title="从上次 JSONL 断点继续计算"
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
                  {h.experiment_type ?? "sweep"} · {h.points.length}点 · {h.elapsed_ms}ms
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Right visualization canvas */}
      <div className="flex min-h-0 flex-col overflow-auto p-3">
        {!labResult ? (
          <div className="flex h-full items-center justify-center text-[#4b6158]">
            在左侧选择实验类型与扫描轴，点击「启动实验」在独立 Python 进程中计算。
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
              <span className="font-bold text-[#172822]">
                实验结果 ({labResult.experiment_type}) · {labResult.points.length} 样本 · 质量: {labResult.quality_grade ?? "exact"}
                {labResult.cached_hits ? ` · 缓存命中 ${labResult.cached_hits}` : ""}
              </span>
              {selectedCell && (
                <div className="flex items-center gap-1.5 rounded border border-[#1d5e8a] bg-[#eef5fa] px-2 py-0.5 text-[10.5px]">
                  <span className="font-semibold text-[#1d5e8a]">{selectedCell.label}</span>
                  <button type="button" onClick={() => onPreviewDraft(selectedCell.draft)} className="inline-flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 font-semibold text-[#1d5e8a]">
                    <Eye className="h-3 w-3" /> 叠影预览
                  </button>
                  <button
                    type="button"
                    onClick={() => onSaveDraftAsVariant(selectedCell.draft, `Lab_${selectedCell.label.slice(0, 14)}`)}
                    className="inline-flex items-center gap-0.5 rounded bg-[#124f40] px-1.5 py-0.5 font-semibold text-white"
                  >
                    <GitBranch className="h-3 w-3" /> 存为变体
                  </button>
                </div>
              )}
            </div>

            {/* What-If Matrix Table */}
            {labResult.experiment_type === "what_if_matrix" && labResult.matrix_rows ? (
              <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                <thead className="bg-[#f4f6f4] text-[#4b6158]">
                  <tr className="h-7 border-b border-[#ccd8d1]">
                    <th className="px-2">情景名称</th>
                    <th className="px-2">可行</th>
                    <th className="px-2">最优结构</th>
                    <th className="px-2 text-right">主指标</th>
                    <th className="px-2 text-right">车底</th>
                    <th className="px-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eef2f0]">
                  {labResult.matrix_rows.map((r, i) => (
                    <tr key={i} className="h-7 hover:bg-[#fafcfb]">
                      <td className="px-2 font-sans font-semibold">{r.case_name}</td>
                      <td className={`px-2 font-sans ${r.feasible ? "text-[#15803d]" : "text-[#b91c1c]"}`}>{r.feasible ? "● 可行" : "■ 冲突"}</td>
                      <td className="px-2">{r.regime}</td>
                      <td className="px-2 text-right font-bold">{r.objective !== null ? r.objective.toFixed(2) : "-"}</td>
                      <td className="px-2 text-right">{r.fleet ?? "-"} 列</td>
                      <td className="px-2 text-right">
                        {r.best_draft && (
                          <button
                            type="button"
                            onClick={() => onSaveDraftAsVariant(r.best_draft!, `WhatIf_${r.case_name}`)}
                            className="rounded border border-[#124f40] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[#124f40]"
                          >
                            存为变体
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div ref={chartRef} className="h-80 w-full rounded-lg border border-[#e5ece8]" />
            )}

            {/* Rule Refit Cards Table */}
            {labResult.rule_cards && labResult.rule_cards.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-bold text-[#172822]">重拟合规则卡与外样本遗憾值审计 ({labResult.rule_cards.length})</div>
                <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                  <thead className="bg-[#f4f6f4] text-[#4b6158]">
                    <tr className="h-7 border-b border-[#ccd8d1]">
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
                      <tr key={rc.rule_id} className="h-7">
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
