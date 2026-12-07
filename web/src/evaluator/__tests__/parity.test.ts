import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildP3CoreUniformPlan, defaultDraftFromBundle, evaluateScenario, parseTime, validateImportedPayload } from "../core";
import type { WebCatalog } from "../types";

const catalogPath = path.resolve(__dirname, "../../../../scenarios/benchmarks/bundles/web_catalog.json");
const catalog: WebCatalog = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));

describe("Python-TypeScript Numerical Parity Contract (04-software-and-ui-spec.md §4)", () => {
  it("matches Python exact P0 baseline and optimal mean wait", () => {
    const b = catalog.scenarios["p0_peak_ramp"];
    const baseOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.baseline));
    const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
    expect(baseOut.meanWait).toBeCloseTo(b.baseline.mean_wait, 6);
    expect(optOut.meanWait).toBeCloseTo(b.optimal.mean_wait, 6);
    expect(optOut.feasible).toBe(true);
  });

  it("matches Python exact P1 baseline and optimal wait & FIFO fleet", () => {
    const b = catalog.scenarios["p1_line_ramp"];
    const baseOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.baseline));
    const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
    expect(baseOut.meanWait).toBeCloseTo(b.baseline.mean_wait, 6);
    expect(baseOut.fleetActive).toBe(b.baseline.fleet);
    expect(optOut.meanWait).toBeCloseTo(b.optimal.mean_wait, 6);
    expect(optOut.fleetActive).toBe(b.optimal.fleet);
  });

  it("matches Python exact P2 physical-coupled objective, transfer wait, and fleet", () => {
    const b = catalog.scenarios["p2_dual_hub_sync"];
    const baseOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.baseline));
    const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
    expect(baseOut.primaryMetricValue).toBeCloseTo(b.baseline.total_objective, 6);
    expect(baseOut.meanWait).toBeCloseTo(b.baseline.weighted_transfer_wait, 6);
    expect(baseOut.fleetActive).toBe(b.baseline.fleet_main);
    expect(optOut.primaryMetricValue).toBeCloseTo(b.optimal.total_objective, 6);
    expect(optOut.meanWait).toBeCloseTo(b.optimal.weighted_transfer_wait, 6);
    expect(optOut.fleetActive).toBe(b.optimal.fleet_main);
  });

  it("matches Python exact P3 radial and diametral short-turn generalized time & fleet", () => {
    for (const key of ["p3_short_turn", "p3_diametral_short_turn"]) {
      const b = catalog.scenarios[key];
      const baseOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.baseline));
      const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
      expect(baseOut.meanGeneralized).toBeCloseTo(b.baseline.mean_generalized, 6);
      expect(baseOut.fleetActive).toBe(b.baseline.fleet_active);
      expect(optOut.meanGeneralized).toBeCloseTo(b.optimal.mean_generalized, 6);
      expect(optOut.fleetIndependent).toBe(b.optimal.fleet_independent);
      expect(optOut.fleetPooled).toBe(b.optimal.fleet_pooled);
    }
  });

  it("matches Python exact P4 Y-branch Mode I and Mode II generalized time & fleet", () => {
    for (const key of ["p4_y_branch_mode1", "p4_y_branch_mode2"]) {
      const b = catalog.scenarios[key];
      const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
      expect(optOut.meanGeneralized).toBeCloseTo(b.optimal.mean_generalized, 6);
      expect(optOut.fleetIndependent).toBe(b.optimal.fleet_independent);
      expect(optOut.fleetPooled).toBe(b.optimal.fleet_pooled);
      expect(optOut.feasible).toBe(true);
    }
  });

  it("matches Python exact P5 last-train reachability and curfew slack", () => {
    const b = catalog.scenarios["p5_last_train_curfew"];
    const baseOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.baseline));
    const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
    expect(baseOut.reachedWeight).toBeCloseTo(b.baseline.reached_weight, 6);
    expect(optOut.reachedWeight).toBeCloseTo(b.optimal.reached_weight, 6);
    expect(optOut.feasible).toBe(true);
  });

  it("matches Python exact P6 full-cost holding expected cost, catch rate, and hold", () => {
    const b = catalog.scenarios["p6_holding_full_cost"];
    const baseOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.baseline));
    const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
    expect(baseOut.primaryMetricValue).toBeCloseTo(b.baseline.expected_total_cost, 6);
    expect(baseOut.catchProbability).toBeCloseTo(b.baseline.catch_probability, 6);
    expect(optOut.primaryMetricValue).toBeCloseTo(b.optimal.expected_total_cost, 6);
    expect(optOut.catchProbability).toBeCloseTo(b.optimal.catch_probability, 6);
    expect(optOut.expectedHold).toBeCloseTo(b.optimal.expected_hold, 6);
  });

  it("matches Python exact P7 express-local overtaking generalized time & fleet (uni and bi)", () => {
    const b = catalog.scenarios["p7_express_local"];
    const baseOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.baseline));
    const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
    expect(baseOut.meanGeneralized).toBeCloseTo(b.baseline.mean_generalized, 6);
    expect(baseOut.fleetActive).toBe(b.baseline.fleet_active);
    expect(optOut.meanGeneralized).toBeCloseTo(b.optimal.mean_generalized, 6);
    expect(optOut.fleetActive).toBe(b.optimal.fleet_active);
    expect(optOut.overtakingOccurred).toBe(b.optimal.overtaking_occurred);
    expect(optOut.feasible).toBe(true);
    if (b.optimal_bidirectional) {
      const biOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal_bidirectional));
      expect(biOut.feasible).toBe(true);
      expect(biOut.meanGeneralized).toBeCloseTo(b.optimal_bidirectional.mean_generalized, 6);
    }
  });

  it("enforces R01/R02/R03/S01/U07 regression contracts", () => {
    // R01: P7 must reject downstream S5 15m > 12m gap and reverse simultaneous departure collisions
    const b7 = catalog.scenarios["p7_express_local"];
    const badP7 = evaluateScenario(b7.scenario, {
      ...defaultDraftFromBundle(b7.scenario, b7.optimal),
      cyclePeriod: 20,
      kExpress: 1,
      kLocal: 2,
      expressOffset: 7.5,
      localDepartures: [0, 10],
      overtakeDwell: { S4: 5 },
      maxLocalWait: 12,
      p7Bidirectional: true,
    });
    expect(badP7.feasible).toBe(false);
    expect(Number(badP7.extraMetrics.maxLocalGap)).toBeGreaterThan(12);
    expect(badP7.infeasibilityReasons.some((r) => r.includes("15.0m") || r.includes("返程"))).toBe(true);

    // R02: P5 curfew-specific optimal stays feasible at 30.0m curfew
    const b5 = catalog.scenarios["p5_last_train_curfew"];
    expect(b5.optimal_by_curfew?.["30.0"]).toBeDefined();
    const p5Tight = evaluateScenario(b5.scenario, {
      ...defaultDraftFromBundle(b5.scenario, b5.optimal_by_curfew!["30.0"]),
      curfew: 30,
    });
    expect(p5Tight.feasible).toBe(true);

    // R03: P0/P1 marks uncovered tail window infeasible and reports unservedPax
    const b0 = catalog.scenarios["p0_peak_ramp"];
    const p0Short = evaluateScenario(b0.scenario, {
      ...defaultDraftFromBundle(b0.scenario, b0.baseline),
      departures: [10, 20, 30, 40, 50, 60, 70, 80],
    });
    expect(p0Short.feasible).toBe(false);
    expect((p0Short.unservedPax ?? 0) > 0).toBe(true);

    // S01: parseTime & validateImportedPayload reject division by zero & malformed payloads
    expect(parseTime("1/0", 5)).toBe(5);
    expect(parseTime("NaN", 3)).toBe(3);
    expect(validateImportedPayload({ bad: true }).ok).toBe(false);
    const validRoundTrip = validateImportedPayload({ scenario: b0.scenario, draft: defaultDraftFromBundle(b0.scenario, b0.optimal) });
    expect(validRoundTrip.ok).toBe(true);

    // U07: P6 downstream mean delay computed per-scenario E[max(0, hold - rec)] > 0 when holdCap > rec
    const b6 = catalog.scenarios["p6_holding_full_cost"];
    const p6Out = evaluateScenario(b6.scenario, {
      ...defaultDraftFromBundle(b6.scenario, b6.optimal),
      plannedPhase: 1.5,
      holdCap: 2.0,
    });
    const downGrp = p6Out.groups.find((g) => g.name.includes("下游"));
    expect(downGrp).toBeDefined();
    expect((downGrp?.meanWait ?? 0) > 0).toBe(true);
  });

  it("enforces CR-008 review-2 contracts: P7 reverse kinematics/min_freq, P6 multi-cycle wrap, and all 10 raw benchmark imports", () => {
    // 1. P7 asymmetric reverse min_run_bwd must actually affect reverse trajectory, turnaround, and OD cost
    const b7 = catalog.scenarios["p7_express_local"];
    const asymScen = JSON.parse(JSON.stringify(b7.scenario));
    asymScen.infrastructure.segments[0].min_run_bwd = 6;
    const biDraft = { ...defaultDraftFromBundle(asymScen, b7.optimal_bidirectional!), p7Bidirectional: true };
    const symOut = evaluateScenario(b7.scenario, { ...defaultDraftFromBundle(b7.scenario, b7.optimal_bidirectional!), p7Bidirectional: true });
    const asymOut = evaluateScenario(asymScen, biDraft);
    const revLocal = asymOut.trainRuns.find((r) => r.serviceClass === "local" && r.direction === "-")!;
    const pS1 = revLocal.points.find((p) => p.station === "S1")!;
    const pS0 = revLocal.points.find((p) => p.station === "S0")!;
    expect(pS0.arrival - pS1.departure).toBeCloseTo(6, 6);
    expect(asymOut.meanGeneralized).not.toBeCloseTo(symOut.meanGeneralized, 4);

    // 2. P7 segment min_freq_tph must reject insufficient total frequency (matching Python)
    const highFreqScen = JSON.parse(JSON.stringify(b7.scenario));
    highFreqScen.infrastructure.segments[0].min_freq_tph_fwd = 13;
    const hfOut = evaluateScenario(highFreqScen, defaultDraftFromBundle(highFreqScen, b7.optimal));
    expect(hfOut.feasible).toBe(false);

    // 3. P6 multi-cycle delay wrap (delay=12, ph=1.5, cap=0, H=10 -> ready=13.5 -> next train 21.5 -> wait=8.0 >= 0)
    const b6 = catalog.scenarios["p6_holding_full_cost"];
    const wrapScen = JSON.parse(JSON.stringify(b6.scenario));
    wrapScen.timetable.perturbation.delay_scenarios = [{ delay: 12, probability: 1 }];
    const wrapOut = evaluateScenario(wrapScen, { ...defaultDraftFromBundle(wrapScen, b6.baseline), plannedPhase: 1.5, holdCap: 0 });
    expect(wrapOut.meanWait).toBeCloseTo(8.0, 6);
    expect(wrapOut.primaryMetricValue).toBeGreaterThan(0);

    // 4. All 10 raw benchmark files in scenarios/benchmarks/*.json must import cleanly & produce valid schedules
    const benchDir = path.resolve(__dirname, "../../../../scenarios/benchmarks");
    const files = [
      "p0_peak_ramp.json",
      "p1_line_ramp.json",
      "p2_dual_hub_sync.json",
      "p3_short_turn.json",
      "p3_diametral_short_turn.json",
      "p4_y_branch_mode1.json",
      "p4_y_branch_mode2.json",
      "p5_last_train_curfew.json",
      "p6_holding_full_cost.json",
      "p7_express_local.json",
    ];
    for (const fn of files) {
      const raw = JSON.parse(fs.readFileSync(path.join(benchDir, fn), "utf-8"));
      const v = validateImportedPayload(raw);
      expect(v.ok, `${fn} validation failed: ${!v.ok ? v.error : ""}`).toBe(true);
      if (!v.ok) continue;
      const d = defaultDraftFromBundle(v.scenario, v.scenario.optimization.baseline ?? {});
      const out = evaluateScenario(v.scenario, d);
      expect(Number.isFinite(out.primaryMetricValue), `${fn} non-finite metric`).toBe(true);
      if (fn.startsWith("p4_") || fn.startsWith("p6_")) {
        expect(out.feasible, `${fn} should import feasible`).toBe(true);
      }
    }
  });

  it("enforces CR-009 contracts: P2 min_turnback, P5 net_score & hold cap, P7 zero-express ignores dwell, uniform frontiers", () => {
    // 1. P2 layover below scenario min_turnback (4m) MUST be infeasible
    const b2 = catalog.scenarios["p2_dual_hub_sync"];
    const p2BadLay = evaluateScenario(b2.scenario, {
      ...defaultDraftFromBundle(b2.scenario, b2.optimal),
      layoverEnd: 2.5,
    });
    expect(p2BadLay.feasible).toBe(false);

    // 2. P5 enforces max_station_hold AND distinguishes unnecessary holds via net_score
    const b5 = catalog.scenarios["p5_last_train_curfew"];
    const p5Opt = evaluateScenario(b5.scenario, defaultDraftFromBundle(b5.scenario, b5.optimal));
    expect(p5Opt.primaryMetricValue).toBeCloseTo(b5.optimal.net_score, 6);
    const p5WithExtraHold = evaluateScenario(b5.scenario, {
      ...defaultDraftFromBundle(b5.scenario, b5.optimal),
      depBwd: 5,
      extraHoldsBwd: { S8: 3.5, S2: 0.5 },
    });
    expect(p5WithExtraHold.reachedWeight).toBeCloseTo(365, 6);
    expect(p5WithExtraHold.primaryMetricValue).toBeLessThan(p5Opt.primaryMetricValue);

    const p5TightHoldScen = JSON.parse(JSON.stringify(b5.scenario));
    p5TightHoldScen.timetable.aperiodic.max_station_hold = 1;
    const p5HoldViol = evaluateScenario(p5TightHoldScen, {
      ...defaultDraftFromBundle(p5TightHoldScen, b5.baseline),
      extraHoldsBwd: { S8: 3 },
    });
    expect(p5HoldViol.feasible).toBe(false);

    // 3. P7 kExpress=0 MUST ignore hidden overtakeDwell
    const b7 = catalog.scenarios["p7_express_local"];
    const p7ZeroWithHidden = evaluateScenario(b7.scenario, {
      ...defaultDraftFromBundle(b7.scenario, b7.optimal),
      kExpress: 0,
      overtakeDwell: { S4: 4, S10: 4 },
    });
    const p7ZeroClean = evaluateScenario(b7.scenario, {
      ...defaultDraftFromBundle(b7.scenario, b7.optimal),
      kExpress: 0,
      overtakeDwell: {},
    });
    expect(p7ZeroWithHidden.meanGeneralized).toBeCloseTo(p7ZeroClean.meanGeneralized, 6);
    expect(p7ZeroWithHidden.fleetActive).toBe(p7ZeroClean.fleetActive);

    // 4. Integer resource frontiers have uniform 1-unit X spacing
    for (const key of ["p0_peak_ramp", "p1_line_ramp", "p2_dual_hub_sync", "p3_short_turn", "p4_y_branch_mode2", "p5_last_train_curfew", "p7_express_local"]) {
      const f = catalog.scenarios[key].frontier;
      for (let i = 1; i < f.length; i++) {
        expect(f[i].x - f[i - 1].x).toBeCloseTo(1, 6);
      }
    }
  });

  it("uses the P2 service pattern terminus even if infrastructure stations are reordered", () => {
    const b = catalog.scenarios.p2_dual_hub_sync;
    const scenario = structuredClone(b.scenario);
    const origin = scenario.infrastructure.stations.shift()!;
    scenario.infrastructure.stations.push({ ...origin, min_turnback: 2 });
    expect(validateImportedPayload(scenario).ok).toBe(true);

    const draft = defaultDraftFromBundle(scenario, b.baseline);
    const tooShort = evaluateScenario(scenario, { ...draft, layoverEnd: 3 });
    expect(tooShort.feasible).toBe(false);
    expect(tooShort.infeasibilityReasons).toContain("终点折返停留 3.0m 低于站点最小折返要求 4m");
    expect(evaluateScenario(scenario, { ...draft, layoverEnd: 4 }).feasible).toBe(true);
  });

  it("enforces the P5 departure shift bounds independently of the maintenance curfew", () => {
    const b = catalog.scenarios.p5_last_train_curfew;
    const scenario = structuredClone(b.scenario);
    scenario.timetable.aperiodic!.max_earlier_shift = 1;
    scenario.timetable.aperiodic!.max_later_shift = 1;
    const draft = { ...defaultDraftFromBundle(scenario, b.baseline), curfew: 44 };

    const outside = evaluateScenario(scenario, { ...draft, depFwd: 6.5, depBwd: 3.5 });
    expect(outside.feasible).toBe(false);
    expect(outside.infeasibilityReasons).toHaveLength(2);
    expect(evaluateScenario(scenario, { ...draft, depFwd: 6, depBwd: 4 }).feasible).toBe(true);
  });

  it("matches Python exact evaluator on P3 core-uniform (大、大、小、大、小) interleaving for radial and diametral lines", () => {
    const seq: ("full" | "short")[] = ["full", "full", "short", "full", "short"];
    const cases: [string, number, number, number][] = [
      ["p3_short_turn", 10.0, 23, 24.547273],
      ["p3_diametral_short_turn", 8.0, 24, 22.37],
    ];
    for (const [sid, expLay, expFleet, expGen] of cases) {
      const b = catalog.scenarios[sid];
      const base = defaultDraftFromBundle(b.scenario, b.baseline);
      const plan = buildP3CoreUniformPlan(b.scenario, 20, seq, base.shortPatternId, 0);
      expect(plan.idealShortLayover).toBeCloseTo(expLay, 4);
      const out = evaluateScenario(b.scenario, {
        ...base,
        cyclePeriod: 20,
        p3InterleavingMode: "core_uniform",
        p3InterleavingSeq: seq,
        p3CoreShift: 0,
        layoverShortEnd: plan.idealShortLayover,
      });
      expect(out.feasible).toBe(true);
      expect(out.cv).toBeCloseTo(0, 6);
      expect(out.cvBwd).toBeCloseTo(0, 6);
      expect(out.fleetActive).toBe(expFleet);
      expect(out.meanGeneralized).toBeCloseTo(expGen, 4);
    }
  });
});
