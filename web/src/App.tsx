import React, { Suspense, useEffect, useRef, useState } from "react";
import { Play, Pause, AlertTriangle, CheckCircle2, BookOpen, X, ChevronDown, ChevronUp } from "lucide-react";
import { bridge, WEB_CATALOG } from "./bridge/client";
import { useAppStore } from "./store/useAppStore";
import { ScenarioSidebar, SCENARIO_META } from "./components/ScenarioSidebar";
import { ControlPanel } from "./components/ControlPanel";
import { ComparisonModal } from "./components/ComparisonModal";
import { SchematicView } from "./views/SchematicView";
import { OperatingDiagramView } from "./views/OperatingDiagramView";
import { ClockAndStripView } from "./views/ClockAndStripView";
import { RegimeAndRulesView } from "./views/RegimeAndRulesView";
import { DataTableView } from "./views/DataTableView";
import { ProWorkbenchShell } from "./workbench/ProWorkbenchShell";
import { t } from "./locales";
import { formatClockTime, getP6PlaybackWindow } from "./evaluator/core";

const LazySpaceTimeCube = React.lazy(() => import("./views/SpaceTimeCubeView"));

/** Accessible Global Cross-Scenario Laws Modal with full focus-trap, Escape close, and focus restoration. */
const LAW_SCENARIO_MAP: Record<string, { id: string; label: string }> = {
  F1: { id: "p2_dual_hub_sync", label: "P2 双换乘站同步" },
  F2: { id: "p3_short_turn", label: "P3 单端大小交路" },
  F3: { id: "p3_diametral_short_turn", label: "P3 中心对称小交路" },
  F4: { id: "p0_peak_ramp", label: "P0 早高峰单站排班" },
  F5: { id: "p6_holding_full_cost", label: "P6 晚点等车权衡" },
  F6: { id: "p4_y_branch_mode2", label: "P4 Y 形分叉线" },
};

const GlobalLawsModal: React.FC<{ onClose: () => void; onJumpScenario?: (id: string) => void }> = ({ onClose, onJumpScenario }) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      prevFocus?.focus();
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="global-laws-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-xl border border-[#ccd8d1] bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="global-laws-title" className="text-base font-bold text-[#172822]">
            跨场景通用调度规律总览（F1–F6）
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="rounded p-1 text-[#4b6158] hover:bg-[#f4f6f4]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {Object.entries(WEB_CATALOG.laws).map(([id, law]) => {
            const linked = LAW_SCENARIO_MAP[id];
            return (
              <div key={id} className="flex flex-col justify-between rounded-lg border border-[#dce6e0] bg-[#f9fbfa] p-3 text-xs">
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="font-mono text-sm font-bold text-[#124f40]">{id}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                        law.verdict === "confirmed" ? "bg-[#e9f2ec] text-[#124f40]" : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {law.verdict === "confirmed" ? "普遍适用" : "条件适用"}
                    </span>
                  </div>
                  <p className="leading-relaxed text-[#2f453c]">{law.summary}</p>
                </div>
                {linked && onJumpScenario && (
                  <div className="mt-2 flex justify-end border-t border-[#e5ece8] pt-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        onJumpScenario(linked.id);
                        onClose();
                      }}
                      className="text-[11px] font-semibold text-[#1d5e8a] hover:underline"
                    >
                      打开 {linked.label} →
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="mt-4 flex justify-end border-t border-[#e5ece8] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#ccd8d1] px-3 py-1.5 text-xs font-medium text-[#172822] hover:bg-[#f4f6f4]"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  const st = useAppStore();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [showConflictDetails, setShowConflictDetails] = useState(false);

  // Initialize desktop/web capabilities & bind native PySide6 menu shortcuts
  useEffect(() => {
    useAppStore.getState().initCapabilities();
    const onMenuOpen = () => useAppStore.getState().openNativeProject();
    const onMenuSave = () => useAppStore.getState().saveNativeProject();
    window.addEventListener("desktop-menu-open", onMenuOpen);
    window.addEventListener("desktop-menu-save", onMenuSave);
    return () => {
      window.removeEventListener("desktop-menu-open", onMenuOpen);
      window.removeEventListener("desktop-menu-save", onMenuSave);
    };
  }, []);

  // Close conflict popover whenever plan becomes feasible or scenario switches
  useEffect(() => {
    if (st.evalOutput.feasible) setShowConflictDetails(false);
  }, [st.evalOutput.feasible, st.scenarioId]);

  // Continuous playback loop synchronized with P6HubSchematic's exact active-scenario window
  useEffect(() => {
    if (!st.playing) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dtSec = Math.min(0.1, (now - last) / 1000);
      last = now;
      const cur = useAppStore.getState();
      const isP6 = cur.scenario.meta.problem_type === "P6";
      const maxT = isP6
        ? getP6PlaybackWindow(cur.scenario, cur.draft, cur.p6ActiveScenarioIdx)
        : Math.max(10, cur.evalOutput.playbackWindow);
      const rate = isP6 ? cur.speed * 0.16 : cur.speed * 0.35;
      const nextT = (cur.simTime + dtSec * rate) % maxT;
      cur.setSimTime(nextT);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [st.playing]);

  // Global keyboard shortcuts (disabled while any modal is open!)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const cur = useAppStore.getState();
      if (cur.showCompareModal || cur.showLawsModal) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const isEditable =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !isEditable) {
        e.preventDefault();
        cur.undoDraft();
        return;
      }

      if (e.code === "Space" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isEditable || tag === "BUTTON" || tag === "A") return;
        e.preventDefault();
        cur.togglePlaying();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const bundle = st.liveBundleOverride
    ? st.liveBundleOverride
    : st.isCustomScenario
      ? {
          scenario: st.scenario,
          baseline: {},
          optimal: {},
          frontier: [],
          frontier_axes: { x: "车底数 (列)", y: st.evalOutput.primaryMetricLabel },
          drivers: {},
        }
      : bridge.loadBundle(st.scenarioId);
  const pt = st.scenario.meta.problem_type;
  const supportsOverview = pt !== "P6";
  const supportsClock = ["P2", "P3", "P4", "P6", "P7"].includes(pt);
  const supports3D = ["P2", "P4", "P5"].includes(pt);
  const baseMeta = st.isCustomScenario
    ? {
        title: `自定义场景 · ${st.scenario.meta.id}`,
        goal: st.scenario.meta.summary ?? "已从本地 JSON 载入自定义场景与参数草稿。",
      }
    : SCENARIO_META[st.scenarioId];
  const meta =
    baseMeta && pt === "P5" && !st.isCustomScenario
      ? {
          ...baseMeta,
          goal: `推迟末班车能接住 S2/S5/S8 外线换乘客流，但必须在 ${formatClockTime(st.draft.curfew ?? 36, 1380)} 维修天窗前到达终点。`,
        }
      : baseMeta;

  const tabs: { key: typeof st.activeTab; label: string }[] = [
    ...(supportsOverview ? [{ key: "overview" as const, label: t("tabs.overview") }] : []),
    ...(supportsClock ? [{ key: "clockStrip" as const, label: t("tabs.clockStrip") }] : []),
    { key: "regimeRules", label: t("tabs.regimeRules") },
    ...(supports3D ? [{ key: "cube3d" as const, label: t("tabs.cube3d") }] : []),
    { key: "dataTable", label: t("tabs.dataTable") },
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const nextIdx =
      e.key === "ArrowRight"
        ? (idx + 1) % tabs.length
        : e.key === "ArrowLeft"
          ? (idx - 1 + tabs.length) % tabs.length
          : e.key === "Home"
            ? 0
            : tabs.length - 1;
    st.setActiveTab(tabs[nextIdx].key);
    tabRefs.current[nextIdx]?.focus();
  };

  const conflictSummary = st.evalOutput.infeasibilityReasons.join("；");
  const conflictCount = st.evalOutput.infeasibilityReasons.length;

  // Stage 4.5 Desktop Professional Workbench routing (never rendered in Web sandbox)
  if (st.capabilities.features.workbench_layout) {
    return (
      <>
        <ProWorkbenchShell />
        {st.showLawsModal && (
          <GlobalLawsModal
            onClose={() => st.setShowLawsModal(false)}
            onJumpScenario={(id) => st.selectScenario(id)}
          />
        )}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-[#f4f6f4] text-[#172822]">
      <a href="#main-workspace" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:shadow">
        {t("app.skipToMain")}
      </a>

      {/* Minimal Header with Global Cross-Scenario Laws Entry */}
      <header className="border-b-4 border-[#367e65] bg-[#12372e] text-white">
        <div className="mx-auto flex max-w-[1480px] items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-bold tracking-tight sm:text-xl">{t("app.title")}</h1>
            {st.capabilities.runtime === "desktop" && (
              <span className="rounded-md border border-emerald-300/40 bg-emerald-400/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-100">
                本地计算版
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => st.setShowLawsModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20"
          >
            <BookOpen className="h-3.5 w-3.5" />
            通用调度规律 (F1–F6)
          </button>
        </div>
      </header>

      {/* Main 3-column workspace (stays 3-col down to 1024px so standard laptops never collapse!) */}
      <main id="main-workspace" className="mx-auto grid max-w-[1480px] grid-cols-1 gap-4 p-4 lg:grid-cols-[204px_minmax(0,1fr)_286px] xl:grid-cols-[232px_minmax(0,1fr)_316px]">
        <ScenarioSidebar activeId={st.scenarioId} isCustom={st.isCustomScenario} onSelect={st.selectScenario} />

        {/* Center: Goal Bar + Zero-Layout-Shift Status Strip + Mobile Quick Strip + Tabs + Views */}
        <div className="min-w-0 space-y-3">
          <div className="relative rounded-xl border border-[#ccd8d1] bg-white px-3.5 py-2.5">
            {meta && (
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-bold text-[#124f40]">{meta.title}</span>
                <span className="text-xs text-[#2f453c]">{meta.goal}</span>
              </div>
            )}

            {/* Status row with generous CJK line-height so characters never clip at 125% DPI */}
            <div
              role={st.evalOutput.feasible ? "status" : "alert"}
              title={st.evalOutput.feasible ? "当前参数满足全部安全间隔、车底与频率约束" : conflictSummary}
              className={`mt-2 flex min-h-8 items-center justify-between gap-2 rounded-lg border px-2.5 py-1 text-xs leading-normal transition-colors ${
                st.evalOutput.feasible
                  ? "border-[#dce6e0] bg-[#f4f8f6] text-[#124f40]"
                  : "border-red-300 bg-red-50 text-red-900"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                {st.evalOutput.feasible ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#15803d]" />
                    <span className="truncate font-medium">方案可行 · 满足全部间隔与资源约束（按空格键可随时播放/暂停）</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-700" />
                    <span className="shrink-0 font-bold">冲突 ({conflictCount})：</span>
                    <span className="min-w-0 truncate font-medium">{conflictSummary}</span>
                  </>
                )}
              </div>
              {!st.evalOutput.feasible && (
                <button
                  type="button"
                  aria-expanded={showConflictDetails}
                  onClick={() => setShowConflictDetails((v) => !v)}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold text-red-900 hover:bg-red-200"
                >
                  {showConflictDetails ? "收起" : "查看全部"}
                  {showConflictDetails ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
              )}
            </div>

            {/* Absolute-positioned popover so expanding full conflict text causes 0px vertical shift */}
            {showConflictDetails && !st.evalOutput.feasible && (
              <div className="absolute left-3.5 right-3.5 top-full z-30 mt-1 rounded-xl border border-red-300 bg-white p-3 text-xs text-red-950 shadow-lg">
                <div className="mb-1.5 flex items-center justify-between font-bold text-red-800">
                  <span>全部约束冲突明细（共 {conflictCount} 项）</span>
                  <button
                    type="button"
                    aria-label="关闭冲突明细"
                    onClick={() => setShowConflictDetails(false)}
                    className="rounded p-0.5 hover:bg-red-50"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <ul className="space-y-1">
                  {st.evalOutput.infeasibilityReasons.map((r, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-red-600" />
                      <span>{r}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Compact above-the-fold KPI + quick jump bar on narrow/mobile screens (< 1024px) */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#e5ece8] pt-2 text-xs tabular-nums lg:hidden">
              <div className="flex items-center gap-2">
                <span className="text-[#4b6158]">{st.evalOutput.primaryMetricLabel}</span>
                <span className={`font-mono text-sm font-bold ${st.evalOutput.feasible ? "text-[#124f40]" : "text-red-700"}`}>
                  {st.evalOutput.primaryMetricValue.toFixed(2)}
                </span>
                <span className="text-[11px] text-[#4b6158]">
                  · {st.evalOutput.fleetActive} {pt === "P0" ? "班" : "列"}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <a
                  href="#controls-section"
                  className="rounded-md border border-[#ccd8d1] bg-[#f4f8f6] px-2 py-0.5 text-[11px] font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
                >
                  调参数
                </a>
                <a
                  href="#results-section"
                  className="rounded-md border border-[#ccd8d1] bg-[#f4f8f6] px-2 py-0.5 text-[11px] font-semibold text-[#124f40] hover:bg-[#e9f2ec]"
                >
                  看结果
                </a>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#ccd8d1] bg-white px-3 py-2">
            <div role="tablist" aria-label="视图切换" className="flex flex-wrap gap-1">
              {tabs.map((tab, idx) => (
                <button
                  key={tab.key}
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  role="tab"
                  aria-selected={st.activeTab === tab.key}
                  tabIndex={st.activeTab === tab.key ? 0 : -1}
                  type="button"
                  onClick={() => st.setActiveTab(tab.key)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    st.activeTab === tab.key ? "bg-[#124f40] text-white" : "text-[#4b6158] hover:bg-[#f4f6f4]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {supportsOverview && st.activeTab === "overview" && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={st.togglePlaying}
                  title="播放或暂停（快捷键：空格）"
                  className="inline-flex items-center gap-1 rounded-lg border border-[#ccd8d1] px-2.5 py-1 font-medium text-[#172822] hover:bg-[#f4f6f4]"
                >
                  {st.playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {st.playing ? t("controls.pause") : t("controls.play")}
                </button>
                <select
                  aria-label={t("controls.speed")}
                  value={st.speed}
                  onChange={(e) => st.setSpeed(Number(e.target.value))}
                  className="rounded-lg border border-[#ccd8d1] bg-white px-2 py-1 text-xs tabular-nums"
                >
                  {[1, 3, 6, 12, 20].map((sp) => (
                    <option key={sp} value={sp}>
                      {sp}×
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {st.activeTab === "overview" && supportsOverview && (
            <div className="space-y-3">
              <SchematicView
                scenario={st.scenario}
                evalOut={st.evalOutput}
                simTime={st.simTime}
                onSeekTime={st.setSimTime}
                onPauseForScrub={() => st.setPlaying(false)}
              />
              <OperatingDiagramView
                scenario={st.scenario}
                draft={st.draft}
                evalOut={st.evalOutput}
                simTime={st.simTime}
                onDraftChange={st.updateDraft}
                onCommitHistory={st.commitHistorySnapshot}
                onSeekTime={st.setSimTime}
                onPauseForScrub={() => st.setPlaying(false)}
              />
            </div>
          )}

          {st.activeTab === "clockStrip" && supportsClock && (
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
          )}

          {st.activeTab === "regimeRules" && (
            <RegimeAndRulesView
              bundle={bundle}
              evalOut={st.evalOutput}
              isCustomScenario={st.isCustomScenario}
              capabilities={st.capabilities}
              activeTask={st.activeTask}
              liveSweepResult={st.liveSweepResult}
              onStartLiveSweep={st.startLiveSweep}
              onCancelActiveTask={st.cancelActiveTask}
              onApplyParams={st.updateDraft}
              onOpenAllLaws={() => st.setShowLawsModal(true)}
            />
          )}

          {st.activeTab === "cube3d" && supports3D && (
            <Suspense
              fallback={
                <div className="rounded-xl border border-[#ccd8d1] bg-white p-8 text-center text-sm text-[#4b6158]">
                  加载三维时空图...
                </div>
              }
            >
              <LazySpaceTimeCube scenario={st.scenario} evalOut={st.evalOutput} />
            </Suspense>
          )}

          {st.activeTab === "dataTable" && <DataTableView scenario={st.scenario} evalOut={st.evalOutput} />}
        </div>

        {/* Right: Controls & Metrics */}
        <ControlPanel
          scenario={st.scenario}
          draft={st.draft}
          baselineDraft={st.baselineDraft}
          optimalDraft={st.optimalDraft}
          evalOut={st.evalOutput}
          optimalOut={st.optimalOutput}
          snapshot={st.snapshot}
          personalBest={st.personalBests[st.scenarioId]}
          canUndo={st.history.length > 0}
          importError={st.importError}
          isCustomScenario={st.isCustomScenario}
          hasValidReferenceOptimal={st.hasValidReferenceOptimal}
          capabilities={st.capabilities}
          activeTask={st.activeTask}
          taskError={st.taskError}
          lastSolveNotice={st.lastSolveNotice}
          onStartLiveSolve={st.startLiveSolve}
          onCancelActiveTask={st.cancelActiveTask}
          onOpenNativeProject={st.openNativeProject}
          onSaveNativeProject={st.saveNativeProject}
          onClearTaskNotices={st.clearTaskNotices}
          onClearImportError={st.clearImportError}
          onUpdateDraft={st.updateDraft}
          onUndo={st.undoDraft}
          onApplyOptimal={st.applyOptimal}
          onApplyOptimalForHeadway={st.applyOptimalForCurrentHeadway}
          onApplyBaseline={st.applyBaseline}
          onPinSnapshot={st.pinSnapshot}
          onClearSnapshot={st.clearSnapshot}
          onClearPersonalBests={st.clearPersonalBests}
          onCompareOptimal={() => st.setShowCompareModal(true)}
          onImportScenario={st.importScenarioJson}
        />
      </main>

      {st.showCompareModal && (
        <ComparisonModal
          scenario={st.scenario}
          draft={st.draft}
          optimalDraft={st.optimalDraft}
          evalOut={st.evalOutput}
          optimalOut={st.optimalOutput}
          snapshot={st.snapshot}
          hasValidReferenceOptimal={st.hasValidReferenceOptimal}
          onApplyOptimal={st.applyOptimal}
          onOpenAnalysis={() => st.setActiveTab("regimeRules")}
          onClose={() => st.setShowCompareModal(false)}
        />
      )}

      {st.showLawsModal && (
        <GlobalLawsModal
          onClose={() => st.setShowLawsModal(false)}
          onJumpScenario={(id) => st.selectScenario(id)}
        />
      )}
    </div>
  );
};
