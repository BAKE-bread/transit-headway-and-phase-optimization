import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Play,
  Pause,
  RotateCcw,
  FolderOpen,
  Save,
  Download,
  GitBranch,
  Layers,
  ListChecks,
  Columns2,
  PanelLeft,
  PanelRight,
  PanelBottom,
  Maximize2,
  Minimize2,
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Trash2,
  X,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { bridge } from "../bridge/client";
import { useAppStore } from "../store/useAppStore";
import { SCENARIO_META } from "../components/ScenarioSidebar";
import { SchematicView } from "../views/SchematicView";
import { OperatingDiagramView } from "../views/OperatingDiagramView";
import { ClockAndStripView } from "../views/ClockAndStripView";
import { TaktRailComposer } from "./TaktRailComposer";
import { RightInspectorPane } from "./RightInspectorPane";
import { DataTableEditorView } from "./DataTableEditorView";
import { VariantCompareView } from "./VariantCompareView";
import { RotationInspectorView } from "./RotationInspectorView";
import { ParametricLabView } from "./ParametricLabView";
import type { DraftControls } from "../evaluator/types";

const LazySpaceTimeCube = React.lazy(() => import("../views/SpaceTimeCubeView"));

type MainMode = "diagram" | "table" | "compare" | "rotation" | "lab" | "cube3d";
type BottomTab = "takt" | "clock" | "audit" | "groups" | "tasks";
type RailSection = "variants" | "scenarios" | "export";

function parseAuditCoord(reason: string, fallbackStation: string): { station: string; timeMin: number } {
  const stMatch = reason.match(/S\d+/);
  const tMatch = reason.match(/(\d+(?:\.\d+)?)\s*m/);
  return {
    station: stMatch ? stMatch[0] : fallbackStation,
    timeMin: tMatch ? Number(tMatch[1]) : 0,
  };
}

function fmtMmSs(tMin: number): string {
  const totalSec = Math.max(0, Math.round(tMin * 60));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const ProWorkbenchShell: React.FC = () => {
  const st = useAppStore();
  const pt = st.scenario.meta.problem_type;
  const supportsTakt = ["P3", "P4", "P7"].includes(pt);
  const supportsClock = ["P2", "P3", "P4", "P6", "P7"].includes(pt);
  const supports3D = ["P2", "P4", "P5"].includes(pt);

  // Viewport & main-stage responsive measurements
  const [viewportW, setViewportW] = useState<number>(() => (typeof window !== "undefined" ? window.innerWidth : 1440));
  const [leftOpen, setLeftOpen] = useState<boolean>(() => (typeof window !== "undefined" ? window.innerWidth >= 1360 : true));
  const [rightOpen, setRightOpen] = useState<boolean>(true);
  const [railSection, setRailSection] = useState<RailSection>("variants");
  const [inspectorTab, setInspectorTab] = useState<"props" | "locks" | "solver">("props");
  const [mainMode, setMainMode] = useState<MainMode>("diagram");
  const [splitSecondary, setSplitSecondary] = useState<Exclude<MainMode, "diagram" | "cube3d">>("table");
  const [splitMode, setSplitMode] = useState<boolean>(false);
  const [showSchematic, setShowSchematic] = useState<boolean>(false);
  const [bottomOpen, setBottomOpen] = useState<boolean>(supportsTakt);
  const [bottomMax, setBottomMax] = useState<boolean>(false);
  const [bottomHeight, setBottomHeight] = useState<number>(244);
  const [bottomTab, setBottomTab] = useState<BottomTab>(supportsTakt ? "takt" : "audit");
  const [cursorCoord, setCursorCoord] = useState<{ station: string; timeMin: number } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState<string>("");
  const [exportFormats, setExportFormats] = useState<string[]>(["timetable.csv", "rotations.csv", "comparison_report.md"]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [mainStageWidth, setMainStageWidth] = useState<number>(960);

  // Track window width
  useEffect(() => {
    const onResize = () => setViewportW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Measure actual main stage width for width-driven split screen (>= 1120px)
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setMainStageWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    setMainStageWidth(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);

  const canSplit = mainStageWidth >= 1120;
  const activeSplit = splitMode && canSplit;

  // Auto-open Takt-Rail bottom dock on P3/P4/P7, collapse on other scenarios
  useEffect(() => {
    if (["P3", "P4", "P7"].includes(pt)) {
      setBottomOpen(true);
      setBottomTab("takt");
    } else {
      setBottomOpen(false);
      setBottomTab(supportsClock ? "clock" : "audit");
    }
    if (mainMode === "cube3d" && !supports3D) setMainMode("diagram");
  }, [st.scenarioId, pt]);

  // Fetch lab parameters when entering Lab mode
  useEffect(() => {
    if (mainMode === "lab" || (activeSplit && splitSecondary === "lab")) {
      st.fetchLabParameters();
    }
  }, [mainMode, activeSplit, splitSecondary, st.scenarioId]);

  // Auto-switch right inspector to Solver tab when a solve completes
  useEffect(() => {
    if (st.solveResult) {
      setRightOpen(true);
      setInspectorTab("solver");
    }
  }, [st.solveResult]);

  // Workbench keyboard shortcuts: Ctrl+B, Ctrl+J, Shift+Ctrl+J, Ctrl+I, S
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (st.showLawsModal || st.showCompareModal) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const isEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(target?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "b") {
          e.preventDefault();
          setLeftOpen((v) => !v);
          return;
        }
        if (k === "j") {
          e.preventDefault();
          if (e.shiftKey) {
            setBottomOpen(true);
            setBottomMax((v) => !v);
          } else {
            setBottomMax(false);
            setBottomOpen((v) => !v);
          }
          return;
        }
        if (k === "i") {
          e.preventDefault();
          setRightOpen((v) => !v);
          return;
        }
      }
      if (!isEditable && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        setShowSchematic((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [st.showLawsModal, st.showCompareModal]);

  // Listen to additional desktop menu events (open .topt dir / export deliverables)
  useEffect(() => {
    const onOpenDir = () => useAppStore.getState().openNativeProject({ mode: "dir" });
    const onSaveDir = () => useAppStore.getState().saveNativeProject({ mode: "dir" });
    const onExport = () => useAppStore.getState().exportDeliverables(exportFormats);
    window.addEventListener("desktop-menu-open-dir", onOpenDir);
    window.addEventListener("desktop-menu-save-dir", onSaveDir);
    window.addEventListener("desktop-menu-export", onExport);
    return () => {
      window.removeEventListener("desktop-menu-open-dir", onOpenDir);
      window.removeEventListener("desktop-menu-save-dir", onSaveDir);
      window.removeEventListener("desktop-menu-export", onExport);
    };
  }, [exportFormats]);

  // Compute Ghost overlay train runs from active preview candidate OR explicit previewGhostDraft
  const ghostInfo = useMemo(() => {
    let ghostDraft: DraftControls | null = st.previewGhostDraft;
    let label = "预演方案";
    if (!ghostDraft && st.solveResult) {
      const targetId = st.previewCandidateId ?? st.pinnedCandidateId;
      if (targetId) {
        const cand = st.solveResult.candidates.find((c) => c.candidate_id === targetId);
        if (cand) {
          ghostDraft = { ...st.draft, ...cand.draft };
          label = `候选 ${cand.candidate_id}`;
        }
      }
    }
    if (!ghostDraft) return null;
    const out = bridge.evalSync(st.scenario, ghostDraft);
    return { runs: out.trainRuns, label, metric: out.primaryMetricValue, feasible: out.feasible };
  }, [st.previewGhostDraft, st.previewCandidateId, st.pinnedCandidateId, st.solveResult, st.scenario, st.draft]);

  // Compute Baseline Diff Reference Layer runs when toggled on
  const diffRefRuns = useMemo(() => {
    if (!st.showDiffRefLayer) return undefined;
    const baseVar = st.variants.find((v) => v.id === st.baselineVariantId);
    if (!baseVar || baseVar.id === st.activeVariantId) {
      return st.baselineOutput.trainRuns;
    }
    return bridge.evalSync(baseVar.scenario, baseVar.draft).trainRuns;
  }, [st.showDiffRefLayer, st.variants, st.baselineVariantId, st.activeVariantId, st.baselineOutput]);

  // Audit rows combining feasibility conflicts & turnaround buffer warnings
  const auditRows = useMemo(() => {
    const fallbackSt = st.scenario.infrastructure.stations[0]?.id ?? "S0";
    const rows: {
      severity: "error" | "warn";
      code: string;
      station: string;
      timeMin: number;
      text: string;
    }[] = [];
    st.evalOutput.infeasibilityReasons.forEach((reason, idx) => {
      const { station, timeMin } = parseAuditCoord(reason, fallbackSt);
      rows.push({
        severity: "error",
        code: `C${String(idx + 1).padStart(2, "0")}`,
        station,
        timeMin,
        text: reason,
      });
    });
    (st.rotationResult?.min_buffer_warnings ?? []).forEach((w, idx) => {
      rows.push({
        severity: "warn",
        code: w.code || `R${String(idx + 1).padStart(2, "0")}`,
        station: w.station,
        timeMin: 0,
        text: w.message,
      });
    });
    return rows;
  }, [st.evalOutput.infeasibilityReasons, st.rotationResult, st.scenario.infrastructure.stations]);

  const activeVariant = st.variants.find((v) => v.id === st.activeVariantId);
  const aliveVariants = st.variants.filter((v) => !v.archived);
  const rightPaneWidth = viewportW < 1360 ? 310 : 340;
  const conflictCount = st.evalOutput.infeasibilityReasons.length;

  // Bottom dock vertical resize drag handler
  const startBottomResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = bottomHeight;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(150, Math.min(520, startH + (startY - ev.clientY)));
      setBottomHeight(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const renderDiagramPane = () => {
    if (pt === "P6") {
      return (
        <div className="h-full overflow-auto p-2.5">
          <ClockAndStripView
            scenario={st.scenario}
            draft={st.draft}
            evalOut={st.evalOutput}
            simTime={st.simTime}
            p6ActiveIdx={st.p6ActiveScenarioIdx}
            onSelectP6Scenario={st.setP6ActiveScenarioIdx}
            playing={st.playing}
            onTogglePlaying={st.togglePlaying}
            onSeekTime={st.setSimTime}
            onPauseForScrub={() => st.setPlaying(false)}
            onDraftChange={st.updateDraft}
            onCommitHistory={st.commitHistorySnapshot}
          />
        </div>
      );
    }
    return (
      <div className="relative h-full overflow-auto p-2">
        {/* Compact Workbench Diagram Overlay Controls */}
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={st.showDiffRefLayer}
              onClick={() => st.setShowDiffRefLayer(!st.showDiffRefLayer)}
              className={`rounded border px-2 py-0.5 font-medium transition ${
                st.showDiffRefLayer
                  ? "border-[#1d5e8a] bg-[#eef5fa] text-[#1d5e8a]"
                  : "border-[#ccd8d1] bg-white text-[#4b6158] hover:bg-[#f4f6f4]"
              }`}
            >
              基准对照层 Δ
            </button>
            {ghostInfo && (
              <span className="inline-flex items-center gap-1.5 rounded border border-[#1d5e8a]/40 bg-[#eef5fa] px-2 py-0.5 font-mono text-[#1d5e8a] tabular-nums">
                叠影：{ghostInfo.label} ({ghostInfo.metric.toFixed(2)})
                <button
                  type="button"
                  aria-label="清除叠影"
                  onClick={() => {
                    st.setPreviewGhostDraft(null);
                    st.setPreviewCandidate(null);
                    st.setPinnedCandidate(null);
                  }}
                  className="rounded p-0.5 hover:bg-[#dbeaf5]"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {st.focusedAudit && (
              <span className="inline-flex items-center gap-1.5 rounded border border-red-300 bg-red-50 px-2 py-0.5 font-mono text-red-800 tabular-nums">
                定位：{st.focusedAudit.station} · {st.focusedAudit.timeMin.toFixed(1)}m
                <button
                  type="button"
                  aria-label="清除定位"
                  onClick={() => st.setFocusedAudit(null)}
                  className="rounded p-0.5 hover:bg-red-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>
          <span className="text-[11px] text-[#4b6158] tabular-nums">
            {SCENARIO_META[st.scenarioId]?.title ?? st.scenario.meta.id}
          </span>
        </div>

        <OperatingDiagramView
          scenario={st.scenario}
          draft={st.draft}
          evalOut={st.evalOutput}
          simTime={st.simTime}
          onDraftChange={st.updateDraft}
          onCommitHistory={st.commitHistorySnapshot}
          ghostRuns={ghostInfo?.runs}
          diffRefRuns={diffRefRuns}
          focusedCoord={st.focusedAudit}
          workbenchMode={true}
          onCursorMove={setCursorCoord}
        />
      </div>
    );
  };

  const renderSecondaryMode = (mode: MainMode) => {
    if (mode === "table") {
      return (
        <DataTableEditorView
          scenario={st.scenario}
          draft={st.draft}
          onUpdateScenario={st.updateScenarioData}
          onUpdateDraft={st.updateDraft}
        />
      );
    }
    if (mode === "compare") {
      return (
        <VariantCompareView
          variants={st.variants}
          activeVariantId={st.activeVariantId}
          baselineVariantId={st.baselineVariantId}
          compareVariantIds={st.compareVariantIds}
          simTime={st.simTime}
          onSwitchVariant={st.switchVariant}
          onSetBaseline={st.setBaselineVariant}
          onUpdateDraft={st.updateDraft}
        />
      );
    }
    if (mode === "rotation") {
      return (
        <RotationInspectorView
          rotationResult={st.rotationResult}
          sharedPool={st.draft.sharedPool}
          onRefresh={st.refreshRotations}
          onJumpToStation={(station, timeMin, label) => {
            st.setFocusedAudit({ station, timeMin, label });
            setMainMode("diagram");
          }}
        />
      );
    }
    if (mode === "lab") {
      return (
        <ParametricLabView
          parameters={st.labParameters}
          default2D={st.labDefault2D}
          labResult={st.liveSweepResult}
          labHistory={st.labHistory}
          lastCheckpointPath={st.lastCheckpointPath}
          activeTask={st.activeTask}
          onStartExperiment={st.startLabExperiment}
          onResumeCheckpoint={st.resumeLabExperiment}
          onCancelTask={st.cancelActiveTask}
          onPreviewDraft={(d) => {
            st.setPreviewGhostDraft(d);
            if (d && !activeSplit) setMainMode("diagram");
          }}
          onSaveDraftAsVariant={(d, name) => {
            const newId = st.forkVariant(name);
            st.switchVariant(newId);
            st.updateDraft(d);
          }}
        />
      );
    }
    if (mode === "cube3d" && supports3D) {
      return (
        <div className="h-full overflow-auto p-3">
          <Suspense fallback={<div className="p-6 text-center text-xs text-[#4b6158]">加载三维时空图...</div>}>
            <LazySpaceTimeCube scenario={st.scenario} evalOut={st.evalOutput} />
          </Suspense>
        </div>
      );
    }
    return renderDiagramPane();
  };

  const modeTabs: { id: MainMode; label: string; visible: boolean }[] = [
    { id: "diagram", label: "运行图", visible: true },
    { id: "table", label: "数据表", visible: true },
    { id: "compare", label: "变体比选", visible: true },
    { id: "rotation", label: "周转链", visible: true },
    { id: "lab", label: "实验台", visible: true },
    { id: "cube3d", label: "3D", visible: supports3D },
  ];

  return (
    <div
      data-pro-workbench="true"
      className="flex h-screen w-screen flex-col overflow-hidden bg-[#f4f6f4] text-[#172822]"
    >
      {/* 1. Top Command & Telemetry Bar (36px) */}
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[#0d2a22] bg-[#12372e] px-2.5 text-xs text-white">
        {/* Left: Project / Variant + File & Undo Actions */}
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-bold tracking-tight text-white">
            {st.workspaceName}
          </span>
          <span className="hidden rounded border border-emerald-300/35 bg-emerald-400/15 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-100 sm:inline tabular-nums">
            {activeVariant?.name ?? "V0"} · r{st.draftRevision}
          </span>
          <div className="ml-1 flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => st.openNativeProject({ mode: "file" })}
              title="打开方案或 .topt 工程 (Ctrl+O)"
              className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-white/90 hover:bg-white/15"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">打开</span>
            </button>
            <button
              type="button"
              onClick={() => st.saveNativeProject({ mode: "file" })}
              title="保存工程 (Ctrl+S)"
              className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-white/90 hover:bg-white/15"
            >
              <Save className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">保存</span>
            </button>
            <button
              type="button"
              onClick={() => st.exportDeliverables(exportFormats)}
              title="导出 CSV / 对比报告交付物"
              className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-white/90 hover:bg-white/15"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden 2xl:inline">导出</span>
            </button>
            <button
              type="button"
              onClick={st.undoDraft}
              disabled={st.history.length === 0}
              title="撤销 (Ctrl+Z)"
              aria-label="撤销"
              className="rounded px-1.5 py-1 text-white/90 hover:bg-white/15 disabled:opacity-35"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Center: Primary View Mode Switcher */}
        <nav aria-label="工作台视图模式" className="flex items-center gap-0.5 rounded-md bg-black/20 p-0.5">
          {modeTabs
            .filter((m) => m.visible)
            .map((m) => {
              const active = activeSplit ? m.id === "diagram" || m.id === splitSecondary : mainMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    if (activeSplit && m.id !== "diagram" && m.id !== "cube3d") {
                      setSplitSecondary(m.id);
                    } else {
                      setMainMode(m.id);
                    }
                  }}
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                    active ? "bg-white text-[#12372e]" : "text-white/85 hover:bg-white/10"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
        </nav>

        {/* Right: Telemetry, Feasibility Jump, Playback, Split, Dock Toggles */}
        <div className="flex shrink-0 items-center gap-2 tabular-nums">
          <div className="hidden items-center gap-2 border-r border-white/20 pr-2 text-[11px] lg:flex">
            <span className="text-white/75">{st.evalOutput.primaryMetricLabel}</span>
            <span className="font-mono text-xs font-bold text-emerald-200">
              {st.evalOutput.primaryMetricValue.toFixed(2)}
            </span>
            <span className="text-white/70">
              {st.evalOutput.fleetActive}{pt === "P0" ? "班" : "列"}
              {st.evalOutput.fleetMax ? `/${st.evalOutput.fleetMax}` : ""}
            </span>
            <span className="hidden text-white/70 xl:inline">{st.evalOutput.maxTph.toFixed(1)}列/h</span>
          </div>

          <button
            type="button"
            onClick={() => {
              setBottomOpen(true);
              setBottomTab("audit");
            }}
            title="点击打开底部审计台"
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold ${
              st.evalOutput.feasible
                ? "bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30"
                : "bg-red-500/85 text-white hover:bg-red-500"
            }`}
          >
            {st.evalOutput.feasible ? (
              <>
                <CheckCircle2 className="h-3 w-3" />
                可行
              </>
            ) : (
              <>
                <AlertTriangle className="h-3 w-3" />
                冲突 {conflictCount}
              </>
            )}
          </button>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={st.togglePlaying}
              title="播放 / 暂停 (Space)"
              className="inline-flex items-center gap-1 rounded border border-white/25 bg-white/10 px-1.5 py-0.5 text-[11px] font-medium hover:bg-white/20"
            >
              {st.playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span>{st.speed}×</span>
            </button>
            <button
              type="button"
              disabled={!canSplit}
              onClick={() => setSplitMode((v) => !v)}
              title={canSplit ? "左右 50/50 分屏（运行图 + 辅助视图）" : `主画布宽度不足 1120px（当前 ${Math.round(mainStageWidth)}px），自动保持单屏`}
              className={`rounded p-1 transition disabled:cursor-not-allowed disabled:opacity-35 ${
                activeSplit ? "bg-white text-[#12372e]" : "text-white/85 hover:bg-white/15"
              }`}
              aria-label="切换左右分屏"
            >
              <Columns2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => st.setShowLawsModal(true)}
              title="通用调度规律 F1–F6"
              className="rounded p-1 text-white/85 hover:bg-white/15"
              aria-label="通用调度规律"
            >
              <BookOpen className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setLeftOpen((v) => !v)}
              title="切换左侧抽屉 (Ctrl+B)"
              className={`rounded p-1 ${leftOpen ? "bg-white/20 text-white" : "text-white/70 hover:bg-white/10"}`}
              aria-label="切换左侧抽屉"
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setBottomOpen((v) => !v)}
              title="切换底部工作台 (Ctrl+J)"
              className={`rounded p-1 ${bottomOpen ? "bg-white/20 text-white" : "text-white/70 hover:bg-white/10"}`}
              aria-label="切换底部工作台"
            >
              <PanelBottom className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setRightOpen((v) => !v)}
              title="切换右侧属性与求解器 (Ctrl+I)"
              className={`rounded p-1 ${rightOpen ? "bg-white/20 text-white" : "text-white/70 hover:bg-white/10"}`}
              aria-label="切换右侧检查器"
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* 2. Main 3-Pane Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 2A. Left Activity Rail (44px) */}
        <aside className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-[#ccd8d1] bg-[#ebf0ed] py-2">
          <button
            type="button"
            onClick={() => {
              if (leftOpen && railSection === "variants") setLeftOpen(false);
              else {
                setRailSection("variants");
                setLeftOpen(true);
              }
            }}
            title="方案变体树"
            aria-label="方案变体树"
            className={`flex h-8 w-8 items-center justify-center rounded-md transition ${
              leftOpen && railSection === "variants"
                ? "bg-[#124f40] text-white"
                : "text-[#4b6158] hover:bg-white/80"
            }`}
          >
            <GitBranch className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              if (leftOpen && railSection === "scenarios") setLeftOpen(false);
              else {
                setRailSection("scenarios");
                setLeftOpen(true);
              }
            }}
            title="内置场景库 (P0–P7)"
            aria-label="内置场景库"
            className={`flex h-8 w-8 items-center justify-center rounded-md transition ${
              leftOpen && railSection === "scenarios"
                ? "bg-[#124f40] text-white"
                : "text-[#4b6158] hover:bg-white/80"
            }`}
          >
            <Layers className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setRightOpen(true);
              setInspectorTab("solver");
            }}
            title="求解器与候选暂存池"
            aria-label="候选暂存池"
            className={`relative flex h-8 w-8 items-center justify-center rounded-md transition ${
              rightOpen && inspectorTab === "solver"
                ? "bg-[#1d5e8a] text-white"
                : "text-[#4b6158] hover:bg-white/80"
            }`}
          >
            <ListChecks className="h-4 w-4" />
            {(st.solveResult?.candidates.length ?? 0) > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[#1d5e8a] px-0.5 font-mono text-[9px] font-bold text-white">
                {st.solveResult!.candidates.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              if (leftOpen && railSection === "export") setLeftOpen(false);
              else {
                setRailSection("export");
                setLeftOpen(true);
              }
            }}
            title="工程持久化与交付导出"
            aria-label="工程与导出"
            className={`flex h-8 w-8 items-center justify-center rounded-md transition ${
              leftOpen && railSection === "export"
                ? "bg-[#124f40] text-white"
                : "text-[#4b6158] hover:bg-white/80"
            }`}
          >
            <Download className="h-4 w-4" />
          </button>
        </aside>

        {/* 2B. Left Collapsible Drawer (216px) */}
        {leftOpen && (
          <aside className="flex w-[216px] shrink-0 flex-col border-r border-[#ccd8d1] bg-white text-xs">
            {railSection === "variants" && (
              <>
                <div className="flex items-center justify-between border-b border-[#e5ece8] px-2.5 py-2">
                  <span className="font-bold text-[#172822]">方案变体 ({aliveVariants.length})</span>
                  <button
                    type="button"
                    onClick={() => st.forkVariant()}
                    className="inline-flex items-center gap-0.5 rounded border border-[#124f40]/40 bg-[#e9f2ec] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#124f40] hover:bg-[#d8ebdf]"
                  >
                    <Plus className="h-3 w-3" />
                    分支
                  </button>
                </div>
                <div className="flex-1 space-y-1 overflow-y-auto p-2">
                  {aliveVariants.map((v) => {
                    const isActive = v.id === st.activeVariantId;
                    const isBase = v.id === st.baselineVariantId;
                    const isCmp = st.compareVariantIds.includes(v.id);
                    const out = isActive ? st.evalOutput : bridge.evalSync(v.scenario, v.draft);
                    return (
                      <div
                        key={v.id}
                        className={`rounded border p-1.5 transition ${
                          isActive
                            ? "border-[#124f40] bg-[#edf6f1]"
                            : "border-[#e5ece8] bg-[#fafcfb] hover:border-[#b9ccc1]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          {renamingId === v.id ? (
                            <input
                              type="text"
                              autoFocus
                              value={renameText}
                              onChange={(e) => setRenameText(e.target.value)}
                              onBlur={() => {
                                if (renameText.trim()) st.renameVariant(v.id, renameText.trim());
                                setRenamingId(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  if (renameText.trim()) st.renameVariant(v.id, renameText.trim());
                                  setRenamingId(null);
                                } else if (e.key === "Escape") {
                                  setRenamingId(null);
                                }
                              }}
                              className="w-full rounded border border-[#124f40] bg-white px-1 py-0.5 text-[11px]"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => st.switchVariant(v.id)}
                              onDoubleClick={() => {
                                setRenamingId(v.id);
                                setRenameText(v.name);
                              }}
                              title="单击切换，双击重命名"
                              className="min-w-0 flex-1 truncate text-left font-semibold text-[#172822]"
                            >
                              {v.name}
                            </button>
                          )}
                          <span className="shrink-0 font-mono text-[10px] text-[#4b6158] tabular-nums">r{v.revision}</span>
                        </div>
                        <div className="mt-1 flex items-center justify-between font-mono text-[10.5px] tabular-nums">
                          <span className={out.feasible ? "text-[#124f40]" : "text-red-700"}>
                            {out.primaryMetricValue.toFixed(2)} · {out.fleetActive}列
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => st.setBaselineVariant(v.id)}
                              title="设为基准参照 Δ"
                              className={`rounded px-1 py-0.2 text-[10px] font-semibold ${
                                isBase ? "bg-[#1d5e8a] text-white" : "bg-[#eef2f0] text-[#4b6158] hover:bg-[#dce6e0]"
                              }`}
                            >
                              Δ
                            </button>
                            <input
                              type="checkbox"
                              aria-label={`勾选比选 ${v.name}`}
                              checked={isCmp}
                              onChange={() => st.toggleCompareVariant(v.id)}
                              title="加入变体比选"
                              className="h-3 w-3 accent-[#124f40]"
                            />
                            {aliveVariants.length > 1 && (
                              <button
                                type="button"
                                onClick={() => st.archiveVariant(v.id)}
                                title="归档变体"
                                aria-label={`归档 ${v.name}`}
                                className="text-[#4b6158] hover:text-red-700"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="border-t border-[#e5ece8] p-2">
                  <button
                    type="button"
                    onClick={() => setMainMode("compare")}
                    className="w-full rounded border border-[#124f40]/40 bg-[#f2f9f5] py-1 text-[11px] font-semibold text-[#124f40] hover:bg-[#e1f1e7]"
                  >
                    打开变体比选 ({st.compareVariantIds.length})
                  </button>
                </div>
              </>
            )}

            {railSection === "scenarios" && (
              <>
                <div className="border-b border-[#e5ece8] px-2.5 py-2 font-bold text-[#172822]">内置算例库 (P0–P7)</div>
                <div className="flex-1 space-y-1 overflow-y-auto p-2">
                  {Object.entries(SCENARIO_META).map(([id, meta]) => {
                    const active = !st.isCustomScenario && st.scenarioId === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => st.selectScenario(id)}
                        className={`block w-full rounded border px-2 py-1.5 text-left transition ${
                          active
                            ? "border-[#124f40] bg-[#124f40] text-white"
                            : "border-transparent bg-[#f7faf8] text-[#172822] hover:border-[#ccd8d1]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate font-semibold">{meta.title}</span>
                          <span className={`font-mono text-[10px] ${active ? "text-emerald-200" : "text-[#4b6158]"}`}>
                            {id.split("_")[0].toUpperCase()}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {railSection === "export" && (
              <>
                <div className="border-b border-[#e5ece8] px-2.5 py-2 font-bold text-[#172822]">工程与交付物</div>
                <div className="flex-1 space-y-2.5 overflow-y-auto p-2.5">
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-[#4b6158]">多变体工作区 (.topt/)</div>
                    <button
                      type="button"
                      onClick={() => st.openNativeProject({ mode: "dir" })}
                      className="w-full rounded border border-[#ccd8d1] bg-[#f8faf9] px-2 py-1 text-left text-[11px] font-medium hover:bg-[#e9f2ec]"
                    >
                      打开 .topt 工程目录…
                    </button>
                    <button
                      type="button"
                      onClick={() => st.saveNativeProject({ mode: "dir" })}
                      className="w-full rounded border border-[#ccd8d1] bg-[#f8faf9] px-2 py-1 text-left text-[11px] font-medium hover:bg-[#e9f2ec]"
                    >
                      另存为 .topt 工程目录…
                    </button>
                    {st.workspacePath && (
                      <div className="break-all font-mono text-[10px] text-[#4b6158]">{st.workspacePath}</div>
                    )}
                  </div>

                  <div className="space-y-1.5 border-t border-[#e5ece8] pt-2">
                    <div className="text-[11px] font-semibold text-[#4b6158]">交付物清单</div>
                    {[
                      { id: "timetable.csv", label: "列车时刻表 (timetable.csv)" },
                      { id: "rotations.csv", label: "车底周转表 (rotations.csv)" },
                      { id: "comparison_report.md", label: "变体对比报告 (.md)" },
                    ].map((item) => (
                      <label key={item.id} className="flex items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          checked={exportFormats.includes(item.id)}
                          onChange={(e) => {
                            setExportFormats((prev) =>
                              e.target.checked ? [...prev, item.id] : prev.filter((x) => x !== item.id),
                            );
                          }}
                          className="h-3.5 w-3.5 accent-[#124f40]"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                    <button
                      type="button"
                      disabled={exportFormats.length === 0}
                      onClick={() => st.exportDeliverables(exportFormats)}
                      className="mt-1 w-full rounded bg-[#124f40] py-1.5 text-[11px] font-semibold text-white hover:bg-[#0d3c30] disabled:opacity-40"
                    >
                      导出所选交付物…
                    </button>
                  </div>
                </div>
              </>
            )}
          </aside>
        )}

        {/* 2C. Center Main Stage (Schematic Strip + Canvas/Split + Resizable Bottom Dock) */}
        <main ref={stageRef} className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#f4f6f4]">
          {/* Collapsible Schematic Strip (26px header, S key toggles) */}
          {pt !== "P6" && (
            <div className="shrink-0 border-b border-[#ccd8d1] bg-white">
              <div className="flex h-[26px] items-center justify-between px-2.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setShowSchematic((v) => !v)}
                  className="inline-flex items-center gap-1 font-semibold text-[#124f40] hover:underline"
                >
                  {showSchematic ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  线路拓扑实时示意 (S)
                </button>
                <span className="font-mono text-[10.5px] text-[#4b6158] tabular-nums">
                  t = {st.simTime.toFixed(1)} / {st.evalOutput.playbackWindow.toFixed(0)}m
                </span>
              </div>
              {showSchematic && (
                <div className="border-t border-[#e5ece8] p-2">
                  <SchematicView
                    scenario={st.scenario}
                    evalOut={st.evalOutput}
                    simTime={st.simTime}
                    onSeekTime={st.setSimTime}
                    onPauseForScrub={() => st.setPlaying(false)}
                  />
                </div>
              )}
            </div>
          )}

          {/* Dominant Workspace Canvas (Hidden only when Bottom Dock is maximized) */}
          {!(bottomOpen && bottomMax) && (
            <div className="min-h-0 flex-1 overflow-hidden">
              {activeSplit ? (
                <div className="grid h-full grid-cols-2 divide-x divide-[#ccd8d1]">
                  <div className="min-w-0 overflow-hidden bg-[#f4f6f4]">{renderDiagramPane()}</div>
                  <div className="flex min-w-0 flex-col overflow-hidden bg-white">
                    <div className="flex shrink-0 items-center gap-1 border-b border-[#dce6e0] bg-[#f8faf9] px-2 py-1 text-[11px]">
                      {(
                        [
                          ["table", "数据表"],
                          ["compare", "变体比选"],
                          ["rotation", "周转链"],
                          ["lab", "实验台"],
                        ] as const
                      ).map(([id, lbl]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setSplitSecondary(id)}
                          className={`rounded px-2 py-0.5 font-semibold ${
                            splitSecondary === id ? "bg-[#124f40] text-white" : "text-[#4b6158] hover:bg-[#e9f2ec]"
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    <div className="min-h-0 flex-1 overflow-hidden">{renderSecondaryMode(splitSecondary)}</div>
                  </div>
                </div>
              ) : (
                <div className="h-full overflow-hidden">{renderSecondaryMode(mainMode)}</div>
              )}
            </div>
          )}

          {/* Resizable Bottom Dock (Takt-Rail / Clock / Audit / Groups / Tasks) */}
          <section
            style={bottomOpen ? (bottomMax ? { flex: "1 1 0%" } : { height: `${bottomHeight}px` }) : { height: "28px" }}
            className="flex shrink-0 flex-col border-t border-[#b9ccc1] bg-white"
          >
            {bottomOpen && !bottomMax && (
              <div
                onPointerDown={startBottomResize}
                title="拖动调整底部面板高度"
                className="h-1 cursor-row-resize bg-transparent transition hover:bg-[#124f40]/35"
              />
            )}
            <div className="flex h-7 shrink-0 items-center justify-between border-b border-[#e5ece8] bg-[#f7faf8] px-2 text-[11px]">
              <div className="flex items-center gap-1">
                {supportsTakt && (
                  <button
                    type="button"
                    onClick={() => {
                      setBottomTab("takt");
                      setBottomOpen(true);
                    }}
                    className={`rounded px-2 py-0.5 font-semibold ${
                      bottomOpen && bottomTab === "takt"
                        ? "bg-[#124f40] text-white"
                        : "text-[#4b6158] hover:bg-[#e9f2ec]"
                    }`}
                  >
                    周期编排
                  </button>
                )}
                {supportsClock && (
                  <button
                    type="button"
                    onClick={() => {
                      setBottomTab("clock");
                      setBottomOpen(true);
                    }}
                    className={`rounded px-2 py-0.5 font-semibold ${
                      bottomOpen && bottomTab === "clock"
                        ? "bg-[#124f40] text-white"
                        : "text-[#4b6158] hover:bg-[#e9f2ec]"
                    }`}
                  >
                    时钟与间隔
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setBottomTab("audit");
                    setBottomOpen(true);
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                    bottomOpen && bottomTab === "audit"
                      ? "bg-[#124f40] text-white"
                      : "text-[#4b6158] hover:bg-[#e9f2ec]"
                  }`}
                >
                  审计台
                  {auditRows.length > 0 && (
                    <span
                      className={`rounded px-1 font-mono text-[10px] ${
                        bottomOpen && bottomTab === "audit"
                          ? "bg-white/25 text-white"
                          : conflictCount > 0
                            ? "bg-red-100 text-red-800"
                            : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {auditRows.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBottomTab("groups");
                    setBottomOpen(true);
                  }}
                  className={`rounded px-2 py-0.5 font-semibold ${
                    bottomOpen && bottomTab === "groups"
                      ? "bg-[#124f40] text-white"
                      : "text-[#4b6158] hover:bg-[#e9f2ec]"
                  }`}
                >
                  分群 ({st.evalOutput.groups.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBottomTab("tasks");
                    setBottomOpen(true);
                  }}
                  className={`rounded px-2 py-0.5 font-semibold ${
                    bottomOpen && bottomTab === "tasks"
                      ? "bg-[#124f40] text-white"
                      : "text-[#4b6158] hover:bg-[#e9f2ec]"
                  }`}
                >
                  任务
                </button>
              </div>
              <div className="flex items-center gap-1">
                {bottomOpen && (
                  <button
                    type="button"
                    onClick={() => setBottomMax((v) => !v)}
                    title="最大化 / 还原底部面板 (Shift+Ctrl+J)"
                    className="rounded p-0.5 text-[#4b6158] hover:bg-[#e5ece8]"
                  >
                    {bottomMax ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setBottomMax(false);
                    setBottomOpen((v) => !v);
                  }}
                  title="展开 / 折叠底部面板 (Ctrl+J)"
                  className="rounded p-0.5 text-[#4b6158] hover:bg-[#e5ece8]"
                >
                  {bottomOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {bottomOpen && (
              <div className="min-h-0 flex-1 overflow-auto">
                {bottomTab === "takt" && supportsTakt && (
                  <TaktRailComposer
                    scenario={st.scenario}
                    draft={st.draft}
                    evalOut={st.evalOutput}
                    locks={st.locks}
                    corridorEnumResult={st.corridorEnumResult}
                    busy={Boolean(st.activeTask)}
                    onUpdateDraft={st.updateDraft}
                    onSetLock={st.setLock}
                    onPreviewGhost={st.setPreviewGhostDraft}
                    onRunCorridorEnum={st.runCorridorEnum}
                  />
                )}

                {bottomTab === "clock" && supportsClock && (
                  <div className="p-2">
                    <ClockAndStripView
                      scenario={st.scenario}
                      draft={st.draft}
                      evalOut={st.evalOutput}
                      simTime={st.simTime}
                      p6ActiveIdx={st.p6ActiveScenarioIdx}
                      onSelectP6Scenario={st.setP6ActiveScenarioIdx}
                      playing={st.playing}
                      onTogglePlaying={st.togglePlaying}
                      onSeekTime={st.setSimTime}
                      onPauseForScrub={() => st.setPlaying(false)}
                      onDraftChange={st.updateDraft}
                      onCommitHistory={st.commitHistorySnapshot}
                    />
                  </div>
                )}

                {bottomTab === "audit" && (
                  <div className="p-2 text-xs">
                    {auditRows.length === 0 ? (
                      <div className="flex items-center gap-1.5 rounded border border-[#dce6e0] bg-[#f4f8f6] px-2.5 py-2 text-[#124f40]">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>当前方案无约束冲突与紧折返告警。</span>
                      </div>
                    ) : (
                      <table className="w-full border-collapse text-left text-[11px] tabular-nums">
                        <thead>
                          <tr className="border-b border-[#dce6e0] bg-[#f8faf9] text-[#4b6158]">
                            <th className="px-2 py-1">级别</th>
                            <th className="px-2 py-1">编码</th>
                            <th className="px-2 py-1">车站</th>
                            <th className="px-2 py-1">时刻</th>
                            <th className="px-2 py-1">说明（点击定位运行图）</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#eef2f0]">
                          {auditRows.map((row, idx) => (
                            <tr
                              key={`${row.code}-${idx}`}
                              onClick={() => {
                                st.setFocusedAudit({ station: row.station, timeMin: row.timeMin, label: row.code });
                                setMainMode("diagram");
                              }}
                              className="cursor-pointer hover:bg-[#eef5fa]"
                            >
                              <td className="px-2 py-1">
                                <span
                                  className={`rounded px-1.5 py-0.2 font-semibold ${
                                    row.severity === "error"
                                      ? "bg-red-100 text-red-800"
                                      : "bg-amber-100 text-amber-900"
                                  }`}
                                >
                                  {row.severity === "error" ? "冲突" : "告警"}
                                </span>
                              </td>
                              <td className="px-2 py-1 font-mono font-semibold">{row.code}</td>
                              <td className="px-2 py-1 font-mono">{row.station}</td>
                              <td className="px-2 py-1 font-mono">{row.timeMin.toFixed(1)}m</td>
                              <td className="px-2 py-1 text-[#172822]">{row.text}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}

                {bottomTab === "groups" && (
                  <div className="p-2 text-xs">
                    <table className="w-full border-collapse text-left text-[11px] tabular-nums">
                      <thead>
                        <tr className="border-b border-[#dce6e0] bg-[#f8faf9] text-[#4b6158]">
                          <th className="px-2 py-1">客流群体</th>
                          <th className="px-2 py-1 text-right">占比</th>
                          <th className="px-2 py-1 text-right">人均候车 (m)</th>
                          <th className="px-2 py-1 text-right">综合指标</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#eef2f0]">
                        {st.evalOutput.groups.map((g, i) => (
                          <tr key={i} className="hover:bg-[#f7faf8]">
                            <td className="px-2 py-1 font-medium">{g.name}</td>
                            <td className="px-2 py-1 text-right font-mono">{(g.share * 100).toFixed(1)}%</td>
                            <td className="px-2 py-1 text-right font-mono">{g.meanWait.toFixed(2)}</td>
                            <td className="px-2 py-1 text-right font-mono font-semibold text-[#124f40]">
                              {g.meanGeneralized.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {bottomTab === "tasks" && (
                  <div className="space-y-2 p-2.5 text-[11px] tabular-nums">
                    <div className="flex items-center justify-between rounded border border-[#dce6e0] bg-[#f8faf9] px-2.5 py-1.5">
                      <span className="font-semibold text-[#172822]">
                        {st.activeTask ? `运行中：${st.activeTask.message}` : "Python Worker 就绪（空闲）"}
                      </span>
                      {st.activeTask && (
                        <span className="font-mono text-[#1d5e8a]">
                          {st.activeTask.pct.toFixed(0)}% · {(st.activeTask.elapsedMs / 1000).toFixed(1)}s
                        </span>
                      )}
                    </div>
                    {st.taskError && (
                      <div className="rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-red-800">{st.taskError}</div>
                    )}
                    {st.lastSolveNotice && (
                      <div className="rounded border border-[#cce2d6] bg-[#f2f9f5] px-2.5 py-1.5 text-[#124f40]">
                        {st.lastSolveNotice}
                      </div>
                    )}
                    {st.solveHistory.length > 0 && (
                      <div className="space-y-1">
                        <div className="font-semibold text-[#4b6158]">最近求解记录</div>
                        {st.solveHistory.map((h, i) => (
                          <div key={i} className="flex items-center justify-between rounded border border-[#e5ece8] px-2 py-1">
                            <span>
                              {h.solve_mode} · {h.status} · {h.candidates.length} 候选
                            </span>
                            <span className="font-mono text-[#4b6158]">
                              r{h.source_revision} · {((h.diagnostics?.elapsed_ms ?? 0) / 1000).toFixed(2)}s
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </main>

        {/* 2D. Right Inspector & Solver Staging Pane (340px / 310px @1280px) */}
        {rightOpen && (
          <aside
            style={{ width: `${rightPaneWidth}px` }}
            className="flex shrink-0 flex-col overflow-hidden border-l border-[#ccd8d1] bg-white"
          >
            <RightInspectorPane
              scenario={st.scenario}
              draft={st.draft}
              evalOut={st.evalOutput}
              activeVariantId={st.activeVariantId}
              draftRevision={st.draftRevision}
              locks={st.locks}
              solveScope={st.solveScope}
              solveMode={st.solveMode}
              solveTopK={st.solveTopK}
              objectiveProfile={st.objectiveProfile}
              solveResult={st.solveResult}
              previewCandidateId={st.previewCandidateId}
              pinnedCandidateId={st.pinnedCandidateId}
              activeTask={st.activeTask}
              taskError={st.taskError}
              lastSolveNotice={st.lastSolveNotice}
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              onUpdateDraft={st.updateDraft}
              onSetLock={st.setLock}
              onClearLocks={st.clearLocks}
              onSetSolveScope={st.setSolveScope}
              onSetSolveMode={st.setSolveMode}
              onSetSolveTopK={st.setSolveTopK}
              onUpdateObjectiveProfile={st.updateObjectiveProfile}
              onStartSolve={() => st.startSolveV2()}
              onCancelTask={st.cancelActiveTask}
              onPreviewCandidate={st.setPreviewCandidate}
              onPinCandidate={st.setPinnedCandidate}
              onAdoptAll={st.adoptCandidateAll}
              onAdoptTiming={st.adoptCandidateTiming}
              onSaveAsVariant={(cid) => st.saveCandidateAsVariant(cid)}
              onApply1LockRelaxation={st.apply1LockRelaxation}
            />
          </aside>
        )}
      </div>

      {/* 3. Bottom Status Bar (22px) */}
      <footer className="flex h-[22px] shrink-0 items-center justify-between border-t border-[#ccd8d1] bg-[#ebf0ed] px-2.5 text-[10.5px] text-[#2f453c] tabular-nums">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1 font-medium">
            <span
              className={`h-2 w-2 rounded-full ${
                st.activeTask ? "animate-pulse bg-[#1d5e8a]" : "bg-[#15803d]"
              }`}
            />
            {st.activeTask
              ? `Python Worker: ${st.activeTask.message} (${st.activeTask.pct.toFixed(0)}%)`
              : `Python Worker: 就绪 (v${st.capabilities.protocol_version ?? "2.0"})`}
          </span>
          <span className="hidden sm:inline">粒度 0.25m</span>
          <span className="font-mono">
            {cursorCoord ? `${cursorCoord.station} · ${fmtMmSs(cursorCoord.timeMin)}` : "光标 —"}
          </span>
        </div>
        <div className="flex items-center gap-3 font-mono text-[10px] text-[#4b6158]">
          <span>
            {activeVariant?.name ?? "V0"} · rev#{st.draftRevision}
          </span>
          <span className="hidden md:inline">Ctrl+B 侧栏 · Ctrl+J 底部 · Ctrl+I 检查器 · S 拓扑</span>
        </div>
      </footer>
    </div>
  );
};
