export type TimeLike = number | string;

export interface StationSpec {
  id: string;
  roles: string[];
  min_dwell?: TimeLike;
  min_turnback?: TimeLike;
  turnback_max_tph?: TimeLike;
  junction_min_headway?: TimeLike;
  overtaking_clear_time?: TimeLike;
}

export interface SegmentSpec {
  from: string;
  to: string;
  min_run_fwd: TimeLike;
  min_run_bwd?: TimeLike;
  min_headway?: TimeLike;
  max_supplement_ratio?: TimeLike;
  min_freq_tph_fwd?: TimeLike;
  min_freq_tph_bwd?: TimeLike;
}

export interface HubCall {
  station: string;
  direction: "+" | "-";
  arrival_offset: TimeLike;
  departure_offset?: TimeLike;
}

export interface ExternalLineSpec {
  id: string;
  mode?: string;
  headway_candidates?: TimeLike[];
  baseline_headway: TimeLike;
  baseline_phase?: TimeLike;
  entry_weight?: TimeLike;
  hub_calls?: HubCall[];
  last_departures?: HubCall[];
}

export interface TransferLinkSpec {
  hub: string;
  from_line: string;
  from_dir: "+" | "-";
  to_line: string;
  to_dir: "+" | "-";
  walk_time: TimeLike;
}

export interface ServicePatternSpec {
  id: string;
  stops: string[];
  directions: ("+" | "-")[];
  service_class: string;
}

export interface ODBlock {
  t_start?: TimeLike;
  t_end: TimeLike;
  origin: string;
  dest: string;
  rate: TimeLike;
}

export interface TransferFlowSpec {
  id: string;
  hub: string;
  from_line: string;
  from_dir: "+" | "-";
  to_line: string;
  to_dir: "+" | "-";
  weight: TimeLike;
  walk_time?: TimeLike;
  target_wait?: TimeLike;
  max_wait?: TimeLike;
  is_last_train?: boolean;
}

export interface OperatingScenario {
  schema_version: string;
  meta: {
    id: string;
    problem_type: "P0" | "P1" | "P2" | "P3" | "P4" | "P5" | "P6" | "P7" | string;
    scale_profile?: string;
    time_unit?: string;
    granularity?: TimeLike;
    horizon?: TimeLike;
    summary?: string;
  };
  infrastructure: {
    topology_type: string;
    stations: StationSpec[];
    segments: SegmentSpec[];
    external_lines?: ExternalLineSpec[];
    transfers?: TransferLinkSpec[];
  };
  service_plan: {
    patterns: ServicePatternSpec[];
    periodic_structure?: {
      cycle_headway?: TimeLike;
      cycle_candidates?: TimeLike[];
      ratios?: Record<string, number>;
      interleaving?: string[];
    };
    fleet?: {
      max_trains?: number;
      shared_pool?: boolean;
      evaluate_frontier?: boolean;
    };
  };
  timetable: {
    mode: "periodic" | "aperiodic" | "perturbation";
    direction_coupling?: string;
    periodic?: Record<string, any>;
    aperiodic?: Record<string, any>;
    perturbation?: Record<string, any>;
  };
  demand: {
    od_blocks?: ODBlock[];
    cohorts?: any[];
    transfer_flows?: TransferFlowSpec[];
    entry_weights?: Record<string, TimeLike>;
    through_loads?: Record<string, TimeLike>;
    onboard_and_downstream?: {
      onboard_passengers?: TimeLike;
      downstream_arrival_rate?: TimeLike;
      recovery_budget?: TimeLike;
    };
  };
  behavior?: {
    arrival?: { mode: "uniform" | "mixture"; aware_share: TimeLike; aware_lead_mean: TimeLike };
    choice?: { realtime_info_share: TimeLike; tie_break: string; allow_branch_transfer: boolean };
  };
  optimization: {
    decision_vars: string[];
    weights?: { wait?: TimeLike; ride?: TimeLike; walk?: TimeLike; transfer_penalty?: TimeLike };
    constraints?: Record<string, any>;
    baseline?: Record<string, any>;
  };
}

export interface DraftControls {
  // Behavior Overlay B & Fleet Pool toggles
  arrivalMode: "uniform" | "mixture";
  allowBranchTransfer: boolean;
  sharedPool: boolean;
  // P0 / P1
  departures?: number[];
  p01Blend?: number;
  p01Shift?: number;
  // P2
  mainHeadway?: number;
  mainPhase?: number;
  layoverEnd?: number;
  runSupplements?: Record<string, number>;
  // P3
  cyclePeriod?: number;
  kFull?: number;
  kShort?: number;
  shortPatternId?: string | null;
  offsetShort?: number;
  layoverFullEnd?: number;
  layoverShortEnd?: number;
  p3InterleavingMode?: "independent" | "core_uniform";
  p3InterleavingSeq?: ("full" | "short")[];
  p3CoreShift?: number;
  // P4 & P7 adjustable constraint limits
  fleetMaxOverride?: number;
  maxTphLimit?: number;
  // P4
  p4PatternTrips?: Record<string, number>;
  p4PatternDepartures?: Record<string, number[]>;
  p4BranchLayovers?: Record<string, number>;
  // P5
  depFwd?: number;
  depBwd?: number;
  p5Symmetric?: boolean;
  extraHoldsFwd?: Record<string, number>;
  extraHoldsBwd?: Record<string, number>;
  curfew?: number;
  // P6
  plannedPhase?: number;
  holdCap?: number;
  // P7
  kExpress?: number;
  kLocal?: number;
  expressStops?: string[];
  expressOffset?: number;
  overtakeDwell?: Record<string, number>;
  localDepartures?: number[];
  maxLocalWait?: number;
  p7Bidirectional?: boolean;
  p7ExpTurnbackExtra?: number;
  p7LocTurnbackExtra?: number;
}

export interface TrainRunPoint {
  station: string;
  arrival: number;
  departure: number;
}

export interface TrainRunLine {
  id: string;
  patternId: string;
  serviceClass: string;
  direction: "+" | "-";
  points: TrainRunPoint[];
}

export interface GroupBreakdownRow {
  name: string;
  share: number;
  meanWait: number;
  p90Wait?: number;
  maxWait?: number;
  meanRide?: number;
  meanGeneralized: number;
  transferShare?: number;
}

export interface FlowWaitRow {
  id: string;
  hub: string;
  from: string;
  to: string;
  weight: number;
  meanWait: number;
  maxWait?: number;
  connected?: boolean;
  margin?: number;
}

export interface HeadwayStripSegment {
  patternId: string;
  serviceClass: string;
  departure: number;
  gap: number;
}

export interface ClockMarker {
  label: string;
  line: string;
  direction: "+" | "-";
  minuteInCycle: number;
  kind: "main_arr" | "main_dep" | "ext_arr" | "ext_dep";
}

export interface EvalOutput {
  problemType: string;
  feasible: boolean;
  infeasibilityReasons: string[];
  primaryMetricLabel: string;
  primaryMetricValue: number;
  lowerIsBetter: boolean;
  meanWait: number;
  meanGeneralized: number;
  fleetIndependent: number;
  fleetPooled: number;
  fleetActive: number;
  fleetMax?: number;
  fleetSlack?: number;
  turnaroundTime?: number;
  maxTph: number;
  cv: number;
  cvBwd?: number;
  catchProbability?: number;
  expectedHold?: number;
  reachRate?: number;
  reachedWeight?: number;
  totalWeight?: number;
  overtakingOccurred?: boolean;
  overtakeCounts?: Record<string, number>;
  unservedPax?: number;
  cycleOrHorizon: number;
  playbackWindow: number;
  clockBaseMinute?: number;
  demandProfile?: { tStart: number; tEnd: number; rate: number }[];
  demandBlocksByStation?: Record<string, { tStart: number; tEnd: number; rate: number }[]>;
  stationDemandRates?: Record<string, number>;
  lastTrainCutoffByStation?: Record<string, number>;
  p5DirectionalCutoffs?: Record<string, { fwd?: number; bwd?: number }>;
  groups: GroupBreakdownRow[];
  flows: FlowWaitRow[];
  trainRuns: TrainRunLine[];
  headwayStrip: HeadwayStripSegment[];
  headwayStripBwd?: HeadwayStripSegment[];
  clockMarkers: ClockMarker[];
  stationOrder: string[];
  extraMetrics: Record<string, number | string>;
}

export interface RuleCard {
  rule_id: string;
  problem_type: string;
  title: string;
  conditions: { param: string; op: string; value: number }[];
  recommended_regime: string;
  action_summary: string;
  validation: {
    test_samples: number;
    matched_samples: number;
    coverage: number;
    match_rate: number;
    mean_regret_pct: number;
    p95_regret_pct: number;
    max_regret_pct: number;
    grade: "recommended" | "weak_trend";
  };
  linked_law: string;
  representative_point: Record<string, number>;
}

export interface AnalysisBundle {
  problem_type: string;
  axes_2d: { name: string; values: number[] }[];
  regime_grid: string[];
  sobol_indices: { param: string; s1: number; st: number; interaction_gap: number; strongly_coupled: boolean }[];
  rule_cards: RuleCard[];
  meta: Record<string, number>;
}

export interface ScenarioBundle {
  scenario: OperatingScenario;
  baseline: Record<string, any>;
  optimal: Record<string, any>;
  optimal_by_headway?: Record<string, Record<string, any>>;
  optimal_by_curfew?: Record<string, Record<string, any>>;
  optimal_bidirectional?: Record<string, any>;
  candidates?: Record<string, any>[];
  candidates_bidirectional?: Record<string, any>[];
  frontier: { x: number; y: number; label: string }[];
  frontier_axes: { x: string; y: string };
  drivers: Record<string, number>;
  rule_f5_cap?: number;
  rule_f5_regret_pct?: number;
}

export interface WebCatalog {
  scenarios: Record<string, ScenarioBundle>;
  analyses: Record<string, AnalysisBundle>;
  laws: Record<string, { verdict: string; summary: string; evidence: Record<string, any> }>;
}
