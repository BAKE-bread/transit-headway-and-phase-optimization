import React, { Suspense, useEffect } from "react";
import { Play, Pause, AlertTriangle } from "lucide-react";
import { bridge } from "./bridge/client";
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

const LazySpaceTimeCube = React.lazy(() => import("./views/SpaceTimeCubeView"));

export const App: React.FC = () => {
  const st = useAppStore();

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
      const maxT = Math.max(10, cur.evalOutput.playbackWindow);
      const nextT = (cur.simTime + dtSec * cur.speed * 0.35) % maxT;
      cur.setSimTime(nextT);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [st.playing]);

  const bundle = bridge.loadBundle(st.scenarioId);
  const pt = st.scenario.meta.problem_type;
  const supportsOverview = pt !== "P6";
  const supportsClock = ["P2", "P3", "P4", "P6", "P7"].includes(pt);
  const supports3D = ["P2", "P4", "P5"].includes(pt);
  const meta = SCENARIO_META[st.scenarioId];

  const tabs: { key: typeof st.activeTab; label: string }[] = [
    ...(supportsOverview ? [{ key: "overview" as const, label: t("tabs.overview") }] : []),
    ...(supportsClock ? [{ key: "clockStrip" as const, label: t("tabs.clockStrip") }] : []),
    { key: "regimeRules", label: t("tabs.regimeRules") },
    ...(supports3D ? [{ key: "cube3d" as const, label: t("tabs.cube3d") }] : []),
    { key: "dataTable", label: t("tabs.dataTable") },
  ];

  return (
    <div className="min-h-screen bg-[#f4f6f4] text-[#172822]">
      <a href="#main-workspace" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:shadow">
        {t("app.skipToMain")}
      </a>

      {/* Minimal Header */}
      <header className="border-b-4 border-[#367e65] bg-[#12372e] text-white">
        <div className="mx-auto flex max-w-[1480px] items-center justify-between px-4 py-3">
          <h1 className="text-lg font-bold tracking-tight sm:text-xl">{t("app.title")}</h1>
        </div>
      </header>

      {/* Main 3-column workspace */}
      <main id="main-workspace" className="mx-auto grid max-w-[1480px] grid-cols-1 gap-4 p-4 xl:grid-cols-[232px_minmax(0,1fr)_316px]">
        <ScenarioSidebar activeId={st.scenarioId} onSelect={st.selectScenario} />

        {/* Center: Goal Bar + Prominent Conflict Alert + Tabs + Views */}
        <div className="min-w-0 space-y-3">
          {meta && (
            <div className="rounded-xl border border-[#ccd8d1] bg-white px-3.5 py-2.5">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-bold text-[#124f40]">{meta.title}</span>
                <span className="text-xs text-[#2f453c]">{meta.goal}</span>
              </div>
            </div>
          )}

          {/* Prominent Top Constraint Conflict Banner (impossible to miss on any screen size!) */}
          {!st.evalOutput.feasible && (
            <div role="alert" className="flex items-start gap-2.5 rounded-xl border-2 border-red-300 bg-red-50 px-3.5 py-2.5 text-xs text-red-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
              <div className="space-y-0.5">
                <div className="font-bold">存在约束冲突</div>
                {st.evalOutput.infeasibilityReasons.map((reason, i) => (
                  <div key={i}>{reason}</div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#ccd8d1] bg-white px-3 py-2">
            <div role="tablist" className="flex flex-wrap gap-1">
              {tabs.map((tab) => (
                <button
                  key={tab.key}
                  role="tab"
                  aria-selected={st.activeTab === tab.key}
                  type="button"
                  onClick={() => st.setActiveTab(tab.key)}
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
              />
            </div>
          )}

          {st.activeTab === "clockStrip" && supportsClock && (
            <ClockAndStripView
              scenario={st.scenario}
              draft={st.draft}
              evalOut={st.evalOutput}
              onDraftChange={st.updateDraft}
            />
          )}

          {st.activeTab === "regimeRules" && (
            <RegimeAndRulesView
              bundle={bundle}
              evalOut={st.evalOutput}
              onApplyParams={(patch) => st.updateDraft(patch)}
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
          onApplyOptimal={st.applyOptimal}
          onOpenAnalysis={() => st.setActiveTab("regimeRules")}
          onClose={() => st.setShowCompareModal(false)}
        />
      )}
    </div>
  );
};
