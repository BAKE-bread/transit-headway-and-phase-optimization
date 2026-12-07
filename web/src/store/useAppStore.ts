import { create } from "zustand";
import {
  bridge,
  WEB_CATALOG,
  WEB_DEFAULT_CAPABILITIES,
  type DesktopEventMessage,
  type LiveSweepResult,
  type RuntimeCapabilities,
} from "../bridge/client";
import { defaultDraftFromBundle, validateImportedPayload } from "../evaluator/core";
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

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  } catch {
    return false;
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
  if (pt === "P0" || pt === "P1") {
    return { ...base, p01Blend: 0, p01Shift: 0 };
  }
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
      const T = opt.cyclePeriod ?? 20;
      for (const delta of [1.5, -1.5, 1, -1, 0.5]) {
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

function chooseValidTab(
  pt: string,
  prevPt: string,
  curTab: AppState["activeTab"],
): AppState["activeTab"] {
  const supportsOverview = pt !== "P6";
  const supports3D = ["P2", "P4", "P5"].includes(pt);
  const supportsClock = ["P2", "P3", "P4", "P6", "P7"].includes(pt);
  let nextTab = curTab;
  if (pt === "P6" && (curTab === "overview" || curTab === "cube3d")) nextTab = "clockStrip";
  else if (curTab === "overview" && !supportsOverview) nextTab = "clockStrip";
  else if (curTab === "cube3d" && !supports3D) nextTab = supportsOverview ? "overview" : "clockStrip";
  else if (curTab === "clockStrip" && !supportsClock) nextTab = "overview";
  else if (pt !== "P6" && prevPt === "P6" && curTab === "clockStrip") nextTab = "overview";
  return nextTab;
}

/**
 * Constraint-aware reference optimal resolver:
 * - For custom imported scenarios: marks valid=false (never confuses imported draft with true optimum).
 * - For P4 & P7: scans precomputed feasible candidate pool under the user's ACTIVE fleetMaxOverride,
 *   maxTphLimit, maxLocalWait, and p7Bidirectional constraints; if NONE is feasible, marks valid=false!
 * - For P5: preserves user's active curfew and picks curfew-matched optimal.
 */
function resolveReferenceOptimal(
  scenarioId: string,
  isCustom: boolean,
  scenario: OperatingScenario,
  fallbackOptDraft: DraftControls,
  curDraft: DraftControls,
): { valid: boolean; draft: DraftControls; output: EvalOutput } {
  const pt = scenario.meta.problem_type;
  if (isCustom || !WEB_CATALOG.scenarios[scenarioId]) {
    const curOut = bridge.evalSync(scenario, curDraft);
    return { valid: false, draft: fallbackOptDraft, output: curOut };
  }

  const b = WEB_CATALOG.scenarios[scenarioId];
  const commonToggles = {
    arrivalMode: curDraft.arrivalMode,
    allowBranchTransfer: curDraft.allowBranchTransfer,
    sharedPool: curDraft.sharedPool,
  };

  if (pt === "P4" || pt === "P7") {
    const rawPool =
      pt === "P7"
        ? [
            ...(curDraft.p7Bidirectional && b.optimal_bidirectional ? [b.optimal_bidirectional] : [b.optimal]),
            ...((curDraft.p7Bidirectional ? b.candidates_bidirectional : b.candidates) ?? []),
          ]
        : [b.optimal, ...(b.candidates ?? [])];

    let bestDraft: DraftControls | null = null;
    let bestOut: EvalOutput | null = null;
    for (const src of rawPool) {
      if (!src) continue;
      const cand: DraftControls = {
        ...defaultDraftFromBundle(scenario, src),
        ...commonToggles,
        fleetMaxOverride: curDraft.fleetMaxOverride,
        maxTphLimit: curDraft.maxTphLimit,
        ...(pt === "P7"
          ? {
              p7Bidirectional: Boolean(curDraft.p7Bidirectional),
              maxLocalWait: curDraft.maxLocalWait,
            }
          : {}),
      };
      const out = bridge.evalSync(scenario, cand);
      if (out.feasible) {
        if (
          !bestOut ||
          (out.lowerIsBetter
            ? out.primaryMetricValue < bestOut.primaryMetricValue - 1e-6
            : out.primaryMetricValue > bestOut.primaryMetricValue + 1e-6)
        ) {
          bestDraft = cand;
          bestOut = out;
        }
      }
    }
    if (bestDraft && bestOut) {
      return { valid: true, draft: bestDraft, output: bestOut };
    }
    // No precomputed candidate satisfies the user's tightened constraints!
    const fallbackOut = bridge.evalSync(scenario, { ...defaultDraftFromBundle(scenario, b.optimal), ...commonToggles });
    return { valid: false, draft: fallbackOptDraft, output: fallbackOut };
  }

  let refDraft = fallbackOptDraft;
  if (pt === "P5" && b.optimal_by_curfew && curDraft.curfew !== undefined) {
    const ck = (Math.round(curDraft.curfew * 2) / 2).toFixed(1);
    const matched = b.optimal_by_curfew[ck];
    refDraft = { ...defaultDraftFromBundle(scenario, matched ?? b.optimal), curfew: curDraft.curfew };
  } else {
    refDraft = defaultDraftFromBundle(scenario, b.optimal);
  }

  const synced: DraftControls = {
    ...refDraft,
    ...commonToggles,
    ...(pt === "P0" || pt === "P1" ? { p01Blend: 100, p01Shift: 0 } : {}),
    ...(pt === "P5" && curDraft.curfew !== undefined ? { curfew: curDraft.curfew } : {}),
  };
  const out = bridge.evalSync(scenario, synced);
  return { valid: out.feasible, draft: synced, output: out };
}

interface SavedScenarioState {
  draft: DraftControls;
  history: DraftControls[];
  snapshot: PinnedSnapshot | null;
}

export interface ActiveDesktopTask {
  taskId: string;
  kind: "solve" | "sweep";
  pct: number;
  completed: number;
  total: number;
  elapsedMs: number;
  message: string;
  bestObjective?: number;
}

interface AppState {
  scenarioId: string;
  isCustomScenario: boolean;
  hasValidReferenceOptimal: boolean;
  importError: string | null;
  capabilities: RuntimeCapabilities;
  activeTask: ActiveDesktopTask | null;
  taskError: string | null;
  lastSolveNotice: string | null;
  liveSweepResult: LiveSweepResult | null;
  liveBundleOverride: ScenarioBundle | null;
  scenario: OperatingScenario;
  draft: DraftControls;
  baselineDraft: DraftControls;
  optimalDraft: DraftControls;
  history: DraftControls[];
  savedDrafts: Record<string, SavedScenarioState>;
  evalOutput: EvalOutput;
  baselineOutput: EvalOutput;
  optimalOutput: EvalOutput;
  snapshot: PinnedSnapshot | null;
  personalBests: Record<string, number>;
  activeTab: "overview" | "clockStrip" | "regimeRules" | "cube3d" | "dataTable";
  simTime: number;
  p6ActiveScenarioIdx: number;
  playing: boolean;
  speed: number;
  showCompareModal: boolean;
  showLawsModal: boolean;
  selectedRuleId: string | null;

  initCapabilities: () => Promise<void>;
  startLiveSolve: () => Promise<void>;
  startLiveSweep: (xSteps?: number, ySteps?: number) => Promise<void>;
  cancelActiveTask: () => Promise<void>;
  openNativeProject: () => Promise<void>;
  saveNativeProject: () => Promise<void>;
  clearTaskNotices: () => void;
  selectScenario: (id: string) => void;
  updateDraft: (patch: Partial<DraftControls>, recordHistory?: boolean) => void;
  commitHistorySnapshot: (prevDraft: DraftControls) => void;
  undoDraft: () => void;
  applyOptimal: () => void;
  applyOptimalForCurrentHeadway: () => void;
  applyBaseline: () => void;
  pinSnapshot: () => void;
  clearSnapshot: () => void;
  clearPersonalBests: () => void;
  importScenarioJson: (raw: unknown) => { ok: boolean; error?: string };
  clearImportError: () => void;
  setActiveTab: (tab: AppState["activeTab"]) => void;
  setSimTime: (t: number) => void;
  setP6ActiveScenarioIdx: (idx: number) => void;
  togglePlaying: () => void;
  setPlaying: (v: boolean) => void;
  setSpeed: (s: number) => void;
  setShowCompareModal: (v: boolean) => void;
  setShowLawsModal: (v: boolean) => void;
  setSelectedRuleId: (id: string | null) => void;
}

function saveBuiltInDraft(state: AppState): AppState["savedDrafts"] {
  if (state.isCustomScenario) return state.savedDrafts;
  const { scenarioId, draft, history, snapshot, savedDrafts } = state;
  return { ...savedDrafts, [scenarioId]: { draft, history, snapshot } };
}

const initialId = "p0_peak_ramp";
const initBundle = WEB_CATALOG.scenarios[initialId];
const initBaseDraft = { ...defaultDraftFromBundle(initBundle.scenario, initBundle.baseline), p01Blend: 0, p01Shift: 0 };
const initDraft = buildInitialDraft(initBundle);
const initOptDraft = { ...defaultDraftFromBundle(initBundle.scenario, initBundle.optimal), p01Blend: 100, p01Shift: 0 };
const initEval = bridge.evalSync(initBundle.scenario, initDraft);
const initBaseEval = bridge.evalSync(initBundle.scenario, initBaseDraft);
const initOptEval = bridge.evalSync(initBundle.scenario, initOptDraft);

function updateBestRecord(
  bests: Record<string, number>,
  id: string,
  out: EvalOutput,
  isCustom: boolean,
): Record<string, number> {
  if (isCustom || !out.feasible) return bests;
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

let desktopEventsUnsub: (() => void) | null = null;

export const useAppStore = create<AppState>((set, get) => ({
  scenarioId: initialId,
  isCustomScenario: false,
  hasValidReferenceOptimal: true,
  importError: null,
  capabilities: WEB_DEFAULT_CAPABILITIES,
  activeTask: null,
  taskError: null,
  lastSolveNotice: null,
  liveSweepResult: null,
  liveBundleOverride: null,
  scenario: initBundle.scenario,
  draft: initDraft,
  baselineDraft: initBaseDraft,
  optimalDraft: initOptDraft,
  history: [],
  savedDrafts: {},
  evalOutput: initEval,
  baselineOutput: initBaseEval,
  optimalOutput: initOptEval,
  snapshot: null,
  personalBests: loadPersonalBests(),
  activeTab: "overview",
  simTime: 0,
  p6ActiveScenarioIdx: 3,
  playing: !prefersReducedMotion(),
  speed: 6,
  showCompareModal: false,
  showLawsModal: false,
  selectedRuleId: null,

  initCapabilities: async () => {
    const caps = await bridge.getCapabilities();
    set({ capabilities: caps });
    if (caps.runtime === "desktop" && !desktopEventsUnsub) {
      desktopEventsUnsub = bridge.subscribeEvents((ev: DesktopEventMessage) => {
        const cur = get();
        const tid = ev.payload?.task_id;
        if (!cur.activeTask || (tid && tid !== cur.activeTask.taskId)) return;

        if (ev.event === "task.progress") {
          set({
            activeTask: {
              ...cur.activeTask,
              pct: Number(ev.payload.pct ?? cur.activeTask.pct),
              completed: Number(ev.payload.completed ?? cur.activeTask.completed),
              total: Number(ev.payload.total ?? cur.activeTask.total),
              elapsedMs: Number(ev.payload.elapsed_ms ?? cur.activeTask.elapsedMs),
              message: String(ev.payload.message ?? cur.activeTask.message),
              bestObjective:
                typeof ev.payload.best_objective === "number"
                  ? ev.payload.best_objective
                  : cur.activeTask.bestObjective,
            },
          });
        } else if (ev.event === "task.cancelled") {
          set({ activeTask: null, lastSolveNotice: "已取消后台计算任务。" });
        } else if (ev.event === "task.failed") {
          set({
            activeTask: null,
            taskError: `后台计算失败：${ev.payload?.error ?? "未知错误"}`,
          });
        } else if (ev.event === "task.completed") {
          const kind = ev.payload?.kind ?? cur.activeTask.kind;
          const res = ev.payload?.result;
          if (kind === "solve" && res?.bundle) {
            const solvedBundle = res.bundle as ScenarioBundle;
            const pt = cur.scenario.meta.problem_type;
            const rawOpt = defaultDraftFromBundle(cur.scenario, solvedBundle.optimal);
            const nextDraft: DraftControls = {
              ...rawOpt,
              arrivalMode: cur.draft.arrivalMode,
              allowBranchTransfer: cur.draft.allowBranchTransfer,
              sharedPool: cur.draft.sharedPool,
              ...(pt === "P0" || pt === "P1" ? { p01Blend: 100, p01Shift: 0 } : {}),
              ...(pt === "P4" || pt === "P7"
                ? {
                    fleetMaxOverride: cur.draft.fleetMaxOverride,
                    maxTphLimit: cur.draft.maxTphLimit,
                    ...(pt === "P7"
                      ? { maxLocalWait: cur.draft.maxLocalWait, p7Bidirectional: cur.draft.p7Bidirectional }
                      : {}),
                  }
                : {}),
              ...(pt === "P5" && cur.draft.curfew !== undefined ? { curfew: cur.draft.curfew } : {}),
            };
            const out = bridge.evalSync(cur.scenario, nextDraft);
            const nextBests = updateBestRecord(cur.personalBests, cur.scenarioId, out, cur.isCustomScenario);
            set({
              activeTask: null,
              taskError: null,
              lastSolveNotice: `本地 Python 精确求解完成（耗时 ${res.elapsed_ms ?? 0} ms）`,
              liveBundleOverride: solvedBundle,
              draft: nextDraft,
              history: [...cur.history.slice(-24), cur.draft],
              evalOutput: out,
              optimalDraft: nextDraft,
              optimalOutput: out,
              hasValidReferenceOptimal: out.feasible,
              personalBests: nextBests,
            });
          } else if (kind === "sweep" && res) {
            set({
              activeTask: null,
              taskError: null,
              lastSolveNotice: `参数扫描完成（共 ${res.points?.length ?? 0} 组样本，耗时 ${res.elapsed_ms ?? 0} ms）`,
              liveSweepResult: res as LiveSweepResult,
            });
          } else {
            set({ activeTask: null });
          }
        }
      });
    }
  },

  startLiveSolve: async () => {
    const st = get();
    if (!st.capabilities.features.live_milp || st.activeTask) return;
    const pt = st.scenario.meta.problem_type;
    const options: Record<string, any> = {
      arrival_mode: st.draft.arrivalMode,
      allow_branch_transfer: st.draft.allowBranchTransfer,
      shared_pool: st.draft.sharedPool,
    };
    if (pt === "P3") {
      options.include_core_uniform_interleaving = true;
      if (st.draft.cyclePeriod !== undefined) options.cycle_period = st.draft.cyclePeriod;
      if (st.draft.p3InterleavingMode === "core_uniform" && st.draft.p3InterleavingSeq?.length) {
        options.custom_interleaving_sequence = st.draft.p3InterleavingSeq;
      }
    }
    if (pt === "P4" || pt === "P7") {
      if (st.draft.fleetMaxOverride !== undefined) options.fleet_max = st.draft.fleetMaxOverride;
      if (st.draft.maxTphLimit !== undefined) options.max_tph = st.draft.maxTphLimit;
    }
    if (pt === "P5" && st.draft.curfew !== undefined) {
      options.curfew = st.draft.curfew;
    }
    if (pt === "P7") {
      options.bidirectional = Boolean(st.draft.p7Bidirectional);
      if (st.draft.maxLocalWait !== undefined) options.max_local_wait = st.draft.maxLocalWait;
    }
    set({ taskError: null, lastSolveNotice: null });
    try {
      const resp = await bridge.startLiveSolve(st.scenario, options);
      set({
        activeTask: {
          taskId: resp.task_id,
          kind: "solve",
          pct: 5,
          completed: 0,
          total: 4,
          elapsedMs: 0,
          message: "正在启动后台精确求解进程…",
        },
      });
    } catch (e) {
      set({ taskError: e instanceof Error ? e.message : "启动后台求解失败" });
    }
  },

  startLiveSweep: async (xSteps = 5, ySteps = 5) => {
    const st = get();
    if (!st.capabilities.features.custom_sweep || st.activeTask) return;
    set({ taskError: null, lastSolveNotice: null });
    try {
      const resp = await bridge.startCustomSweep({
        scenario: st.scenario,
        x_steps: xSteps,
        y_steps: ySteps,
        include_core_uniform_interleaving: true,
      });
      set({
        activeTask: {
          taskId: resp.task_id,
          kind: "sweep",
          pct: 0,
          completed: 0,
          total: xSteps * ySteps,
          elapsedMs: 0,
          message: `正在启动 ${xSteps}×${ySteps} 参数扫描…`,
        },
      });
    } catch (e) {
      set({ taskError: e instanceof Error ? e.message : "启动参数扫描失败" });
    }
  },

  cancelActiveTask: async () => {
    const st = get();
    if (!st.activeTask) return;
    try {
      await bridge.cancelTask(st.activeTask.taskId);
      set({ activeTask: null, lastSolveNotice: "已取消后台计算任务。" });
    } catch (e) {
      set({ activeTask: null, taskError: e instanceof Error ? e.message : "取消任务失败" });
    }
  },

  openNativeProject: async () => {
    const st = get();
    if (!st.capabilities.features.native_dialogs) return;
    try {
      const res = await bridge.openNativeProject();
      if (!res.canceled && res.payload !== undefined) {
        st.importScenarioJson(res.payload);
      }
    } catch (e) {
      set({ importError: e instanceof Error ? e.message : "打开本地文件失败" });
    }
  },

  saveNativeProject: async () => {
    const st = get();
    if (!st.capabilities.features.native_dialogs) return;
    try {
      const res = await bridge.saveNativeProject(
        { scenario: st.scenario, draft: st.draft },
        `${st.scenario.meta.id}_draft.json`,
      );
      if (!res.canceled && res.path) {
        set({ lastSolveNotice: `已保存方案至 ${res.path}` });
      }
    } catch (e) {
      set({ taskError: e instanceof Error ? e.message : "保存方案失败" });
    }
  },

  clearTaskNotices: () => set({ taskError: null, lastSolveNotice: null }),

  selectScenario: (id) => {
    const st = get();
    // Clicking the already-active built-in scenario keeps current edits, history & snapshot intact!
    if (!st.isCustomScenario && id === st.scenarioId) return;

    const nextSaved = saveBuiltInDraft(st);

    const b = bridge.loadBundle(id);
    const pt = b.scenario.meta.problem_type;
    const dBase: DraftControls =
      pt === "P0" || pt === "P1"
        ? { ...defaultDraftFromBundle(b.scenario, b.baseline), p01Blend: 0, p01Shift: 0 }
        : defaultDraftFromBundle(b.scenario, b.baseline);
    const restored = nextSaved[id];
    const dStart = restored ? restored.draft : buildInitialDraft(b);
    const dOptFallback: DraftControls =
      pt === "P0" || pt === "P1"
        ? { ...defaultDraftFromBundle(b.scenario, b.optimal), p01Blend: 100, p01Shift: 0 }
        : defaultDraftFromBundle(b.scenario, b.optimal);
    const out = bridge.evalSync(b.scenario, dStart);
    const baseOut = bridge.evalSync(b.scenario, dBase);
    const ref = resolveReferenceOptimal(id, false, b.scenario, dOptFallback, dStart);
    const nextTab = chooseValidTab(pt, st.scenario.meta.problem_type, st.activeTab);

    set({
      scenarioId: id,
      isCustomScenario: false,
      hasValidReferenceOptimal: ref.valid,
      importError: null,
      scenario: b.scenario,
      draft: dStart,
      baselineDraft: dBase,
      optimalDraft: ref.draft,
      history: restored ? restored.history : [],
      savedDrafts: nextSaved,
      evalOutput: out,
      baselineOutput: baseOut,
      optimalOutput: ref.output,
      snapshot: restored ? restored.snapshot : null,
      simTime: 0,
      activeTab: nextTab,
      showCompareModal: false,
      selectedRuleId: null,
      liveSweepResult: null,
      liveBundleOverride: null,
      lastSolveNotice: null,
      taskError: null,
    });
  },

  updateDraft: (patch, recordHistory = true) => {
    const st = get();
    const nextDraft: DraftControls = { ...st.draft, ...patch };
    const out = bridge.evalSync(st.scenario, nextDraft);
    const refChanged =
      nextDraft.arrivalMode !== st.draft.arrivalMode ||
      nextDraft.allowBranchTransfer !== st.draft.allowBranchTransfer ||
      nextDraft.sharedPool !== st.draft.sharedPool ||
      nextDraft.curfew !== st.draft.curfew ||
      nextDraft.p7Bidirectional !== st.draft.p7Bidirectional ||
      nextDraft.fleetMaxOverride !== st.draft.fleetMaxOverride ||
      nextDraft.maxTphLimit !== st.draft.maxTphLimit ||
      nextDraft.maxLocalWait !== st.draft.maxLocalWait;
    const ref = refChanged
      ? resolveReferenceOptimal(st.scenarioId, st.isCustomScenario, st.scenario, st.optimalDraft, nextDraft)
      : { valid: st.hasValidReferenceOptimal, draft: st.optimalDraft, output: st.optimalOutput };
    const nextBests = updateBestRecord(st.personalBests, st.scenarioId, out, st.isCustomScenario);
    set({
      draft: nextDraft,
      history: recordHistory ? [...st.history.slice(-24), st.draft] : st.history,
      evalOutput: out,
      hasValidReferenceOptimal: ref.valid,
      optimalDraft: ref.draft,
      optimalOutput: ref.output,
      personalBests: nextBests,
    });
  },

  commitHistorySnapshot: (prevDraft) => {
    const st = get();
    set({ history: [...st.history.slice(-24), prevDraft] });
  },

  undoDraft: () => {
    const st = get();
    if (st.history.length === 0) return;
    const prev = st.history[st.history.length - 1];
    const out = bridge.evalSync(st.scenario, prev);
    const ref = resolveReferenceOptimal(st.scenarioId, st.isCustomScenario, st.scenario, st.optimalDraft, prev);
    set({
      draft: prev,
      history: st.history.slice(0, -1),
      evalOutput: out,
      hasValidReferenceOptimal: ref.valid,
      optimalDraft: ref.draft,
      optimalOutput: ref.output,
    });
  },

  applyOptimal: () => {
    const st = get();
    const ref = resolveReferenceOptimal(st.scenarioId, st.isCustomScenario, st.scenario, st.optimalDraft, st.draft);
    if (!ref.valid) return; // Never overwrite current plan with an infeasible / constraint-violating reference!
    const nextBests = updateBestRecord(st.personalBests, st.scenarioId, ref.output, st.isCustomScenario);
    set({
      draft: ref.draft,
      history: [...st.history.slice(-24), st.draft],
      evalOutput: ref.output,
      hasValidReferenceOptimal: true,
      optimalDraft: ref.draft,
      optimalOutput: ref.output,
      personalBests: nextBests,
    });
  },

  applyOptimalForCurrentHeadway: () => {
    const st = get();
    if (st.isCustomScenario || !WEB_CATALOG.scenarios[st.scenarioId]) {
      return;
    }
    const b = WEB_CATALOG.scenarios[st.scenarioId];
    const hKey = String(st.draft.mainHeadway ?? 10);
    const targetSrc = b.optimal_by_headway?.[hKey] ?? b.optimal;
    const dOpt: DraftControls = {
      ...defaultDraftFromBundle(st.scenario, targetSrc),
      arrivalMode: st.draft.arrivalMode,
      allowBranchTransfer: st.draft.allowBranchTransfer,
      sharedPool: st.draft.sharedPool,
    };
    const out = bridge.evalSync(st.scenario, dOpt);
    const nextBests = updateBestRecord(st.personalBests, st.scenarioId, out, st.isCustomScenario);
    set({ draft: dOpt, history: [...st.history.slice(-24), st.draft], evalOutput: out, personalBests: nextBests });
  },

  applyBaseline: () => {
    const st = get();
    const dInit =
      !st.isCustomScenario && WEB_CATALOG.scenarios[st.scenarioId]
        ? buildInitialDraft(WEB_CATALOG.scenarios[st.scenarioId])
        : st.baselineDraft;
    const out = bridge.evalSync(st.scenario, dInit);
    const ref = resolveReferenceOptimal(st.scenarioId, st.isCustomScenario, st.scenario, st.optimalDraft, dInit);
    set({
      draft: dInit,
      history: [...st.history.slice(-24), st.draft],
      evalOutput: out,
      hasValidReferenceOptimal: ref.valid,
      optimalDraft: ref.draft,
      optimalOutput: ref.output,
    });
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
    const validated = validateImportedPayload(raw);
    if (!validated.ok) {
      set({ importError: validated.error });
      return { ok: false, error: validated.error };
    }
    const scen = validated.scenario;
    const dBase = defaultDraftFromBundle(scen, scen.optimization.baseline ?? {});
    const dStart: DraftControls = validated.draft ? { ...dBase, ...validated.draft } : dBase;
    try {
      const out = bridge.evalSync(scen, dStart);
      const baseOut = bridge.evalSync(scen, dBase);
      const st = get();
      const nextTab = chooseValidTab(scen.meta.problem_type, st.scenario.meta.problem_type, st.activeTab);
      set({
        scenarioId: scen.meta.id,
        isCustomScenario: true,
        hasValidReferenceOptimal: false,
        importError: null,
        scenario: scen,
        draft: dStart,
        baselineDraft: dBase,
        optimalDraft: dStart,
        history: [],
        savedDrafts: saveBuiltInDraft(st),
        evalOutput: out,
        baselineOutput: baseOut,
        optimalOutput: out,
        snapshot: null,
        simTime: 0,
        activeTab: nextTab,
        showCompareModal: false,
        selectedRuleId: null,
        liveSweepResult: null,
        liveBundleOverride: null,
        lastSolveNotice: null,
        taskError: null,
      });
      return { ok: true };
    } catch (e) {
      const msg = `场景评估失败：${e instanceof Error ? e.message : "数据结构不完整"}`;
      set({ importError: msg });
      return { ok: false, error: msg };
    }
  },

  clearImportError: () => set({ importError: null }),

  setActiveTab: (tab) => set({ activeTab: tab }),
  setSimTime: (t) => set({ simTime: t }),
  setP6ActiveScenarioIdx: (idx) => set({ p6ActiveScenarioIdx: idx }),
  togglePlaying: () => set((s) => ({ playing: !s.playing })),
  setPlaying: (v) => set({ playing: v }),
  setSpeed: (s) => set({ speed: s }),
  setShowCompareModal: (v) => set({ showCompareModal: v }),
  setShowLawsModal: (v) => set({ showLawsModal: v }),
  setSelectedRuleId: (id) => set({ selectedRuleId: id }),
}));
