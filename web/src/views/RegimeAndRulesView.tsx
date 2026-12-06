import React, { useEffect, useRef, useState } from "react";
import * as echarts from "echarts";
import { WEB_CATALOG } from "../bridge/client";
import type { AnalysisBundle, EvalOutput, ScenarioBundle } from "../evaluator/types";
import { t } from "../locales";

const REGIME_META: Record<string, { label: string; color: string }> = {
  sync_all: { label: "四向同步", color: "#15803d" },
  add_supplement: { label: "加运行附加时分", color: "#1d5e8a" },
  favor_major_dir: { label: "保主方向", color: "#b45309" },
  favor_major_hub: { label: "保主枢纽", color: "#7c2d12" },
  no_hold: { label: "准点即走", color: "#4b6158" },
  capped_hold: { label: "有限等候上限", color: "#124f40" },
  full_protection: { label: "保底接续", color: "#b45309" },
};

interface Props {
  bundle: ScenarioBundle;
  evalOut: EvalOutput;
}

export const RegimeAndRulesView: React.FC<Props> = ({ bundle, evalOut }) => {
  const frontierRef = useRef<HTMLDivElement | null>(null);
  const regimeRef = useRef<HTMLDivElement | null>(null);
  const sobolRef = useRef<HTMLDivElement | null>(null);

  const pt = bundle.scenario.meta.problem_type;
  const analysis: AnalysisBundle | undefined = WEB_CATALOG.analyses[pt];
  const [clickedCell, setClickedCell] = useState<{ x: number; y: number; regime: string } | null>(null);

  // 1. Pareto Frontier / Curfew Marginal Chart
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

    chart.setOption({
      animation: false,
      grid: { left: 58, right: 24, top: 36, bottom: 42 },
      tooltip: {
        trigger: "item",
        formatter: (p: any) => `${p.seriesName}<br/>${bundle.frontier_axes.x}: ${p.value[0]}<br/>${bundle.frontier_axes.y}: ${Number(p.value[1]).toFixed(3)}${p.value[2] ? `<br/>${p.value[2]}` : ""}`,
      },
      xAxis: { type: "value", name: bundle.frontier_axes.x, nameLocation: "middle", nameGap: 26, scale: true },
      yAxis: { type: "value", name: bundle.frontier_axes.y, scale: true },
      series: [
        {
          name: "最优帕累托前沿",
          type: "line",
          step: pt === "P5" ? "end" : false,
          data: pts,
          smooth: false,
          symbolSize: 8,
          itemStyle: { color: "#124f40" },
          lineStyle: { width: 2.4, color: "#124f40" },
        },
        {
          name: "当前方案",
          type: "scatter",
          data: [[curX, curY]],
          symbol: "diamond",
          symbolSize: 13,
          itemStyle: { color: "#b45309", borderColor: "#ffffff", borderWidth: 1.5 },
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

  // 2. 2D Regime Phase Map (when precomputed analysis bundle exists)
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
      grid: { left: 56, right: 20, top: 36, bottom: 56 },
      tooltip: {
        formatter: (p: any) => {
          const [xi, yi, ri] = p.value;
          const rg = regimes[ri];
          return `${axX.name}=${axX.values[xi]}<br/>${axY.name}=${axY.values[yi]}<br/>最优结构: <b>${REGIME_META[rg]?.label ?? rg}</b>`;
        },
      },
      xAxis: { type: "category", data: axX.values.map((v) => v.toFixed(2)), name: axX.name, nameLocation: "middle", nameGap: 26 },
      yAxis: { type: "category", data: axY.values.map((v) => v.toFixed(2)), name: axY.name },
      visualMap: {
        type: "piecewise",
        orient: "horizontal",
        bottom: 0,
        left: "center",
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
        setClickedCell({ x: axX.values[xi], y: axY.values[yi], regime: regimes[ri] });
      }
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [analysis]);

  // 3. Sobol Sensitivity Bar Chart
  useEffect(() => {
    if (!sobolRef.current || !analysis) return;
    const chart = echarts.init(sobolRef.current);
    const items = analysis.sobol_indices;
    chart.setOption({
      animation: false,
      grid: { left: 105, right: 20, top: 24, bottom: 32 },
      legend: { top: 0, right: 8, textStyle: { fontSize: 11 } },
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      xAxis: { type: "value", max: 1 },
      yAxis: { type: "category", data: items.map((s) => s.param) },
      series: [
        { name: "一阶主效应 S1", type: "bar", data: items.map((s) => s.s1), itemStyle: { color: "#124f40" } },
        { name: "总效应 ST", type: "bar", data: items.map((s) => s.st), itemStyle: { color: "#b45309" } },
      ],
    });
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.dispose();
    };
  }, [analysis]);

  return (
    <div className="space-y-4">
      {/* Pareto Frontier + Drivers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4 lg:col-span-2">
          <h3 className="mb-1 text-sm font-semibold text-[#172822]">{t("views.frontierTitle")}</h3>
          <div ref={frontierRef} className="h-60 w-full" />
        </div>
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
          <h3 className="mb-2 text-sm font-semibold text-[#172822]">当前算例无量纲特征</h3>
          <div className="space-y-2 text-xs tabular-nums">
            {Object.entries(bundle.drivers).map(([k, v]) => (
              <div key={k} className="flex items-center justify-between rounded bg-[#f4f6f4] px-2.5 py-1.5">
                <span className="font-mono text-[#4b6158]">{k}</span>
                <span className="font-semibold text-[#172822]">{Number(v).toFixed(3)}</span>
              </div>
            ))}
          </div>
          {bundle.rule_f5_cap !== undefined && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-950">
              <b>F5 阈值对照：</b>单事件盈亏平衡上限 w* = {bundle.rule_f5_cap} min；无 ETA 盲等下遗憾 {bundle.rule_f5_regret_pct}%，有 ETA 预判下遗憾 0.00%。
            </div>
          )}
        </div>
      </div>

      {/* 2D Phase Diagram + Sobol + Rule Cards */}
      {analysis ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
              <div className="mb-1 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#172822]">{t("views.regimeTitle")}（{pt}）</h3>
                {clickedCell && (
                  <span className="rounded bg-[#e9f2ec] px-2 py-0.5 text-xs font-medium text-[#124f40] tabular-nums">
                    选中: ({clickedCell.x.toFixed(2)}, {clickedCell.y.toFixed(2)}) → {REGIME_META[clickedCell.regime]?.label ?? clickedCell.regime}
                  </span>
                )}
              </div>
              <p className="mb-2 text-xs text-[#4b6158]">{t("views.clickRegimeHint")}</p>
              <div ref={regimeRef} className="h-64 w-full" />
            </div>

            <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
              <h3 className="mb-1 text-sm font-semibold text-[#172822]">Sobol 全局方差敏感度排序（主导变量识别）</h3>
              <p className="mb-2 text-xs text-[#4b6158]">
                基样本 {analysis.meta.sobol_points} 点精确求解；独立 LHS 外样本 {analysis.meta.holdout_points} 点遗憾值审计
              </p>
              <div ref={sobolRef} className="h-64 w-full" />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {analysis.rule_cards.map((rc) => {
              const isRec = rc.validation.grade === "recommended";
              const highlighted = clickedCell?.regime === rc.recommended_regime;
              return (
                <div
                  key={rc.rule_id}
                  className={`rounded-xl border p-3.5 transition ${
                    highlighted ? "border-[#124f40] bg-[#e9f2ec]/60 ring-2 ring-[#124f40]/20" : "border-[#ccd8d1] bg-white"
                  }`}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-[#124f40]">{rc.rule_id} · {rc.linked_law}</span>
                    <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${isRec ? "bg-[#e9f2ec] text-[#124f40]" : "bg-amber-100 text-amber-900"}`}>
                      {isRec ? t("rules.recommended") : t("rules.weak_trend")}
                    </span>
                  </div>
                  <h4 className="text-sm font-semibold text-[#172822]">{rc.title}</h4>
                  <p className="mt-1 text-xs text-[#4b6158]">{rc.action_summary}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {rc.conditions.map((c, idx) => (
                      <span key={idx} className="rounded bg-[#f4f6f4] px-2 py-0.5 font-mono text-[11px] text-[#172822]">
                        {c.param} {c.op} {c.value}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2.5 grid grid-cols-4 gap-2 border-t border-[#e5ece8] pt-2 text-[11px] tabular-nums">
                    <div>
                      <span className="block text-[#4b6158]">{t("rules.coverage")}</span>
                      <b>{(rc.validation.coverage * 100).toFixed(1)}%</b>
                    </div>
                    <div>
                      <span className="block text-[#4b6158]">{t("rules.matchRate")}</span>
                      <b>{(rc.validation.match_rate * 100).toFixed(1)}%</b>
                    </div>
                    <div>
                      <span className="block text-[#4b6158]">{t("rules.meanRegret")}</span>
                      <b>{rc.validation.mean_regret_pct.toFixed(2)}%</b>
                    </div>
                    <div>
                      <span className="block text-[#4b6158]">{t("rules.p95Regret")}</span>
                      <b>{rc.validation.p95_regret_pct.toFixed(2)}%</b>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-[#ccd8d1] bg-white p-4 text-xs text-[#4b6158]">
          离线网页版当前内置了 <b>P2</b> 与 <b>P6</b> 的完整二维相图与 Sobol 规则卡包；在桌面计算版（PySide6 + Python Worker）中可对当前 {pt} 场景发起自定义批量扫描并实时生成新相图。下方展示全项目跨子问题规律 F1–F6 实测总览。
        </div>
      )}

      {/* Cross-problem laws F1-F6 */}
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
        <h3 className="mb-3 text-sm font-semibold text-[#172822]">{t("views.lawsTitle")}</h3>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
          {Object.entries(WEB_CATALOG.laws).map(([id, law]) => (
            <div key={id} className="rounded-lg border border-[#dce6e0] bg-[#f9fbfa] p-3 text-xs">
              <div className="mb-1 flex items-center justify-between">
                <span className="font-mono text-sm font-bold text-[#124f40]">{id}</span>
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${law.verdict === "confirmed" ? "bg-[#e9f2ec] text-[#124f40]" : "bg-amber-100 text-amber-900"}`}>
                  {law.verdict === "confirmed" ? "已证实" : "附条件成立"}
                </span>
              </div>
              <p className="leading-relaxed text-[#2f453c]">{law.summary}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
