"""Build GitHub Release artifacts (offline HTML, standalone .exe, portable .zip, wheel/sdist).

Usage:
    python scripts/build_release.py --with-wheel
    python scripts/build_release.py --with-desktop --with-onefile --with-wheel --clean
"""

from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import platform
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "release-dist"


def _read_version() -> str:
    sys.path.insert(0, str(ROOT))
    from transfer_phase.desktop.protocol import APP_VERSION

    return APP_VERSION


def _run(cmd: list[str], cwd: Path = ROOT) -> None:
    print(f"+ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, cwd=str(cwd), check=True)


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description="Build release distribution artifacts.")
    parser.add_argument("--with-desktop", action="store_true", help="Build PyInstaller --onedir portable archive.")
    parser.add_argument("--with-onefile", action="store_true", help="Build PyInstaller --onefile standalone executable.")
    parser.add_argument("--with-wheel", action="store_true", help="Build Python wheel & sdist (requires `build`).")
    parser.add_argument("--skip-web-build", action="store_true", help="Reuse existing web/dist and docs/app_dist.")
    parser.add_argument("--clean", action="store_true", help="Clean release-dist/ before writing new artifacts.")
    args = parser.parse_args()

    version = _read_version()
    if args.clean and OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    os_tag = {
        "Windows": "win64",
        "Darwin": "macos",
        "Linux": "linux64",
    }.get(platform.system(), platform.system().lower())

    # 1. Build Web bundles (standard dist + single-file HTML)
    if not args.skip_web_build:
        npm = "npm.cmd" if platform.system() == "Windows" else "npm"
        _run([npm, "run", "build"], cwd=ROOT / "web")
        _run([npm, "run", "build:singlefile"], cwd=ROOT / "web")

    singlefile_src = ROOT / "docs" / "app_dist" / "index.html"
    if not singlefile_src.is_file():
        raise FileNotFoundError(f"Single-file web build missing: {singlefile_src}")

    web_artifact = OUT_DIR / f"transit-workbench-web-v{version}.html"
    shutil.copy2(singlefile_src, web_artifact)
    artifacts = [web_artifact]

    # 2. Optional Python source & wheel packages (-P avoids shadowing by local PyInstaller build/ dir)
    if args.with_wheel:
        _run([sys.executable, "-P", "-m", "build", str(ROOT), "--outdir", str(OUT_DIR)])
        artifacts.extend(sorted(OUT_DIR.glob(f"*{version}*.whl")))
        artifacts.extend(sorted(OUT_DIR.glob(f"*{version}*.tar.gz")))

    # 3. Optional trimmed PyInstaller --onedir portable desktop archive
    if args.with_desktop:
        _run(
            [
                sys.executable,
                "-m",
                "PyInstaller",
                "--noconfirm",
                "--clean",
                str(ROOT / "packaging" / "desktop.spec"),
            ]
        )
        bundle_dir = ROOT / "dist" / "transit-workbench"
        archive_base = OUT_DIR / f"transit-workbench-desktop-{os_tag}-v{version}"
        archive_path = Path(shutil.make_archive(str(archive_base), "zip", root_dir=bundle_dir.parent, base_dir=bundle_dir.name))
        artifacts.append(archive_path)

    # 4. Optional trimmed PyInstaller --onefile standalone executable
    if args.with_onefile:
        _run(
            [
                sys.executable,
                "-m",
                "PyInstaller",
                "--noconfirm",
                "--clean",
                str(ROOT / "packaging" / "desktop_onefile.spec"),
            ]
        )
        ext = ".exe" if platform.system() == "Windows" else ""
        src_bin = ROOT / "dist" / f"transit-workbench-onefile{ext}"
        if not src_bin.is_file():
            raise FileNotFoundError(f"Onefile build missing: {src_bin}")
        dst_bin = OUT_DIR / f"transit-workbench-{os_tag}-v{version}{ext}"
        shutil.copy2(src_bin, dst_bin)
        artifacts.append(dst_bin)

    # 5. Write SHA256SUMS.txt
    unique_artifacts = sorted({p.resolve() for p in artifacts if p.is_file()})
    checksum_lines = [f"{_sha256(p)}  {p.name}" for p in unique_artifacts]
    sums_path = OUT_DIR / "SHA256SUMS.txt"
    sums_path.write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")

    print("\nRelease artifacts ready:")
    for p in unique_artifacts + [sums_path]:
        size_mb = p.stat().st_size / (1024 * 1024)
        print(f"  - {p.name} ({size_mb:.2f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
