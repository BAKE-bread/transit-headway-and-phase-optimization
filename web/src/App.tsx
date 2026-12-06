import React, { Suspense, useEffect, useState } from "react";
import { Play, Pause, X } from "lucide-react";
import { bridge, type RuntimeCapabilities } from "./bridge/client";
import { useAppStore } from "./store/useAppStore";
import { ScenarioSidebar } from "./components/ScenarioSidebar";
import { ControlPanel } from "./components/ControlPanel";
import { SchematicView } from "./views/SchematicView";
import { OperatingDiagramView } from "./views/OperatingDiagramView";
import { ClockAndStripView } from "./views/ClockAndStripView";
import { RegimeAndRulesView } from "./views/RegimeAndRulesView";
import { DataTableView } from "./views/DataTableView";
import { t } from "./locales";

const LazySpaceTimeCube = React.lazy(() => import("./views/SpaceTimeCubeView"));

export const App: React.FC = () => {
  const st = useAppStore();
  const [caps, setCaps] = useState<RuntimeCapabilities | null>(null);

  useEffect(() => {
    bridge.getCapabilities().then(setCaps);
  }, []);

  // Gentle animation loop for V1 live train playback (respects prefers-reduced-motion)
  useEffect(() => {
    if (!st.playing) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dtSec = (now - last) / 1000;
      last = now;
      const cur = useAppStore.getState();
      const maxT = Math.max(10, cur.evalOutput.cycleOrHorizon);
      const nextT = (cur.simTime + dtSec * cur.speed * 0.25) % maxT;
      cur.setSimTime(nextT);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [st.playing]);

  const bundle = bridge.loadBundle(st.scenarioId);
  const supports3D = ["P2", "P4", "P5"].includes(st.scenario.meta.problem_type);

  return (
    <div className="min-h-screen bg-[#f4f6f4] text-[#172822]">
      <a href="#main-workspace" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:shadow">
        {t("app.skipToMain")}
      </a>

      {/* Top Header */}
      <header className="border-b-4 border-[#367e65] bg-[#12372e] text-white">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div>
            <h1 className="text-lg font-bold tracking-tight sm:text-xl">{t("app.title")}</h1>
            <p className="text-xs text-[#d6e8df]">{t("app.subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full border border-white/25 bg-white/10 px-3 py-1 font-medium">
              {caps?.runtime === "desktop" ? t("app.runtimeDesktop") : t("app.runtimeWeb")}
            </span>
          </div>
        </div>
      </header>

      {/* Dismissible First-Run Contextual Hint */}
      {st.showHint && (
        <div className="border-b border-[#ccd8d1] bg-[#e9f2ec]">
          <div className="mx-auto flex max-w-[1480px] items-center justify-between gap-2 px-4 py-2 text-xs text-[#124f40]">
            <span>{t("app.firstHint")}</span>
            <button type="button" onClick={st.dismissHint} aria-label={t("app.dismissHint")} className="rounded p-0.5 hover:bg-[#d5e7dc]">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main 3-column workspace */}
      <main id="main-workspace" className="mx-auto grid max-w-[1480px] grid-cols-1 gap-4 p-4 xl:grid-cols-[240px_minmax(0,1fr)_310px]">
        {/* Left: Scenario Library */}
        <ScenarioSidebar activeId={st.scenarioId} onSelect={st.selectScenario} />

        {/* Center: Dynamic Views + Tabs + Playback Strip */}
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#ccd8d1] bg-white px-3 py-2">
            <div role="tablist" className="flex flex-wrap gap-1">
              {(
                [
                  ["overview", t("tabs.overview")],
                  ["clockStrip", t("tabs.clockStrip")],
                  ["regimeRules", t("tabs.regimeRules")],
                  ...(supports3D ? ([["cube3d", t("tabs.cube3d")]] as const) : []),
                  ["dataTable", t("tabs.dataTable")],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  role="tab"
                  aria-selected={st.activeTab === tabKey}
                  type="button"
                  onClick={() => st.setActiveTab(tabKey)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    st.activeTab === tabKey ? "bg-[#124f40] text-white" : "text-[#4b6158] hover:bg-[#f4f6f4]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Playback Controls */}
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
          </div>

          {st.activeTab === "overview" && (
            <div className="space-y-3">
              <SchematicView scenario={st.scenario} evalOut={st.evalOutput} simTime={st.simTime} />
              <OperatingDiagramView
                scenario={st.scenario}
                draft={st.draft}
                evalOut={st.evalOutput}
                simTime={st.simTime}
                onDraftChange={st.updateDraft}
              />
            </div>
          )}

          {st.activeTab === "clockStrip" && (
            <ClockAndStripView
              scenario={st.scenario}
              draft={st.draft}
              evalOut={st.evalOutput}
              onDraftChange={st.updateDraft}
            />
          )}

          {st.activeTab === "regimeRules" && <RegimeAndRulesView bundle={bundle} evalOut={st.evalOutput} />}

          {st.activeTab === "cube3d" && supports3D && (
            <Suspense
              fallback={
                <div className="rounded-xl border border-[#ccd8d1] bg-white p-8 text-center text-sm text-[#4b6158]">
                  {t("views.cubeLoading")}
                </div>
              }
            >
              <LazySpaceTimeCube scenario={st.scenario} evalOut={st.evalOutput} />
            </Suspense>
          )}

          {st.activeTab === "dataTable" && <DataTableView scenario={st.scenario} evalOut={st.evalOutput} />}
        </div>

        {/* Right: Decision Controls & Metrics */}
        <ControlPanel
          scenario={st.scenario}
          draft={st.draft}
          evalOut={st.evalOutput}
          optimalOut={st.optimalOutput}
          snapshot={st.snapshot}
          personalBest={st.personalBests[st.scenarioId]}
          canUndo={st.history.length > 0}
          onUpdateDraft={st.updateDraft}
          onUndo={st.undoDraft}
          onApplyOptimal={st.applyOptimal}
          onApplyBaseline={st.applyBaseline}
          onPinSnapshot={st.pinSnapshot}
          onClearSnapshot={st.clearSnapshot}
          onClearPersonalBests={st.clearPersonalBests}
          onWhyOptimal={() => st.setActiveTab("regimeRules")}
          onImportScenario={st.importScenarioJson}
        />
      </main>
    </div>
  );
};
