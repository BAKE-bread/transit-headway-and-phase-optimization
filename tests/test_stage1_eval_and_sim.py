"""Stage 1 tests: Dual-path verification (closed-form evaluators vs independent event simulator)."""

from __future__ import annotations

from fractions import Fraction
import unittest

from transfer_phase.eval import (
    ServiceOption,
    SimulatedTrip,
    evaluate_headway_stats,
    evaluate_od_with_choice,
    exact_periodic_pooled_fleet,
    exact_two_line_transfer_wait,
    simulate_periodic_od_events,
    simulate_transfer_events,
)
from transfer_phase.schema import ArrivalBehavior, ChoiceBehavior, ObjectiveWeights


class PhysicsAndFleetTests(unittest.TestCase):
    def test_exact_periodic_pooled_fleet_matches_discrete_occupancy(self) -> None:
        cases = [
            (Fraction(10), [(Fraction(0), Fraction(14))], 2),
            (Fraction(20), [(Fraction(0), Fraction(12)), (Fraction(10), Fraction(12))], 2),
            # Simultaneous peak > ceil(sum C / T) = ceil(16/20) = 1, actual required = 2
            (Fraction(20), [(Fraction(0), Fraction(8)), (Fraction(1), Fraction(8))], 2),
            # Exact boundary touch [0, 10) and [10, 20) needs only 1 train
            (Fraction(20), [(Fraction(0), Fraction(10)), (Fraction(10), Fraction(10))], 1),
        ]
        for T, trips, expected in cases:
            got = exact_periodic_pooled_fleet(T, trips)
            self.assertEqual(got, expected)
            # Independent fine-grid occupancy check
            steps = 200
            peak = 0
            for k in range(steps):
                t = (Fraction(k) + Fraction(1, 2)) * T / steps
                active = 0
                for d, c in trips:
                    full = int(c // T)
                    rem = c - full * T
                    active += full
                    a = d % T
                    if a + rem <= T:
                        if a <= t < a + rem:
                            active += 1
                    else:
                        if t >= a or t < (a + rem - T):
                            active += 1
                peak = max(peak, active)
            self.assertEqual(got, peak)


class DualPathEvalVerificationTests(unittest.TestCase):
    def test_two_line_transfer_matches_event_simulation(self) -> None:
        cases = [
            (Fraction(10), Fraction(2), Fraction(10), Fraction(5), Fraction("3/2")),
            (Fraction(12), Fraction(1), Fraction(8), Fraction(3), Fraction(2)),
            (Fraction(15), Fraction("1/2"), Fraction(10), Fraction(4), Fraction(1)),
            (Fraction(7), Fraction(0), Fraction(5), Fraction(2), Fraction(1)),
        ]
        for h1, o1, h2, o2, wk in cases:
            closed = exact_two_line_transfer_wait(h1, o1, h2, o2, wk)
            # LCM number of arrivals for exact periodic average
            from math import gcd
            den = h1.denominator * h2.denominator // gcd(h1.denominator, h2.denominator)
            i1, i2 = int(h1 * den), int(h2 * den)
            lcm_trips = i2 // gcd(i1, i2)
            sim_mean, sim_max = simulate_transfer_events(h1, o1, h2, o2, wk, num_arrivals=lcm_trips)
            self.assertAlmostEqual(float(closed.mean_wait), sim_mean, places=9)
            self.assertAlmostEqual(float(closed.max_wait), sim_max, places=9)

    def test_composite_headway_and_overlay_b_match_event_simulation(self) -> None:
        # Uneven 2:1 headway cycle T=15: direct trains at t=0, 9; short-turn (requires transfer at S6) at t=4
        T = Fraction(15)
        weights = ObjectiveWeights(wait=Fraction(3, 2), ride=Fraction(1), walk=Fraction(3, 2), transfer_penalty=Fraction(2))
        walk = Fraction(1, 2)
        trips = [
            SimulatedTrip("full", "+", {"S0": (Fraction(0), Fraction(0)), "S6": (Fraction(6), Fraction(6)), "S10": (Fraction(10), Fraction(10))}),
            SimulatedTrip("full", "+", {"S0": (Fraction(9), Fraction(9)), "S6": (Fraction(15), Fraction(15)), "S10": (Fraction(19), Fraction(19))}),
            SimulatedTrip("short", "+", {"S0": (Fraction(4), Fraction(4)), "S6": (Fraction(10), Fraction(10))}),
        ]
        direct_opts = [
            ServiceOption(Fraction(0), weights.ride * Fraction(10), False, Fraction(10)),
            ServiceOption(Fraction(9), weights.ride * Fraction(10), False, Fraction(10)),
        ]
        # Short train leaves S0 at 4, arrives S6 at 10, walk 0.5 -> ready 10.5, catches full train at S6 t=15 (wait 4.5, ride 6+4=10)
        xfer_w = Fraction(15) - Fraction("21/2")
        transfer_opts = [
            ServiceOption(
                Fraction(4),
                weights.ride * Fraction(10) + weights.walk * walk + weights.transfer_penalty + weights.wait * xfer_w,
                True,
                Fraction(10),
                transfer_wait=xfer_w,
                walk_time=walk,
            )
        ]

        # Test 1: Uniform arrival, no branch transfer
        arr_u = ArrivalBehavior(mode="uniform", aware_share=Fraction(0))
        ch_off = ChoiceBehavior(realtime_info_share=Fraction(1), allow_branch_transfer=False)
        closed_u = evaluate_od_with_choice(T, direct_opts, transfer_opts, weights, arr_u, ch_off)
        sim_u = simulate_periodic_od_events(T, trips, "S0", "S10", weights, transfer_station="S6", walk_time=walk, arrival=arr_u, choice=ch_off, samples_per_cycle=3000)
        self.assertAlmostEqual(float(closed_u.mean_generalized_cost), sim_u.mean_generalized_cost, places=3)
        self.assertAlmostEqual(float(closed_u.mean_wait), sim_u.mean_wait, places=3)

        # Test 2: Mixture arrival (aware_share=0.5), no branch transfer
        arr_m = ArrivalBehavior(mode="mixture", aware_share=Fraction(1, 2), aware_lead_mean=Fraction(3, 2))
        closed_m = evaluate_od_with_choice(T, direct_opts, transfer_opts, weights, arr_m, ch_off)
        sim_m = simulate_periodic_od_events(T, trips, "S0", "S10", weights, transfer_station="S6", walk_time=walk, arrival=arr_m, choice=ch_off, samples_per_cycle=3000)
        self.assertAlmostEqual(float(closed_m.mean_generalized_cost), sim_m.mean_generalized_cost, places=3)
        self.assertLess(closed_m.mean_wait, closed_u.mean_wait)

        # Test 3: Realtime + frequency mixed choice enabled (with low transfer penalty so transfer is attractive)
        low_pen = ObjectiveWeights(wait=Fraction(3, 2), ride=Fraction(1), walk=Fraction(1), transfer_penalty=Fraction(0))
        direct_low = [ServiceOption(Fraction(0), Fraction(10), False, Fraction(10)), ServiceOption(Fraction(9), Fraction(10), False, Fraction(10))]
        # Make short train arrive S6 at 14.0 -> catches full train at 15.0 (wait 0.5 after 0.5 walk!)
        trips_fast = [
            SimulatedTrip("full", "+", {"S0": (Fraction(0), Fraction(0)), "S6": (Fraction(6), Fraction(6)), "S10": (Fraction(10), Fraction(10))}),
            SimulatedTrip("full", "+", {"S0": (Fraction(9), Fraction(9)), "S6": (Fraction(15), Fraction(15)), "S10": (Fraction(19), Fraction(19))}),
            SimulatedTrip("short", "+", {"S0": (Fraction(8), Fraction(8)), "S6": (Fraction(14), Fraction(14))}),
        ]
        xfer_fast = [
            ServiceOption(
                Fraction(8),
                low_pen.ride * Fraction(10) + low_pen.walk * walk + low_pen.wait * Fraction(1, 2),
                True,
                Fraction(10),
                transfer_wait=Fraction(1, 2),
                walk_time=walk,
            )
        ]
        ch_on = ChoiceBehavior(realtime_info_share=Fraction(3, 4), allow_branch_transfer=True)
        closed_c = evaluate_od_with_choice(T, direct_low, xfer_fast, low_pen, arr_u, ch_on)
        sim_c = simulate_periodic_od_events(T, trips_fast, "S0", "S10", low_pen, transfer_station="S6", walk_time=walk, arrival=arr_u, choice=ch_on, samples_per_cycle=3000)
        self.assertAlmostEqual(float(closed_c.mean_generalized_cost), sim_c.mean_generalized_cost, places=3)
        self.assertAlmostEqual(float(closed_c.reroute_share), sim_c.reroute_share, places=3)

        # Headway stats P90 check
        hs = evaluate_headway_stats(T, [Fraction(0), Fraction(9)])
        self.assertAlmostEqual(float(hs.p90_wait_uniform), sim_u.p90_wait, places=2)


if __name__ == "__main__":
    unittest.main()
