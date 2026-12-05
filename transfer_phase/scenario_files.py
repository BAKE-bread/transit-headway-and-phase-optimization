"""Locate bundled scenarios and read JSON without rounding time values."""

import json
from pathlib import Path


def example_path(name):
    source_file = Path(__file__).resolve().parent.parent / "examples" / name
    if source_file.is_file():
        return source_file

    import transfer_phase_examples

    return Path(transfer_phase_examples.__file__).with_name(name)


def read_scenario(path, model):
    with path.open(encoding="utf-8-sig") as handle:
        return model.from_dict(json.load(handle, parse_float=str))
