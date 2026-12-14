"""CLI entry point for launching the PySide6 desktop workbench."""

from __future__ import annotations

import argparse
import multiprocessing as mp
from pathlib import Path
import sys
from typing import Optional, Sequence

from transfer_phase.desktop.app import launch_desktop


def main(argv: Optional[Sequence[str]] = None) -> int:
    mp.freeze_support()
    parser = argparse.ArgumentParser(
        prog="python -m transfer_phase.desktop",
        description="Launch the PySide6 + QtWebEngine desktop transit optimization workbench.",
    )
    parser.add_argument("--dist-dir", type=Path, default=None, help="Path to built web/dist static assets.")
    parser.add_argument("--dev-url", type=str, default=None, help="Optional Vite dev server URL (e.g. http://127.0.0.1:5173).")
    parser.add_argument("--smoke-test", action="store_true", help="Run automated desktop QWebChannel smoke test and exit.")
    parser.add_argument("--screenshot", type=Path, default=None, help="Save a desktop window screenshot during --smoke-test.")
    args = parser.parse_args(argv)
    return launch_desktop(
        dist_dir=args.dist_dir,
        dev_url=args.dev_url,
        smoke_test=args.smoke_test,
        screenshot_path=args.screenshot,
    )


if __name__ == "__main__":
    raise SystemExit(main())
