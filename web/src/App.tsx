import React, { Suspense, useEffect, useRef } from "react";
import { Play, Pause, AlertTriangle, CheckCircle2, BookOpen, X } from "lucide-react";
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
import { t } from "./locales";
import { formatClockTime } from "./evaluator/core";

const LazySpaceTimeCube = React.lazy(() => import("./views/SpaceTimeCubeView"));

export const App: React.FC = () => {
  const st = useAppStore();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Continuous playback loop for SchematicView & P6HubSchematic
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
        ? Math.max(14, Math.ceil(cur.evalOutput.cycleOrHorizon + (cur.draft.plannedPhase ?? 1.5) + 1.5))
        : Math.max(10, cur.evalOutput.playbackWindow);
      const rate = isP6 ? cur.speed * 0.16 : cur.speed * 0.35;
      const nextT = (cur.simTime + dtSec * rate) % maxT;
      cur.setSimTime(nextT);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [st.playing]);

  // Global keyboard shortcuts: Space plays/pauses anywhere on the page; Ctrl/Cmd+Z undoes (ignores form inputs & buttons)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const isEditable =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !isEditable) {
        e.preventDefault();
        useAppStore.getState().undoDraft();
        return;
      }

      if (e.key === "Escape") {
        const cur = useAppStore.getState();
        if (cur.showLawsModal) {
          e.preventDefault();
          cur.setShowLawsModal(false);
          return;
        }
      }

      if (e.code === "Space" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isEditable || tag === "BUTTON" || tag === "A") return;
        const cur = useAppStore.getState();
        if (cur.showCompareModal || cur.showLawsModal) return;
        e.preventDefault();
        cur.togglePlaying();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const bundle = st.isCustomScenario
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

  return (
    <div className="min-h-screen bg-[#f4f6f4] text-[#172822]">
      <a href="#main-workspace" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:shadow">
        {t("app.skipToMain")}
      </a>

      {/* Minimal Header with Global Cross-Scenario Laws Entry */}
      <header className="border-b-4 border-[#367e65] bg-[#12372e] text-white">
        <div className="mx-auto flex max-w-[1480px] items-center justify-between px-4 py-3">
          <h1 className="text-lg font-bold tracking-tight sm:text-xl">{t("app.title")}</h1>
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

      {/* Main 3-column workspace */}
      <main id="main-workspace" className="mx-auto grid max-w-[1480px] grid-cols-1 gap-4 p-4 xl:grid-cols-[232px_minmax(0,1fr)_316px]">
        <ScenarioSidebar activeId={st.scenarioId} isCustom={st.isCustomScenario} onSelect={st.selectScenario} />

        {/* Center: Goal Bar + Zero-Layout-Shift Status Strip + Tabs + Views */}
        <div className="min-w-0 space-y-3">
          <div className="rounded-xl border border-[#ccd8d1] bg-white px-3.5 py-2.5">
            {meta && (
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-bold text-[#124f40]">{meta.title}</span>
                <span className="text-xs text-[#2f453c]">{meta.goal}</span>
              </div>
            )}
            {/* Fixed-height status row: toggles calm green <-> red conflict with ZERO vertical layout shift! */}
            <div
              role={st.evalOutput.feasible ? "status" : "alert"}
              title={st.evalOutput.feasible ? "当前参数满足全部安全间隔、车底与频率约束" : conflictSummary}
              className={`mt-2 flex h-7 items-center gap-2 overflow-hidden rounded-lg border px-2.5 text-xs transition-colors ${
                st.evalOutput.feasible
                  ? "border-[#dce6e0] bg-[#f4f8f6] text-[#124f40]"
                  : "border-red-300 bg-red-50 text-red-900"
              }`}
            >
              {st.evalOutput.feasible ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#15803d]" />
                  <span className="truncate font-medium">方案可行 · 满足全部间隔与资源约束（按空格键可随时播放/暂停）</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-700" />
                  <span className="shrink-0 font-bold">存在约束冲突：</span>
                  <span className="min-w-0 truncate font-medium">{conflictSummary}</span>
                </>
              )}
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
              />
            </div>
          )}

          {st.activeTab === "clockStrip" && supportsClock && (
            <ClockAndStripView
              scenario={st.scenario}
              draft={st.draft}
              evalOut={st.evalOutput}
              simTime={st.simTime}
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
              onApplyParams={(patch) => st.updateDraft(patch)}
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
          hasValidReferenceOptimal={st.hasValidReferenceOptimal}
          onApplyOptimal={st.applyOptimal}
          onOpenAnalysis={() => st.setActiveTab("regimeRules")}
          onClose={() => st.setShowCompareModal(false)}
        />
      )}

      {/* Global Top-Level Cross-Scenario Laws Modal (shown once at app level instead of repeated per scenario!) */}
      {st.showLawsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="global-laws-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) st.setShowLawsModal(false);
          }}
        >
          <div className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-xl border border-[#ccd8d1] bg-white p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h2 id="global-laws-title" className="text-base font-bold text-[#172822]">
                跨场景通用调度规律总览（F1–F6）
              </h2>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => st.setShowLawsModal(false)}
                className="rounded p-1 text-[#4b6158] hover:bg-[#f4f6f4]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {Object.entries(WEB_CATALOG.laws).map(([id, law]) => (
                <div key={id} className="rounded-lg border border-[#dce6e0] bg-[#f9fbfa] p-3 text-xs">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="font-mono text-sm font-bold text-[#124f40]">{id}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                        law.verdict === "confirmed" ? "bg-[#e9f2ec] text-[#124f40]" : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {law.verdict === "confirmed" ? "已证实" : "附条件成立"}
                    </span>
                  </div>
                  <p className="leading-relaxed text-[#2f453c]">{law.summary}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
