"""Top-level PyInstaller entry script for the Desktop Workbench.

Using a dedicated top-level entry module with absolute imports prevents the
`ImportError: attempted relative import with no known parent package` failure
that occurs when PyInstaller freezes a package submodule `__main__.py` directly.
"""

from __future__ import annotations

import multiprocessing as mp

from transfer_phase.desktop.__main__ import main


if __name__ == "__main__":
    mp.freeze_support()
    raise SystemExit(main())
