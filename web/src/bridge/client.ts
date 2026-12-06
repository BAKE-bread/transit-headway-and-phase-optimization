import rawCatalog from "../../../scenarios/benchmarks/bundles/web_catalog.json";
import { evaluateScenario } from "../evaluator/core";
import type { DraftControls, EvalOutput, OperatingScenario, ScenarioBundle, WebCatalog } from "../evaluator/types";

export const WEB_CATALOG = rawCatalog as unknown as WebCatalog;

export interface RuntimeCapabilities {
  runtime: "web" | "desktop";
  features: {
    live_milp: boolean;
    custom_sweep: boolean;
    project_dir: boolean;
    native_dialogs: boolean;
  };
  version: string;
}

export interface TaskProgressEvent {
  task_id: string;
  completed: number;
  total: number;
  pct: number;
  elapsed_ms: number;
  best_objective?: number;
}

declare global {
  interface Window {
    qt?: { webChannelTransport?: unknown };
    __PY_BRIDGE__?: {
      request: (payloadJson: string) => Promise<string>;
      onEvent?: (cb: (eventJson: string) => void) => void;
    };
  }
}

class BridgeClient {
  private isDesktop(): boolean {
    return typeof window !== "undefined" && Boolean(window.__PY_BRIDGE__ || window.qt?.webChannelTransport);
  }

  async getCapabilities(): Promise<RuntimeCapabilities> {
    if (typeof window !== "undefined" && window.__PY_BRIDGE__) {
      const resp = JSON.parse(
        await window.__PY_BRIDGE__.request(JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "system.getCapabilities", params: {} })),
      );
      if (resp.result) return resp.result as RuntimeCapabilities;
    }
    return {
      runtime: this.isDesktop() ? "desktop" : "web",
      features: {
        live_milp: this.isDesktop(),
        custom_sweep: this.isDesktop(),
        project_dir: this.isDesktop(),
        native_dialogs: this.isDesktop(),
      },
      version: "0.4.0",
    };
  }

  listBundles(): { id: string; problemType: string; topology: string; mode: string; summary: string }[] {
    return Object.entries(WEB_CATALOG.scenarios).map(([id, b]) => ({
      id,
      problemType: b.scenario.meta.problem_type,
      topology: b.scenario.infrastructure.topology_type,
      mode: b.scenario.timetable.mode,
      summary: b.scenario.meta.summary ?? id,
    }));
  }

  loadBundle(id: string): ScenarioBundle {
    return WEB_CATALOG.scenarios[id] ?? WEB_CATALOG.scenarios["p2_dual_hub_sync"];
  }

  evalSync(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
    return evaluateScenario(scenario, draft);
  }

  async solveOptimal(scenarioId: string, scenario?: OperatingScenario): Promise<Record<string, any>> {
    if (typeof window !== "undefined" && window.__PY_BRIDGE__ && scenario) {
      const resp = JSON.parse(
        await window.__PY_BRIDGE__.request(
          JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "solve.start", params: { scenario } }),
        ),
      );
      if (resp.result) return resp.result;
    }
    return this.loadBundle(scenarioId).optimal;
  }

  async runCustomSweep(params: Record<string, any>): Promise<any> {
    if (typeof window !== "undefined" && window.__PY_BRIDGE__) {
      const resp = JSON.parse(
        await window.__PY_BRIDGE__.request(
          JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "sweep.start", params }),
        ),
      );
      return resp.result;
    }
    throw new Error("自定义大规模扫描仅在本地桌面版（PySide6 + Python Worker）中可用");
  }
}

export const bridge = new BridgeClient();
