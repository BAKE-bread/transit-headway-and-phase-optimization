import React, { useState } from "react";
import { bridge } from "../bridge/client";
import { t } from "../locales";

interface Props {
  activeId: string;
  onSelect: (id: string) => void;
}

const TOPO_LABELS: Record<string, string> = {
  single_station: "单站",
  linear: "线段",
  linear_turnback: "大小交路",
  y_branch: "Y 形分叉",
  linear_overtaking: "快慢车越行",
};

const SHORT_TITLES: Record<string, { title: string; cue: string }> = {
  p0_peak_ramp: { title: "P0 单站分时发车", cue: "调：非周期发车 · 看：高峰加密" },
  p1_line_ramp: { title: "P1 全线分时与车底", cue: "调：发车序列 · 看：提前量与车底" },
  p2_dual_hub_sync: { title: "P2 双枢纽物理接续", cue: "调：相位/折返/附加时分 · 看：车底阶跃" },
  p3_short_turn: { title: "P3 放射线大小交路", cue: "调：比例/偏移 · 看：重叠段 CV" },
  p3_diametral_short_turn: { title: "P3 直径线对称小交路", cue: "调：S4-S14 嵌套 · 看：双端折返" },
  p4_y_branch_mode1: { title: "P4 Y形（禁分叉折返）", cue: "调：节拍与交路 · 看：返程汇合" },
  p4_y_branch_mode2: { title: "P4 Y形（许分叉折返）", cue: "调：解锁辅支穿梭 · 看：紧车底优势" },
  p5_last_train_curfew: { title: "P5 末班车与维修天窗", cue: "调：末班始发/天窗 · 看：可达阶梯" },
  p6_holding_full_cost: { title: "P6 实时等候全代价", cue: "调：计划相位/上限 · 看：线性与二次代价" },
  p7_express_local: { title: "P7 快慢车与越行", cue: "调：快慢比例/待避 · 看：S7 越行" },
};

export const ScenarioSidebar: React.FC<Props> = ({ activeId, onSelect }) => {
  const [modeFilter, setModeFilter] = useState<"all" | "periodic" | "aperiodic" | "perturbation">("all");
  const all = bridge.listBundles();
  const filtered = all.filter((b) => modeFilter === "all" || b.mode === modeFilter);

  return (
    <aside className="flex flex-col rounded-xl border border-[#ccd8d1] bg-white p-3" aria-label={t("nav.scenarioLibrary")}>
      <h2 className="mb-2 text-sm font-bold text-[#172822]">{t("nav.scenarioLibrary")}</h2>
      <div className="mb-3 flex flex-wrap gap-1">
        {(
          [
            ["all", t("nav.filterAll")],
            ["periodic", t("nav.filterPeriodic")],
            ["aperiodic", t("nav.filterAperiodic")],
            ["perturbation", t("nav.filterPerturbation")],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => setModeFilter(k)}
            className={`rounded-md px-2 py-1 text-xs font-medium transition ${
              modeFilter === k ? "bg-[#124f40] text-white" : "bg-[#f4f6f4] text-[#4b6158] hover:bg-[#e9f2ec]"
            }`}
          >
            {lbl}
          </button>
        ))}
      </div>

      <div className="space-y-1.5 overflow-auto">
        {filtered.map((item) => {
          const info = SHORT_TITLES[item.id] ?? { title: `${item.problemType} ${item.id}`, cue: item.summary };
          const active = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                active
                  ? "border-[#124f40] bg-[#e9f2ec] text-[#124f40]"
                  : "border-transparent bg-[#f9fbfa] text-[#172822] hover:border-[#ccd8d1] hover:bg-[#f4f6f4]"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-bold">{info.title}</span>
                <span className="shrink-0 rounded bg-white/80 px-1.5 py-0.5 text-[10px] text-[#4b6158]">
                  {TOPO_LABELS[item.topology] ?? item.topology}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-[#4b6158]">{info.cue}</div>
            </button>
          );
        })}
      </div>
    </aside>
  );
};
