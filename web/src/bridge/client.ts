import rawCatalog from "../../../scenarios/benchmarks/bundles/web_catalog.json";
import { evaluateScenario } from "../evaluator/core";
import type { DraftControls, EvalOutput, OperatingScenario, ScenarioBundle, WebCatalog } from "../evaluator/types";

export const WEB_CATALOG = rawCatalog as unknown as WebCatalog;

export interface RuntimeCapabilities {
  runtime: "web" | "desktop";
  protocol_version?: string;
  features: {
    live_milp: boolean;
    custom_sweep: boolean;
    project_dir: boolean;
    native_dialogs: boolean;
    advanced_interleaving: boolean;
    // Stage 4.5 Pro Workbench v2.0 flags (default false when omitted by older hosts)
    workbench_layout: boolean;
    schema_editors: boolean;
    unified_cyclic_composer: boolean;
    lock_matrix: boolean;
    multi_solution_pool: boolean;
    objective_profiles: boolean;
    variant_manager: boolean;
    rotation_inspector: boolean;
    parametric_lab: boolean;
    sobol_gsa: boolean;
    rule_refit: boolean;
    task_checkpoint_resume: boolean;
    engineering_exports: boolean;
    workspace_v2: boolean;
  };
  version: string;
}

export interface VariableLockSpec {
  mode: "pinned" | "bounded" | "free";
  value?: any;
  min?: number;
  max?: number;
  allowed_values?: any[];
}

export type LockMap = Record<string, VariableLockSpec>;

export interface ObjectiveProfile {
  id: string;
  primary_mode:
    | "min_generalized_time"
    | "min_max_fairness"
    | "min_fleet_under_los"
    | "lexicographic_tiered"
    | "p5_last_train_utility"
    | "p6_risk_aware";
  weights: {
    wait: number;
    ride: number;
    walk: number;
    transfer_penalty: number;
  };
  penalties: {
    fleet_shadow_cost: number;
    train_km_shadow_cost: number;
    cv_uniformity_penalty: number;
    tail_wait_penalty: number;
    tail_wait_threshold: number;
  };
  group_weights: Record<string, number>;
}

export const DEFAULT_OBJECTIVE_PROFILE: ObjectiveProfile = {
  id: "passenger_efficiency",
  primary_mode: "min_generalized_time",
  weights: { wait: 1.5, ride: 1.0, walk: 1.5, transfer_penalty: 3.0 },
  penalties: {
    fleet_shadow_cost: 0.0,
    train_km_shadow_cost: 0.0,
    cv_uniformity_penalty: 0.0,
    tail_wait_penalty: 0.0,
    tail_wait_threshold: 10.0,
  },
  group_weights: {},
};

export interface CandidateDiffVar {
  key: string;
  layer: string;
  before: any;
  after: any;
}

export interface CandidateGroupDelta {
  group: string;
  share: number;
  before: number;
  after: number;
  delta: number;
  impact: "improved" | "neutral" | "worsened";
}

export interface CandidateSolution {
  candidate_id: string;
  rank: number;
  label: string;
  tags: string[];
  diversity_key: string;
  regime_label: string;
  crosses_locks: string[];
  draft: DraftControls;
  metrics: {
    objective_score: number;
    primary_value: number;
    mean_generalized: number;
    fleet_active: number;
    max_tph?: number;
    cv_fwd: number;
    cv_bwd: number;
    worst_group_wait: number;
  };
  groups: { name: string; share: number; mean_generalized: number; p90_wait?: number }[];
  diff_vs_working?: {
    changed_vars: CandidateDiffVar[];
    locked_vars_verified: string[];
    metric_deltas: Record<string, number>;
    group_deltas: CandidateGroupDelta[];
  };
}

export interface InfeasibilitySuggestion {
  target: string;
  layer: string;
  label: string;
  patch_lock: Record<string, VariableLockSpec>;
  patch_draft: Partial<DraftControls>;
  estimated_primary: number;
}

export interface SolveResultV2 {
  run_id: string;
  problem_type: string;
  status: "optimal" | "feasible_partial" | "infeasible_proven" | "no_feasible_within_budget";
  solve_mode: string;
  scope: string;
  source_workspace_id?: string;
  source_scenario_id?: string;
  source_variant_id: string;
  source_revision: number;
  locks_applied: LockMap;
  suspended_locks: string[];
  objective_profile_used: ObjectiveProfile;
  candidates: CandidateSolution[];
  pareto_frontier: { axes: string[]; candidate_ids: string[] };
  infeasibility_report: {
    proven: boolean;
    conflict_core: string[];
    suggestions: InfeasibilitySuggestion[];
  } | null;
  diagnostics: {
    elapsed_ms: number;
    evaluated_total: number;
    feasible_count: number;
    unique_structures: number;
    solver_engine: string;
  };
}

export interface LabParameterDescriptor {
  key: string;
  label: string;
  category: string;
  unit: string;
  value_type?: string;
  default_min: number;
  default_max: number;
  current_value: number;
}

export interface LiveSweepPoint {
  x?: number;
  y?: number;
  params?: Record<string, number>;
  requested_params?: Record<string, number>;
  effective_params?: Record<string, any>;
  override_notes?: string[];
  regime: string;
  objective: number | null;
  fleet?: number | null;
  feasible?: boolean;
  best_draft?: DraftControls | null;
  effective_scenario?: OperatingScenario | null;
  effective_objective_profile?: ObjectiveProfile | null;
  seed?: number;
}

export interface LiveSweepResult {
  task_id?: string;
  experiment_id?: string;
  experiment_type?: string;
  problem_type: string;
  inherit_locks?: boolean;
  locks_used?: LockMap;
  source_variant_id?: string;
  source_revision?: number;
  x_key?: string;
  y_key?: string;
  x_label?: string;
  y_label?: string;
  points: LiveSweepPoint[];
  regime_counts: Record<string, number>;
  dominant_regime: string;
  sobol_indices?: { param: string; s1: number; st: number; interaction_gap: number; strongly_coupled: boolean }[];
  rule_cards?: any[];
  matrix_rows?: {
    case_name: string;
    params: Record<string, number>;
    effective_params?: Record<string, any>;
    override_notes?: string[];
    feasible: boolean;
    regime: string;
    objective: number | null;
    fleet: number | null;
    best_draft?: DraftControls | null;
    effective_scenario?: OperatingScenario | null;
    effective_objective_profile?: ObjectiveProfile | null;
  }[];
  checkpoint_path?: string | null;
  cancelled?: boolean;
  cached_hits?: number;
  quality_grade?: string;
  elapsed_ms: number;
}

export interface RotationLeg {
  pattern_id: string;
  origin: string;
  terminus: string;
  fwd_start: number;
  fwd_end: number;
  tb_end_duration: number;
  tb_end_min: number;
  tb_end_buffer: number;
  bwd_start: number;
  bwd_end: number;
  tb_start_duration: number;
  tb_start_min: number;
  tb_start_buffer: number;
  cycle_end: number;
}

export interface RotationInspectResult {
  cycle_period: number;
  pool_mode: string;
  applicable?: boolean;
  note?: string;
  total_fleet: number;
  fleet_max?: number;
  marginal_fleet_slack: {
    reduction_to_save_one_min: number;
    by_pool: { pool: string; fleet: number; slack_before_add_one: number; reduction_to_save_one: number }[];
  };
  vehicles: { vehicle_id: string; pool: string; legs: RotationLeg[] }[];
  timetable_rows?: any[];
  min_buffer_warnings: { severity: string; code: string; station: string; pattern_id: string; message: string }[];
}

export interface CorridorEnumResult {
  anchor_station: string;
  total_feasible: number;
  plans: {
    cycle_period: number;
    slot_count: number;
    step_headway: number;
    anchor_station: string;
    sequence: string[];
    pattern_trips: Record<string, number>;
    fleet_estimate: number;
    max_corridor_cv: number;
    worst_corridor_gap: number;
    corridor_rules: any[];
  }[];
}

export interface DesktopEventMessage {
  jsonrpc: "2.0";
  event: "task.progress" | "task.completed" | "task.cancelled" | "task.failed";
  payload: any;
}

declare global {
  interface Window {
    qt?: { webChannelTransport?: unknown };
    __PY_BRIDGE__?: {
      request: (payloadJson: string) => Promise<string>;
      onEvent?: (cb: (eventJson: string) => void) => (() => void) | void;
    };
  }
}

export const WEB_DEFAULT_CAPABILITIES: RuntimeCapabilities = {
  runtime: "web",
  protocol_version: "1.0",
  features: {
    live_milp: false,
    custom_sweep: false,
    project_dir: false,
    native_dialogs: false,
    advanced_interleaving: false,
    workbench_layout: false,
    schema_editors: false,
    unified_cyclic_composer: false,
    lock_matrix: false,
    multi_solution_pool: false,
    objective_profiles: false,
    variant_manager: false,
    rotation_inspector: false,
    parametric_lab: false,
    sobol_gsa: false,
    rule_refit: false,
    task_checkpoint_resume: false,
    engineering_exports: false,
    workspace_v2: false,
  },
  version: "0.6.0",
};

export function normalizeCapabilities(raw: any): RuntimeCapabilities {
  const f = (raw && typeof raw.features === "object" ? raw.features : {}) as Record<string, any>;
  return {
    runtime: raw?.runtime === "desktop" ? "desktop" : "web",
    protocol_version: String(raw?.protocol_version || "1.0"),
    version: String(raw?.version || "0.6.0"),
    features: {
      live_milp: Boolean(f.live_milp),
      custom_sweep: Boolean(f.custom_sweep),
      project_dir: Boolean(f.project_dir),
      native_dialogs: Boolean(f.native_dialogs),
      advanced_interleaving: Boolean(f.advanced_interleaving),
      workbench_layout: Boolean(f.workbench_layout),
      schema_editors: Boolean(f.schema_editors),
      unified_cyclic_composer: Boolean(f.unified_cyclic_composer),
      lock_matrix: Boolean(f.lock_matrix),
      multi_solution_pool: Boolean(f.multi_solution_pool),
      objective_profiles: Boolean(f.objective_profiles),
      variant_manager: Boolean(f.variant_manager),
      rotation_inspector: Boolean(f.rotation_inspector),
      parametric_lab: Boolean(f.parametric_lab),
      sobol_gsa: Boolean(f.sobol_gsa),
      rule_refit: Boolean(f.rule_refit),
      task_checkpoint_resume: Boolean(f.task_checkpoint_resume),
      engineering_exports: Boolean(f.engineering_exports),
      workspace_v2: Boolean(f.workspace_v2),
    },
  };
}

class BridgeClient {
  private reqCounter = 1;

  isDesktopRuntime(): boolean {
    return typeof window !== "undefined" && Boolean(window.__PY_BRIDGE__ || window.qt?.webChannelTransport);
  }

  async rpcRequest<T = any>(method: string, params: Record<string, any> = {}): Promise<T> {
    if (typeof window === "undefined" || !window.__PY_BRIDGE__) {
      throw new Error(`方法 ${method} 仅在本地桌面工作台中可用`);
    }
    const id = this.reqCounter++;
    const raw = await window.__PY_BRIDGE__.request(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    const parsed = JSON.parse(raw);
    if (parsed.error) {
      throw new Error(parsed.error.message || `RPC 调用失败 (${method})`);
    }
    return parsed.result as T;
  }

  subscribeEvents(handler: (ev: DesktopEventMessage) => void): () => void {
    if (typeof window === "undefined" || !window.__PY_BRIDGE__?.onEvent) {
      return () => {};
    }
    const unsub = window.__PY_BRIDGE__.onEvent((evJson: string) => {
      try {
        const parsed = JSON.parse(evJson) as DesktopEventMessage;
        if (parsed && parsed.event) handler(parsed);
      } catch {
        // Ignore malformed event
      }
    });
    return typeof unsub === "function" ? unsub : () => {};
  }

  async getCapabilities(): Promise<RuntimeCapabilities> {
    if (typeof window !== "undefined" && window.__PY_BRIDGE__) {
      try {
        const rawCaps = await this.rpcRequest<any>("system.getCapabilities");
        const caps = normalizeCapabilities(rawCaps);
        if (typeof document !== "undefined") {
          document.documentElement.dataset.workbenchRuntime = caps.runtime;
        }
        return caps;
      } catch {
        // Fall through to web capabilities
      }
    }
    if (typeof document !== "undefined") {
      document.documentElement.dataset.workbenchRuntime = "web";
    }
    return WEB_DEFAULT_CAPABILITIES;
  }

  listBundles(): { id: string; problemType: string; topology: string; mode: string; summary: string }[] {
    return Object.entries(WEB_CATALOG.scenarios).map(([id, b]) => ({
      id,
      problemType: b.scenario.meta.problem_type,
      topology: b.scenario.infrastructure.topology_type,
      mode: b.scenario.timetable.mode,
      summary: b.scenario.meta.summary ?? id,
    }));
  }

  loadBundle(id: string): ScenarioBundle {
    return WEB_CATALOG.scenarios[id] ?? WEB_CATALOG.scenarios["p2_dual_hub_sync"];
  }

  evalSync(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
    return evaluateScenario(scenario, draft);
  }

  async startSolveV2(params: Record<string, any>): Promise<{ task_id: string; status: string }> {
    return this.rpcRequest("solve.start", params);
  }

  async startLiveSolve(
    scenario: OperatingScenario,
    options: Record<string, any> = {},
  ): Promise<{ task_id: string; status: string }> {
    return this.rpcRequest("solve.start", { scenario, options });
  }

  async enumerateCorridorPlans(params: Record<string, any>): Promise<{ task_id: string; status: string }> {
    return this.rpcRequest("plan.enumerate_corridor", params);
  }

  async inspectRotations(
    scenario: OperatingScenario,
    draft: DraftControls,
    poolMode?: string,
  ): Promise<RotationInspectResult> {
    return this.rpcRequest("rotation.inspect", { scenario, draft, pool_mode: poolMode });
  }

  async listLabParameters(
    scenario: OperatingScenario,
  ): Promise<{ problem_type: string; parameters: LabParameterDescriptor[]; presets: { default_2d: string[]; default_sobol: string[] } }> {
    return this.rpcRequest("lab.listParameters", { scenario });
  }

  async startLabExperiment(params: Record<string, any>): Promise<{ task_id: string; status: string }> {
    return this.rpcRequest("lab.start", params);
  }

  async resumeLabExperiment(params: Record<string, any>): Promise<{ task_id: string; status: string }> {
    return this.rpcRequest("lab.resume", params);
  }

  async startCustomSweep(params: {
    scenario: OperatingScenario;
    x_steps?: number;
    y_steps?: number;
    include_core_uniform_interleaving?: boolean;
  }): Promise<{ task_id: string; status: string }> {
    return this.rpcRequest("sweep.start", params);
  }

  async cancelTask(taskId: string): Promise<{ task_id: string; cancelled: boolean; partial?: any }> {
    return this.rpcRequest("task.cancel", { task_id: taskId });
  }

  async openNativeProject(params: { mode?: "file" | "dir"; path?: string } = {}): Promise<{
    canceled: boolean;
    format?: string;
    path?: string;
    payload?: unknown;
    workspace?: any;
  }> {
    return this.rpcRequest("project.open", params);
  }

  async saveNativeProject(
    payload: unknown,
    suggestedName: string,
    opts: { mode?: "file" | "dir"; path?: string } = {},
  ): Promise<{ canceled: boolean; path?: string; format?: string }> {
    return this.rpcRequest("project.save", { payload, suggested_name: suggestedName, ...opts });
  }

  async exportDeliverables(params: {
    variants: any[];
    formats?: string[];
    output_dir?: string;
  }): Promise<{ canceled: boolean; output_dir?: string; files?: string[] }> {
    return this.rpcRequest("export.deliverables", params);
  }
}

export const bridge = new BridgeClient();
