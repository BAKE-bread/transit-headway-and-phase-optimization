import React from "react";
import type { EvalOutput, OperatingScenario } from "../evaluator/types";
import { parseTime } from "../evaluator/core";

interface Props {
  scenario: OperatingScenario;
  evalOut: EvalOutput;
}

const ROLE_LABELS: Record<string, string> = {
  terminal: "终点站",
  hub: "换乘枢纽",
  junction: "分叉站",
  turnback: "折返站",
  overtaking: "越行站",
};

export const DataTableView: React.FC<Props> = ({ scenario, evalOut }) => {
  const pt = scenario.meta.problem_type;
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
        <h3 className="mb-2 text-sm font-semibold text-[#172822]">分群体与换乘明细</h3>
        <div className="overflow-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="border-b border-[#ccd8d1] bg-[#e9f2ec] text-[#172822]">
                <th className="px-2.5 py-2">客流群体</th>
                <th className="px-2.5 py-2 text-right">占比</th>
                <th className="px-2.5 py-2 text-right">{pt === "P5" ? "接续余量 (min)" : "平均候车 (min)"}</th>
                <th className="px-2.5 py-2 text-right">90% 分位等待</th>
                <th className="px-2.5 py-2 text-right">最长等待</th>
                <th className="px-2.5 py-2 text-right">{pt === "P6" ? "期望代价" : "综合耗时"}</th>
              </tr>
            </thead>
            <tbody>
              {evalOut.groups.map((g, i) => (
                <tr key={i} className="border-b border-[#edf2ee]">
                  <td className="px-2.5 py-1.5 font-medium text-[#172822]">{g.name}</td>
                  <td className="px-2.5 py-1.5 text-right">{(g.share * 100).toFixed(1)}%</td>
                  <td className="px-2.5 py-1.5 text-right">{g.meanWait < 90 ? g.meanWait.toFixed(2) : "未接上"}</td>
                  <td className="px-2.5 py-1.5 text-right">{g.p90Wait !== undefined ? g.p90Wait.toFixed(2) : "—"}</td>
                  <td className="px-2.5 py-1.5 text-right">{g.maxWait !== undefined ? g.maxWait.toFixed(2) : "—"}</td>
                  <td className="px-2.5 py-1.5 text-right font-semibold">{g.meanGeneralized.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
        <h3 className="mb-2 text-sm font-semibold text-[#172822]">沿线车站与设施配置</h3>
        <div className="overflow-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="border-b border-[#ccd8d1] bg-[#e9f2ec]">
                <th className="px-2.5 py-1.5">车站</th>
                <th className="px-2.5 py-1.5">功能</th>
                <th className="px-2.5 py-1.5 text-right">停站时间 (min)</th>
                <th className="px-2.5 py-1.5 text-right">最小折返 (min)</th>
              </tr>
            </thead>
            <tbody>
              {scenario.infrastructure.stations.map((s) => (
                <tr key={s.id} className="border-b border-[#edf2ee]">
                  <td className="px-2.5 py-1 font-mono font-semibold">{s.id}</td>
                  <td className="px-2.5 py-1 text-[#4b6158]">
                    {s.roles.length > 0 ? s.roles.map((r) => ROLE_LABELS[r] ?? r).join("、") : "普通中间站"}
                  </td>
                  <td className="px-2.5 py-1 text-right">{parseTime(s.min_dwell, 0.5).toFixed(1)}</td>
                  <td className="px-2.5 py-1 text-right">{s.min_turnback !== undefined ? parseTime(s.min_turnback, 0).toFixed(1) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
