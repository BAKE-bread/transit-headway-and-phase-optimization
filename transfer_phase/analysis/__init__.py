"""Stage 2 high-dimensional analysis and rule-extraction package."""

from .experiments import (
    run_p2_analysis_bundle,
    run_p6_analysis_bundle,
    verify_laws_f1_to_f6,
)
from .rules import RuleCard, RuleCondition, SweepPoint, audit_rule_on_holdout, extract_rule_cards
from .sampling import ParameterAxis, SaltelliDesign, grid_2d, latin_hypercube, saltelli_sobol_design
from .sensitivity import SobolIndexResult, compute_sobol_indices

__all__ = [
    "ParameterAxis",
    "RuleCard",
    "RuleCondition",
    "SaltelliDesign",
    "SobolIndexResult",
    "SweepPoint",
    "audit_rule_on_holdout",
    "compute_sobol_indices",
    "extract_rule_cards",
    "grid_2d",
    "latin_hypercube",
    "run_p2_analysis_bundle",
    "run_p6_analysis_bundle",
    "saltelli_sobol_design",
    "verify_laws_f1_to_f6",
]
