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
    advanced_interleaving: boolean;
  };
  version: string;
}

export interface TaskProgressEvent {
  task_id: string;
  completed: number;
  total: number;
  pct: number;
  elapsed_ms: number;
  message?: string;
  best_objective?: number;
}

export interface LiveSweepPoint {
  x: number;
  y: number;
  regime: string;
  objective: number | null;
}

export interface LiveSweepResult {
  task_id: string;
  problem_type: string;
  x_label: string;
  y_label: string;
  points: LiveSweepPoint[];
  regime_counts: Record<string, number>;
  dominant_regime: string;
  elapsed_ms: number;
}

export interface DesktopEventMessage {
  jsonrpc: "2.0";
  event: "task.progress" | "task.completed" | "task.cancelled" | "task.failed";
  payload: any;
}

declare global {
  interface Window {
    qt?: { webChannelTransport?: unknown };
    __PY_BRIDGE__?: {
      request: (payloadJson: string) => Promise<string>;
      onEvent?: (cb: (eventJson: string) => void) => (() => void) | void;
    };
  }
}

export const WEB_DEFAULT_CAPABILITIES: RuntimeCapabilities = {
  runtime: "web",
  features: {
    live_milp: false,
    custom_sweep: false,
    project_dir: false,
    native_dialogs: false,
    advanced_interleaving: false,
  },
  version: "0.5.0",
};

class BridgeClient {
  private reqCounter = 1;

  isDesktopRuntime(): boolean {
    return typeof window !== "undefined" && Boolean(window.__PY_BRIDGE__ || window.qt?.webChannelTransport);
  }

  async rpcRequest<T = any>(method: string, params: Record<string, any> = {}): Promise<T> {
    if (typeof window === "undefined" || !window.__PY_BRIDGE__) {
      throw new Error(`方法 ${method} 仅在本地桌面版（PySide6 + Python Worker）中可用`);
    }
    const id = this.reqCounter++;
    const raw = await window.__PY_BRIDGE__.request(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    const parsed = JSON.parse(raw);
    if (parsed.error) {
      throw new Error(parsed.error.message || `RPC 调用失败 (${method})`);
    }
    return parsed.result as T;
  }

  subscribeEvents(handler: (ev: DesktopEventMessage) => void): () => void {
    if (typeof window === "undefined" || !window.__PY_BRIDGE__?.onEvent) {
      return () => {};
    }
    const unsub = window.__PY_BRIDGE__.onEvent((evJson: string) => {
      try {
        const parsed = JSON.parse(evJson) as DesktopEventMessage;
        if (parsed && parsed.event) handler(parsed);
      } catch {
        // Ignore malformed event
      }
    });
    return typeof unsub === "function" ? unsub : () => {};
  }

  async getCapabilities(): Promise<RuntimeCapabilities> {
    if (typeof window !== "undefined" && window.__PY_BRIDGE__) {
      try {
        const caps = await this.rpcRequest<RuntimeCapabilities>("system.getCapabilities");
        if (caps && caps.runtime) {
          if (typeof document !== "undefined") {
            document.documentElement.dataset.workbenchRuntime = caps.runtime;
          }
          return caps;
        }
      } catch {
        // Fall through to web capabilities
      }
    }
    if (typeof document !== "undefined") {
      document.documentElement.dataset.workbenchRuntime = "web";
    }
    return WEB_DEFAULT_CAPABILITIES;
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

  async startLiveSolve(
    scenario: OperatingScenario,
    options: Record<string, any> = {},
  ): Promise<{ task_id: string; status: string }> {
    return this.rpcRequest("solve.start", { scenario, options });
  }

  async startCustomSweep(params: {
    scenario: OperatingScenario;
    x_steps?: number;
    y_steps?: number;
    include_core_uniform_interleaving?: boolean;
  }): Promise<{ task_id: string; status: string }> {
    return this.rpcRequest("sweep.start", params);
  }

  async cancelTask(taskId: string): Promise<{ task_id: string; cancelled: boolean }> {
    return this.rpcRequest("task.cancel", { task_id: taskId });
  }

  async openNativeProject(): Promise<{ canceled: boolean; path?: string; payload?: unknown }> {
    return this.rpcRequest("project.open", {});
  }

  async saveNativeProject(
    payload: unknown,
    suggestedName: string,
  ): Promise<{ canceled: boolean; path?: string }> {
    return this.rpcRequest("project.save", { payload, suggested_name: suggestedName });
  }
}

export const bridge = new BridgeClient();
