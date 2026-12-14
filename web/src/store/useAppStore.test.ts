import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_OBJECTIVE_PROFILE, normalizeCapabilities, WEB_CATALOG, type SolveResultV2 } from "../bridge/client";
import { buildP3CoreUniformPlan } from "../evaluator/core";
import { useAppStore } from "./useAppStore";

afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true));

describe("scenario transitions", () => {
  it("restores built-in edits, undo history and snapshot after importing a same-ID scenario", () => {
    const id = "p2_dual_hub_sync";
    const state = useAppStore.getState;
    state().selectScenario(id);
    state().updateDraft({ mainHeadway: 12 });
    state().pinSnapshot();

    const imported = structuredClone(WEB_CATALOG.scenarios[id].scenario);
    expect(state().importScenarioJson(imported).ok).toBe(true);
    expect(state().isCustomScenario).toBe(true);
    state().updateDraft({ mainHeadway: 15 });
    state().selectScenario(id);

    expect(state().isCustomScenario).toBe(false);
    expect(state().draft.mainHeadway).toBe(12);
    expect(state().snapshot?.draft.mainHeadway).toBe(12);
    state().undoDraft();
    expect(state().draft.mainHeadway).toBe(10);
  });

  it("defaults to web runtime capabilities when Qt bridge is absent", async () => {
    const state = useAppStore.getState;
    await state().initCapabilities();
    expect(state().capabilities.runtime).toBe("web");
    expect(state().capabilities.features.live_milp).toBe(false);
    expect(state().capabilities.features.advanced_interleaving).toBe(false);
    expect(state().capabilities.features.workbench_layout).toBe(false);
  });
});

describe("Stage 4.5 Desktop Pro Workbench contracts", () => {
  it("normalizeCapabilities defaults omitted v2 feature flags to false", () => {
    const legacy = normalizeCapabilities({
      runtime: "desktop",
      features: { live_milp: true, live_sweep: true, native_dialogs: true },
    });
    expect(legacy.runtime).toBe("desktop");
    expect(legacy.features.live_milp).toBe(true);
    expect(legacy.features.workbench_layout).toBe(false);
    expect(legacy.features.unified_cyclic_composer).toBe(false);
    expect(legacy.features.multi_solution_pool).toBe(false);
    expect(legacy.features.workspace_v2).toBe(false);
  });

  it("enforces non-destructive staging pool, revision check, timing-only guard, and variant branching", () => {
    const state = useAppStore.getState;
    state().selectScenario("p3_diametral_short_turn");
    const seq: ("full" | "short")[] = ["full", "full", "short", "full", "short"];
    const plan = buildP3CoreUniformPlan(state().scenario, 20, seq, state().draft.shortPatternId ?? null, 0, state().draft.layoverFullEnd);
    const idealLay = Math.round(plan.idealShortLayover * 4) / 4;
    state().updateDraft({
      cyclePeriod: 20,
      p3InterleavingMode: "core_uniform",
      p3InterleavingSeq: seq,
      kFull: 3,
      kShort: 2,
      layoverShortEnd: idealLay,
      fleetMaxOverride: 30,
    });
    const revAtSolve = state().draftRevision;
    const varAtSolve = state().activeVariantId;

    // Simulate user editing while solver was running
    state().updateDraft({ layoverShortEnd: idealLay + 2 });
    expect(state().draftRevision).toBeGreaterThan(revAtSolve);

    // Inject SolveResultV2 tied to the earlier revision (working draft must NOT be overwritten!)
    const mockResult: SolveResultV2 = {
      run_id: "test_run",
      problem_type: "P3",
      status: "optimal",
      solve_mode: "diverse_topk",
      scope: "custom_locks",
      source_variant_id: varAtSolve,
      source_revision: revAtSolve,
      locks_applied: {},
      suspended_locks: [],
      objective_profile_used: DEFAULT_OBJECTIVE_PROFILE,
      candidates: [
        {
          candidate_id: "C1",
          rank: 1,
          label: "同构时刻微调",
          tags: ["最佳指标"],
          diversity_key: "T20|FFsFs",
          regime_label: "core_uniform",
          crosses_locks: [],
          draft: {
            ...state().draft,
            layoverShortEnd: idealLay,
            p3CoreShift: 0,
          },
          metrics: {
            objective_score: 14.2,
            primary_value: 14.2,
            mean_generalized: 14.2,
            fleet_active: 14,
            cv_fwd: 0.05,
            cv_bwd: 0.05,
            worst_group_wait: 4.1,
          },
          groups: [],
        },
        {
          candidate_id: "C2",
          rank: 2,
          label: "异构序列 (大、小)",
          tags: ["少车底"],
          diversity_key: "T20|Fs",
          regime_label: "core_uniform",
          crosses_locks: [],
          draft: {
            ...state().draft,
            p3InterleavingSeq: ["full", "short"],
            kFull: 1,
            kShort: 1,
            layoverShortEnd: 3.5,
          },
          metrics: {
            objective_score: 15.1,
            primary_value: 15.1,
            mean_generalized: 15.1,
            fleet_active: 10,
            cv_fwd: 0,
            cv_bwd: 0,
            worst_group_wait: 5.0,
          },
          groups: [],
        },
      ],
      pareto_frontier: { axes: ["fleet_active", "primary_value"], candidate_ids: ["C1", "C2"] },
      infeasibility_report: null,
      diagnostics: {
        elapsed_ms: 42,
        evaluated_total: 12,
        feasible_count: 8,
        unique_structures: 2,
        solver_engine: "exact_discrete_v2",
      },
    };
    useAppStore.setState({ solveResult: mockResult });

    // Working draft must still hold user's edit!
    expect(state().draft.layoverShortEnd).toBe(idealLay + 2);

    // Timing-only adopt rejects incompatible sequence C2
    const badTiming = state().adoptCandidateTiming("C2");
    expect(badTiming.ok).toBe(false);
    expect(state().draft.layoverShortEnd).toBe(idealLay + 2);

    // Timing-only adopt accepts compatible sequence C1
    const okTiming = state().adoptCandidateTiming("C1");
    expect(okTiming.ok).toBe(true);
    expect(state().draft.layoverShortEnd).toBe(idealLay);

    // Save C2 as a new variant preserves active variant untouched
    const beforeCount = state().variants.length;
    const newVarId = state().saveCandidateAsVariant("C2", "V1_C2");
    expect(newVarId).toBeTruthy();
    expect(state().variants.length).toBe(beforeCount + 1);
    const created = state().variants.find((v) => v.id === newVarId);
    expect(created?.draft.p3InterleavingSeq).toEqual(["full", "short"]);

    // Full adopt on stale revision checks feasibility BEFORE writing (C06):
    // Since C2 uses unaligned layover 3.5 under core_uniform, C06 protects draft unless feasible!
    const adoptBlocked = state().adoptCandidateAll("C2");
    expect(adoptBlocked.ok).toBe(false);
    expect(adoptBlocked.error).toContain("已保留原草稿");

    // Feasible stale-revision adopt (C1) succeeds cleanly with revision warning AND clears ghost pin!
    const adoptOk = state().adoptCandidateAll("C1");
    expect(adoptOk.ok).toBe(true);
    expect(adoptOk.warning).toContain("已变更");
    expect(state().pinnedCandidateId).toBeNull();
  });

  it("supports L2 scenario editing and multi-variant switch isolation (C08)", () => {
    const state = useAppStore.getState;
    state().selectScenario("p3_diametral_short_turn");
    const v0 = state().activeVariantId;
    const v1 = state().forkVariant("V1_TightFleet");
    state().forkVariant("V2_Extra");
    expect(state().variants.length).toBe(3);

    state().switchVariant(v1);
    state().updateScenarioData((prev) => ({
      ...prev,
      service_plan: {
        ...prev.service_plan,
        fleet: { ...prev.service_plan.fleet, max_trains: 18 },
      },
    }));
    expect(state().scenario.service_plan.fleet?.max_trains).toBe(18);

    // Switch to P2 and back to P3: ALL 3 P3 variants MUST be restored cleanly!
    state().selectScenario("p2_dual_hub_sync");
    expect(state().variants.length).toBe(1);
    state().selectScenario("p3_diametral_short_turn");
    expect(state().variants.length).toBe(3);

    // Switching back to V0 restores original scenario max_trains cleanly
    state().switchVariant(v0);
    expect(state().scenario.service_plan.fleet?.max_trains).not.toBe(18);
  });

  it("resets workspace identity and variants when importing raw scenario JSON (C07)", () => {
    const state = useAppStore.getState;
    expect(state().workspaceName).toContain("p0_peak_ramp");
    const rawP5 = structuredClone(WEB_CATALOG.scenarios["p5_last_train_curfew"].scenario);
    const res = state().importScenarioJson(rawP5);
    expect(res.ok).toBe(true);
    expect(state().workspaceName).toBe("p5_last_train_curfew.topt");
    expect(state().variants.length).toBe(1);
    expect(state().variants[0].scenario.meta.id).toBe("p5_last_train_curfew");
    expect(state().variants[0].scenario.meta.problem_type).toBe("P5");
  });

  it("syncs active variant and clears stale focusedAudit atomically on undoDraft", () => {
    const state = useAppStore.getState;
    state().selectScenario("p4_y_branch_mode2");
    expect(state().evalOutput.feasible).toBe(true);
    state().updateDraft({ fleetMaxOverride: 10 });
    expect(state().evalOutput.feasible).toBe(false);
    state().setFocusedAudit({ station: "S10", timeMin: 5, label: "C01" });

    state().undoDraft();
    expect(state().evalOutput.feasible).toBe(true);
    expect(state().focusedAudit).toBeNull();
    // Active variant draft must also be restored to feasible state (for VariantCompare & Save)!
    const activeVar = state().variants.find((v) => v.id === state().activeVariantId);
    expect(activeVar?.draft.fleetMaxOverride).not.toBe(10);
  });

  it("saves lab point with effective_scenario vs timing_only accurately (C10)", () => {
    const state = useAppStore.getState;
    state().selectScenario("p6_holding_full_cost");
    const scen100 = structuredClone(state().scenario);
    scen100.demand.onboard_and_downstream = {
      ...scen100.demand.onboard_and_downstream,
      onboard_passengers: 100,
    };
    const point = {
      best_draft: { plannedPhase: 3, holdCap: 3.5, arrivalMode: "uniform" as const, allowBranchTransfer: false, sharedPool: true },
      effective_scenario: scen100,
      effective_params: { p6_onboard: 100 },
    };

    const idScen = state().saveLabPointAsVariant(point, "scenario_and_draft", "V_100pax");
    expect(idScen).toBeTruthy();
    expect(state().evalOutput.primaryMetricValue).toBeCloseTo(161.11, 1);

    // Switch back to V0 (180 pax) and test timing_only!
    state().switchVariant(state().variants[0].id);
    const idTiming = state().saveLabPointAsVariant(point, "timing_only", "V_180pax_Timing");
    expect(idTiming).toBeTruthy();
    expect(state().evalOutput.primaryMetricValue).toBeCloseTo(225.11, 1);
  });
});
