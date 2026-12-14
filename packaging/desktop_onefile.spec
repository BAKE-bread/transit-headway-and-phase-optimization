# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller --onefile specification for the standalone single-executable Desktop Workbench.

Best for users who prefer a single clickable .exe without manual unzipping.
Cold-start extracts the bundled QtWebEngine runtime to a temp directory (~5-12s);
for instant repeated startup, users can choose the sibling portable .zip archive.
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

# Exclude third-party icu*.dll from PATH so Qt6Core binds to Windows System32\icuuc.dll
a.binaries = [
    entry for entry in a.binaries
    if not Path(entry[0]).name.lower().startswith("icu")
]

pyz = PYZ(a.pure)

icon_file = ROOT / "assets" / "icons" / "app-icon.ico"

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="transit-workbench-onefile",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    icon=str(icon_file) if icon_file.is_file() else None,
)
