import { create } from "zustand";
import {
  bridge,
  DEFAULT_OBJECTIVE_PROFILE,
  WEB_CATALOG,
  WEB_DEFAULT_CAPABILITIES,
  type CandidateSolution,
  type CorridorEnumResult,
  type DesktopEventMessage,
  type InfeasibilitySuggestion,
  type LabParameterDescriptor,
  type LiveSweepResult,
  type LockMap,
  type ObjectiveProfile,
  type RotationInspectResult,
  type RuntimeCapabilities,
  type SolveResultV2,
  type VariableLockSpec,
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
  // C08: Full workspace isolation per built-in scenario
  workspaceId: string;
  workspaceName: string;
  workspacePath: string | null;
  workspaceFormat: "dir" | "file" | null;
  variants: WorkspaceVariant[];
  activeVariantId: string;
  baselineVariantId: string;
  compareVariantIds: string[];
  draftRevision: number;
  locks: LockMap;
  objectiveProfile: ObjectiveProfile;
  solveResult: SolveResultV2 | null;
  solveHistory: SolveResultV2[];
  liveSweepResult: LiveSweepResult | null;
  labHistory: LiveSweepResult[];
  lastCheckpointPath: string | null;
  lastLabRequest: Record<string, any> | null;
  corridorEnumResult: CorridorEnumResult | null;
  rotationResult: RotationInspectResult | null;
  taktAnchorStation: string | null;
}

export interface ExportReceipt {
  ok: boolean;
  kind: "export" | "save" | "open";
  title: string;
  detail: string;
  outputDir?: string;
  files?: string[];
  timestamp: string;
}

export interface LastEditSummary {
  headline: string;
  details: string[];
  tone: "positive" | "negative" | "neutral";
}

export function checkCandidateTimingCompat(
  scenario: OperatingScenario,
  draft: DraftControls,
  cand: CandidateSolution,
): { ok: boolean; reason?: string } {
  const pt = scenario.meta.problem_type;
  if (pt === "P3") {
    if ((draft.cyclePeriod ?? 12) !== (cand.draft.cyclePeriod ?? 12)) {
      return { ok: false, reason: `周期不同（当前 ${draft.cyclePeriod ?? 12}m vs 候选 ${cand.draft.cyclePeriod ?? 12}m）` };
    }
    if ((draft.p3InterleavingMode ?? "independent") !== (cand.draft.p3InterleavingMode ?? "independent")) {
      return { ok: false, reason: "编排模式不同（独立等距 vs 核心等距）" };
    }
    const seqSame = JSON.stringify(draft.p3InterleavingSeq ?? null) === JSON.stringify(cand.draft.p3InterleavingSeq ?? null);
    if (!seqSame) {
      return { ok: false, reason: "周期交路槽序不同" };
    }
    if ((draft.kFull ?? 2) !== (cand.draft.kFull ?? 2) || (draft.kShort ?? 0) !== (cand.draft.kShort ?? 0)) {
      return { ok: false, reason: "大/小交路班次数不同" };
    }
  } else if (pt === "P4") {
    if ((draft.cyclePeriod ?? 20) !== (cand.draft.cyclePeriod ?? 20)) {
      return { ok: false, reason: `周期不同（${draft.cyclePeriod ?? 20}m vs ${cand.draft.cyclePeriod ?? 20}m）` };
    }
    const tripsSame = JSON.stringify(draft.p4PatternTrips ?? null) === JSON.stringify(cand.draft.p4PatternTrips ?? null);
    if (!tripsSame) {
      return { ok: false, reason: "Y 形线各交路班次配比不同" };
    }
  } else if (pt === "P7") {
    if (
      (draft.cyclePeriod ?? 20) !== (cand.draft.cyclePeriod ?? 20) ||
      (draft.kLocal ?? 2) !== (cand.draft.kLocal ?? 2) ||
      (draft.kExpress ?? 1) !== (cand.draft.kExpress ?? 1)
    ) {
      return { ok: false, reason: "周期或快慢车班次配比不同" };
    }
  }
  return { ok: true };
}

function summarizeDraftImpact(
  scenario: OperatingScenario,
  prevDraft: DraftControls,
  nextDraft: DraftControls,
  prevOut: EvalOutput,
  nextOut: EvalOutput,
): LastEditSummary | null {
  const pt = scenario.meta.problem_type;
  const dMetric = nextOut.primaryMetricValue - prevOut.primaryMetricValue;
  const dFleet = nextOut.fleetActive - prevOut.fleetActive;
  const details: string[] = [];

  if (Math.abs(dMetric) > 0.005) {
    const sign = dMetric > 0 ? "+" : "";
    details.push(`${nextOut.primaryMetricLabel} ${prevOut.primaryMetricValue.toFixed(2)} → ${nextOut.primaryMetricValue.toFixed(2)} (${sign}${dMetric.toFixed(2)})`);
  }
  if (dFleet !== 0) {
    const unit = pt === "P0" ? "班" : "列";
    details.push(`${pt === "P0" ? "开行" : "车底"} ${prevOut.fleetActive} → ${nextOut.fleetActive}${unit} (${dFleet > 0 ? "+" : ""}${dFleet})`);
  }
  if (pt === "P6") {
    const dCap = (nextDraft.holdCap ?? 0) - (prevDraft.holdCap ?? 0);
    const dPh = (nextDraft.plannedPhase ?? 0) - (prevDraft.plannedPhase ?? 0);
    const prevProb = (prevOut.catchProbability ?? 0) * 100;
    const nextProb = (nextOut.catchProbability ?? 0) * 100;
    if (Math.abs(nextProb - prevProb) > 0.05) {
      details.push(`接续概率 ${prevProb.toFixed(0)}% → ${nextProb.toFixed(0)}%`);
    }
    if (Math.abs(dCap) > 1e-6 || Math.abs(dPh) > 1e-6) {
      const head = Math.abs(dCap) > 1e-6 ? `等候上限 ${(nextDraft.holdCap ?? 0).toFixed(1)}m` : `计划发车 +${(nextDraft.plannedPhase ?? 0).toFixed(1)}m`;
      const better = dMetric < -0.005;
      const worse = dMetric > 0.005;
      return {
        headline: head,
        details: details.length ? details : ["当前情景接续状态未变"],
        tone: !nextOut.feasible ? "negative" : better ? "positive" : worse ? "negative" : "neutral",
      };
    }
  }
  if (prevOut.feasible !== nextOut.feasible) {
    details.push(nextOut.feasible ? "恢复可行" : `触发 ${nextOut.infeasibilityReasons.length} 项约束冲突`);
  }
  if (details.length === 0) return null;
  const improved = nextOut.feasible && (nextOut.lowerIsBetter ? dMetric < -0.005 : dMetric > 0.005);
  const degraded = !nextOut.feasible || (nextOut.lowerIsBetter ? dMetric > 0.005 : dMetric < -0.005);
  return {
    headline: nextOut.feasible ? "已更新方案" : "出现约束冲突",
    details,
    tone: degraded ? "negative" : improved ? "positive" : "neutral",
  };
}

export interface ActiveDesktopTask {
  taskId: string;
  kind: "solve" | "sweep" | "lab" | "enumerate_corridor";
  pct: number;
  completed: number;
  total: number;
  elapsedMs: number;
  message: string;
  bestObjective?: number;
}

export interface WorkspaceVariant {
  id: string;
  name: string;
  revision: number;
  scenario: OperatingScenario;
  draft: DraftControls;
  locks: LockMap;
  objectiveProfile: ObjectiveProfile;
  archived?: boolean;
  parentId?: string | null;
  createdAt: string;
}

export interface AuditCoord {
  station: string;
  timeMin: number;
  label: string;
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
  // Stage 4.5 Pro Workbench slices
  workspaceId: string;
  workspaceName: string;
  workspacePath: string | null;
  workspaceFormat: "dir" | "file" | null;
  variants: WorkspaceVariant[];
  activeVariantId: string;
  baselineVariantId: string;
  compareVariantIds: string[];
  draftRevision: number;
  locks: LockMap;
  solveScope: "polish_timing" | "optimize_sequence" | "custom_locks" | "global_explore";
  solveMode: "local_polish" | "diverse_topk" | "pareto_frontier" | "global_explore";
  solveTopK: number;
  objectiveProfile: ObjectiveProfile;
  solveResult: SolveResultV2 | null;
  solveHistory: SolveResultV2[];
  previewCandidateId: string | null;
  pinnedCandidateId: string | null;
  previewGhostDraft: DraftControls | null;
  showDiffRefLayer: boolean;
  focusedAudit: AuditCoord | null;
  corridorEnumResult: CorridorEnumResult | null;
  rotationResult: RotationInspectResult | null;
  labParameters: LabParameterDescriptor[];
  labDefault2D: [string, string];
  labHistory: LiveSweepResult[];
  lastCheckpointPath: string | null;
  lastLabRequest: Record<string, any> | null;
  taktAnchorStation: string | null;
  exportReceipt: ExportReceipt | null;
  lastEditSummary: LastEditSummary | null;
  // Shared scenario/draft state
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
  startSolveV2: (overrideScope?: AppState["solveScope"]) => Promise<void>;
  startLiveSweep: (xSteps?: number, ySteps?: number) => Promise<void>;
  startLabExperiment: (req: {
    experiment_type: "sweep_1d" | "sweep_2d" | "what_if_matrix" | "sobol_gsa" | "rule_refit";
    inherit_locks?: boolean;
    config: Record<string, any>;
    seed?: number;
  }) => Promise<void>;
  resumeLabExperiment: () => Promise<void>;
  fetchLabParameters: () => Promise<void>;
  runCorridorEnum: (rules: any[], cycles: number[]) => Promise<void>;
  refreshRotations: (poolMode?: string) => Promise<void>;
  cancelActiveTask: () => Promise<void>;
  // Locks & Objective
  setLock: (key: string, spec: VariableLockSpec) => void;
  setLocksBulk: (patch: LockMap) => void;
  clearLocks: () => void;
  setSolveScope: (scope: AppState["solveScope"]) => void;
  setSolveMode: (mode: AppState["solveMode"]) => void;
  setSolveTopK: (k: number) => void;
  updateObjectiveProfile: (patch: Partial<ObjectiveProfile>) => void;
  // Non-destructive Staging Pool actions
  setPreviewCandidate: (id: string | null) => void;
  setPinnedCandidate: (id: string | null) => void;
  setPreviewGhostDraft: (d: DraftControls | null) => void;
  setShowDiffRefLayer: (v: boolean) => void;
  clearStagingPool: () => void;
  adoptCandidateAll: (candidateId: string, opts?: { force?: boolean }) => { ok: boolean; warning?: string; error?: string; conflicts?: string[] };
  adoptCandidateTiming: (candidateId: string) => { ok: boolean; error?: string };
  saveCandidateAsVariant: (candidateId: string, name?: string) => string | null;
  saveLabPointAsVariant: (
    point: {
      best_draft?: DraftControls | null;
      effective_scenario?: OperatingScenario | null;
      effective_objective_profile?: ObjectiveProfile | null;
      effective_params?: Record<string, any>;
    },
    mode: "scenario_and_draft" | "timing_only",
    name?: string,
  ) => string | null;
  apply1LockRelaxation: (sugg: InfeasibilitySuggestion) => Promise<void>;
  setTaktAnchorStation: (st: string | null) => void;
  clearExportReceipt: () => void;
  clearLastEditSummary: () => void;
  // Scenario L2 editing & Variants
  updateScenarioData: (updater: (prev: OperatingScenario) => OperatingScenario) => void;
  forkVariant: (name?: string) => string;
  switchVariant: (id: string) => void;
  renameVariant: (id: string, name: string) => void;
  setBaselineVariant: (id: string) => void;
  toggleCompareVariant: (id: string) => void;
  archiveVariant: (id: string) => void;
  setFocusedAudit: (coord: AuditCoord | null) => void;
  // Native Workspace I/O & Deliverables
  openNativeProject: (opts?: { mode?: "file" | "dir"; path?: string }) => Promise<void>;
  saveNativeProject: (opts?: { mode?: "file" | "dir"; path?: string }) => Promise<void>;
  exportDeliverables: (formats?: string[], outputDir?: string) => Promise<void>;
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
  return {
    ...state.savedDrafts,
    [state.scenarioId]: {
      draft: state.draft,
      history: state.history,
      snapshot: state.snapshot,
      workspaceId: state.workspaceId,
      workspaceName: state.workspaceName,
      workspacePath: state.workspacePath,
      workspaceFormat: state.workspaceFormat,
      variants: state.variants,
      activeVariantId: state.activeVariantId,
      baselineVariantId: state.baselineVariantId,
      compareVariantIds: state.compareVariantIds,
      draftRevision: state.draftRevision,
      locks: state.locks,
      objectiveProfile: state.objectiveProfile,
      solveResult: state.solveResult,
      solveHistory: state.solveHistory,
      liveSweepResult: state.liveSweepResult,
      labHistory: state.labHistory,
      lastCheckpointPath: state.lastCheckpointPath,
      lastLabRequest: state.lastLabRequest,
      corridorEnumResult: state.corridorEnumResult,
      rotationResult: state.rotationResult,
      taktAnchorStation: state.taktAnchorStation,
    },
  };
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

function makeInitialVariant(scen: OperatingScenario, draft: DraftControls): WorkspaceVariant {
  return {
    id: "var_baseline",
    name: "V0_Baseline",
    revision: 1,
    scenario: structuredClone(scen),
    draft: structuredClone(draft),
    locks: {},
    objectiveProfile: structuredClone(DEFAULT_OBJECTIVE_PROFILE),
    parentId: null,
    createdAt: new Date().toISOString(),
  };
}

function syncActiveVariant(st: AppState, scenario: OperatingScenario, draft: DraftControls, locks: LockMap, objectiveProfile: ObjectiveProfile, nextRev: number): WorkspaceVariant[] {
  return st.variants.map((v) =>
    v.id === st.activeVariantId
      ? { ...v, scenario, draft, locks, objectiveProfile, revision: nextRev }
      : v,
  );
}

const initVar0 = makeInitialVariant(initBundle.scenario, initDraft);
const hasDesktopBridgeAtBoot =
  typeof window !== "undefined" && Boolean((window as unknown as { __PY_BRIDGE__?: unknown }).__PY_BRIDGE__);
const BOOT_CAPABILITIES: RuntimeCapabilities = hasDesktopBridgeAtBoot
  ? {
      ...WEB_DEFAULT_CAPABILITIES,
      runtime: "desktop",
      features: {
        ...WEB_DEFAULT_CAPABILITIES.features,
        workbench_layout: true,
        advanced_interleaving: true,
      },
    }
  : WEB_DEFAULT_CAPABILITIES;

export const useAppStore = create<AppState>((set, get) => ({
  scenarioId: initialId,
  isCustomScenario: false,
  hasValidReferenceOptimal: true,
  importError: null,
  capabilities: BOOT_CAPABILITIES,
  activeTask: null,
  taskError: null,
  lastSolveNotice: null,
  liveSweepResult: null,
  liveBundleOverride: null,
  workspaceId: `ws_${initialId}`,
  workspaceName: `${initialId}.topt`,
  workspacePath: null,
  workspaceFormat: null,
  variants: [initVar0],
  activeVariantId: initVar0.id,
  baselineVariantId: initVar0.id,
  compareVariantIds: [initVar0.id],
  draftRevision: 1,
  locks: {},
  solveScope: "custom_locks",
  solveMode: "diverse_topk",
  solveTopK: 8,
  objectiveProfile: structuredClone(DEFAULT_OBJECTIVE_PROFILE),
  solveResult: null,
  solveHistory: [],
  previewCandidateId: null,
  pinnedCandidateId: null,
  previewGhostDraft: null,
  showDiffRefLayer: false,
  focusedAudit: null,
  corridorEnumResult: null,
  rotationResult: null,
  labParameters: [],
  labDefault2D: ["demand_scale", "w_wait"],
  labHistory: [],
  lastCheckpointPath: null,
  lastLabRequest: null,
  taktAnchorStation: null,
  exportReceipt: null,
  lastEditSummary: null,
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
  playing: hasDesktopBridgeAtBoot ? false : !prefersReducedMotion(),
  speed: 6,
  showCompareModal: false,
  showLawsModal: false,
  selectedRuleId: null,

  initCapabilities: async () => {
    const caps = await bridge.getCapabilities();
    // Calm Desktop startup: pause auto-play so diagrams start inspectable until user hits Play/Space!
    set({
      capabilities: caps,
      ...(caps.features.workbench_layout ? { playing: false, simTime: 0 } : {}),
    });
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
          const partial = ev.payload?.partial_result;
          const ckpt = ev.payload?.checkpoint_path ?? partial?.checkpoint_path ?? null;
          set({
            activeTask: null,
            lastCheckpointPath: ckpt,
            ...(partial && partial.points ? { liveSweepResult: partial as LiveSweepResult } : {}),
            lastSolveNotice: ckpt ? "已暂停并保存断点，可随时续算。" : "已取消后台计算任务。",
          });
        } else if (ev.event === "task.failed") {
          set({
            activeTask: null,
            taskError: `后台计算失败：${ev.payload?.error ?? "未知错误"}`,
          });
        } else if (ev.event === "task.completed") {
          const kind = ev.payload?.kind ?? cur.activeTask.kind;
          const res = ev.payload?.result;
          if (kind === "solve" && res) {
            // Stage 4.5 NON-DESTRUCTIVE STAGING + C06 cross-scenario provenance check!
            const solveRes = res as SolveResultV2;
            if (solveRes.source_scenario_id && solveRes.source_scenario_id !== cur.scenario.meta.id) {
              set({
                activeTask: null,
                lastSolveNotice: `已忽略旧场景（${solveRes.source_scenario_id}）的过期求解结果。`,
              });
              return;
            }
            const nCand = solveRes.candidates?.length ?? 0;
            set({
              activeTask: null,
              taskError: null,
              solveResult: solveRes,
              solveHistory: [solveRes, ...cur.solveHistory.slice(0, 9)],
              pinnedCandidateId: solveRes.candidates?.[0]?.candidate_id ?? null,
              lastSolveNotice:
                solveRes.status === "infeasible_proven"
                  ? "当前锁组合已证实无可行解，已生成单锁松弛建议。"
                  : `求解完成：${nCand} 个候选方案已进入候选池（耗时 ${solveRes.diagnostics?.elapsed_ms ?? 0} ms）`,
            });
          } else if ((kind === "sweep" || kind === "lab") && res) {
            const labRes = res as LiveSweepResult;
            set({
              activeTask: null,
              taskError: null,
              liveSweepResult: labRes,
              labHistory: [labRes, ...cur.labHistory.slice(0, 9)],
              lastCheckpointPath: labRes.checkpoint_path ?? null,
              lastSolveNotice: `实验完成（${labRes.points?.length ?? 0} 组样本，耗时 ${labRes.elapsed_ms ?? 0} ms）`,
            });
          } else if (kind === "enumerate_corridor" && res) {
            set({
              activeTask: null,
              taskError: null,
              corridorEnumResult: res as CorridorEnumResult,
              lastSolveNotice: `区段枚举完成：找到 ${res.total_feasible ?? 0} 个可行序列`,
            });
          } else {
            set({ activeTask: null });
          }
        }
      });
    }
    if (caps.features.parametric_lab) {
      get().fetchLabParameters();
    }
  },

  startLiveSolve: async () => get().startSolveV2(),

  startSolveV2: async (overrideScope) => {
    const st = get();
    if (!st.capabilities.features.live_milp || st.activeTask) return;
    const scope = overrideScope ?? st.solveScope;
    set({ taskError: null, lastSolveNotice: null });
    try {
      const resp = await bridge.startSolveV2({
        scenario: st.scenario,
        working_draft: st.draft,
        source_workspace_id: st.workspaceId,
        source_variant_id: st.activeVariantId,
        source_revision: st.draftRevision,
        scope,
        solve_mode: st.solveMode,
        locks: st.locks,
        objective_profile: st.objectiveProfile,
        pool_config: { top_k: st.solveTopK, rel_gap_pct: 20.0, include_pareto_frontier: true },
      });
      set({
        activeTask: {
          taskId: resp.task_id,
          kind: "solve",
          pct: 10,
          completed: 0,
          total: 4,
          elapsedMs: 0,
          message: "正在后台执行受控精确求解…",
        },
      });
    } catch (e) {
      set({ taskError: e instanceof Error ? e.message : "启动后台求解失败" });
    }
  },

  startLiveSweep: async (xSteps = 5, ySteps = 5) =>
    get().startLabExperiment({
      experiment_type: "sweep_2d",
      inherit_locks: false,
      config: { x_steps: xSteps, y_steps: ySteps },
    }),

  startLabExperiment: async (req) => {
    const st = get();
    if ((!st.capabilities.features.parametric_lab && !st.capabilities.features.custom_sweep) || st.activeTask) return;
    const fullReq = {
      experiment_type: req.experiment_type,
      scenario: st.scenario,
      working_draft: st.draft,
      locks: st.locks,
      inherit_locks: Boolean(req.inherit_locks),
      objective_profile: st.objectiveProfile,
      source_variant_id: st.activeVariantId,
      source_revision: st.draftRevision,
      config: req.config,
      execution: {
        seed: req.seed ?? 42,
        ...(st.workspacePath && st.workspaceFormat === "dir" ? { workspace_dir: st.workspacePath } : {}),
      },
    };
    set({ taskError: null, lastSolveNotice: null, lastLabRequest: fullReq });
    try {
      const resp = await bridge.startLabExperiment(fullReq);
      set({
        activeTask: {
          taskId: resp.task_id,
          kind: "lab",
          pct: 0,
          completed: 0,
          total: 100,
          elapsedMs: 0,
          message: `正在运行 ${req.experiment_type} 实验…`,
        },
      });
    } catch (e) {
      set({ taskError: e instanceof Error ? e.message : "启动实验失败" });
    }
  },

  resumeLabExperiment: async () => {
    const st = get();
    if (!st.lastCheckpointPath || !st.lastLabRequest || st.activeTask) return;
    set({ taskError: null, lastSolveNotice: null });
    try {
      const resp = await bridge.resumeLabExperiment({
        ...st.lastLabRequest,
        checkpoint_path: st.lastCheckpointPath,
      });
      set({
        activeTask: {
          taskId: resp.task_id,
          kind: "lab",
          pct: 0,
          completed: 0,
          total: 100,
          elapsedMs: 0,
          message: "正在从断点续算…",
        },
      });
    } catch (e) {
      set({ taskError: e instanceof Error ? e.message : "断点续算失败" });
    }
  },

  fetchLabParameters: async () => {
    const st = get();
    if (!st.capabilities.features.parametric_lab) return;
    try {
      const info = await bridge.listLabParameters(st.scenario);
      const d2 = info.presets?.default_2d;
      set({
        labParameters: info.parameters || [],
        labDefault2D: d2 && d2.length >= 2 ? [d2[0], d2[1]] : ["demand_scale", "w_wait"],
      });
    } catch {
      // ignore in web mode
    }
  },

  runCorridorEnum: async (rules, cycles) => {
    const st = get();
    if (!st.capabilities.features.unified_cyclic_composer || st.activeTask) return;
    set({ taskError: null, lastSolveNotice: null });
    try {
      const resp = await bridge.enumerateCorridorPlans({
        scenario: st.scenario,
        corridor_rules: rules,
        cycle_candidates: cycles,
        max_patterns: 4,
        max_slots: 6,
        max_results: 16,
      });
      set({
        activeTask: {
          taskId: resp.task_id,
          kind: "enumerate_corridor",
          pct: 20,
          completed: 0,
          total: 2,
          elapsedMs: 0,
          message: "正在按区段标准枚举可行周期序列…",
        },
      });
    } catch (e) {
      set({ taskError: e instanceof Error ? e.message : "区段标准枚举失败" });
    }
  },

  refreshRotations: async (poolMode) => {
    const st = get();
    if (!st.capabilities.features.rotation_inspector) return;
    try {
      const res = await bridge.inspectRotations(
        st.scenario,
        st.draft,
        poolMode ?? (st.draft.sharedPool ? "endpoint_pool" : "independent"),
      );
      set({ rotationResult: res });
    } catch {
      // ignore
    }
  },

  cancelActiveTask: async () => {
    const st = get();
    if (!st.activeTask) return;
    try {
      const r = await bridge.cancelTask(st.activeTask.taskId);
      const ckpt = r.partial?.checkpoint_path ?? null;
      set({
        activeTask: null,
        lastCheckpointPath: ckpt,
        lastSolveNotice: ckpt ? "已暂停并保存断点，可随时续算。" : "已取消后台计算任务。",
      });
    } catch (e) {
      set({ activeTask: null, taskError: e instanceof Error ? e.message : "取消任务失败" });
    }
  },

  setLock: (key, spec) => {
    const st = get();
    const nextLocks = { ...st.locks };
    if (spec.mode === "free") delete nextLocks[key];
    else nextLocks[key] = spec;
    const nextRev = st.draftRevision + 1;
    set({
      locks: nextLocks,
      draftRevision: nextRev,
      variants: syncActiveVariant(st, st.scenario, st.draft, nextLocks, st.objectiveProfile, nextRev),
    });
  },

  setLocksBulk: (patch) => {
    const st = get();
    const nextLocks: LockMap = { ...st.locks };
    for (const [k, v] of Object.entries(patch)) {
      if (v.mode === "free") delete nextLocks[k];
      else nextLocks[k] = v;
    }
    const nextRev = st.draftRevision + 1;
    set({
      locks: nextLocks,
      draftRevision: nextRev,
      variants: syncActiveVariant(st, st.scenario, st.draft, nextLocks, st.objectiveProfile, nextRev),
    });
  },

  clearLocks: () => {
    const st = get();
    const nextRev = st.draftRevision + 1;
    set({
      locks: {},
      draftRevision: nextRev,
      variants: syncActiveVariant(st, st.scenario, st.draft, {}, st.objectiveProfile, nextRev),
    });
  },

  setSolveScope: (solveScope) => set({ solveScope }),
  setSolveMode: (solveMode) => set({ solveMode }),
  setSolveTopK: (solveTopK) => set({ solveTopK: Math.max(1, Math.min(30, solveTopK)) }),

  updateObjectiveProfile: (patch) => {
    const st = get();
    const nextProf: ObjectiveProfile = {
      ...st.objectiveProfile,
      ...patch,
      weights: { ...st.objectiveProfile.weights, ...(patch.weights ?? {}) },
      penalties: { ...st.objectiveProfile.penalties, ...(patch.penalties ?? {}) },
      group_weights: patch.group_weights ?? st.objectiveProfile.group_weights,
    };
    // Sync base weights into active scenario so immediate TS evaluation reflects weight adjustments!
    const nextScen: OperatingScenario = structuredClone(st.scenario);
    nextScen.optimization.weights = {
      ...(nextScen.optimization.weights ?? {}),
      wait: nextProf.weights.wait,
      ride: nextProf.weights.ride,
      walk: nextProf.weights.walk,
      transfer_penalty: nextProf.weights.transfer_penalty,
    };
    const out = bridge.evalSync(nextScen, st.draft);
    const nextRev = st.draftRevision + 1;
    set({
      objectiveProfile: nextProf,
      scenario: nextScen,
      evalOutput: out,
      draftRevision: nextRev,
      variants: syncActiveVariant(st, nextScen, st.draft, st.locks, nextProf, nextRev),
    });
  },

  setPreviewCandidate: (previewCandidateId) => set({ previewCandidateId }),
  setPinnedCandidate: (pinnedCandidateId) => set({ pinnedCandidateId }),
  setPreviewGhostDraft: (previewGhostDraft) => set({ previewGhostDraft }),
  setShowDiffRefLayer: (showDiffRefLayer) => set({ showDiffRefLayer }),
  clearStagingPool: () => set({ solveResult: null, previewCandidateId: null, pinnedCandidateId: null, previewGhostDraft: null }),

  adoptCandidateAll: (candidateId, opts) => {
    const st = get();
    const sr = st.solveResult;
    const cand = sr?.candidates.find((c) => c.candidate_id === candidateId);
    if (!sr || !cand) return { ok: false, error: "未找到对应候选方案" };
    // C06: Cross-scenario provenance check
    if (sr.source_scenario_id && sr.source_scenario_id !== st.scenario.meta.id) {
      return { ok: false, error: `该候选来自其他场景（${sr.source_scenario_id}），禁止写入当前草稿。` };
    }
    const stale =
      (sr.source_workspace_id && sr.source_workspace_id !== st.workspaceId) ||
      sr.source_variant_id !== st.activeVariantId ||
      sr.source_revision !== st.draftRevision;
    const mergedDraft: DraftControls = { ...st.draft, ...cand.draft };
    // Preserve current variant's explicit boundary overrides when adopting across variants/revisions
    if (stale && st.draft.fleetMaxOverride !== undefined) {
      mergedDraft.fleetMaxOverride = st.draft.fleetMaxOverride;
    }
    if (stale && st.draft.maxTphLimit !== undefined) {
      mergedDraft.maxTphLimit = st.draft.maxTphLimit;
    }
    // Check active locks against merged draft unless force-apply
    if (!opts?.force) {
      const lockDraftMap: Record<string, keyof DraftControls> = {
        cycle_period: "cyclePeriod",
        k_full: "kFull",
        k_short: "kShort",
        short_pattern_id: "shortPatternId",
        interleaving_mode: "p3InterleavingMode",
        interleaving_sequence: "p3InterleavingSeq",
        main_headway: "mainHeadway",
        main_phase: "mainPhase",
        layover_end: "layoverEnd",
        k_express: "kExpress",
        k_local: "kLocal",
        bidirectional: "p7Bidirectional",
        symmetric_departure: "p5Symmetric",
        planned_phase: "plannedPhase",
        hold_cap: "holdCap",
      };
      const violatedLocks: string[] = [];
      for (const [lk, spec] of Object.entries(st.locks)) {
        if (spec.mode !== "pinned" || spec.value === undefined) continue;
        const dk = lockDraftMap[lk];
        if (dk && JSON.stringify(mergedDraft[dk]) !== JSON.stringify(spec.value)) {
          violatedLocks.push(lk);
        }
      }
      if (violatedLocks.length > 0 && st.solveScope !== "global_explore") {
        return {
          ok: false,
          error: `候选与当前已锁定约束冲突（${violatedLocks.join(", ")}），已保留原草稿；可先解锁或「另存变体」。`,
          conflicts: violatedLocks,
        };
      }
    }
    const out = bridge.evalSync(st.scenario, mergedDraft);
    // C06: NEVER silently overwrite working draft with an infeasible solution!
    if (!out.feasible && !opts?.force) {
      return {
        ok: false,
        error: `按最新草稿重校存在冲突（${out.infeasibilityReasons[0] ?? "不可行"}），已保留原草稿；可先调整边界或「另存变体」。`,
        conflicts: out.infeasibilityReasons,
      };
    }
    const nextRev = st.draftRevision + 1;
    const nextBests = updateBestRecord(st.personalBests, st.scenarioId, out, st.isCustomScenario);
    const impact = summarizeDraftImpact(st.scenario, st.draft, mergedDraft, st.evalOutput, out);
    set({
      draft: mergedDraft,
      draftRevision: nextRev,
      history: [...st.history.slice(-24), st.draft],
      evalOutput: out,
      personalBests: nextBests,
      // Sync solveResult revision when adopting into the active variant so no contradictory stale warning flashes!
      solveResult: sr ? { ...sr, source_variant_id: st.activeVariantId, source_revision: nextRev } : null,
      // Clear ghost overlay & pinned preview upon successful adoption so diagram shows clean committed state!
      previewCandidateId: null,
      pinnedCandidateId: null,
      previewGhostDraft: null,
      focusedAudit: out.feasible ? null : st.focusedAudit,
      lastEditSummary: impact,
      variants: syncActiveVariant(st, st.scenario, mergedDraft, st.locks, st.objectiveProfile, nextRev),
      lastSolveNotice: stale
        ? `已采纳候选 #${cand.rank}（已按最新草稿重新校核：可行）`
        : `已采纳候选 #${cand.rank} 至当前变体`,
    });
    return { ok: true, warning: stale ? "求解期间草稿已变更，已按最新草稿重新校核并通过。" : undefined };
  },

  adoptCandidateTiming: (candidateId) => {
    const st = get();
    const sr = st.solveResult;
    const cand = sr?.candidates.find((c) => c.candidate_id === candidateId);
    if (!sr || !cand) return { ok: false, error: "未找到对应候选方案" };
    if (sr.source_scenario_id && sr.source_scenario_id !== st.scenario.meta.id) {
      return { ok: false, error: `该候选来自其他场景（${sr.source_scenario_id}），无法合并时刻。` };
    }
    const compat = checkCandidateTimingCompat(st.scenario, st.draft, cand);
    if (!compat.ok) {
      return { ok: false, error: `${compat.reason}，无法仅采纳时刻。` };
    }
    const L4_KEYS: (keyof DraftControls)[] = [
      "mainPhase",
      "layoverEnd",
      "runSupplements",
      "offsetShort",
      "p3CoreShift",
      "layoverShortEnd",
      "layoverFullEnd",
      "p4PatternDepartures",
      "p4BranchLayovers",
      "depFwd",
      "depBwd",
      "extraHoldsFwd",
      "extraHoldsBwd",
      "plannedPhase",
      "holdCap",
      "expressOffset",
      "overtakeDwell",
      "localDepartures",
      "p7ExpTurnbackExtra",
      "p7LocTurnbackExtra",
      "departures",
    ];
    const patch: Partial<DraftControls> = {};
    for (const k of L4_KEYS) {
      if (cand.draft[k] !== undefined) (patch as any)[k] = cand.draft[k];
    }
    const merged: DraftControls = { ...st.draft, ...patch };
    const out = bridge.evalSync(st.scenario, merged);
    if (!out.feasible) {
      return { ok: false, error: `合并后违反物理约束：${out.infeasibilityReasons[0] ?? "不可行"}` };
    }
    const nextRev = st.draftRevision + 1;
    const impact = summarizeDraftImpact(st.scenario, st.draft, merged, st.evalOutput, out);
    set({
      draft: merged,
      draftRevision: nextRev,
      history: [...st.history.slice(-24), st.draft],
      evalOutput: out,
      previewCandidateId: null,
      pinnedCandidateId: null,
      previewGhostDraft: null,
      focusedAudit: null,
      lastEditSummary: impact,
      variants: syncActiveVariant(st, st.scenario, merged, st.locks, st.objectiveProfile, nextRev),
      lastSolveNotice: `已仅采纳候选 #${cand.rank} 的时刻与折返参数`,
    });
    return { ok: true };
  },

  saveCandidateAsVariant: (candidateId, name) => {
    const st = get();
    const cand = st.solveResult?.candidates.find((c) => c.candidate_id === candidateId);
    if (!cand) return null;
    const vid = `var_${Date.now().toString(36)}`;
    const activeV = st.variants.find((v) => v.id === st.activeVariantId);
    const mergedDraft: DraftControls = { ...st.draft, ...cand.draft };
    const newVar: WorkspaceVariant = {
      id: vid,
      name: name ?? `V${st.variants.length}_${cand.label.slice(0, 18)}`,
      revision: 1,
      scenario: structuredClone(st.scenario),
      draft: mergedDraft,
      locks: structuredClone(st.locks),
      objectiveProfile: structuredClone(st.objectiveProfile),
      parentId: activeV?.id ?? null,
      createdAt: new Date().toISOString(),
    };
    const out = bridge.evalSync(newVar.scenario, newVar.draft);
    const nextCompare = st.compareVariantIds.length < 5 ? [...st.compareVariantIds, vid] : st.compareVariantIds;
    set({
      variants: [...st.variants, newVar],
      activeVariantId: vid,
      compareVariantIds: nextCompare,
      scenario: newVar.scenario,
      draft: newVar.draft,
      draftRevision: 1,
      history: [],
      evalOutput: out,
      previewCandidateId: null,
      pinnedCandidateId: null,
      previewGhostDraft: null,
      focusedAudit: null,
      lastSolveNotice: `已另存为新变体「${newVar.name}」并切换（原变体保持不变）`,
    });
    return vid;
  },

  saveLabPointAsVariant: (point, mode, name) => {
    const st = get();
    if (!point.best_draft) return null;
    const vid = `var_${Date.now().toString(36)}`;
    const useExpScen = mode === "scenario_and_draft" && point.effective_scenario;
    const targetScen = structuredClone(useExpScen ? point.effective_scenario! : st.scenario);
    const targetProf = structuredClone(
      useExpScen && point.effective_objective_profile ? point.effective_objective_profile : st.objectiveProfile,
    );
    const targetDraft: DraftControls = { ...st.draft, ...point.best_draft };
    const out = bridge.evalSync(targetScen, targetDraft);
    const pDesc = point.effective_params
      ? Object.entries(point.effective_params)
          .map(([k, v]) => `${k}=${v}`)
          .join(",")
      : "";
    const vName =
      name ??
      (mode === "scenario_and_draft"
        ? `V${st.variants.length}_实验情景(${pDesc.slice(0, 14) || "点"})`
        : `V${st.variants.length}_试用时刻(${pDesc.slice(0, 14) || "点"})`);
    const newVar: WorkspaceVariant = {
      id: vid,
      name: vName,
      revision: 1,
      scenario: targetScen,
      draft: targetDraft,
      locks: structuredClone(st.locks),
      objectiveProfile: targetProf,
      parentId: st.activeVariantId,
      createdAt: new Date().toISOString(),
    };
    const nextCompare = st.compareVariantIds.length < 5 ? [...st.compareVariantIds, vid] : st.compareVariantIds;
    set({
      variants: [...st.variants, newVar],
      activeVariantId: vid,
      compareVariantIds: nextCompare,
      scenario: newVar.scenario,
      draft: newVar.draft,
      objectiveProfile: newVar.objectiveProfile,
      draftRevision: 1,
      history: [],
      evalOutput: out,
      previewGhostDraft: null,
      focusedAudit: null,
      lastSolveNotice:
        mode === "scenario_and_draft"
          ? `已保存实验情景与最优时刻为变体「${vName}」（${out.primaryMetricLabel} ${out.primaryMetricValue.toFixed(2)}，已保留实验输入参数）`
          : `已在当前场景试用该实验点时刻并存为「${vName}」（当前场景下 ${out.primaryMetricLabel} = ${out.primaryMetricValue.toFixed(2)}）`,
    });
    return vid;
  },

  setTaktAnchorStation: (taktAnchorStation) => set({ taktAnchorStation }),
  clearExportReceipt: () => set({ exportReceipt: null }),
  clearLastEditSummary: () => set({ lastEditSummary: null }),

  apply1LockRelaxation: async (sugg) => {
    const st = get();
    if (sugg.patch_lock && Object.keys(sugg.patch_lock).length > 0) {
      st.setLocksBulk(sugg.patch_lock);
    }
    if (sugg.patch_draft && Object.keys(sugg.patch_draft).length > 0) {
      st.updateDraft(sugg.patch_draft);
    }
    await get().startSolveV2("custom_locks");
  },

  updateScenarioData: (updater) => {
    const st = get();
    const nextScen = updater(structuredClone(st.scenario));
    const out = bridge.evalSync(nextScen, st.draft);
    const nextRev = st.draftRevision + 1;
    set({
      scenario: nextScen,
      evalOutput: out,
      draftRevision: nextRev,
      variants: syncActiveVariant(st, nextScen, st.draft, st.locks, st.objectiveProfile, nextRev),
    });
  },

  forkVariant: (name) => {
    const st = get();
    const vid = `var_${Date.now().toString(36)}`;
    const vName = name ?? `V${st.variants.length}_分支`;
    const nv: WorkspaceVariant = {
      id: vid,
      name: vName,
      revision: 1,
      scenario: structuredClone(st.scenario),
      draft: structuredClone(st.draft),
      locks: structuredClone(st.locks),
      objectiveProfile: structuredClone(st.objectiveProfile),
      parentId: st.activeVariantId,
      createdAt: new Date().toISOString(),
    };
    const nextCmp = st.compareVariantIds.length < 5 ? [...st.compareVariantIds, vid] : st.compareVariantIds;
    set({
      variants: [...st.variants, nv],
      activeVariantId: vid,
      compareVariantIds: nextCmp,
      scenario: nv.scenario,
      draft: nv.draft,
      locks: nv.locks,
      objectiveProfile: nv.objectiveProfile,
      draftRevision: 1,
      history: [],
      lastSolveNotice: `已创建分支变体「${vName}」`,
    });
    return vid;
  },

  switchVariant: (id) => {
    const st = get();
    if (id === st.activeVariantId) return;
    const target = st.variants.find((v) => v.id === id && !v.archived);
    if (!target) return;
    const out = bridge.evalSync(target.scenario, target.draft);
    set({
      activeVariantId: target.id,
      scenario: target.scenario,
      draft: target.draft,
      locks: target.locks,
      objectiveProfile: target.objectiveProfile,
      draftRevision: target.revision,
      history: [],
      evalOutput: out,
      previewCandidateId: null,
      previewGhostDraft: null,
      focusedAudit: null,
    });
  },

  renameVariant: (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    set((st) => ({ variants: st.variants.map((v) => (v.id === id ? { ...v, name: trimmed } : v)) }));
  },

  setBaselineVariant: (baselineVariantId) => set({ baselineVariantId }),

  toggleCompareVariant: (id) =>
    set((st) => {
      const exists = st.compareVariantIds.includes(id);
      if (exists) {
        if (st.compareVariantIds.length <= 1) return st;
        return { compareVariantIds: st.compareVariantIds.filter((x) => x !== id) };
      }
      if (st.compareVariantIds.length >= 5) return st;
      return { compareVariantIds: [...st.compareVariantIds, id] };
    }),

  archiveVariant: (id) => {
    const st = get();
    const activeList = st.variants.filter((v) => !v.archived);
    if (activeList.length <= 1) return;
    const nextVars = st.variants.map((v) => (v.id === id ? { ...v, archived: true } : v));
    const fallback = nextVars.find((v) => !v.archived)!;
    if (id === st.activeVariantId) {
      const out = bridge.evalSync(fallback.scenario, fallback.draft);
      set({
        variants: nextVars,
        activeVariantId: fallback.id,
        scenario: fallback.scenario,
        draft: fallback.draft,
        locks: fallback.locks,
        objectiveProfile: fallback.objectiveProfile,
        draftRevision: fallback.revision,
        evalOutput: out,
        compareVariantIds: st.compareVariantIds.filter((x) => x !== id),
      });
    } else {
      set({ variants: nextVars, compareVariantIds: st.compareVariantIds.filter((x) => x !== id) });
    }
  },

  setFocusedAudit: (focusedAudit) => set({ focusedAudit }),

  openNativeProject: async (opts = {}) => {
    const st = get();
    if (!st.capabilities.features.native_dialogs) return;
    try {
      const res = await bridge.openNativeProject(opts);
      if (res.canceled) return;
      if ((res.format === "topt_dir" || res.format === "topt_json") && res.workspace) {
        const ws = res.workspace;
        const rawVars = (ws.variants || []) as any[];
        if (rawVars.length === 0) return;
        const loadedVars: WorkspaceVariant[] = rawVars.map((v, idx) => ({
          id: String(v.id || `var_${idx}`),
          name: String(v.name || `V${idx}`),
          revision: Number(v.revision || 1),
          scenario: (v.scenario || ws.base_scenario) as OperatingScenario,
          draft: v.draft as DraftControls,
          locks: (v.locks || {}) as LockMap,
          objectiveProfile: (v.objective_profile || structuredClone(DEFAULT_OBJECTIVE_PROFILE)) as ObjectiveProfile,
          archived: Boolean(v.archived),
          parentId: v.parent_id ?? null,
          createdAt: String(v.created_at || new Date().toISOString()),
        }));
        const active = loadedVars.find((v) => v.id === ws.active_variant_id && !v.archived) ?? loadedVars[0];
        const out = bridge.evalSync(active.scenario, active.draft);
        const baseDraft = defaultDraftFromBundle(active.scenario, active.scenario.optimization.baseline ?? {});
        const baseOut = bridge.evalSync(active.scenario, baseDraft);
        set({
          workspaceId: `ws_${Date.now().toString(36)}`,
          workspaceName: String(ws.workspace_name || "workspace.topt"),
          workspacePath: res.path ?? null,
          workspaceFormat: res.format === "topt_dir" ? "dir" : "file",
          variants: loadedVars,
          activeVariantId: active.id,
          baselineVariantId: String(ws.baseline_variant_id || loadedVars[0].id),
          compareVariantIds: loadedVars.filter((v) => !v.archived).slice(0, 5).map((v) => v.id),
          scenarioId: active.scenario.meta.id,
          isCustomScenario: !WEB_CATALOG.scenarios[active.scenario.meta.id],
          scenario: active.scenario,
          draft: active.draft,
          locks: active.locks,
          objectiveProfile: active.objectiveProfile,
          draftRevision: active.revision,
          baselineDraft: baseDraft,
          evalOutput: out,
          baselineOutput: baseOut,
          solveHistory: (ws.solve_runs || []) as SolveResultV2[],
          solveResult: ws.solve_runs?.[0] ?? null,
          labHistory: (ws.experiments || []) as LiveSweepResult[],
          liveSweepResult: ws.experiments?.[0] ?? null,
          focusedAudit: null,
          exportReceipt: {
            ok: true,
            kind: "open",
            title: `已重开工程（${loadedVars.length} 个变体）`,
            detail: String(res.path ?? ws.workspace_name ?? ""),
            outputDir: res.path ?? undefined,
            timestamp: new Date().toLocaleTimeString(),
          },
          lastSolveNotice: `已打开工程：${res.path}（共 ${loadedVars.length} 个变体）`,
        });
        return;
      }
      if (res.payload !== undefined) {
        const imported = st.importScenarioJson(res.payload);
        if (imported.ok) {
          set({
            exportReceipt: {
              ok: true,
              kind: "open",
              title: `已作为新工程载入：${get().workspaceName}`,
              detail: String(res.path ?? ""),
              timestamp: new Date().toLocaleTimeString(),
            },
          });
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "打开工程失败";
      set({
        importError: msg,
        exportReceipt: { ok: false, kind: "open", title: "打开工程失败", detail: msg, timestamp: new Date().toLocaleTimeString() },
      });
    }
  },

  saveNativeProject: async (opts = {}) => {
    const st = get();
    if (!st.capabilities.features.native_dialogs) return;
    try {
      const payload = {
        schema_version: "2.0",
        workspace_name: st.workspaceName,
        base_scenario: st.variants[0]?.scenario ?? st.scenario,
        active_variant_id: st.activeVariantId,
        baseline_variant_id: st.baselineVariantId,
        variants: st.variants.map((v) => ({
          id: v.id,
          name: v.name,
          revision: v.revision,
          scenario: v.scenario,
          draft: v.draft,
          locks: v.locks,
          objective_profile: v.objectiveProfile,
          archived: Boolean(v.archived),
          parent_id: v.parentId,
          created_at: v.createdAt,
        })),
        solve_runs: st.solveHistory,
        experiments: st.labHistory,
      };
      const res = await bridge.saveNativeProject(payload, `${st.scenario.meta.id}.topt.json`, opts);
      if (!res.canceled && res.path) {
        const fmt = res.format === "topt_dir" ? "dir" : "file";
        const savedBaseName = res.path.split(/[\\/]/).pop() || st.workspaceName;
        set({
          workspaceName: savedBaseName,
          workspacePath: res.path,
          workspaceFormat: fmt,
          exportReceipt: {
            ok: true,
            kind: "save",
            title: `已保存工程（${st.variants.filter((v) => !v.archived).length} 个变体）`,
            detail: res.path,
            outputDir: res.path,
            timestamp: new Date().toLocaleTimeString(),
          },
          lastSolveNotice: `已保存工程至 ${res.path}`,
        });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "保存工程失败";
      set({
        taskError: msg,
        exportReceipt: { ok: false, kind: "save", title: "保存工程失败", detail: msg, timestamp: new Date().toLocaleTimeString() },
      });
    }
  },

  exportDeliverables: async (formats = ["timetable_csv", "rotations_csv", "comparison_md"], outputDir) => {
    const st = get();
    if (!st.capabilities.features.engineering_exports) return;
    try {
      const selected = st.variants.filter((v) => !v.archived && st.compareVariantIds.includes(v.id));
      const res = await bridge.exportDeliverables({
        variants: selected.length > 0 ? selected : st.variants.filter((v) => !v.archived),
        formats,
        ...(outputDir ? { output_dir: outputDir } : {}),
      });
      if (!res.canceled) {
        const files = res.files ?? [];
        if (files.length === 0) {
          const msg = "导出未生成任何文件，请核对所选交付物格式标识。";
          set({
            taskError: msg,
            exportReceipt: { ok: false, kind: "export", title: "导出失败（0 个文件）", detail: msg, outputDir: res.output_dir, timestamp: new Date().toLocaleTimeString() },
          });
        } else {
          const shortNames = files.map((f) => f.split(/[\\/]/).pop() || f);
          set({
            taskError: null,
            exportReceipt: {
              ok: true,
              kind: "export",
              title: `已导出 ${files.length} 个交付文件`,
              detail: `${shortNames.join("、")} → ${res.output_dir}`,
              outputDir: res.output_dir,
              files,
              timestamp: new Date().toLocaleTimeString(),
            },
            lastSolveNotice: `已导出 ${files.length} 份工程交付物（${shortNames.join("、")}）至 ${res.output_dir}`,
          });
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "导出交付物失败";
      set({
        taskError: msg,
        exportReceipt: { ok: false, kind: "export", title: "导出交付物失败", detail: msg, timestamp: new Date().toLocaleTimeString() },
      });
    }
  },

  clearTaskNotices: () => set({ taskError: null, lastSolveNotice: null }),

  selectScenario: (id) => {
    const st = get();
    // Clicking the already-active built-in scenario keeps current edits, history & snapshot intact!
    if (!st.isCustomScenario && id === st.scenarioId) return;

    // Cancel any running background task from the previous scenario so it never blocks Lab/Solver in the new scenario!
    if (st.activeTask) {
      void bridge.cancelTask(st.activeTask.taskId).catch(() => {});
    }

    const nextSaved = saveBuiltInDraft(st);

    const b = bridge.loadBundle(id);
    const pt = b.scenario.meta.problem_type;
    const dBase: DraftControls =
      pt === "P0" || pt === "P1"
        ? { ...defaultDraftFromBundle(b.scenario, b.baseline), p01Blend: 0, p01Shift: 0 }
        : defaultDraftFromBundle(b.scenario, b.baseline);
    const restored = nextSaved[id];
    const activeRestoredVar = restored
      ? restored.variants.find((v) => v.id === restored.activeVariantId && !v.archived) ?? restored.variants[0]
      : null;
    const targetScenario = activeRestoredVar ? activeRestoredVar.scenario : b.scenario;
    const dStart = activeRestoredVar ? activeRestoredVar.draft : buildInitialDraft(b);
    const dOptFallback: DraftControls =
      pt === "P0" || pt === "P1"
        ? { ...defaultDraftFromBundle(b.scenario, b.optimal), p01Blend: 100, p01Shift: 0 }
        : defaultDraftFromBundle(b.scenario, b.optimal);
    const out = bridge.evalSync(targetScenario, dStart);
    const baseOut = bridge.evalSync(b.scenario, dBase);
    const ref = resolveReferenceOptimal(id, false, b.scenario, dOptFallback, dStart);
    const nextTab = chooseValidTab(pt, st.scenario.meta.problem_type, st.activeTab);
    const freshVar0 = makeInitialVariant(b.scenario, dStart);

    set({
      scenarioId: id,
      isCustomScenario: false,
      hasValidReferenceOptimal: ref.valid,
      importError: null,
      scenario: targetScenario,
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
      playing: st.capabilities.features.workbench_layout ? false : st.playing,
      activeTab: nextTab,
      showCompareModal: false,
      selectedRuleId: null,
      liveBundleOverride: null,
      activeTask: null,
      lastSolveNotice: null,
      taskError: null,
      lastEditSummary: null,
      // C08: Restore full per-scenario workspace OR create cleanly isolated fresh workspace!
      workspaceId: restored ? restored.workspaceId : `ws_${id}_${Date.now().toString(36)}`,
      workspaceName: restored ? restored.workspaceName : `${id}.topt`,
      workspacePath: restored ? restored.workspacePath : null,
      workspaceFormat: restored ? restored.workspaceFormat : null,
      variants: restored ? restored.variants : [freshVar0],
      activeVariantId: restored ? restored.activeVariantId : freshVar0.id,
      baselineVariantId: restored ? restored.baselineVariantId : freshVar0.id,
      compareVariantIds: restored ? restored.compareVariantIds : [freshVar0.id],
      draftRevision: restored ? restored.draftRevision : 1,
      locks: restored ? restored.locks : {},
      objectiveProfile: restored ? restored.objectiveProfile : structuredClone(DEFAULT_OBJECTIVE_PROFILE),
      solveResult: restored ? restored.solveResult : null,
      solveHistory: restored ? restored.solveHistory : [],
      liveSweepResult: restored ? restored.liveSweepResult : null,
      labHistory: restored ? restored.labHistory : [],
      lastCheckpointPath: restored ? restored.lastCheckpointPath : null,
      lastLabRequest: restored ? restored.lastLabRequest : null,
      taktAnchorStation: restored ? restored.taktAnchorStation : null,
      previewCandidateId: null,
      pinnedCandidateId: null,
      previewGhostDraft: null,
      focusedAudit: null,
      corridorEnumResult: restored ? restored.corridorEnumResult : null,
      rotationResult: restored ? restored.rotationResult : null,
    });
    if (get().capabilities.features.parametric_lab) {
      get().fetchLabParameters();
    }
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
    const nextRev = st.draftRevision + 1;
    const impact = summarizeDraftImpact(st.scenario, st.draft, nextDraft, st.evalOutput, out);
    set({
      draft: nextDraft,
      draftRevision: nextRev,
      history: recordHistory ? [...st.history.slice(-24), st.draft] : st.history,
      evalOutput: out,
      hasValidReferenceOptimal: ref.valid,
      optimalDraft: ref.draft,
      optimalOutput: ref.output,
      personalBests: nextBests,
      // Auto-clear stale red conflict pin when scheme returns to feasible
      focusedAudit: out.feasible ? null : st.focusedAudit,
      lastEditSummary: impact ?? st.lastEditSummary,
      variants: syncActiveVariant(st, st.scenario, nextDraft, st.locks, st.objectiveProfile, nextRev),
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
    const nextRev = st.draftRevision + 1;
    const impact = summarizeDraftImpact(st.scenario, st.draft, prev, st.evalOutput, out);
    // Atomic Undo: sync draft + active variant + revision + clear stale focusedAudit together!
    set({
      draft: prev,
      draftRevision: nextRev,
      history: st.history.slice(0, -1),
      evalOutput: out,
      hasValidReferenceOptimal: ref.valid,
      optimalDraft: ref.draft,
      optimalOutput: ref.output,
      focusedAudit: null,
      lastEditSummary: impact
        ? { ...impact, headline: "已撤销至上一草稿" }
        : { headline: "已撤销至上一草稿", details: [out.feasible ? "当前方案可行" : `冲突 ${out.infeasibilityReasons.length} 项`], tone: out.feasible ? "positive" : "negative" },
      variants: syncActiveVariant(st, st.scenario, prev, st.locks, st.objectiveProfile, nextRev),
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
      // C07: Opening a raw scenario JSON initializes a clean workspace identity & V0_Baseline for that scenario!
      const freshVar0 = makeInitialVariant(scen, dStart);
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
        playing: st.capabilities.features.workbench_layout ? false : st.playing,
        activeTab: nextTab,
        showCompareModal: false,
        selectedRuleId: null,
        liveSweepResult: null,
        liveBundleOverride: null,
        lastSolveNotice: `已导入场景「${scen.meta.id}」为新工程基准变体`,
        taskError: null,
        lastEditSummary: null,
        workspaceId: `ws_${scen.meta.id}_${Date.now().toString(36)}`,
        workspaceName: `${scen.meta.id}.topt`,
        workspacePath: null,
        workspaceFormat: null,
        variants: [freshVar0],
        activeVariantId: freshVar0.id,
        baselineVariantId: freshVar0.id,
        compareVariantIds: [freshVar0.id],
        draftRevision: 1,
        locks: {},
        objectiveProfile: structuredClone(DEFAULT_OBJECTIVE_PROFILE),
        solveResult: null,
        solveHistory: [],
        labHistory: [],
        lastCheckpointPath: null,
        lastLabRequest: null,
        taktAnchorStation: null,
        previewCandidateId: null,
        pinnedCandidateId: null,
        previewGhostDraft: null,
        focusedAudit: null,
        corridorEnumResult: null,
        rotationResult: null,
      });
      if (get().capabilities.features.parametric_lab) {
        get().fetchLabParameters();
      }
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
