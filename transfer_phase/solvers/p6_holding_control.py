"""P6 solver: Real-time transfer holding control with full onboard + quadratic downstream costs."""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
import math
from typing import Dict, List, Optional, Sequence, Tuple

from ..schema.types import OperatingScenario, parse_time


@dataclass(frozen=True)
class P6ScenarioOutcome:
    delay: Fraction
    probability: Fraction
    ready_time: Fraction
    actual_hold: Fraction
    net_propagated_delay: Fraction
    caught: bool
    transfer_wait: Fraction
    transfer_cost: Fraction
    onboard_cost: Fraction
    downstream_cost: Fraction
    total_cost: Fraction


@dataclass(frozen=True)
class P6Solution:
    phase: Fraction
    hold_cap: Fraction
    expected_total_cost: Fraction
    expected_transfer_wait: Fraction
    expected_transfer_cost: Fraction
    expected_onboard_cost: Fraction
    expected_downstream_cost: Fraction
    expected_hold: Fraction
    catch_probability: Fraction
    max_transfer_wait: Fraction
    regime_label: str  # no_hold | capped_hold | full_protection
    outcomes: Tuple[P6ScenarioOutcome, ...]
    feasible: bool


@dataclass(frozen=True)
class P6OptimizationResult:
    best: P6Solution
    baseline: P6Solution
    rule_f5_cap: Fraction
    rule_f5_solution: P6Solution
    rule_f5_regret_pct: float
    hold_frontier: Tuple[P6Solution, ...]
    dimensionless_drivers: Dict[str, float]


def compute_f5_threshold_cap(
    *,
    headway: Fraction,
    n_transfer: Fraction,
    n_onboard: Fraction,
    downstream_rate: Fraction,
    recovery_budget: Fraction,
    alpha_wait: Fraction,
    alpha_ride: Fraction,
) -> Fraction:
    """Analytical F5 threshold holding cap: largest hold w where catching benefit >= linear onboard + quadratic downstream cost.

    Benefit of holding to catch delayed feeder: alpha_w * n_T * (h_B - w)  [Wait saved relative to next train]
    Cost of holding by w: alpha_ride * n_on * w + alpha_w * Lambda_down * max(0, w - R_rec)^2.
    Setting benefit == cost yields exact break-even cap w* (piecewise linear / quadratic root).
    """
    aw = float(alpha_wait)
    ar = float(alpha_ride)
    nt = float(n_transfer)
    no = float(n_onboard)
    lam = float(downstream_rate)
    hb = float(headway)
    rec = float(recovery_budget)

    if nt <= 0:
        return Fraction(0)
    # Linear regime w <= rec: aw * nt * (hb - w) = ar * no * w  =>  w = (aw * nt * hb) / (aw * nt + ar * no)
    denom_lin = aw * nt + ar * no
    w_lin = (aw * nt * hb) / denom_lin if denom_lin > 0 else hb
    if w_lin <= rec or lam <= 0:
        w_star = min(hb, max(0.0, w_lin))
    else:
        # Quadratic regime w > rec: aw*lam*(w - rec)^2 + (ar*no + aw*nt)*w - aw*nt*hb = 0
        # Let u = w - rec > 0: A*u^2 + B*u - C = 0
        A = aw * lam
        B = ar * no + aw * nt
        C_rhs = aw * nt * hb - (ar * no + aw * nt) * rec
        if C_rhs <= 0:
            w_star = rec
        else:
            disc = B * B + 4.0 * A * C_rhs
            u = (-B + math.sqrt(max(0.0, disc))) / (2.0 * A)
            w_star = min(hb, max(0.0, rec + u))
    # Snap to nearest 0.25 min for clean dispatch rule
    return Fraction(round(w_star * 4), 4)


def evaluate_p6_policy(
    scenario: OperatingScenario,
    *,
    phase: Fraction,
    hold_cap: Fraction,
) -> P6Solution:
    """Exact scenario-weighted evaluation of P6 holding policy with full passenger costs."""
    pert = scenario.timetable.perturbation
    h_b = parse_time(pert["headway"], "headway")
    walk = parse_time(pert["walk"], "walk")
    raw_scens = pert["delay_scenarios"]

    ob = scenario.demand.onboard_and_downstream
    n_on = parse_time(ob.get("onboard_passengers", 0), "onboard_passengers")
    lam_down = parse_time(ob.get("downstream_arrival_rate", 0), "downstream_arrival_rate")
    rec_buf = parse_time(ob.get("recovery_budget", 0), "recovery_budget")
    n_t = scenario.demand.transfer_flows[0].weight if scenario.demand.transfer_flows else Fraction(1)

    w_wait = scenario.optimization.weights.wait
    w_ride = scenario.optimization.weights.ride

    outcomes: List[P6ScenarioOutcome] = []
    exp_tot = Fraction(0)
    exp_tw = Fraction(0)
    exp_tc = Fraction(0)
    exp_oc = Fraction(0)
    exp_dc = Fraction(0)
    exp_hold = Fraction(0)
    catch_p = Fraction(0)
    max_tw = Fraction(0)
    max_delay_ready = Fraction(0)

    for sc in raw_scens:
        delay = parse_time(sc["delay"], "delay")
        prob = parse_time(sc["probability"], "probability")
        ready = delay + walk
        max_delay_ready = max(max_delay_ready, ready)

        # Hold logic: wait up to phase + hold_cap for late feeder
        if ready <= phase:
            hold = Fraction(0)
            caught = True
            tw = phase - ready
        elif ready <= phase + hold_cap:
            hold = ready - phase
            caught = True
            tw = Fraction(0)
        else:
            # Train waited until cap, then departed without feeder; feeder catches first subsequent periodic train >= ready
            hold = hold_cap
            caught = False
            q_num = (ready - phase) / h_b
            k_next = max(1, -(-q_num.numerator // q_num.denominator)) if q_num > 0 else 1
            tw = (phase + k_next * h_b) - ready

        net_d = max(Fraction(0), hold - rec_buf)
        tc = w_wait * n_t * tw
        oc = w_ride * n_on * hold
        dc = w_wait * lam_down * net_d * net_d
        tot = tc + oc + dc

        exp_tot += prob * tot
        exp_tw += prob * tw
        exp_tc += prob * tc
        exp_oc += prob * oc
        exp_dc += prob * dc
        exp_hold += prob * hold
        if caught:
            catch_p += prob
        max_tw = max(max_tw, tw)

        outcomes.append(
            P6ScenarioOutcome(
                delay=delay,
                probability=prob,
                ready_time=ready,
                actual_hold=hold,
                net_propagated_delay=net_d,
                caught=caught,
                transfer_wait=tw,
                transfer_cost=tc,
                onboard_cost=oc,
                downstream_cost=dc,
                total_cost=tot,
            )
        )

    feasible = True
    max_exp_hold = scenario.optimization.constraints.get("max_expected_hold")
    if max_exp_hold is not None and exp_hold > parse_time(max_exp_hold, "max_expected_hold"):
        feasible = False

    if hold_cap == 0:
        regime = "no_hold"
    elif catch_p == Fraction(1):
        regime = "full_protection"
    else:
        regime = "capped_hold"

    return P6Solution(
        phase=phase,
        hold_cap=hold_cap,
        expected_total_cost=exp_tot,
        expected_transfer_wait=exp_tw,
        expected_transfer_cost=exp_tc,
        expected_onboard_cost=exp_oc,
        expected_downstream_cost=exp_dc,
        expected_hold=exp_hold,
        catch_probability=catch_p,
        max_transfer_wait=max_tw,
        regime_label=regime,
        outcomes=tuple(outcomes),
        feasible=feasible,
    )


def optimize_p6(scenario: OperatingScenario) -> P6OptimizationResult:
    """Exact optimization over (phase, hold_cap) including critical scenario readiness breakpoints."""
    pert = scenario.timetable.perturbation
    h_b = parse_time(pert["headway"], "headway")
    walk = parse_time(pert["walk"], "walk")
    raw_scens = pert["delay_scenarios"]

    phases = [parse_time(p, "phases") for p in pert.get("phases", [walk])]
    caps_set = {parse_time(c, "hold_caps") for c in pert.get("hold_caps", [0])}
    # Always include exact scenario readiness breakpoints (ready - phase) so optimum is exact on continuous cap!
    readies = [parse_time(sc["delay"], "delay") + walk for sc in raw_scens]
    max_cap_limit = max(caps_set) if caps_set else h_b

    all_cands: List[P6Solution] = []
    for ph in phases:
        local_caps = set(caps_set) | {Fraction(0)}
        for r in readies:
            diff = r - ph
            if Fraction(0) <= diff <= max_cap_limit:
                local_caps.add(diff)
        for cap in sorted(local_caps):
            sol = evaluate_p6_policy(scenario, phase=ph, hold_cap=cap)
            if sol.feasible:
                all_cands.append(sol)

    if not all_cands:
        raise ValueError("P6 在当前约束下无可行等候策略")

    base_cfg = scenario.optimization.baseline
    base_ph = parse_time(base_cfg.get("phase", phases[0]), "baseline.phase")
    base_cap = parse_time(base_cfg.get("hold_cap", 0), "baseline.hold_cap")
    baseline = evaluate_p6_policy(scenario, phase=base_ph, hold_cap=base_cap)

    best = min(all_cands, key=lambda s: (s.expected_total_cost, s.expected_hold, s.hold_cap))

    # Pareto frontier: expected_hold vs expected_total_cost (or transfer wait)
    all_sorted = sorted(all_cands, key=lambda s: (s.expected_hold, s.expected_total_cost))
    frontier: List[P6Solution] = []
    best_tw: Optional[Fraction] = None
    for s in all_sorted:
        if best_tw is None or s.expected_transfer_wait < best_tw:
            frontier.append(s)
            best_tw = s.expected_transfer_wait

    # Analytical F5 rule comparison at best phase
    ob = scenario.demand.onboard_and_downstream
    n_on = parse_time(ob.get("onboard_passengers", 0), "onboard_passengers")
    lam_down = parse_time(ob.get("downstream_arrival_rate", 0), "downstream_arrival_rate")
    rec_buf = parse_time(ob.get("recovery_budget", 0), "recovery_budget")
    n_t = scenario.demand.transfer_flows[0].weight if scenario.demand.transfer_flows else Fraction(1)

    rule_cap = compute_f5_threshold_cap(
        headway=h_b,
        n_transfer=n_t,
        n_onboard=n_on,
        downstream_rate=lam_down,
        recovery_budget=rec_buf,
        alpha_wait=scenario.optimization.weights.wait,
        alpha_ride=scenario.optimization.weights.ride,
    )
    rule_cap = min(rule_cap, max_cap_limit)
    rule_sol = evaluate_p6_policy(scenario, phase=best.phase, hold_cap=rule_cap)
    # Compare against best achievable at best.phase
    best_at_ph = min((s for s in all_cands if s.phase == best.phase), key=lambda s: s.expected_total_cost)
    regret_pct = (
        float((rule_sol.expected_total_cost - best_at_ph.expected_total_cost) / best_at_ph.expected_total_cost) * 100.0
        if best_at_ph.expected_total_cost > 0
        else 0.0
    )

    exp_delay = sum((parse_time(sc["delay"], "delay") * parse_time(sc["probability"], "probability") for sc in raw_scens), Fraction(0))
    denom_k = n_on + h_b * lam_down
    kappa = float(n_t / denom_k) if denom_k > 0 else 10.0
    drivers = {
        "kappa": round(kappa, 6),
        "mean_delay_over_h": round(float(exp_delay / h_b), 6),
        "recovery_over_h": round(float(rec_buf / h_b), 6),
    }

    return P6OptimizationResult(
        best=best,
        baseline=baseline,
        rule_f5_cap=rule_cap,
        rule_f5_solution=rule_sol,
        rule_f5_regret_pct=round(regret_pct, 4),
        hold_frontier=tuple(frontier),
        dimensionless_drivers=drivers,
    )
