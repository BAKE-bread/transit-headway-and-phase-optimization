import { create } from "zustand";
import { bridge, WEB_CATALOG } from "../bridge/client";
import { defaultDraftFromBundle } from "../evaluator/core";
import type { DraftControls, EvalOutput, OperatingScenario } from "../evaluator/types";

const STORAGE_KEY = "transit_opt_personal_bests_v1";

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
    // Ignore storage quota errors in restricted environments
  }
}

export interface PinnedSnapshot {
  label: string;
  draft: DraftControls;
  output: EvalOutput;
}

interface AppState {
  scenarioId: string;
  scenario: OperatingScenario;
  draft: DraftControls;
  history: DraftControls[];
  evalOutput: EvalOutput;
  optimalOutput: EvalOutput;
  snapshot: PinnedSnapshot | null;
  personalBests: Record<string, number>;
  activeTab: "overview" | "clockStrip" | "regimeRules" | "cube3d" | "dataTable";
  simTime: number;
  playing: boolean;
  speed: number;
  showHint: boolean;
  selectedRuleId: string | null;

  selectScenario: (id: string) => void;
  updateDraft: (patch: Partial<DraftControls>, recordHistory?: boolean) => void;
  undoDraft: () => void;
  applyOptimal: () => void;
  applyBaseline: () => void;
  pinSnapshot: () => void;
  clearSnapshot: () => void;
  clearPersonalBests: () => void;
  importScenarioJson: (raw: OperatingScenario) => void;
  setActiveTab: (tab: AppState["activeTab"]) => void;
  setSimTime: (t: number) => void;
  togglePlaying: () => void;
  setSpeed: (s: number) => void;
  dismissHint: () => void;
  setSelectedRuleId: (id: string | null) => void;
}

const initialId = "p2_dual_hub_sync";
const initBundle = WEB_CATALOG.scenarios[initialId];
const initDraft = defaultDraftFromBundle(initBundle.scenario, initBundle.baseline);
const initOptDraft = defaultDraftFromBundle(initBundle.scenario, initBundle.optimal);
const initEval = bridge.evalSync(initBundle.scenario, initDraft);
const initOptEval = bridge.evalSync(initBundle.scenario, initOptDraft);

function updateBestRecord(
  bests: Record<string, number>,
  id: string,
  out: EvalOutput,
): Record<string, number> {
  if (!out.feasible) return bests;
  const prev = bests[id];
  const improved =
    prev === undefined ||
    (out.lowerIsBetter ? out.primaryMetricValue < prev - 1e-6 : out.primaryMetricValue > prev + 1e-6);
  if (!improved) return bests;
  const next = { ...bests, [id]: Math.round(out.primaryMetricValue * 1000) / 1000 };
  savePersonalBests(next);
  return next;
}

export const useAppStore = create<AppState>((set, get) => ({
  scenarioId: initialId,
  scenario: initBundle.scenario,
  draft: initDraft,
  history: [],
  evalOutput: initEval,
  optimalOutput: initOptEval,
  snapshot: null,
  personalBests: loadPersonalBests(),
  activeTab: "overview",
  simTime: 0,
  playing: true,
  speed: 6,
  showHint: true,
  selectedRuleId: null,

  selectScenario: (id) => {
    const b = bridge.loadBundle(id);
    const dBase = defaultDraftFromBundle(b.scenario, b.baseline);
    const dOpt = defaultDraftFromBundle(b.scenario, b.optimal);
    const out = bridge.evalSync(b.scenario, dBase);
    const optOut = bridge.evalSync(b.scenario, dOpt);
    const curTab = get().activeTab;
    const supports3D = ["P2", "P4", "P5"].includes(b.scenario.meta.problem_type);
    set({
      scenarioId: id,
      scenario: b.scenario,
      draft: dBase,
      history: [],
      evalOutput: out,
      optimalOutput: optOut,
      snapshot: null,
      simTime: 0,
      activeTab: curTab === "cube3d" && !supports3D ? "overview" : curTab,
      selectedRuleId: null,
    });
  },

  updateDraft: (patch, recordHistory = true) => {
    const st = get();
    const nextDraft: DraftControls = { ...st.draft, ...patch };
    const out = bridge.evalSync(st.scenario, nextDraft);
    const nextBests = updateBestRecord(st.personalBests, st.scenarioId, out);
    set({
      draft: nextDraft,
      history: recordHistory ? [...st.history.slice(-24), st.draft] : st.history,
      evalOutput: out,
      personalBests: nextBests,
    });
  },

  undoDraft: () => {
    const st = get();
    if (st.history.length === 0) return;
    const prev = st.history[st.history.length - 1];
    const out = bridge.evalSync(st.scenario, prev);
    set({ draft: prev, history: st.history.slice(0, -1), evalOutput: out });
  },

  applyOptimal: () => {
    const st = get();
    const b = bridge.loadBundle(st.scenarioId);
    const dOpt = {
      ...defaultDraftFromBundle(st.scenario, b.optimal),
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
    const dBase = defaultDraftFromBundle(st.scenario, b.baseline);
    const out = bridge.evalSync(st.scenario, dBase);
    set({ draft: dBase, history: [...st.history.slice(-24), st.draft], evalOutput: out });
  },

  pinSnapshot: () => {
    const st = get();
    set({ snapshot: { label: "已钉住快照", draft: st.draft, output: st.evalOutput } });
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
      history: [],
      evalOutput: out,
      optimalOutput: out,
      snapshot: null,
      simTime: 0,
    });
  },

  setActiveTab: (tab) => set({ activeTab: tab }),
  setSimTime: (t) => set({ simTime: t }),
  togglePlaying: () => set((s) => ({ playing: !s.playing })),
  setSpeed: (s) => set({ speed: s }),
  dismissHint: () => set({ showHint: false }),
  setSelectedRuleId: (id) => set({ selectedRuleId: id }),
}));
