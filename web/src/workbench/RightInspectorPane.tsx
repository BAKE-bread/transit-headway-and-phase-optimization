import React, { useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { Lock, Unlock, Play, Square, Eye, Check, GitBranch, AlertTriangle, ChevronDown, ChevronRight, SlidersHorizontal, Sparkles, CircleDot, ArrowLeftRight } from "lucide-react";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";
import {
  DEFAULT_OBJECTIVE_PROFILE,
  type CandidateSolution,
  type InfeasibilitySuggestion,
  type LockMap,
  type ObjectiveProfile,
  type SolveResultV2,
  type VariableLockSpec,
} from "../bridge/client";
import { checkCandidateTimingCompat, type ActiveDesktopTask } from "../store/useAppStore";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  activeVariantId: string;
  draftRevision: number;
  locks: LockMap;
  solveScope: "polish_timing" | "optimize_sequence" | "custom_locks" | "global_explore";
  solveMode: "local_polish" | "diverse_topk" | "pareto_frontier" | "global_explore";
  solveTopK: number;
  objectiveProfile: ObjectiveProfile;
  solveResult: SolveResultV2 | null;
  previewCandidateId: string | null;
  pinnedCandidateId: string | null;
  activeTask: ActiveDesktopTask | null;
  taskError: string | null;
  lastSolveNotice: string | null;
  activeTab: "props" | "locks" | "solver";
  onTabChange: (t: "props" | "locks" | "solver") => void;
  onUpdateDraft: (patch: Partial<DraftControls>) => void;
  onSetLock: (key: string, spec: VariableLockSpec) => void;
  onClearLocks: () => void;
  onSetSolveScope: (s: Props["solveScope"]) => void;
  onSetSolveMode: (m: Props["solveMode"]) => void;
  onSetSolveTopK: (k: number) => void;
  onUpdateObjectiveProfile: (p: Partial<ObjectiveProfile>) => void;
  onStartSolve: () => void;
  onCancelTask: () => void;
  onPreviewCandidate: (id: string | null) => void;
  onPinCandidate: (id: string | null) => void;
  onAdoptAll: (id: string, opts?: { force?: boolean }) => { ok: boolean; warning?: string; error?: string; conflicts?: string[] };
  onAdoptTiming: (id: string) => { ok: boolean; error?: string };
  onSaveAsVariant: (id: string) => string | null;
  onApply1LockRelaxation: (sugg: InfeasibilitySuggestion) => void;
  onOpenBreakdown?: () => void;
  highlightBoundary?: boolean;
}

const DIFF_VAR_LABELS: Record<string, string> = {
  cyclePeriod: "节拍周期 T",
  shortPatternId: "小交路区段",
  kFull: "大交路班次",
  kShort: "小交路班次",
  p3InterleavingMode: "编排模式",
  p3InterleavingSeq: "周期序列",
  offsetShort: "小交路错位",
  p3CoreShift: "核心微调",
  layoverShortEnd: "小交路折返",
  layoverFullEnd: "大交路折返",
  mainHeadway: "主线间隔",
  mainPhase: "正向相位",
  layoverEnd: "终点折返",
  runSupplements: "区间附加",
  p4PatternTrips: "各交路班次",
  p4PatternDepartures: "交路发车时刻",
  p4BranchLayovers: "分支折返",
  kLocal: "慢车班次",
  kExpress: "快车班次",
  expressOffset: "快车偏移",
  overtakeDwell: "待避加停",
  localDepartures: "慢车时刻",
  depFwd: "上行末班",
  depBwd: "下行末班",
  p5Symmetric: "双向对称发车",
  extraHoldsFwd: "上行枢纽加停",
  extraHoldsBwd: "下行枢纽加停",
  departures: "发车时刻表",
  plannedPhase: "计划发车相位",
  holdCap: "等待上限",
  fleetMaxOverride: "最大车底",
  maxTphLimit: "干线频率上限",
  maxLocalWait: "小站最大候车",
  p7Bidirectional: "双向耦合运行",
  p7ExpTurnbackExtra: "快车折返附加",
  p7LocTurnbackExtra: "慢车折返附加",
  expressStops: "快车停站集合",
};

const DIFF_GROUP_LABELS: Record<string, string> = {
  overlap: "重叠核心段",
  outer: "外围区段",
  trunk_local: "干线核心段",
  trunk_core: "干线核心段",
  trunk_outer: "干线外围段",
  branch_primary: "主支线",
  primary_branch: "主支线",
  branch_secondary: "辅支线",
  secondary_branch: "辅支线",
  cross_branch: "跨支线",
  branch_to_branch: "跨支线换乘",
  express_od: "大站直达",
  express_served: "快车直达",
  local_od: "站站停",
  local_only: "站站停小站",
  mixed_od: "越行混乘",
};

function fmtDiffVal(val: any): string {
  if (val === null || val === undefined) return "—";
  if (val === "independent") return "独立等距";
  if (val === "core_uniform") return "核心等距";
  if (Array.isArray(val)) {
    if (val.every((x) => x === "full" || x === "short")) {
      return `(${val.map((x) => (x === "full" ? "大" : "小")).join("、")})`;
    }
    return `[${val.slice(0, 4).join(",")}${val.length > 4 ? "…" : ""}]`;
  }
  if (typeof val === "number") return Number.isInteger(val) ? String(val) : val.toFixed(2);
  if (typeof val === "object") {
    const entries = Object.entries(val);
    return entries.map(([k, v]) => `${k}:${v}`).join(" ").slice(0, 14);
  }
  return String(val).slice(0, 14);
}

const LOCK_ITEMS_BY_PT: Record<string, { key: string; label: string; layer: "结构" | "频次" | "次序" | "时刻" | "边界"; draftKey?: keyof DraftControls }[]> = {
  P0: [{ key: "trip_count", label: "发车班次数", layer: "频次" }],
  P1: [{ key: "trip_count", label: "发车班次数", layer: "频次" }],
  P2: [
    { key: "main_headway", label: "主线发车间隔", layer: "频次", draftKey: "mainHeadway" },
    { key: "main_phase", label: "正向始发相位", layer: "时刻", draftKey: "mainPhase" },
    { key: "layover_end", label: "终点折返停留", layer: "时刻", draftKey: "layoverEnd" },
  ],
  P3: [
    { key: "short_pattern_id", label: "小交路折返区段", layer: "结构", draftKey: "shortPatternId" },
    { key: "cycle_period", label: "节拍周期", layer: "频次", draftKey: "cyclePeriod" },
    { key: "k_full", label: "大交路班次", layer: "频次", draftKey: "kFull" },
    { key: "k_short", label: "小交路班次", layer: "频次", draftKey: "kShort" },
    { key: "interleaving_mode", label: "排班方式", layer: "次序", draftKey: "p3InterleavingMode" },
    { key: "interleaving_sequence", label: "周期发车次序", layer: "次序", draftKey: "p3InterleavingSeq" },
    { key: "layover_short_end", label: "小交路折返停留", layer: "时刻", draftKey: "layoverShortEnd" },
    { key: "p3_core_shift", label: "小交路核心微调", layer: "时刻", draftKey: "p3CoreShift" },
  ],
  P4: [
    { key: "cycle_period", label: "节拍周期", layer: "频次", draftKey: "cyclePeriod" },
    { key: "pattern_trips", label: "各交路节拍班次", layer: "频次", draftKey: "p4PatternTrips" },
  ],
  P5: [{ key: "symmetric_departure", label: "双向对称同时发末班", layer: "频次", draftKey: "p5Symmetric" }],
  P6: [
    { key: "planned_phase", label: "B 车计划发车相位", layer: "时刻", draftKey: "plannedPhase" },
    { key: "hold_cap", label: "最大等候上限", layer: "时刻", draftKey: "holdCap" },
  ],
  P7: [
    { key: "express_stops", label: "快车停站集合", layer: "结构", draftKey: "expressStops" },
    { key: "bidirectional", label: "单向 / 双向耦合", layer: "结构", draftKey: "p7Bidirectional" },
    { key: "cycle_period", label: "节拍周期 T", layer: "频次", draftKey: "cyclePeriod" },
    { key: "k_express", label: "快车班次", layer: "频次", draftKey: "kExpress" },
    { key: "k_local", label: "慢车班次", layer: "频次", draftKey: "kLocal" },
  ],
};

const OBJ_PRESETS: { id: string; label: string; profile: Partial<ObjectiveProfile> }[] = [
  { id: "passenger_efficiency", label: "效率默认", profile: DEFAULT_OBJECTIVE_PROFILE },
  {
    id: "fleet_frugal",
    label: "车底经济",
    profile: { primary_mode: "min_generalized_time", penalties: { ...DEFAULT_OBJECTIVE_PROFILE.penalties, fleet_shadow_cost: 0.25 } },
  },
  {
    id: "equity_protected",
    label: "公平保障",
    profile: { primary_mode: "min_max_fairness", penalties: { ...DEFAULT_OBJECTIVE_PROFILE.penalties, tail_wait_penalty: 0.3 } },
  },
  {
    id: "uniform_headway",
    label: "均匀节奏",
    profile: { primary_mode: "min_generalized_time", penalties: { ...DEFAULT_OBJECTIVE_PROFILE.penalties, cv_uniformity_penalty: 1.5 } },
  },
];

export const RightInspectorPane: React.FC<Props> = ({
  scenario,
  draft,
  evalOut,
  activeVariantId,
  draftRevision,
  locks,
  solveScope,
  solveMode,
  solveTopK,
  objectiveProfile,
  solveResult,
  previewCandidateId,
  pinnedCandidateId,
  activeTask,
  taskError,
  lastSolveNotice,
  activeTab,
  onTabChange,
  onUpdateDraft,
  onSetLock,
  onClearLocks,
  onSetSolveScope,
  onSetSolveMode,
  onSetSolveTopK,
  onUpdateObjectiveProfile,
  onStartSolve,
  onCancelTask,
  onPreviewCandidate,
  onPinCandidate,
  onAdoptAll,
  onAdoptTiming,
  onSaveAsVariant,
  onApply1LockRelaxation,
  onOpenBreakdown,
  highlightBoundary,
}) => {
  const pt = scenario.meta.problem_type;
  const [sortBy, setSortBy] = useState<"rank" | "fleet" | "worst" | "cv">("rank");
  // Collapse low-frequency objective weights by default so prime inspector space serves active scenario parameters!
  const [openObjBox, setOpenObjBox] = useState(false);
  const [openBehBox, setOpenBehBox] = useState(false);
  const [adoptMsg, setAdoptMsg] = useState<{ text: string; isErr?: boolean } | null>(null);
  const [liveElapsedSec, setLiveElapsedSec] = useState<number>(0);
  const taskStartRef = useRef<number>(0);
  const paretoChartRef = useRef<HTMLDivElement | null>(null);

  // Smooth live elapsed-seconds ticker while any background solve task is active (never frozen at 0.0s!)
  useEffect(() => {
    if (!activeTask) {
      setLiveElapsedSec(0);
      return;
    }
    taskStartRef.current = Date.now() - activeTask.elapsedMs;
    setLiveElapsedSec(activeTask.elapsedMs / 1000);
    const id = window.setInterval(() => {
      setLiveElapsedSec(Math.max(0, (Date.now() - taskStartRef.current) / 1000));
    }, 200);
    return () => window.clearInterval(id);
  }, [activeTask?.taskId]);

  const lockItems = LOCK_ITEMS_BY_PT[pt] ?? [];

  // Derive 5 semantic layer lock badges (结构 / 频次 / 次序 / 时刻 / 边界)
  const layerStatus = useMemo(() => {
    const layers = ["结构", "频次", "次序", "时刻", "边界"] as const;
    return layers.map((ly) => {
      if (ly === "边界") return { layer: ly, state: "pinned" as const };
      const keys = lockItems.filter((it) => it.layer === ly).map((it) => it.key);
      // Include slot_* pins under 次序
      const extraSlotPins =
        ly === "次序" ? Object.keys(locks).filter((k) => k.startsWith("slot_") && locks[k].mode === "pinned") : [];
      const allKeys = [...keys, ...extraSlotPins];
      const states = allKeys.map((k) => locks[k]?.mode ?? "free");
      if (solveScope === "polish_timing" && (ly === "结构" || ly === "频次" || ly === "次序")) {
        return { layer: ly, state: "pinned" as const };
      }
      if (solveScope === "optimize_sequence" && (ly === "结构" || ly === "频次")) {
        return { layer: ly, state: "pinned" as const };
      }
      if (states.some((s) => s === "pinned")) return { layer: ly, state: "pinned" as const };
      if (states.some((s) => s === "bounded")) return { layer: ly, state: "bounded" as const };
      return { layer: ly, state: "free" as const };
    });
  }, [lockItems, locks, solveScope]);

  const sortedCandidates = useMemo(() => {
    const list = [...(solveResult?.candidates ?? [])];
    if (sortBy === "fleet") list.sort((a, b) => a.metrics.fleet_active - b.metrics.fleet_active || a.rank - b.rank);
    else if (sortBy === "worst") list.sort((a, b) => a.metrics.worst_group_wait - b.metrics.worst_group_wait);
    else if (sortBy === "cv") list.sort((a, b) => a.metrics.cv_fwd + a.metrics.cv_bwd - (b.metrics.cv_fwd + b.metrics.cv_bwd));
    return list;
  }, [solveResult, sortBy]);

  const paretoChartInstRef = useRef<echarts.ECharts | null>(null);
  const onPinRef = useRef(onPinCandidate);
  onPinRef.current = onPinCandidate;

  // Mini Pareto scatter in Solver tab (reuse ECharts instance + rAF ResizeObserver to prevent flicker!)
  useEffect(() => {
    const el = paretoChartRef.current;
    if (activeTab !== "solver" || !el || !solveResult || solveResult.candidates.length < 2) {
      if (paretoChartInstRef.current) {
        paretoChartInstRef.current.dispose();
        paretoChartInstRef.current = null;
      }
      return;
    }
    let chart = paretoChartInstRef.current;
    if (!chart || chart.getDom() !== el) {
      chart?.dispose();
      chart = echarts.init(el);
      chart.on("click", (p: any) => {
        if (p?.data?.cid) onPinRef.current(p.data.cid);
      });
      paretoChartInstRef.current = chart;
    }
    const pts = solveResult.candidates.map((c) => ({
      value: [c.metrics.fleet_active, c.metrics.primary_value],
      cid: c.candidate_id,
      name: c.label,
      isPareto: c.tags.includes("pareto_optimal"),
    }));
    chart.setOption(
      {
        animation: false,
        grid: { left: 42, right: 28, top: 14, bottom: 26 },
        tooltip: {
          trigger: "item",
          formatter: (p: any) => `${p.data.name}<br/>车底 ${p.data.value[0]} · 指标 ${Number(p.data.value[1]).toFixed(2)}`,
        },
        xAxis: { type: "value", name: "车底(列)", nameLocation: "middle", nameGap: 16, scale: true, minInterval: 1, axisLabel: { fontSize: 9.5 }, nameTextStyle: { fontSize: 9.5 } },
        yAxis: { type: "value", scale: true, axisLabel: { fontSize: 9.5 } },
        series: [
          {
            type: "scatter",
            symbolSize: (_val: any, params: any) => (params.data.isPareto ? 9 : 6),
            data: pts.map((p) => ({
              ...p,
              itemStyle: {
                color: p.cid === pinnedCandidateId ? "#b45309" : p.isPareto ? "#124f40" : "#94a3b8",
              },
            })),
          },
        ],
      },
      { notMerge: false },
    );
    let rafResize = 0;
    const ro = new ResizeObserver(() => {
      if (rafResize) return;
      rafResize = requestAnimationFrame(() => {
        rafResize = 0;
        paretoChartInstRef.current?.resize();
      });
    });
    ro.observe(el);
    return () => {
      if (rafResize) cancelAnimationFrame(rafResize);
      ro.disconnect();
    };
  }, [activeTab, solveResult, pinnedCandidateId]);

  useEffect(() => {
    return () => {
      paretoChartInstRef.current?.dispose();
      paretoChartInstRef.current = null;
    };
  }, []);

  const isStaleResult =
    solveResult &&
    (solveResult.source_variant_id !== activeVariantId || solveResult.source_revision !== draftRevision);

  const toggleLockItem = (key: string, draftKey?: keyof DraftControls) => {
    const cur = locks[key]?.mode ?? "free";
    if (cur === "free") {
      const val = draftKey ? draft[draftKey] : undefined;
      onSetLock(key, { mode: "pinned", value: val });
    } else {
      onSetLock(key, { mode: "free" });
    }
  };

  return (
    <aside className="flex h-full flex-col border-l border-[#ccd8d1] bg-white text-xs text-[#172822]">
      {/* 3 mutually exclusive tabs with crisp scanning icons */}
      <div className="grid grid-cols-3 border-b border-[#ccd8d1] bg-[#f8faf9] text-[11.5px] font-semibold">
        {(
          [
            ["props", "属性", SlidersHorizontal],
            ["locks", "约束锁", Lock],
            ["solver", `求解${solveResult?.candidates.length ? ` (${solveResult.candidates.length})` : ""}`, Sparkles],
          ] as const
        ).map(([key, lbl, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => onTabChange(key)}
            className={`inline-flex items-center justify-center gap-1 border-b-2 py-2 transition ${
              activeTab === key
                ? "border-[#124f40] bg-white text-[#124f40]"
                : "border-transparent text-[#4b6158] hover:bg-[#eff4f1]"
            }`}
          >
            <Icon className="h-3 w-3 shrink-0" />
            <span>{lbl}</span>
          </button>
        ))}
      </div>

      {/* Persistent 5-layer semantic lock badges (uniform Lucide icons, clear cursor affordance) */}
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[#e5ece8] bg-[#fafcfb] px-2.5 py-1.5 leading-normal">
        <span className="text-[10px] font-semibold text-[#64748b]" title="点击任意维度标签进入「约束锁」设置自由/锁定状态">
          自由度:
        </span>
        {layerStatus.map((ls) => (
          <button
            key={ls.layer}
            type="button"
            onClick={() => onTabChange("locks")}
            title={`${ls.layer}：${ls.state === "pinned" ? "已锁定" : ls.state === "bounded" ? "范围约束" : "自由优化"}（点击配置约束锁）`}
            className={`inline-flex cursor-pointer items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 text-[10.5px] font-semibold leading-normal transition hover:opacity-85 ${
              ls.state === "pinned"
                ? "border border-[#172822] bg-[#e5ece8] text-[#172822]"
                : ls.state === "bounded"
                  ? "border border-[#1d5e8a] bg-[#eef5fa] text-[#1d5e8a]"
                  : "border border-dashed border-[#94a3b8] bg-white text-[#4b6158]"
            }`}
          >
            <span>{ls.layer}</span>
            {ls.state === "pinned" ? (
              <Lock className="h-2.5 w-2.5 shrink-0" />
            ) : ls.state === "bounded" ? (
              <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <CircleDot className="h-2.5 w-2.5 shrink-0 opacity-60" />
            )}
          </button>
        ))}
      </div>

      {/* Scrollable tab body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-3">
        {/* TAB 1: PROPS */}
        {activeTab === "props" && (
          <>
            {/* Compact KPI Strip with clear scope, unit, and direct breakdown link */}
            <div className="grid grid-cols-2 gap-1.5 tabular-nums">
              <div className="rounded border border-[#e5ece8] bg-[#f8faf9] p-2">
                <div className="flex items-center justify-between gap-1 text-[10px] text-[#4b6158]">
                  <span className="truncate">{evalOut.primaryMetricLabel}</span>
                  {onOpenBreakdown && (
                    <button
                      type="button"
                      onClick={onOpenBreakdown}
                      className="shrink-0 font-semibold text-[#1d5e8a] hover:underline"
                    >
                      构成 →
                    </button>
                  )}
                </div>
                <div className="font-mono text-base font-bold text-[#124f40]">{evalOut.primaryMetricValue.toFixed(2)}</div>
              </div>
              <div className="rounded border border-[#e5ece8] bg-[#f8faf9] p-2">
                <div className="text-[10px] text-[#4b6158]">
                  {pt === "P0" ? `${evalOut.cycleOrHorizon}分内班次 / 均频` : "实测车底 / 实测频次"}
                </div>
                <div className="font-mono text-sm font-bold text-[#172822]">
                  {evalOut.fleetActive} {pt === "P0" ? "班" : "列"}
                  {evalOut.fleetMax ? `/${evalOut.fleetMax}` : ""} · {evalOut.maxTph.toFixed(1)}/h
                </div>
              </div>
            </div>

            {/* Scenario-specific L1 high-frequency parameters */}
            <div className="space-y-2 rounded-lg border border-[#e5ece8] p-2.5">
              <div className="text-[11px] font-bold text-[#172822]">高频参数 ({pt})</div>
              {pt === "P2" && (
                <>
                  <NumRow label="主线间隔 h_A (m)" value={draft.mainHeadway ?? 10} min={5} max={30} step={0.5} onChange={(v) => onUpdateDraft({ mainHeadway: v })} />
                  <NumRow label="正向相位 φ_A (m)" value={draft.mainPhase ?? 0} min={0} max={(draft.mainHeadway ?? 10) - 0.25} step={0.25} onChange={(v) => onUpdateDraft({ mainPhase: v })} />
                  <NumRow label="终点折返停留 (m)" value={draft.layoverEnd ?? 4} min={3} max={24} step={0.5} onChange={(v) => onUpdateDraft({ layoverEnd: v })} />
                  <NumRow label="S3-S4 附加时分 (m)" value={draft.runSupplements?.["S3-S4"] ?? 0} min={0} max={1} step={0.25} onChange={(v) => onUpdateDraft({ runSupplements: v > 0 ? { "S3-S4": v, "S4-S3": v } : {} })} />
                </>
              )}
              {pt === "P3" && (
                <>
                  <NumRow label="大交路折返停留 (m)" value={draft.layoverFullEnd ?? 4} min={2.5} max={18} step={0.5} onChange={(v) => onUpdateDraft({ layoverFullEnd: v })} />
                  <NumRow label="小交路折返停留 (m)" value={draft.layoverShortEnd ?? 4} min={2.5} max={24} step={0.25} onChange={(v) => onUpdateDraft({ layoverShortEnd: v })} />
                  {draft.p3InterleavingMode === "core_uniform" ? (
                    <NumRow label="小交路核心微调 (m)" value={draft.p3CoreShift ?? 0} min={-4} max={4} step={0.25} onChange={(v) => onUpdateDraft({ p3CoreShift: v })} />
                  ) : (
                    <NumRow label="小交路相位错位 (m)" value={draft.offsetShort ?? 6} min={0} max={(draft.cyclePeriod ?? 12) - 0.5} step={0.5} onChange={(v) => onUpdateDraft({ offsetShort: v })} />
                  )}
                </>
              )}
              {pt === "P4" && (
                <>
                  <div className={`space-y-2 rounded p-1.5 transition ${highlightBoundary ? "bg-amber-50 ring-2 ring-amber-500" : ""}`}>
                    <NumRow label="最大车底上限 [边界] (列)" value={draft.fleetMaxOverride ?? scenario.service_plan.fleet?.max_trains ?? 28} min={12} max={45} step={1} onChange={(v) => onUpdateDraft({ fleetMaxOverride: v })} />
                    <NumRow label="最高干线频率上限 [边界] (列/h)" value={draft.maxTphLimit ?? 30} min={12} max={36} step={2} onChange={(v) => onUpdateDraft({ maxTphLimit: v })} />
                    <div className="text-[10px] text-[#4b6158] tabular-nums">
                      当前实测：车底 <b className={evalOut.fleetMax && evalOut.fleetActive > evalOut.fleetMax ? "text-red-700" : "text-[#124f40]"}>{evalOut.fleetActive} 列</b> · 干线 <b className="text-[#124f40]">{evalOut.maxTph.toFixed(1)} 列/h</b>
                    </div>
                  </div>
                  <NumRow label="辅支折返停留 (m)" value={draft.p4BranchLayovers?.branch_secondary ?? 4} min={2.5} max={16} step={0.5} onChange={(v) => onUpdateDraft({ p4BranchLayovers: { ...(draft.p4BranchLayovers ?? {}), branch_secondary: v } })} />
                </>
              )}
              {pt === "P5" && (
                <>
                  <label className="flex items-center justify-between text-[11px]">
                    <span className="text-[#4b6158]">双向对称同时发末班</span>
                    <input
                      type="checkbox"
                      checked={Boolean(draft.p5Symmetric)}
                      onChange={(e) => {
                        const sym = e.target.checked;
                        onUpdateDraft(sym ? { p5Symmetric: true, depBwd: draft.depFwd ?? 5 } : { p5Symmetric: false });
                      }}
                      className="h-3.5 w-3.5 accent-[#124f40]"
                    />
                  </label>
                  <NumRow label="上行末班 (23:00 起 +m)" value={draft.depFwd ?? 5} min={0} max={20} step={0.5} onChange={(v) => onUpdateDraft(draft.p5Symmetric ? { depFwd: v, depBwd: v } : { depFwd: v })} />
                  <NumRow label="下行末班 (23:00 起 +m)" value={draft.depBwd ?? 5} min={0} max={20} step={0.5} onChange={(v) => onUpdateDraft(draft.p5Symmetric ? { depFwd: v, depBwd: v } : { depBwd: v })} />
                  <NumRow label="维修天窗截止 (23:00 起 +m)" value={draft.curfew ?? 36} min={30} max={44} step={0.5} onChange={(v) => onUpdateDraft({ curfew: v })} />
                </>
              )}
              {pt === "P6" && (
                <>
                  <NumRow label="B1 计划发车 (A 图定后 +m)" value={draft.plannedPhase ?? 2} min={1.5} max={8} step={0.5} onChange={(v) => onUpdateDraft({ plannedPhase: v })} />
                  <NumRow label="最大等候上限 (m)" value={draft.holdCap ?? 2} min={0} max={6} step={0.5} onChange={(v) => onUpdateDraft({ holdCap: v })} />
                  {/* Live P6 Trade-off Breakdown right next to the control so user sees WHY cost rises then falls! */}
                  <div className="space-y-1 rounded border border-[#dce6e0] bg-[#f8faf9] p-2 text-[10.5px] tabular-nums">
                    <div className="flex items-center justify-between font-semibold text-[#172822]">
                      <span>六情景加权构成</span>
                      <span className="font-mono text-[#124f40]">
                        接续率 {((evalOut.catchProbability ?? 0) * 100).toFixed(0)}%
                      </span>
                    </div>
                    {evalOut.groups.map((g, gi) => (
                      <div key={gi} className="flex items-center justify-between text-[#4b6158]">
                        <span className="truncate">{g.name}</span>
                        <span className="font-mono font-semibold text-[#172822]">
                          {g.meanGeneralized.toFixed(2)} ({(g.share * 100).toFixed(0)}%)
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
              {pt === "P7" && (
                <>
                  <label className="flex items-center justify-between text-[11px]">
                    <span className="text-[#4b6158]">双向耦合校核</span>
                    <input type="checkbox" checked={Boolean(draft.p7Bidirectional)} onChange={(e) => onUpdateDraft({ p7Bidirectional: e.target.checked })} className="h-3.5 w-3.5 accent-[#124f40]" />
                  </label>
                  <NumRow label="快车偏移 (m)" value={draft.expressOffset ?? 0} min={0} max={(draft.cyclePeriod ?? 20) - 0.5} step={0.5} onChange={(v) => onUpdateDraft({ expressOffset: v })} />
                  <div className={`space-y-2 rounded p-1.5 transition ${highlightBoundary ? "bg-amber-50 ring-2 ring-amber-500" : ""}`}>
                    <NumRow label="小站最大等车上限 [边界] (m)" value={draft.maxLocalWait ?? 12} min={6} max={20} step={1} onChange={(v) => onUpdateDraft({ maxLocalWait: v })} />
                    <NumRow label="最大车底上限 [边界] (列)" value={draft.fleetMaxOverride ?? scenario.service_plan.fleet?.max_trains ?? 22} min={12} max={32} step={1} onChange={(v) => onUpdateDraft({ fleetMaxOverride: v })} />
                  </div>
                </>
              )}
              {(pt === "P0" || pt === "P1") && (
                <div className="space-y-2 text-[11px] text-[#4b6158]">
                  <div>
                    共 {(draft.departures ?? []).length} 班（{evalOut.cycleOrHorizon} 分钟窗口，平均 {evalOut.maxTph.toFixed(1)} 班/h）；可在运行图拖动单班圆点，或在「数据表」逐班编辑。
                  </div>
                  <button
                    type="button"
                    onClick={() => onTabChange("solver")}
                    className="inline-flex w-full items-center justify-center gap-1 rounded border border-[#124f40]/40 bg-[#edf6f1] px-2 py-1 text-[11px] font-semibold text-[#124f40] hover:bg-[#dff0e7]"
                  >
                    <Sparkles className="h-3 w-3" />
                    去求解器自动优化排班 →
                  </button>
                </div>
              )}
            </div>

            {/* L3 Accordion: ObjectiveProfile */}
            <div className="rounded-lg border border-[#e5ece8]">
              <button
                type="button"
                onClick={() => setOpenObjBox((v) => !v)}
                className="flex w-full items-center justify-between px-2.5 py-2 text-[11px] font-bold text-[#172822]"
              >
                <span>目标配置档</span>
                {openObjBox ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </button>
              {openObjBox && (
                <div className="space-y-2 border-t border-[#e5ece8] p-2.5">
                  <div className="grid grid-cols-2 gap-1">
                    {OBJ_PRESETS.map((pr) => (
                      <button
                        key={pr.id}
                        type="button"
                        onClick={() => onUpdateObjectiveProfile({ id: pr.id, ...pr.profile })}
                        className={`rounded border py-1 text-[10.5px] font-semibold ${
                          objectiveProfile.id === pr.id
                            ? "border-[#124f40] bg-[#e9f2ec] text-[#124f40]"
                            : "border-[#dce6e0] bg-white text-[#4b6158]"
                        }`}
                      >
                        {pr.label}
                      </button>
                    ))}
                  </div>
                  <label className="block text-[10.5px]">
                    <span className="text-[#4b6158]">主优化目标</span>
                    <select
                      value={objectiveProfile.primary_mode}
                      onChange={(e) => onUpdateObjectiveProfile({ id: "custom", primary_mode: e.target.value as ObjectiveProfile["primary_mode"] })}
                      className="mt-0.5 w-full rounded border border-[#ccd8d1] bg-white px-1.5 py-1 text-[11px]"
                    >
                      <option value="min_generalized_time">最小化加权广义时间</option>
                      <option value="min_max_fairness">公平优先（最差群体等待最小）</option>
                      <option value="min_fleet_under_los">满足服务水平下最小车底</option>
                      <option value="p5_last_train_utility">末班综合净效用</option>
                      <option value="p6_risk_aware">晚点期望与尾部风险</option>
                    </select>
                  </label>
                  <NumRow
                    label="候车时间权重（相对乘车）"
                    value={objectiveProfile.weights.wait}
                    min={0.5}
                    max={4.0}
                    step={0.1}
                    onChange={(v) => onUpdateObjectiveProfile({ id: "custom", weights: { ...objectiveProfile.weights, wait: v } })}
                  />
                  <NumRow
                    label="换乘附加惩罚 (min)"
                    value={objectiveProfile.weights.transfer_penalty}
                    min={0}
                    max={8}
                    step={0.5}
                    onChange={(v) => onUpdateObjectiveProfile({ id: "custom", weights: { ...objectiveProfile.weights, transfer_penalty: v } })}
                  />
                  <NumRow
                    label="车底边际成本权重"
                    value={objectiveProfile.penalties.fleet_shadow_cost}
                    min={0}
                    max={1.0}
                    step={0.05}
                    onChange={(v) => onUpdateObjectiveProfile({ id: "custom", penalties: { ...objectiveProfile.penalties, fleet_shadow_cost: v } })}
                  />
                  <NumRow
                    label="发车不均惩罚系数"
                    value={objectiveProfile.penalties.cv_uniformity_penalty}
                    min={0}
                    max={5.0}
                    step={0.25}
                    onChange={(v) => onUpdateObjectiveProfile({ id: "custom", penalties: { ...objectiveProfile.penalties, cv_uniformity_penalty: v } })}
                  />
                </div>
              )}
            </div>

            {/* L3 Accordion: Behavior Overlay B & Fleet Pool */}
            <div className="rounded-lg border border-[#e5ece8]">
              <button
                type="button"
                onClick={() => setOpenBehBox((v) => !v)}
                className="flex w-full items-center justify-between px-2.5 py-2 text-[11px] font-bold text-[#172822]"
              >
                <span>乘客行为与车底套跑规则</span>
                {openBehBox ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </button>
              {openBehBox && (
                <div className="space-y-2 border-t border-[#e5ece8] p-2.5 text-[11px]">
                  <label className="flex items-center justify-between">
                    <span className="text-[#4b6158]">按时刻表混合到达</span>
                    <input type="checkbox" checked={draft.arrivalMode === "mixture"} onChange={(e) => onUpdateDraft({ arrivalMode: e.target.checked ? "mixture" : "uniform" })} className="h-3.5 w-3.5 accent-[#124f40]" />
                  </label>
                  <label className="flex items-center justify-between">
                    <span className="text-[#4b6158]">允许中途换乘择路</span>
                    <input type="checkbox" checked={draft.allowBranchTransfer} onChange={(e) => onUpdateDraft({ allowBranchTransfer: e.target.checked })} className="h-3.5 w-3.5 accent-[#124f40]" />
                  </label>
                  <label className="flex items-center justify-between">
                    <span className="text-[#4b6158]">始发端点车底共池</span>
                    <input type="checkbox" checked={draft.sharedPool} onChange={(e) => onUpdateDraft({ sharedPool: e.target.checked })} className="h-3.5 w-3.5 accent-[#124f40]" />
                  </label>
                </div>
              )}
            </div>
          </>
        )}

        {/* TAB 2: LOCKS */}
        {activeTab === "locks" && (
          <div className="space-y-3">
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] font-semibold text-[#4b6158]">
                <span>快捷作用域</span>
                <button type="button" onClick={onClearLocks} className="text-[10.5px] text-[#1d5e8a] hover:underline">
                  清空全部锁
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    ["polish_timing", "仅精调时刻"],
                    ["optimize_sequence", "固定频率优次序"],
                    ["custom_locks", "自定义锁"],
                    ["global_explore", "全局探索"],
                  ] as const
                ).map(([sc, lbl]) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => onSetSolveScope(sc)}
                    className={`rounded border py-1 text-[11px] font-semibold ${
                      solveScope === sc
                        ? "border-[#124f40] bg-[#124f40] text-white"
                        : "border-[#ccd8d1] bg-white text-[#172822] hover:bg-[#f4f6f4]"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              {lockItems.map((it) => {
                const cur = locks[it.key];
                const isPinned = cur?.mode === "pinned";
                const valDisp = it.draftKey ? draft[it.draftKey] : undefined;
                return (
                  <div key={it.key} className="flex items-center justify-between gap-2 rounded border border-[#e5ece8] bg-[#fafcfb] px-2 py-1.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-[#e5ece8] px-1 text-[9.5px] font-semibold text-[#172822]">{it.layer}</span>
                        <span className="truncate font-medium text-[#172822]">{it.label}</span>
                      </div>
                      {valDisp !== undefined && (
                        <div className="mt-0.5 truncate font-mono text-[10px] text-[#4b6158] tabular-nums">
                          当前值:{" "}
                          {it.key === "k_full" || it.key === "k_short"
                            ? `${valDisp} 班/周期 (${((60 * Number(valDisp)) / Math.max(1, draft.cyclePeriod ?? 12)).toFixed(1)} 列/h)`
                            : it.key === "cycle_period"
                              ? `${valDisp} min`
                              : it.key === "symmetric_departure"
                                ? valDisp
                                  ? "开启（对称）"
                                  : "关闭（独立）"
                                : it.key === "p7_bidirectional"
                                  ? valDisp
                                    ? "双向协同耦合"
                                    : "仅单向优化"
                                  : typeof valDisp === "boolean"
                                    ? valDisp
                                      ? "已开启"
                                      : "未开启"
                                    : fmtDiffVal(valDisp)}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleLockItem(it.key, it.draftKey)}
                      className={`inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] font-semibold ${
                        isPinned
                          ? "border-[#172822] bg-[#e5ece8] text-[#172822]"
                          : "border-dashed border-[#94a3b8] bg-white text-[#4b6158]"
                      }`}
                    >
                      {isPinned ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                      {isPinned ? "锁定" : "自由"}
                    </button>
                  </div>
                );
              })}

              {/* Any slot_* pins created from TaktRailComposer */}
              {Object.entries(locks)
                .filter(([k, v]) => k.startsWith("slot_") && v.mode === "pinned")
                .map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between rounded border border-[#172822]/40 bg-[#f2f6f4] px-2 py-1 text-[11px]">
                    <span className="font-mono font-semibold">
                      班次锁定 {k.replace("slot_", "#")} = {String(v.value)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onSetLock(k, { mode: "free" })}
                      className="rounded border border-[#ccd8d1] bg-white px-1.5 py-0.5 text-[10px] text-[#4b6158]"
                    >
                      解锁
                    </button>
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* TAB 3: SOLVER & NON-DESTRUCTIVE STAGING POOL */}
        {activeTab === "solver" && (
          <div className="space-y-3">
            <div className="space-y-2 rounded-lg border border-[#dce6e0] bg-[#f8faf9] p-2.5">
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    ["local_polish", "局部精调"],
                    ["diverse_topk", "Top-K"],
                    ["pareto_frontier", "帕累托"],
                    ["global_explore", "全局探索"],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onSetSolveMode(m)}
                    className={`rounded py-1 text-[10.5px] font-semibold ${
                      solveMode === m ? "bg-[#124f40] text-white" : "border border-[#ccd8d1] bg-white text-[#172822]"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <label className="flex items-center gap-1">
                  <span className="text-[#4b6158]">候选数 K</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={solveTopK}
                    onChange={(e) => onSetSolveTopK(Number(e.target.value))}
                    className="w-12 rounded border border-[#ccd8d1] bg-white px-1 py-0.5 text-right font-mono"
                  />
                </label>
                {activeTask?.kind === "solve" ? (
                  <button
                    type="button"
                    onClick={onCancelTask}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-[#b91c1c] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-red-800"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    取消 ({activeTask.pct.toFixed(0)}%)
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(activeTask)}
                    onClick={onStartSolve}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-[#124f40] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#0d3c30] disabled:opacity-45"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    运行求解
                  </button>
                )}
              </div>
              {activeTask && (
                <div className="space-y-1 pt-1">
                  <div className="flex justify-between gap-2 text-[10.5px] text-[#1d5e8a]">
                    <span className="truncate" title={activeTask.message}>{activeTask.message}</span>
                    <span className="shrink-0 font-mono tabular-nums">
                      {Math.max(liveElapsedSec, activeTask.elapsedMs / 1000).toFixed(1)}s
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#dbe9f3]">
                    <div className="h-full bg-[#1d5e8a] transition-all" style={{ width: `${Math.min(100, activeTask.pct)}%` }} />
                  </div>
                </div>
              )}
            </div>

            {(taskError || adoptMsg || lastSolveNotice) && (
              <div
                role={taskError || adoptMsg?.isErr ? "alert" : "status"}
                className={`break-words rounded border px-2.5 py-2 text-xs leading-relaxed ${
                  taskError || adoptMsg?.isErr
                    ? "border-red-300 bg-red-50 text-red-900"
                    : "border-[#cce2d6] bg-[#f2f9f5] text-[#124f40]"
                }`}
              >
                {taskError ?? adoptMsg?.text ?? lastSolveNotice}
              </div>
            )}

            {/* Stale revision notice (review-5.md Rule 3) */}
            {isStaleResult && (
              <div className="flex items-center gap-1.5 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10.5px] text-amber-900">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>当前草稿在求解后已修改，采纳前将自动按最新草稿重校。</span>
              </div>
            )}

            {/* 1-Lock Relaxation bar when infeasible_proven */}
            {solveResult?.status === "infeasible_proven" && solveResult.infeasibility_report && (
              <div className="space-y-2 rounded-lg border border-red-300 bg-red-50/70 p-2.5">
                <div className="font-bold text-red-800">
                  ■ 已证实不可行 · 冲突核: {solveResult.infeasibility_report.conflict_core.join(", ") || "约束冲突"}
                </div>
                <div className="space-y-1.5">
                  {solveResult.infeasibility_report.suggestions.map((s, i) => (
                    <div key={i} className="flex items-center justify-between gap-2 rounded border border-red-200 bg-white px-2 py-1.5 text-[11px]">
                      <div className="min-w-0">
                        <div className="font-semibold text-[#172822]">{s.label}</div>
                        <div className="font-mono text-[10px] text-[#4b6158]">预计主指标 ≈ {s.estimated_primary.toFixed(2)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onApply1LockRelaxation(s)}
                        className="shrink-0 rounded bg-[#1d5e8a] px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-[#16496b]"
                      >
                        松弛重算
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Mini Pareto Scatter */}
            {solveResult && solveResult.candidates.length >= 2 && (
              <div className="rounded border border-[#e5ece8] bg-white p-1">
                <div className="px-1 text-[10px] font-semibold text-[#4b6158]">前沿分布（点选定位候选）</div>
                <div ref={paretoChartRef} className="h-28 w-full" />
              </div>
            )}

            {/* Staging Pool List */}
            {solveResult && solveResult.candidates.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-[#172822]">候选解池 ({solveResult.candidates.length})</span>
                  <select
                    aria-label="候选排序"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as any)}
                    className="rounded border border-[#ccd8d1] bg-white px-1 py-0.5 text-[10.5px]"
                  >
                    <option value="rank">按目标排序</option>
                    <option value="fleet">按车底最少</option>
                    <option value="worst">按最差等车</option>
                    <option value="cv">按均匀度 CV</option>
                  </select>
                </div>

                {sortedCandidates.map((cand: CandidateSolution) => {
                  const isPinned = pinnedCandidateId === cand.candidate_id;
                  const isPreview = previewCandidateId === cand.candidate_id;
                  const crosses = cand.crosses_locks && cand.crosses_locks.length > 0;
                  const deltaPrimary = cand.diff_vs_working?.metric_deltas?.primary_value;
                  const deltaFleet = cand.diff_vs_working?.metric_deltas?.fleet_active;
                  return (
                    <div
                      key={cand.candidate_id}
                      onMouseEnter={() => onPreviewCandidate(cand.candidate_id)}
                      onMouseLeave={() => onPreviewCandidate(null)}
                      className={`rounded-lg border p-2 transition ${
                        isPinned
                          ? "border-[#1d5e8a] bg-[#f4f9fc]"
                          : isPreview
                            ? "border-[#124f40]/50 bg-[#fafcfb]"
                            : "border-[#dce6e0] bg-white"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => onPinCandidate(isPinned ? null : cand.candidate_id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1 font-mono text-[11.5px] font-bold text-[#172822] tabular-nums">
                            <span className="text-[#124f40]">#{cand.rank}</span>
                            <span>{cand.metrics.primary_value.toFixed(2)}</span>
                            {deltaPrimary !== undefined && Math.abs(deltaPrimary) > 0.005 && (
                              <span className={deltaPrimary < 0 ? "text-[#15803d]" : "text-[#b45309]"}>
                                ({deltaPrimary > 0 ? "+" : ""}
                                {deltaPrimary.toFixed(2)})
                              </span>
                            )}
                            <span className="ml-auto text-[10.5px] text-[#4b6158]">
                              {cand.metrics.fleet_active}列
                              {deltaFleet ? `(${deltaFleet > 0 ? "+" : ""}${deltaFleet})` : ""}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate text-[10.5px] text-[#4b6158]">
                            {cand.label}
                            {pt === "P3" && cand.draft.cyclePeriod && cand.draft.kFull ? (
                              <span className="ml-1 font-mono text-[10px] text-[#1d5e8a]">
                                · 外围 {((60 * Number(cand.draft.kFull)) / Math.max(1, Number(cand.draft.cyclePeriod))).toFixed(1)}列/h
                              </span>
                            ) : null}
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-pressed={isPinned}
                          onClick={() => onPinCandidate(isPinned ? null : cand.candidate_id)}
                          title="键盘或点击切换运行图对比线与变动明细"
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                            isPinned ? "border-[#1d5e8a] bg-[#1d5e8a] text-white" : "border-[#ccd8d1] bg-white text-[#4b6158]"
                          }`}
                        >
                          <Eye className="inline h-3 w-3" /> 对比线
                        </button>
                      </div>

                      {crosses && (
                        <div className="mt-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                          跨锁候选（跨越：{cand.crosses_locks.join(", ")}）· 推荐另存为变体
                        </div>
                      )}

                      {/* Expanded two-section Diff + explicit commit buttons */}
                      {isPinned && cand.diff_vs_working && (
                        <div className="mt-2 space-y-2 border-t border-[#dbe9f3] pt-2 text-[10.5px]">
                          <div>
                            <div className="mb-0.5 font-semibold text-[#172822]">
                              变动变量 ({cand.diff_vs_working.changed_vars.length})
                              {cand.diff_vs_working.locked_vars_verified.length > 0 && (
                                <span className="ml-1 font-normal text-[#15803d]">
                                  · 🔒 {cand.diff_vs_working.locked_vars_verified.length} 项锁 0 变动
                                </span>
                              )}
                            </div>
                            <div className="space-y-0.5 font-mono text-[10px] text-[#4b6158]">
                              {cand.diff_vs_working.changed_vars.slice(0, 5).map((cv) => (
                                <div key={cv.key} className="flex justify-between gap-1">
                                  <span className="truncate">[{cv.layer}] {DIFF_VAR_LABELS[cv.key] ?? cv.key}</span>
                                  <span className="shrink-0 text-[#172822]">
                                    {fmtDiffVal(cv.before)} → {fmtDiffVal(cv.after)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>

                          {cand.diff_vs_working.group_deltas.length > 0 && (
                            <div>
                              <div className="mb-0.5 font-semibold text-[#172822]">分群损益</div>
                              <div className="space-y-0.5 font-mono text-[10px] tabular-nums">
                                {cand.diff_vs_working.group_deltas.map((gd) => (
                                  <div key={gd.group} className="flex items-center justify-between gap-1">
                                    <span className="truncate text-[#4b6158]">{DIFF_GROUP_LABELS[gd.group] ?? gd.group}</span>
                                    <span
                                      className={
                                        gd.impact === "improved"
                                          ? "font-semibold text-[#15803d]"
                                          : gd.impact === "worsened"
                                            ? "font-semibold text-[#b45309]"
                                            : "text-[#4b6158]"
                                      }
                                    >
                                      {gd.after.toFixed(2)} ({gd.delta >= 0 ? "+" : ""}
                                      {gd.delta.toFixed(2)}) {gd.impact === "worsened" ? "▲ 受损" : gd.impact === "improved" ? "●" : ""}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {(() => {
                            const timingCompat = checkCandidateTimingCompat(scenario, draft, cand);
                            return (
                              <>
                                {!timingCompat.ok && (
                                  <div className="rounded bg-[#f4f6f4] px-1.5 py-0.5 text-[9.5px] text-[#4b6158]">
                                    仅采纳时刻不可用：{timingCompat.reason}
                                  </div>
                                )}
                                <div className="flex flex-wrap gap-1 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const r = onAdoptAll(cand.candidate_id);
                                      if (!r.ok) {
                                        setAdoptMsg({ text: r.error ?? "采纳失败：存在冲突，已保留原草稿。", isErr: true });
                                      } else {
                                        setAdoptMsg(r.warning ? { text: r.warning } : null);
                                      }
                                    }}
                                    className={`inline-flex min-w-[78px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded px-1.5 py-1 text-[11px] font-semibold leading-normal ${
                                      crosses
                                        ? "border border-[#ccd8d1] bg-white text-[#172822] hover:bg-[#f4f6f4]"
                                        : "bg-[#124f40] text-white hover:bg-[#0d3c30]"
                                    }`}
                                  >
                                    <Check className="h-3 w-3 shrink-0" /> 采纳全部
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!timingCompat.ok}
                                    title={timingCompat.ok ? "仅将本候选的时刻与折返参数合并至当前结构" : timingCompat.reason}
                                    onClick={() => {
                                      const r = onAdoptTiming(cand.candidate_id);
                                      setAdoptMsg(r.ok ? null : { text: r.error ?? "不兼容", isErr: true });
                                    }}
                                    className="min-w-[76px] flex-1 whitespace-nowrap rounded border border-[#ccd8d1] bg-white px-1.5 py-1 text-[11px] font-semibold leading-normal text-[#172822] hover:bg-[#f4f6f4] disabled:cursor-not-allowed disabled:opacity-45"
                                  >
                                    仅采纳时刻
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onSaveAsVariant(cand.candidate_id);
                                      setAdoptMsg(null);
                                    }}
                                    className={`inline-flex min-w-[78px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded px-1.5 py-1 text-[11px] font-semibold leading-normal ${
                                      crosses
                                        ? "bg-[#1d5e8a] text-white hover:bg-[#16496b]"
                                        : "border border-[#1d5e8a] bg-[#eef5fa] text-[#1d5e8a] hover:bg-[#dfedf7]"
                                    }`}
                                  >
                                    <GitBranch className="h-3 w-3 shrink-0" /> 另存变体
                                  </button>
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};

const NumRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step, onChange }) => (
  <div className="space-y-0.5">
    <div className="flex items-center justify-between gap-2 text-[11px]">
      <span className="truncate text-[#4b6158]">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number(value.toFixed(step < 0.5 ? 2 : 1))}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n)));
        }}
        className="w-16 rounded border border-[#ccd8d1] px-1 py-0.5 text-right font-mono text-[11px] font-semibold text-[#124f40] tabular-nums"
      />
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={Math.max(min, Math.min(max, value))}
      onChange={(e) => onChange(Number(e.target.value))}
      className="h-1.5 w-full cursor-pointer accent-[#124f40]"
    />
  </div>
);
