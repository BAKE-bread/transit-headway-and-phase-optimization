import React, { useState } from "react";
import { bridge } from "../bridge/client";
import { t } from "../locales";

interface Props {
  activeId: string;
  onSelect: (id: string) => void;
}

const TOPO_LABELS: Record<string, string> = {
  single_station: "单站",
  linear: "单线",
  linear_turnback: "大小交路",
  y_branch: "Y 形线",
  linear_overtaking: "快慢车",
};

export const SCENARIO_META: Record<string, { title: string; cue: string; goal: string }> = {
  p0_peak_ramp: {
    title: "早高峰单站排班",
    cue: "班次贴合高峰客流",
    goal: "15 班车覆盖 90 分钟早高峰，把班次往客流高峰加密以压低平均候车。",
  },
  p1_line_ramp: {
    title: "全线高峰与配车",
    cue: "提前加车与车底上限",
    goal: "列车从始发站开到高峰大站需要行车时间，须在车底上限内提前加车。",
  },
  p2_dual_hub_sync: {
    title: "双换乘站同步",
    cue: "相位、折返与车底阶跃",
    goal: "主线同时衔接 S3、S5 两个换乘站，调相位与折返平衡换乘等待和车底数。",
  },
  p3_short_turn: {
    title: "单端大小交路",
    cue: "核心加密与发车均匀度",
    goal: "客流集中在 S0–S10，加开小交路节省车底，错位对齐可减少核心段候车。",
  },
  p3_diametral_short_turn: {
    title: "中心对称小交路",
    cue: "两端郊区与中心核心",
    goal: "客流集中在中间段 S4–S14，小交路居中嵌套折返，兼顾外围频率与车底。",
  },
  p4_y_branch_mode1: {
    title: "Y 形线（终点折返）",
    cue: "主辅支路比例与汇合",
    goal: "分叉站 S10 不可折返，协调两条支路的开行比例与返程汇合安全间隔。",
  },
  p4_y_branch_mode2: {
    title: "Y 形线（分叉可折返）",
    cue: "辅支穿梭与干线加密",
    goal: "分叉站 S10 允许折返，可用辅支穿梭车或区间车释放干线运力与车底。",
  },
  p5_last_train_curfew: {
    title: "末班车与维修天窗",
    cue: "换乘可达与收车截止",
    goal: "推迟末班车能接住更多夜间换乘客流，但必须在维修天窗前到达终点。",
  },
  p6_holding_full_cost: {
    title: "晚点等车权衡",
    cue: "接驳等待与全车延误",
    goal: "接驳车等得越久，晚点换乘接上率越高，但车上与下游乘客延误随之上升。",
  },
  p7_express_local: {
    title: "快慢车越行",
    cue: "跨站提速与待避越行",
    goal: "快车跳停小站缩短长途耗时，慢车在越行站 S7 待避让行以避免追尾。",
  },
};

export const ScenarioSidebar: React.FC<Props> = ({ activeId, onSelect }) => {
  const [modeFilter, setModeFilter] = useState<"all" | "periodic" | "aperiodic" | "perturbation">("all");
  const all = bridge.listBundles();
  const filtered = all.filter((b) => modeFilter === "all" || b.mode === modeFilter);

  return (
    <>
      {/* Compact top switcher for tablets & narrow viewports */}
      <div className="rounded-xl border border-[#ccd8d1] bg-white p-2.5 xl:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="compact-scenario-select" className="text-xs font-bold text-[#172822]">
            {t("nav.scenarioLibrary")}
          </label>
          <select
            id="compact-scenario-select"
            value={activeId}
            onChange={(e) => onSelect(e.target.value)}
            className="flex-1 rounded-lg border border-[#ccd8d1] bg-[#f9fbfa] px-2.5 py-1.5 text-xs font-semibold text-[#172822]"
          >
            {all.map((item) => {
              const info = SCENARIO_META[item.id];
              return (
                <option key={item.id} value={item.id}>
                  {info?.title ?? item.id}（{TOPO_LABELS[item.topology] ?? item.topology}）
                </option>
              );
            })}
          </select>
        </div>
      </div>

      {/* Desktop left sidebar */}
      <aside className="hidden flex-col rounded-xl border border-[#ccd8d1] bg-white p-3 xl:flex" aria-label={t("nav.scenarioLibrary")}>
        <h2 className="mb-2 text-sm font-bold text-[#172822]">{t("nav.scenarioLibrary")}</h2>
        <div className="mb-3 flex flex-wrap gap-1">
          {(
            [
              ["all", t("nav.filterAll")],
              ["aperiodic", t("nav.filterAperiodic")],
              ["periodic", t("nav.filterPeriodic")],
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
            const info = SCENARIO_META[item.id] ?? { title: item.id, cue: item.summary, goal: item.summary };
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
    </>
  );
};
