import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { defaultDraftFromBundle, evaluateScenario } from "../core";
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

  it("matches Python exact P7 express-local overtaking generalized time & fleet", () => {
    const b = catalog.scenarios["p7_express_local"];
    const baseOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.baseline));
    const optOut = evaluateScenario(b.scenario, defaultDraftFromBundle(b.scenario, b.optimal));
    expect(baseOut.meanGeneralized).toBeCloseTo(b.baseline.mean_generalized, 6);
    expect(baseOut.fleetActive).toBe(b.baseline.fleet_active);
    expect(optOut.meanGeneralized).toBeCloseTo(b.optimal.mean_generalized, 6);
    expect(optOut.fleetActive).toBe(b.optimal.fleet_active);
    expect(optOut.overtakingOccurred).toBe(b.optimal.overtaking_occurred);
  });
});
