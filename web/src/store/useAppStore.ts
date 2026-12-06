import { create } from "zustand";
import { bridge, WEB_CATALOG } from "../bridge/client";
import { defaultDraftFromBundle } from "../evaluator/core";
import type { DraftControls, EvalOutput, OperatingScenario, ScenarioBundle } from "../evaluator/types";

const STORAGE_KEY = "transit_opt_personal_bests_v3";

function loadPersonalBests(): Record<string, number> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePersonalBests(rec: Record<string, number>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rec));
  } catch {
    // Ignore storage quota errors
  }
}

export interface PinnedSnapshot {
  label: string;
  draft: DraftControls;
  output: EvalOutput;
}

function buildInitialDraft(bundle: ScenarioBundle): DraftControls {
  const scen = bundle.scenario;
  const pt = scen.meta.problem_type;
  const base = defaultDraftFromBundle(scen, bundle.baseline);
  if (pt === "P3" && (base.kShort ?? 0) === 0) {
    const opt = defaultDraftFromBundle(scen, bundle.optimal);
    if ((opt.kShort ?? 0) > 0) {
      const T = opt.cyclePeriod ?? 12;
      for (const delta of [2.5, 2, -2, 1.5, 1]) {
        const cand: DraftControls = {
          ...opt,
          offsetShort: (((opt.offsetShort ?? 0) + delta) % T + T) % T,
        };
        if (bridge.evalSync(scen, cand).feasible) return cand;
      }
      return opt;
    }
  }
  if (pt === "P7" && (base.kExpress ?? 0) === 0) {
    const opt = defaultDraftFromBundle(scen, bundle.optimal);
    if ((opt.kExpress ?? 0) > 0) {
      const T = opt.cyclePeriod ?? 60;
      for (const delta of [2, -2, 1.5, -1.5, 1]) {
        const cand: DraftControls = {
          ...opt,
          expressOffset: (((opt.expressOffset ?? 0) + delta) % T + T) % T,
        };
        if (bridge.evalSync(scen, cand).feasible) return cand;
      }
      return opt;
    }
  }
  return base;
}

/** Re-evaluate reference optimal under active Overlay B / sharedPool flags so distance-to-optimal stays exact. */
function evalOptimalUnderToggles(
  scenario: OperatingScenario,
  baseOptDraft: DraftControls,
  curDraft: DraftControls,
): EvalOutput {
  const synced: DraftControls = {
    ...baseOptDraft,
    arrivalMode: curDraft.arrivalMode,
    allowBranchTransfer: curDraft.allowBranchTransfer,
    sharedPool: curDraft.sharedPool,
  };
  return bridge.evalSync(scenario, synced);
}

interface AppState {
  scenarioId: string;
  scenario: OperatingScenario;
  draft: DraftControls;
  baselineDraft: DraftControls;
  optimalDraft: DraftControls;
  history: DraftControls[];
  evalOutput: EvalOutput;
  baselineOutput: EvalOutput;
  optimalOutput: EvalOutput;
  snapshot: PinnedSnapshot | null;
  personalBests: Record<string, number>;
  activeTab: "overview" | "clockStrip" | "regimeRules" | "cube3d" | "dataTable";
  simTime: number;
  playing: boolean;
  speed: number;
  showCompareModal: boolean;
  selectedRuleId: string | null;

  selectScenario: (id: string) => void;
  updateDraft: (patch: Partial<DraftControls>, recordHistory?: boolean) => void;
  undoDraft: () => void;
  applyOptimal: () => void;
  applyOptimalForCurrentHeadway: () => void;
  applyBaseline: () => void;
  pinSnapshot: () => void;
  clearSnapshot: () => void;
  clearPersonalBests: () => void;
  importScenarioJson: (raw: OperatingScenario) => void;
  setActiveTab: (tab: AppState["activeTab"]) => void;
  setSimTime: (t: number) => void;
  togglePlaying: () => void;
  setPlaying: (v: boolean) => void;
  setSpeed: (s: number) => void;
  setShowCompareModal: (v: boolean) => void;
  setSelectedRuleId: (id: string | null) => void;
}

const initialId = "p0_peak_ramp";
const initBundle = WEB_CATALOG.scenarios[initialId];
const initBaseDraft = defaultDraftFromBundle(initBundle.scenario, initBundle.baseline);
const initDraft = buildInitialDraft(initBundle);
const initOptDraft = defaultDraftFromBundle(initBundle.scenario, initBundle.optimal);
const initEval = bridge.evalSync(initBundle.scenario, initDraft);
const initBaseEval = bridge.evalSync(initBundle.scenario, initBaseDraft);
const initOptEval = bridge.evalSync(initBundle.scenario, initOptDraft);

function updateBestRecord(
  bests: Record<string, number>,
  id: string,
  out: EvalOutput,
): Record<string, number> {
  if (!out.feasible) return bests;
  const rounded = Math.round(out.primaryMetricValue * 100) / 100;
  const prev = bests[id];
  const improved =
    prev === undefined ||
    (out.lowerIsBetter ? rounded < prev - 1e-6 : rounded > prev + 1e-6);
  if (!improved) return bests;
  const next = { ...bests, [id]: rounded };
  savePersonalBests(next);
  return next;
}

export const useAppStore = create<AppState>((set, get) => ({
  scenarioId: initialId,
  scenario: initBundle.scenario,
  draft: initDraft,
  baselineDraft: initBaseDraft,
  optimalDraft: initOptDraft,
  history: [],
  evalOutput: initEval,
  baselineOutput: initBaseEval,
  optimalOutput: initOptEval,
  snapshot: null,
  personalBests: loadPersonalBests(),
  activeTab: "overview",
  simTime: 0,
  playing: true,
  speed: 6,
  showCompareModal: false,
  selectedRuleId: null,

  selectScenario: (id) => {
    const b = bridge.loadBundle(id);
    const dBase = defaultDraftFromBundle(b.scenario, b.baseline);
    const dStart = buildInitialDraft(b);
    const dOpt = defaultDraftFromBundle(b.scenario, b.optimal);
    const out = bridge.evalSync(b.scenario, dStart);
    const baseOut = bridge.evalSync(b.scenario, dBase);
    const optOut = bridge.evalSync(b.scenario, dOpt);
    const pt = b.scenario.meta.problem_type;
    const curTab = get().activeTab;
    const supportsOverview = pt !== "P6";
    const supports3D = ["P2", "P4", "P5"].includes(pt);
    const supportsClock = ["P2", "P3", "P4", "P6", "P7"].includes(pt);
    let nextTab = curTab;
    if (pt === "P6" && (curTab === "overview" || curTab === "cube3d")) nextTab = "clockStrip";
    else if (curTab === "overview" && !supportsOverview) nextTab = "clockStrip";
    else if (curTab === "cube3d" && !supports3D) nextTab = supportsOverview ? "overview" : "clockStrip";
    else if (curTab === "clockStrip" && !supportsClock) nextTab = "overview";
    else if (pt !== "P6" && get().scenario.meta.problem_type === "P6" && curTab === "clockStrip") nextTab = "overview";

    set({
      scenarioId: id,
      scenario: b.scenario,
      draft: dStart,
      baselineDraft: dBase,
      optimalDraft: dOpt,
      history: [],
      evalOutput: out,
      baselineOutput: baseOut,
      optimalOutput: optOut,
      snapshot: null,
      simTime: 0,
      activeTab: nextTab,
      showCompareModal: false,
      selectedRuleId: null,
    });
  },

  updateDraft: (patch, recordHistory = true) => {
    const st = get();
    const nextDraft: DraftControls = { ...st.draft, ...patch };
    const out = bridge.evalSync(st.scenario, nextDraft);
    const togglesChanged =
      nextDraft.arrivalMode !== st.draft.arrivalMode ||
      nextDraft.allowBranchTransfer !== st.draft.allowBranchTransfer ||
      nextDraft.sharedPool !== st.draft.sharedPool;
    const nextOptOut = togglesChanged
      ? evalOptimalUnderToggles(st.scenario, st.optimalDraft, nextDraft)
      : st.optimalOutput;
    const nextBests = updateBestRecord(st.personalBests, st.scenarioId, out);
    set({
      draft: nextDraft,
      history: recordHistory ? [...st.history.slice(-24), st.draft] : st.history,
      evalOutput: out,
      optimalOutput: nextOptOut,
      personalBests: nextBests,
    });
  },

  undoDraft: () => {
    const st = get();
    if (st.history.length === 0) return;
    const prev = st.history[st.history.length - 1];
    const out = bridge.evalSync(st.scenario, prev);
    const nextOptOut = evalOptimalUnderToggles(st.scenario, st.optimalDraft, prev);
    set({ draft: prev, history: st.history.slice(0, -1), evalOutput: out, optimalOutput: nextOptOut });
  },

  applyOptimal: () => {
    const st = get();
    const b = bridge.loadBundle(st.scenarioId);
    const dOpt: DraftControls = {
      ...defaultDraftFromBundle(st.scenario, b.optimal),
      arrivalMode: st.draft.arrivalMode,
      allowBranchTransfer: st.draft.allowBranchTransfer,
      sharedPool: st.draft.sharedPool,
    };
    const out = bridge.evalSync(st.scenario, dOpt);
    const nextBests = updateBestRecord(st.personalBests, st.scenarioId, out);
    set({ draft: dOpt, history: [...st.history.slice(-24), st.draft], evalOutput: out, optimalOutput: out, personalBests: nextBests });
  },

  applyOptimalForCurrentHeadway: () => {
    const st = get();
    const b = bridge.loadBundle(st.scenarioId);
    const hKey = String(st.draft.mainHeadway ?? 10);
    const targetSrc = b.optimal_by_headway?.[hKey] ?? b.optimal;
    const dOpt: DraftControls = {
      ...defaultDraftFromBundle(st.scenario, targetSrc),
      arrivalMode: st.draft.arrivalMode,
      allowBranchTransfer: st.draft.allowBranchTransfer,
      sharedPool: st.draft.sharedPool,
    };
    const out = bridge.evalSync(st.scenario, dOpt);
    const nextBests = updateBestRecord(st.personalBests, st.scenarioId, out);
    set({ draft: dOpt, history: [...st.history.slice(-24), st.draft], evalOutput: out, personalBests: nextBests });
  },

  applyBaseline: () => {
    const st = get();
    const b = bridge.loadBundle(st.scenarioId);
    const dInit = buildInitialDraft(b);
    const out = bridge.evalSync(st.scenario, dInit);
    const nextOptOut = evalOptimalUnderToggles(st.scenario, st.optimalDraft, dInit);
    set({ draft: dInit, history: [...st.history.slice(-24), st.draft], evalOutput: out, optimalOutput: nextOptOut });
  },

  pinSnapshot: () => {
    const st = get();
    set({ snapshot: { label: "对比快照", draft: st.draft, output: st.evalOutput } });
  },

  clearSnapshot: () => set({ snapshot: null }),

  clearPersonalBests: () => {
    savePersonalBests({});
    set({ personalBests: {} });
  },

  importScenarioJson: (raw) => {
    const dBase = defaultDraftFromBundle(raw, raw.optimization.baseline ?? {});
    const out = bridge.evalSync(raw, dBase);
    set({
      scenarioId: raw.meta.id,
      scenario: raw,
      draft: dBase,
      baselineDraft: dBase,
      optimalDraft: dBase,
      history: [],
      evalOutput: out,
      baselineOutput: out,
      optimalOutput: out,
      snapshot: null,
      simTime: 0,
    });
  },

  setActiveTab: (tab) => set({ activeTab: tab }),
  setSimTime: (t) => set({ simTime: t }),
  togglePlaying: () => set((s) => ({ playing: !s.playing })),
  setPlaying: (v) => set({ playing: v }),
  setSpeed: (s) => set({ speed: s }),
  setShowCompareModal: (v) => set({ showCompareModal: v }),
  setSelectedRuleId: (id) => set({ selectedRuleId: id }),
}));
