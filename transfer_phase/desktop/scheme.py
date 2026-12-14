"""Custom app://local/ URL scheme handler for QtWebEngine (avoids file:// ES module CORS)."""

from __future__ import annotations

import mimetypes
from pathlib import Path
import sys
from typing import Optional

from PySide6.QtCore import QBuffer, QIODevice, QUrl
from PySide6.QtWebEngineCore import QWebEngineUrlRequestJob, QWebEngineUrlScheme, QWebEngineUrlSchemeHandler

APP_SCHEME = b"app"
APP_HOST = "local"
APP_ORIGIN_URL = f"app://{APP_HOST}/index.html"

_MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".wasm": "application/wasm",
}


def register_app_scheme() -> None:
    """Register the app:// custom scheme. Must be called BEFORE creating QApplication."""
    scheme = QWebEngineUrlScheme(APP_SCHEME)
    scheme.setSyntax(QWebEngineUrlScheme.Syntax.Host)
    scheme.setDefaultPort(QWebEngineUrlScheme.SpecialPort.PortUnspecified.value)
    scheme.setFlags(
        QWebEngineUrlScheme.Flag.SecureScheme
        | QWebEngineUrlScheme.Flag.LocalScheme
        | QWebEngineUrlScheme.Flag.LocalAccessAllowed
        | QWebEngineUrlScheme.Flag.CorsEnabled
        | QWebEngineUrlScheme.Flag.FetchApiAllowed
    )
    QWebEngineUrlScheme.registerScheme(scheme)


def resolve_dist_dir(explicit_dir: Optional[Path] = None) -> Path:
    """Locate the built frontend static directory (frozen bundle, web/dist, or docs/app_dist)."""
    if explicit_dir is not None:
        return explicit_dir.resolve()
    candidates = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "web" / "dist")
        candidates.append(Path(meipass) / "docs" / "app_dist")
    repo_root = Path(__file__).resolve().parents[2]
    candidates.extend([repo_root / "web" / "dist", repo_root / "docs" / "app_dist"])
    for cand in candidates:
        if (cand / "index.html").is_file():
            return cand.resolve()
    return (repo_root / "web" / "dist").resolve()


class AppUrlSchemeHandler(QWebEngineUrlSchemeHandler):
    """Serves static frontend assets from dist_dir over app://local/ with traversal protection."""

    def __init__(self, dist_dir: Path, parent=None) -> None:
        super().__init__(parent)
        self._dist_dir = dist_dir.resolve()

    def requestStarted(self, job: QWebEngineUrlRequestJob) -> None:  # noqa: N802 (Qt naming)
        url: QUrl = job.requestUrl()
        rel_path = url.path().lstrip("/") or "index.html"
        target = (self._dist_dir / rel_path).resolve()

        # Prevent directory traversal outside dist_dir
        try:
            target.relative_to(self._dist_dir)
        except ValueError:
            job.fail(QWebEngineUrlRequestJob.Error.RequestDenied)
            return

        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            # SPA fallback to index.html for unknown routes without file extension
            if "." not in Path(rel_path).name and (self._dist_dir / "index.html").is_file():
                target = self._dist_dir / "index.html"
            else:
                job.fail(QWebEngineUrlRequestJob.Error.UrlNotFound)
                return

        try:
            raw = target.read_bytes()
        except OSError:
            job.fail(QWebEngineUrlRequestJob.Error.RequestFailed)
            return

        suffix = target.suffix.lower()
        mime = _MIME_OVERRIDES.get(suffix) or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        buf = QBuffer(job)
        buf.setData(raw)
        buf.open(QIODevice.OpenModeFlag.ReadOnly)
        job.reply(mime.encode("ascii"), buf)
