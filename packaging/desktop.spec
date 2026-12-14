# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller --onedir specification for the Desktop Workbench portable archive.

Why --onedir (zipped) instead of --onefile .exe:
PySide6 + QtWebEngine bundles Chromium (~120-160 MB uncompressed). A --onefile
executable must decompress the entire runtime into %TEMP% on every launch, adding
5-15 seconds of cold-start latency and frequent antivirus false positives.
Shipping a trimmed --onedir portable archive starts immediately after extraction.
"""

from pathlib import Path

ROOT = Path(SPECPATH).resolve().parent
WEB_DIST = ROOT / "web" / "dist"
SINGLEFILE_DIST = ROOT / "docs" / "app_dist"
FRONTEND_DIR = WEB_DIST if (WEB_DIST / "index.html").is_file() else SINGLEFILE_DIST

datas = [
    (str(FRONTEND_DIR), "web/dist"),
    (str(ROOT / "scenarios" / "benchmarks"), "scenarios/benchmarks"),
    (str(ROOT / "examples"), "examples"),
    (str(ROOT / "assets" / "icons"), "assets/icons"),
    (str(ROOT / "transfer_phase" / "viewer_template.html"), "transfer_phase"),
    (str(ROOT / "LICENSE"), "."),
]

# Trim heavy unused Qt6 modules to keep portable archive size lean
excludes = [
    "PySide6.Qt3DAnimation",
    "PySide6.Qt3DCore",
    "PySide6.Qt3DExtras",
    "PySide6.Qt3DInput",
    "PySide6.Qt3DLogic",
    "PySide6.Qt3DRender",
    "PySide6.QtBluetooth",
    "PySide6.QtCharts",
    "PySide6.QtDataVisualization",
    "PySide6.QtDesigner",
    "PySide6.QtGraphs",
    "PySide6.QtHelp",
    "PySide6.QtLocation",
    "PySide6.QtMultimedia",
    "PySide6.QtMultimediaWidgets",
    "PySide6.QtNfc",
    "PySide6.QtPdf",
    "PySide6.QtPdfWidgets",
    "PySide6.QtPositioning",
    "PySide6.QtQml",
    "PySide6.QtQuick",
    "PySide6.QtQuick3D",
    "PySide6.QtQuickWidgets",
    "PySide6.QtRemoteObjects",
    "PySide6.QtScxml",
    "PySide6.QtSensors",
    "PySide6.QtSerialBus",
    "PySide6.QtSerialPort",
    "PySide6.QtSpatialAudio",
    "PySide6.QtSql",
    "PySide6.QtStateMachine",
    "PySide6.QtTest",
    "PySide6.QtTextToSpeech",
    "PySide6.QtUiTools",
    "PySide6.QtWebSockets",
    "PySide6.QtXml",
    "tkinter",
    "matplotlib",
    "pytest",
    "IPython",
]

a = Analysis(
    [str(ROOT / "packaging" / "desktop_entry.py")],
    pathex=[str(ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=[
        "transfer_phase.analysis.lab",
        "transfer_phase.solvers.constrained",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

# Exclude third-party icu*.dll from PATH: Qt6Core on Windows 10/11 requires
# the OS-provided unversioned System32\icuuc.dll (bundling a versioned PATH
# icuuc.dll causes ImportError on QtCore and bloats the bundle by ~36 MB).
a.binaries = [
    entry for entry in a.binaries
    if not Path(entry[0]).name.lower().startswith("icu")
]

pyz = PYZ(a.pure)

icon_file = ROOT / "assets" / "icons" / "app-icon.ico"

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="transit-workbench",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    icon=str(icon_file) if icon_file.is_file() else None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="transit-workbench",
)
