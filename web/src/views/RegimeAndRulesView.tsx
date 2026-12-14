import React, { useEffect, useRef, useState } from "react";
import * as echarts from "echarts";
import { WEB_CATALOG, type LiveSweepResult, type RuntimeCapabilities } from "../bridge/client";
import type { ActiveDesktopTask } from "../store/useAppStore";
import type { AnalysisBundle, DraftControls, EvalOutput, ScenarioBundle } from "../evaluator/types";

const REGIME_META: Record<string, { label: string; color: string }> = {
  sync_all: { label: "四向同步", color: "#15803d" },
  add_supplement: { label: "加运行附加时分", color: "#1d5e8a" },
  favor_major_dir: { label: "优先保主方向", color: "#b45309" },
  favor_major_hub: { label: "优先保主枢纽", color: "#7c2d12" },
  no_hold: { label: "准点发车不等候", color: "#4b6158" },
  capped_hold: { label: "限时等候", color: "#124f40" },
  full_protection: { label: "全量保底接续", color: "#b45309" },
  full_only: { label: "仅大交路", color: "#4b6158" },
  short_1_1: { label: "大小交路 1:1", color: "#124f40" },
  short_1_2: { label: "大小交路 1:2", color: "#1d5e8a" },
  short_2_1: { label: "大小交路 2:1", color: "#0f766e" },
  core_uniform_3_2: { label: "核心等间隔 (大大小大小)", color: "#b45309" },
  core_uniform_2_1: { label: "核心等间隔 (大大小)", color: "#047857" },
  core_uniform_1_2: { label: "核心等间隔 (大小小)", color: "#2563eb" },
  core_uniform_2_3: { label: "核心等间隔 (大小大小小)", color: "#7c3aed" },
  core_uniform_3_1: { label: "核心等间隔 (大大大小)", color: "#0e7490" },
  core_uniform_1_1: { label: "核心等间隔 (大小)", color: "#15803d" },
  staggered_1_1_1: { label: "错峰三交路 1:1:1", color: "#9333ea" },
  infeasible: { label: "无可行解", color: "#dc2626" },
};

const PARAM_LABELS: Record<string, string> = {
  kappa: "换乘与车上客流比",
  recovery_over_h: "缓冲时间占比",
  mean_delay_over_h: "平均晚点占比",
  delay_scale: "晚点波动幅度",
  turnaround_diff_mod_ratio: "双枢纽折返相位差",
  rho: "直通客流占比",
  gamma: "主次方向客流比",
  fleet_slack_ratio: "车底余量占比",
  r_peak: "高峰峰值倍率",
  h_ratio: "最大最小间隔比(边界)",
  peak_ratio: "高峰倍率",
  fleet_tightness: "车底紧张度",
  core_share: "核心段客流占比",
  outer_share: "外围段客流占比",
  sigma_core: "干线核心占比",
  sigma_outer: "干线远郊占比",
  beta: "主辅支路客流比",
  sigma_12: "支线间换乘占比",
  junction_turnback: "分叉站可折返",
  branch_turnaround_diff_mod: "双支路周转差",
  curfew_slack_ratio: "天窗富余度",
  skip_share: "快车直达客流占比",
  speed_ratio: "快慢车速比",
  tau_peak_over_ramp: "高峰大站滞后比",
  turnaround_over_peak_len: "周转与高峰时长比",
  g_over_h: "公约数与间隔比",
  hub_weight_ratio: "主次枢纽客流比",
  hub_ratio: "主次枢纽客流比",
  value_density_ratio: "客流集中度",
  delay_spread_ratio: "外线末班离散度",
  long_od_share: "长途直达客流占比",
  skip_saving_over_cycle: "跨站省时占周期比",
  overtaking_eccentricity: "越行站偏心度",
  eta_q: "核心段客流集中度",
  eta_L: "小交路长度占比",
};

const LAWS_BY_PT: Record<string, string[]> = {
  P0: ["F4"],
  P1: ["F4"],
  P2: ["F1", "F2"],
  P3: ["F2", "F3"],
  P4: ["F2", "F3", "F6"],
  P5: ["F1"],
  P6: ["F5"],
  P7: ["F2", "F3"],
};

function labelOf(k: string): string {
  return PARAM_LABELS[k] ?? k;
}

function draftPatchForRegime(pt: string, regime: string): Partial<DraftControls> | null {
  if (pt === "P2") {
    if (regime === "sync_all") return { mainHeadway: 10, mainPhase: 1.5, layoverEnd: 8, runSupplements: {} };
    if (regime === "add_supplement") return { mainHeadway: 10, mainPhase: 1.5, layoverEnd: 6, runSupplements: { "S3-S4": 0.5, "S4-S3": 0.5 } };
    if (regime === "favor_major_dir") return { mainHeadway: 10, mainPhase: 1.5, layoverEnd: 4, runSupplements: {} };
    if (regime === "favor_major_hub") return { mainHeadway: 10, mainPhase: 0, layoverEnd: 4, runSupplements: {} };
  }
  if (pt === "P6") {
    if (regime === "no_hold") return { plannedPhase: 1.5, holdCap: 0 };
    if (regime === "capped_hold") return { plannedPhase: 2.5, holdCap: 1.5 };
    if (regime === "full_protection") return { plannedPhase: 3.0, holdCap: 5.5 };
  }
  return null;
}

interface Props {
  bundle: ScenarioBundle;
  evalOut: EvalOutput;
  isCustomScenario?: boolean;
  capabilities?: RuntimeCapabilities;
  activeTask?: ActiveDesktopTask | null;
  liveSweepResult?: LiveSweepResult | null;
  onStartLiveSweep?: (xSteps: number, ySteps: number) => void;
  onCancelActiveTask?: () => void;
  onApplyParams: (patch: Partial<DraftControls>) => void;
  onOpenAllLaws?: () => void;
}

export const RegimeAndRulesView: React.FC<Props> = ({
  bundle,
  evalOut,
  isCustomScenario,
  capabilities,
  activeTask,
  liveSweepResult,
  onStartLiveSweep,
  onCancelActiveTask,
  onApplyParams,
  onOpenAllLaws,
}) => {
  const frontierRef = useRef<HTMLDivElement | null>(null);
  const regimeRef = useRef<HTMLDivElement | null>(null);
  const sobolRef = useRef<HTMLDivElement | null>(null);
  const liveSweepRef = useRef<HTMLDivElement | null>(null);
  const onApplyRef = useRef(onApplyParams);
  onApplyRef.current = onApplyParams;

  const pt = bundle.scenario.meta.problem_type;
  const analysis: AnalysisBundle | undefined = isCustomScenario ? undefined : WEB_CATALOG.analyses[pt];
  const [clickedCell, setClickedCell] = useState<{ x: number; y: number; regime: string; applied: boolean } | null>(null);
  const [sweepSize, setSweepSize] = useState<number>(5);

  const frontierHint =
    pt === "P5"
      ? "横轴按每 1 分钟等步长采样：越靠上方综合得分越高（绿线为天窗对应参考，橙菱形为当前方案）"
      : pt === "P6"
        ? "越靠左下方越好：横轴为 B 车平均晚发时长，纵轴为换乘平均等待（橙菱形为当前方案）"
        : "横轴按每 1 单位等步长展示各档资源可达最优（平台段表示增车暂未解锁新结构，橙菱形为当前方案）";

  // 1. Pareto Frontier Chart
  useEffect(() => {
    if (!frontierRef.current) return;
    const chart = echarts.init(frontierRef.current);
    const pts = bundle.frontier.map((p) => [p.x, p.y, p.label]);
    const curX =
      pt === "P5"
        ? evalOut.cycleOrHorizon
        : pt === "P6"
          ? evalOut.expectedHold ?? 0
          : pt === "P0"
            ? Number(evalOut.extraMetrics.trips ?? 15)
            : evalOut.fleetActive;
    const curY = pt === "P6" ? evalOut.meanWait : evalOut.primaryMetricValue;
    const integerX = pt !== "P6";

    chart.setOption({
      animation: false,
      grid: { left: 60, right: 24, top: 42, bottom: 44 },
      legend: {
        top: 4,
        right: 12,
        textStyle: { fontSize: 11, color: "#2f453c" },
        data: ["最优边界", "当前方案"],
      },
      tooltip: {
        trigger: "item",
        formatter: (p: any) =>
          `<b>${p.seriesName}</b><br/>${bundle.frontier_axes.x}: ${p.value[0]}<br/>${bundle.frontier_axes.y}: ${Number(p.value[1]).toFixed(2)}${p.value[2] ? `<br/>${p.value[2]}` : ""}`,
      },
      xAxis: {
        type: "value",
        name: bundle.frontier_axes.x,
        nameLocation: "middle",
        nameGap: 26,
        scale: true,
        minInterval: integerX ? 1 : undefined,
      },
      yAxis: {
        type: "value",
        name: bundle.frontier_axes.y,
        scale: true,
      },
      series: [
        {
          name: "最优边界",
          type: "line",
          step: pt === "P5" ? "end" : false,
          data: pts,
          smooth: false,
          symbolSize: 8,
          z: 2,
          itemStyle: { color: "#124f40" },
          lineStyle: { width: 2.4, color: "#124f40" },
        },
        {
          name: "当前方案",
          type: "scatter",
          data: [[curX, curY]],
          symbol: "diamond",
          symbolSize: 15,
          z: 10,
          itemStyle: { color: "#d97706", borderColor: "#ffffff", borderWidth: 2 },
        },
      ],
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [bundle, evalOut, pt]);

  // 2. 2D Regime Phase Map
  useEffect(() => {
    if (!regimeRef.current || !analysis) return;
    const chart = echarts.init(regimeRef.current);
    const axX = analysis.axes_2d[0];
    const axY = analysis.axes_2d[1];
    const regimes = Array.from(new Set(analysis.regime_grid));
    const idxOf = (r: string) => regimes.indexOf(r);
    const data: [number, number, number][] = [];
    let k = 0;
    for (let yi = 0; yi < axY.values.length; yi++) {
      for (let xi = 0; xi < axX.values.length; xi++) {
        data.push([xi, yi, idxOf(analysis.regime_grid[k++])]);
      }
    }
    chart.setOption({
      animation: false,
      grid: { left: 60, right: 16, top: 30, bottom: 44 },
      tooltip: {
        formatter: (p: any) => {
          const [xi, yi, ri] = p.value;
          const rg = regimes[ri];
          return `${labelOf(axX.name)} = ${axX.values[xi]}<br/>${labelOf(axY.name)} = ${axY.values[yi]}<br/>该工况最优策略：<b>${REGIME_META[rg]?.label ?? rg}</b><br/>点击将此策略的代表控制参数应用到当前场景（场景客流保持不变）`;
        },
      },
      xAxis: {
        type: "category",
        data: axX.values.map((v) => v.toFixed(2)),
        name: labelOf(axX.name),
        nameLocation: "middle",
        nameGap: 24,
      },
      yAxis: {
        type: "category",
        data: axY.values.map((v) => v.toFixed(2)),
        name: labelOf(axY.name),
        nameTextStyle: { align: "left", padding: [0, 0, 0, -24] },
      },
      visualMap: {
        type: "piecewise",
        show: false,
        pieces: regimes.map((rg, i) => ({
          value: i,
          label: REGIME_META[rg]?.label ?? rg,
          color: REGIME_META[rg]?.color ?? "#124f40",
        })),
      },
      series: [{ type: "heatmap", data, itemStyle: { borderColor: "#ffffff", borderWidth: 0.8 } }],
    });
    chart.on("click", (params: any) => {
      if (Array.isArray(params.value)) {
        const [xi, yi, ri] = params.value;
        const rg = regimes[ri];
        const patch = draftPatchForRegime(pt, rg);
        if (patch) onApplyRef.current(patch);
        setClickedCell({ x: axX.values[xi], y: axY.values[yi], regime: rg, applied: Boolean(patch) });
      }
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [analysis, pt]);

  // 3. Sobol Sensitivity Bar Chart
  useEffect(() => {
    if (!sobolRef.current || !analysis) return;
    const chart = echarts.init(sobolRef.current);
    const items = analysis.sobol_indices;
    chart.setOption({
      animation: false,
      grid: { left: 118, right: 18, top: 28, bottom: 28 },
      legend: { top: 0, right: 8, textStyle: { fontSize: 11 } },
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      xAxis: { type: "value", max: 1 },
      yAxis: { type: "category", data: items.map((s) => labelOf(s.param)) },
      series: [
        { name: "单参数独立影响", type: "bar", data: items.map((s) => s.s1), itemStyle: { color: "#124f40" } },
        { name: "含交互总影响", type: "bar", data: items.map((s) => s.st), itemStyle: { color: "#b45309" } },
      ],
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [analysis]);

  // 4. Desktop Live Custom Sweep Phase Map (Stage 4)
  useEffect(() => {
    if (!liveSweepRef.current || !liveSweepResult || liveSweepResult.points.length === 0) return;
    const chart = echarts.init(liveSweepRef.current);
    const xs = Array.from(new Set(liveSweepResult.points.map((p) => Number(p.x ?? 0)))).sort((a, b) => a - b);
    const ys = Array.from(new Set(liveSweepResult.points.map((p) => Number(p.y ?? 0)))).sort((a, b) => a - b);
    const regimes = Array.from(new Set(liveSweepResult.points.map((p) => p.regime ?? "")));
    const palette = ["#124f40", "#1d5e8a", "#b45309", "#7c3aed", "#0e7490", "#047857", "#9333ea", "#4b6158"];
    const data = liveSweepResult.points.map((p) => [
      xs.indexOf(Number(p.x ?? 0)),
      ys.indexOf(Number(p.y ?? 0)),
      regimes.indexOf(p.regime ?? ""),
      p.objective,
    ]);
    chart.setOption({
      animation: false,
      grid: { left: 64, right: 20, top: 24, bottom: 72 },
      tooltip: {
        formatter: (p: any) => {
          const [xi, yi, ri, obj] = p.value;
          const rg = regimes[ri];
          const lbl = REGIME_META[rg]?.label ?? rg;
          return `<b>${lbl}</b><br/>${liveSweepResult.x_label}: ${xs[xi]}<br/>${liveSweepResult.y_label}: ${ys[yi]}${
            obj !== null && obj !== undefined ? `<br/>最优目标: ${Number(obj).toFixed(2)}` : ""
          }`;
        },
      },
      xAxis: { type: "category", data: xs.map(String), name: liveSweepResult.x_label, nameLocation: "middle", nameGap: 24 },
      yAxis: { type: "category", data: ys.map(String), name: liveSweepResult.y_label },
      visualMap: {
        type: "piecewise",
        orient: "horizontal",
        bottom: 2,
        left: "center",
        itemWidth: 12,
        itemHeight: 10,
        itemGap: 8,
        textStyle: { fontSize: 10.5 },
        pieces: regimes.map((rg, i) => ({
          value: i,
          label: REGIME_META[rg]?.label ?? rg,
          color: REGIME_META[rg]?.color ?? palette[i % palette.length],
        })),
      },
      series: [{ type: "heatmap", data, itemStyle: { borderColor: "#ffffff", borderWidth: 1 } }],
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [liveSweepResult]);

  return (
    <div className="space-y-4">
      {/* Desktop Live Parameter Sweep Panel (Stage 4) */}
      {capabilities?.features.custom_sweep && (
        <div className="rounded-xl border border-[#b9d4e6] bg-[#f7fbfe] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#1d5e8a]">实时参数空间扫描（Python 独立计算进程）</h3>
              <p className="text-xs text-[#4b6158]">
                针对当前场景实时调用后台求解器遍历二维参数网格并绘制策略相图，支持中途取消。
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <select
                aria-label="扫描网格分辨率"
                value={sweepSize}
                onChange={(e) => setSweepSize(Number(e.target.value))}
                disabled={Boolean(activeTask)}
                className="rounded-lg border border-[#b9d4e6] bg-white px-2 py-1 text-xs"
              >
                <option value={4}>4×4（16 组）</option>
                <option value={5}>5×5（25 组）</option>
                <option value={7}>7×7（49 组）</option>
              </select>
              {activeTask?.kind === "sweep" ? (
                <button
                  type="button"
                  onClick={onCancelActiveTask}
                  className="rounded-lg border border-red-300 bg-white px-3 py-1 font-semibold text-red-700 hover:bg-red-50"
                >
                  取消扫描 ({activeTask.pct.toFixed(0)}%)
                </button>
              ) : (
                <button
                  type="button"
                  disabled={Boolean(activeTask)}
                  onClick={() => onStartLiveSweep?.(sweepSize, sweepSize)}
                  className="rounded-lg bg-[#1d5e8a] px-3 py-1 font-semibold text-white hover:bg-[#16496b] disabled:opacity-45"
                >
                  启动实时扫描
                </button>
              )}
            </div>
          </div>
          {liveSweepResult && (
            <div className="mt-3">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs text-[#4b6158]">
                <span>
                  已完成 {liveSweepResult.points.length} 组精确求解（耗时 {liveSweepResult.elapsed_ms} ms）
                </span>
                <span className="rounded bg-white px-2 py-0.5 font-semibold text-[#124f40]">
                  主导策略：{REGIME_META[liveSweepResult.dominant_regime]?.label ?? liveSweepResult.dominant_regime}
                </span>
              </div>
              <div ref={liveSweepRef} className="h-72 w-full rounded-lg border border-[#dbe9f3] bg-white" />
            </div>
          )}
        </div>
      )}

      {/* Pareto Frontier + Key Feature Drivers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4 lg:col-span-2">
          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#172822]">资源与效益权衡曲线</h3>
            <span className="text-[11px] font-medium text-[#124f40]">{frontierHint}</span>
          </div>
          <div ref={frontierRef} className="h-64 w-full" />
        </div>
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
          <h3 className="mb-2 text-sm font-semibold text-[#172822]">当前场景关键特征</h3>
          <div className="space-y-2 text-xs tabular-nums">
            {Object.entries(bundle.drivers).map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-2 rounded bg-[#f4f6f4] px-2.5 py-1.5">
                <span className="min-w-0 truncate text-[#4b6158]" title={labelOf(k)}>
                  {labelOf(k)}
                </span>
                <span className="shrink-0 font-mono font-semibold text-[#172822]">{Number(v).toFixed(2)}</span>
              </div>
            ))}
          </div>
          {bundle.rule_f5_cap !== undefined && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-950">
              <b>盈亏平衡等候上限：</b>w* = {bundle.rule_f5_cap} min（未知晚点盲等距最优差 {bundle.rule_f5_regret_pct}%，实时获知晚点时差距 0.00%）。
            </div>
          )}
        </div>
      </div>

      {/* 2D Phase Map + Sensitivity + Rule Cards */}
      {analysis && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#172822]">二维最优策略分区图</h3>
                {clickedCell && (
                  <span className="rounded bg-[#e9f2ec] px-2 py-0.5 text-[11px] font-medium text-[#124f40]">
                    {REGIME_META[clickedCell.regime]?.label ?? clickedCell.regime}
                    {clickedCell.applied ? "（已载入典型参数）" : ""}
                  </span>
                )}
              </div>
              <p className="mb-2 text-xs text-[#4b6158]">
                点击色块可将对应策略的代表控制参数套用到当前场景（当前场景客流不变），并高亮下方规则。
              </p>
              <div ref={regimeRef} className="h-64 w-full" />
              <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] leading-normal text-[#2f453c]">
                {Array.from(new Set(analysis.regime_grid)).map((rg) => (
                  <span key={rg} className="inline-flex items-center gap-1 whitespace-nowrap">
                    <span
                      className="inline-block h-2.5 w-3 shrink-0 rounded-sm"
                      style={{ backgroundColor: REGIME_META[rg]?.color ?? "#124f40" }}
                    />
                    <span>{REGIME_META[rg]?.label ?? rg}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
              <h3 className="mb-1 text-sm font-semibold text-[#172822]">主导变量影响力排序</h3>
              <p className="mb-2 text-xs text-[#4b6158]">
                墨绿条为单参数独立影响，橙棕条为与其他参数叠加后的总影响
              </p>
              <div ref={sobolRef} className="h-72 w-full" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {analysis.rule_cards.map((rc) => {
              const isRec = rc.validation.grade === "recommended";
              const highlighted = clickedCell?.regime === rc.recommended_regime;
              const patch = draftPatchForRegime(pt, rc.recommended_regime);
              return (
                <div
                  key={rc.rule_id}
                  className={`rounded-xl border p-3.5 transition ${
                    highlighted ? "border-[#124f40] bg-[#e9f2ec]/60 ring-2 ring-[#124f40]/20" : "border-[#ccd8d1] bg-white"
                  }`}
                >
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#124f40]">{REGIME_META[rc.recommended_regime]?.label ?? rc.recommended_regime}</span>
                    <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${isRec ? "bg-[#e9f2ec] text-[#124f40]" : "bg-amber-100 text-amber-900"}`}>
                      {isRec ? "推荐规则" : "参考趋势"}
                    </span>
                  </div>
                  <h4 className="text-sm font-semibold text-[#172822]">{rc.title.replace(/（c=0）/g, "")}</h4>
                  <p className="mt-1 text-xs leading-relaxed text-[#4b6158]">{rc.action_summary.replace(/（c=0）/g, "")}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {rc.conditions.map((c, idx) => (
                      <span key={idx} className="break-words rounded bg-[#f4f6f4] px-2 py-0.5 text-[11px] text-[#172822]">
                        {labelOf(c.param)} {c.op} {c.value}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#e5ece8] pt-2 text-[11px] tabular-nums">
                    <div className="flex gap-3 text-[#4b6158]">
                      <span>覆盖 <b>{(rc.validation.coverage * 100).toFixed(0)}%</b></span>
                      <span>命中 <b>{(rc.validation.match_rate * 100).toFixed(0)}%</b></span>
                      <span>距最优均值 <b>{rc.validation.mean_regret_pct.toFixed(2)}%</b></span>
                    </div>
                    {patch && (
                      <button
                        type="button"
                        onClick={() => onApplyParams(patch)}
                        className="rounded border border-[#124f40]/40 bg-[#f4f8f6] px-2 py-0.5 text-[11px] font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
                      >
                        载入典型参数
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Scenario-specific governing laws only (full F1–F6 moved to top-level global modal!) */}
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#172822]">本场景对应核心规律</h3>
          {onOpenAllLaws && (
            <button
              type="button"
              onClick={onOpenAllLaws}
              className="rounded-lg border border-[#ccd8d1] bg-[#f4f8f6] px-2.5 py-1 text-xs font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
            >
              查看全部通用规律 (F1–F6)
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
          {(LAWS_BY_PT[pt] ?? ["F1"])
            .filter((id) => Boolean(WEB_CATALOG.laws[id]))
            .map((id) => {
              const law = WEB_CATALOG.laws[id];
              return (
                <div key={id} className="rounded-lg border border-[#dce6e0] bg-[#f9fbfa] p-3 text-xs">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="font-mono text-sm font-bold text-[#124f40]">{id}</span>
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${law.verdict === "confirmed" ? "bg-[#e9f2ec] text-[#124f40]" : "bg-amber-100 text-amber-900"}`}>
                      {law.verdict === "confirmed" ? "已证实" : "附条件成立"}
                    </span>
                  </div>
                  <p className="leading-relaxed text-[#2f453c]">{law.summary}</p>
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
};
