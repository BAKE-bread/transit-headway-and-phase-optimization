"""CLI entry point to regenerate precomputed analysis bundles and F1-F6 verification report."""

from __future__ import annotations

import json
from pathlib import Path

from .experiments import run_p2_analysis_bundle, run_p6_analysis_bundle, verify_laws_f1_to_f6


def main() -> None:
    root = Path(__file__).resolve().parents[2]
    bdir = root / "scenarios" / "benchmarks"
    out = bdir / "bundles"
    out.mkdir(parents=True, exist_ok=True)

    print("Running F1-F6 cross-problem verification...")
    f_rep = verify_laws_f1_to_f6(bdir)
    (out / "laws_f1_f6_verification.json").write_text(
        json.dumps(f_rep, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    for k, v in f_rep.items():
        print(f"  {k} [{v['verdict']}]: {v['summary']}")

    print("Running P6 analysis bundle...")
    b6 = run_p6_analysis_bundle(bdir / "p6_holding_full_cost.json", grid_n=13, sobol_base_n=64, holdout_n=200)
    (out / "p6_bundle.json").write_text(json.dumps(b6, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("  P6 Sobol:", b6["sobol_indices"])
    for rc in b6["rule_cards"]:
        print("  P6 Rule:", rc["rule_id"], rc["recommended_regime"], rc["conditions"], rc["validation"])

    print("Running P2 analysis bundle...")
    b2 = run_p2_analysis_bundle(bdir / "p2_dual_hub_sync.json", grid_n=11, sobol_base_n=32, holdout_n=120)
    (out / "p2_bundle.json").write_text(json.dumps(b2, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("  P2 Sobol:", b2["sobol_indices"])
    for rc in b2["rule_cards"]:
        print("  P2 Rule:", rc["rule_id"], rc["recommended_regime"], rc["conditions"], rc["validation"])


if __name__ == "__main__":
    main()
