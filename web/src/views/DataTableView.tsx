import React from "react";
import type { EvalOutput, OperatingScenario } from "../evaluator/types";

interface Props {
  scenario: OperatingScenario;
  evalOut: EvalOutput;
}

export const DataTableView: React.FC<Props> = ({ scenario, evalOut }) => {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
        <h3 className="mb-2 text-sm font-semibold text-[#172822]">分群体与换乘明细表（无障碍原生表格）</h3>
        <div className="overflow-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="border-b border-[#ccd8d1] bg-[#e9f2ec] text-[#172822]">
                <th className="px-2.5 py-2">群体 / 客流</th>
                <th className="px-2.5 py-2 text-right">占比</th>
                <th className="px-2.5 py-2 text-right">平均等待 (min)</th>
                <th className="px-2.5 py-2 text-right">P90 等待</th>
                <th className="px-2.5 py-2 text-right">最坏等待</th>
                <th className="px-2.5 py-2 text-right">平均广义时间</th>
              </tr>
            </thead>
            <tbody>
              {evalOut.groups.map((g, i) => (
                <tr key={i} className="border-b border-[#edf2ee]">
                  <td className="px-2.5 py-1.5 font-medium text-[#172822]">{g.name}</td>
                  <td className="px-2.5 py-1.5 text-right">{(g.share * 100).toFixed(1)}%</td>
                  <td className="px-2.5 py-1.5 text-right">{g.meanWait.toFixed(3)}</td>
                  <td className="px-2.5 py-1.5 text-right">{g.p90Wait !== undefined ? g.p90Wait.toFixed(3) : "—"}</td>
                  <td className="px-2.5 py-1.5 text-right">{g.maxWait !== undefined ? g.maxWait.toFixed(2) : "—"}</td>
                  <td className="px-2.5 py-1.5 text-right font-semibold">{g.meanGeneralized.toFixed(3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
        <h3 className="mb-2 text-sm font-semibold text-[#172822]">站序与设施角色（{scenario.meta.id}）</h3>
        <div className="overflow-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="border-b border-[#ccd8d1] bg-[#e9f2ec]">
                <th className="px-2.5 py-1.5">车站</th>
                <th className="px-2.5 py-1.5">角色</th>
                <th className="px-2.5 py-1.5 text-right">停站 (min)</th>
                <th className="px-2.5 py-1.5 text-right">最小折返 (min)</th>
              </tr>
            </thead>
            <tbody>
              {scenario.infrastructure.stations.map((s) => (
                <tr key={s.id} className="border-b border-[#edf2ee]">
                  <td className="px-2.5 py-1 font-mono font-semibold">{s.id}</td>
                  <td className="px-2.5 py-1 text-[#4b6158]">{s.roles.length > 0 ? s.roles.join(", ") : "普通中间站"}</td>
                  <td className="px-2.5 py-1 text-right">{s.min_dwell ?? "0.5"}</td>
                  <td className="px-2.5 py-1 text-right">{s.min_turnback ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
