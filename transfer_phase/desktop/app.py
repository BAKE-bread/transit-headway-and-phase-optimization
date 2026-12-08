"""Thin PySide6 + QtWebEngine desktop shell (Web-first architecture, zero Qt business charts)."""

from __future__ import annotations

import json
from pathlib import Path
import sys
from typing import Optional

from .controller import create_qt_bridge
from .protocol import APP_VERSION
from .scheme import APP_ORIGIN_URL, APP_SCHEME, AppUrlSchemeHandler, register_app_scheme, resolve_dist_dir

_BRIDGE_BOOTSTRAP_JS = r"""
(function() {
  if (window.__PY_BRIDGE__) return;
  var listeners = [];
  var readyResolve = null;
  var initialized = false;
  var channelPromise = new Promise(function(resolve) { readyResolve = resolve; });

  function initChannel() {
    if (initialized) return true;
    if (typeof QWebChannel === 'undefined' || !window.qt || !window.qt.webChannelTransport) {
      return false;
    }
    initialized = true;
    new QWebChannel(window.qt.webChannelTransport, function(channel) {
      var obj = channel.objects.pyBridge;
      if (obj && obj.eventEmitted && typeof obj.eventEmitted.connect === 'function') {
        obj.eventEmitted.connect(function(evJson) {
          for (var i = 0; i < listeners.length; i++) {
            try { listeners[i](evJson); } catch (e) { console.error(e); }
          }
        });
      }
      readyResolve(obj);
    });
    return true;
  }

  window.__PY_BRIDGE__ = {
    request: function(payloadJson) {
      initChannel();
      return channelPromise.then(function(obj) {
        return new Promise(function(resolve, reject) {
          if (!obj || typeof obj.dispatch !== 'function') {
            reject(new Error('Qt QWebChannel pyBridge 未就绪'));
            return;
          }
          obj.dispatch(payloadJson, function(respJson) {
            resolve(respJson);
          });
        });
      });
    },
    onEvent: function(cb) {
      listeners.push(cb);
      return function() {
        var idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    }
  };

  if (!initChannel()) {
    document.addEventListener('DOMContentLoaded', initChannel, { once: true });
    var tries = 0;
    var timer = setInterval(function() {
      tries += 1;
      if (initChannel() || tries > 150) clearInterval(timer);
    }, 30);
  }
})();
"""


def _read_qwebchannel_js() -> str:
    from PySide6.QtCore import QFile, QIODevice

    qf = QFile(":/qtwebchannel/qwebchannel.js")
    if qf.open(QIODevice.OpenModeFlag.ReadOnly):
        data = bytes(qf.readAll()).decode("utf-8", errors="replace")
        qf.close()
        return data
    return ""


def launch_desktop(
    *,
    dist_dir: Optional[Path] = None,
    dev_url: Optional[str] = None,
    smoke_test: bool = False,
    screenshot_path: Optional[Path] = None,
) -> int:
    """Start the PySide6 + QtWebEngine thin desktop workbench."""
    # Register app:// custom scheme BEFORE QApplication initialization!
    register_app_scheme()

    from PySide6.QtCore import QTimer, QUrl
    from PySide6.QtGui import QAction
    from PySide6.QtWebChannel import QWebChannel
    from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineProfile, QWebEngineScript
    from PySide6.QtWebEngineWidgets import QWebEngineView
    from PySide6.QtWidgets import QApplication, QMainWindow, QMessageBox

    qt_args = list(sys.argv)
    if smoke_test and "--disable-gpu" not in qt_args:
        qt_args.append("--disable-gpu")

    app = QApplication(qt_args)
    app.setApplicationName("轨道交通发车间隔与相位优化实验台")
    app.setApplicationVersion(APP_VERSION)

    resolved_dist = resolve_dist_dir(dist_dir)
    if not dev_url and not (resolved_dist / "index.html").is_file():
        print(f"未找到前端构建产物: {resolved_dist / 'index.html'}（请先在 web/ 运行 npm run build）", file=sys.stderr)
        return 2

    class WorkbenchWindow(QMainWindow):
        def __init__(self) -> None:
            super().__init__()
            self.setWindowTitle(f"轨道交通发车间隔与相位优化实验台 · 本地计算版 v{APP_VERSION}")
            self.resize(1440, 920)
            self.setMinimumSize(1024, 680)

            self.profile = QWebEngineProfile(self)
            self.scheme_handler = AppUrlSchemeHandler(resolved_dist, self)
            self.profile.installUrlSchemeHandler(APP_SCHEME, self.scheme_handler)

            # Inject qwebchannel.js + __PY_BRIDGE__ before page scripts execute
            qwc_source = _read_qwebchannel_js()
            if qwc_source:
                s_qwc = QWebEngineScript()
                s_qwc.setName("qt_qwebchannel_js")
                s_qwc.setSourceCode(qwc_source + "\n" + _BRIDGE_BOOTSTRAP_JS)
                s_qwc.setInjectionPoint(QWebEngineScript.InjectionPoint.DocumentCreation)
                s_qwc.setWorldId(QWebEngineScript.ScriptWorldId.MainWorld)
                s_qwc.setRunsOnSubFrames(False)
                self.profile.scripts().insert(s_qwc)

            self.page = QWebEnginePage(self.profile, self)
            if smoke_test:
                self.page.javaScriptConsoleMessage = lambda lvl, msg, line, src: print(  # type: ignore[method-assign]
                    f"WEB_CONSOLE[{lvl}] {src}:{line}: {msg}"
                )
            self.view = QWebEngineView(self)
            self.view.setPage(self.page)
            self.setCentralWidget(self.view)

            self.bridge = create_qt_bridge(self)
            self.channel = QWebChannel(self.page)
            self.channel.registerObject("pyBridge", self.bridge)
            self.page.setWebChannel(self.channel)

            self._build_menus()
            target_url = dev_url or APP_ORIGIN_URL
            self.view.load(QUrl(target_url))

        def _build_menus(self) -> None:
            mb = self.menuBar()
            m_file = mb.addMenu("文件(&F)")

            act_open = QAction("打开方案 JSON / .topt…", self)
            act_open.setShortcut("Ctrl+O")
            act_open.triggered.connect(lambda: self.page.runJavaScript("window.dispatchEvent(new CustomEvent('desktop-menu-open'))"))
            m_file.addAction(act_open)

            act_open_dir = QAction("打开工程目录 (.topt)…", self)
            act_open_dir.triggered.connect(lambda: self.page.runJavaScript("window.dispatchEvent(new CustomEvent('desktop-menu-open-dir'))"))
            m_file.addAction(act_open_dir)

            act_save = QAction("保存当前方案 / 工程…", self)
            act_save.setShortcut("Ctrl+S")
            act_save.triggered.connect(lambda: self.page.runJavaScript("window.dispatchEvent(new CustomEvent('desktop-menu-save'))"))
            m_file.addAction(act_save)

            act_save_dir = QAction("另存为工程目录 (.topt)…", self)
            act_save_dir.triggered.connect(lambda: self.page.runJavaScript("window.dispatchEvent(new CustomEvent('desktop-menu-save-dir'))"))
            m_file.addAction(act_save_dir)

            act_export = QAction("导出工程交付物 (CSV/报告)…", self)
            act_export.triggered.connect(lambda: self.page.runJavaScript("window.dispatchEvent(new CustomEvent('desktop-menu-export'))"))
            m_file.addAction(act_export)

            m_file.addSeparator()
            act_quit = QAction("退出(&Q)", self)
            act_quit.setShortcut("Ctrl+Q")
            act_quit.triggered.connect(self.close)
            m_file.addAction(act_quit)

            m_view = mb.addMenu("视图(&V)")
            act_reload = QAction("重新加载界面", self)
            act_reload.setShortcut("F5")
            act_reload.triggered.connect(self.view.reload)
            m_view.addAction(act_reload)

            act_reset_zoom = QAction("重置缩放 (100%)", self)
            act_reset_zoom.setShortcut("Ctrl+0")
            act_reset_zoom.triggered.connect(lambda: self.view.setZoomFactor(1.0))
            m_view.addAction(act_reset_zoom)

            m_help = mb.addMenu("帮助(&H)")
            act_about = QAction("关于本地计算版", self)
            act_about.triggered.connect(self._show_about)
            m_help.addAction(act_about)

        def _show_about(self) -> None:
            QMessageBox.information(
                self,
                "关于本地计算版",
                f"轨道交通发车间隔与相位优化实验台 v{APP_VERSION}\n\n"
                "架构：Web-first (React + TypeScript + D3 + ECharts)\n"
                "桌面外壳：PySide6 + QtWebEngine + QWebChannel\n"
                "后台求解：独立 Python Worker 进程（支持实时精确求解、参数扫描与中途取消）",
            )

        def closeEvent(self, event) -> None:  # noqa: N802
            self.bridge.shutdown()
            super().closeEvent(event)

    win = WorkbenchWindow()
    win.show()

    smoke_result = {"code": 0}

    if smoke_test:
        def _finish_smoke() -> None:
            def _on_probe(raw_res) -> None:
                try:
                    info = json.loads(raw_res) if isinstance(raw_res, str) else {}
                except Exception:
                    info = {}
                print("DESKTOP_SMOKE_PROBE:", json.dumps(info, ensure_ascii=False))
                if screenshot_path is not None:
                    screenshot_path.parent.mkdir(parents=True, exist_ok=True)
                    pix = win.grab()
                    pix.save(str(screenshot_path))
                    print("DESKTOP_SMOKE_SCREENSHOT:", str(screenshot_path))
                ok = info.get("runtime") == "desktop" and bool(info.get("hasHeading"))
                smoke_result["code"] = 0 if ok else 1
                win.close()
                app.quit()

            js_probe = r"""
            (function() {
              var txt = document.body.innerText || '';
              var hasProWorkbench = Boolean(document.querySelector('[data-pro-workbench="true"]'));
              var hasHeading = hasProWorkbench || txt.indexOf('早高峰单站排班') >= 0 || txt.indexOf('本地计算版') >= 0;
              var runtime = document.documentElement.dataset.workbenchRuntime || 'unknown';
              return JSON.stringify({
                runtime: runtime,
                hasProWorkbench: hasProWorkbench,
                hasHeading: hasHeading,
                hasRunSolveBtn: txt.indexOf('运行求解') >= 0 || txt.indexOf('求解') >= 0,
                hasVariantsPanel: txt.indexOf('方案变体') >= 0,
                title: document.title,
                bridgePresent: Boolean(window.__PY_BRIDGE__),
                qtPresent: Boolean(window.qt && window.qt.webChannelTransport),
                qwcPresent: typeof QWebChannel !== 'undefined',
                textLen: txt.length
              });
            })();
            """
            win.page.runJavaScript(js_probe, _on_probe)

        def _on_load_finished(ok: bool) -> None:
            if not ok:
                print("DESKTOP_SMOKE_ERROR: WebEngine loadFinished(False)", file=sys.stderr)
                smoke_result["code"] = 1
                win.close()
                app.quit()
                return
            QTimer.singleShot(2200, _finish_smoke)

        win.view.loadFinished.connect(_on_load_finished)
        # Safety timeout in case load never fires
        QTimer.singleShot(20000, lambda: (smoke_result.update(code=1), win.close(), app.quit()))

    rc = app.exec()
    return smoke_result["code"] if smoke_test else rc
