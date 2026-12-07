import { afterEach, describe, expect, it } from "vitest";
import { WEB_CATALOG } from "../bridge/client";
import { useAppStore } from "./useAppStore";

afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true));

describe("scenario transitions", () => {
  it("restores built-in edits, undo history and snapshot after importing a same-ID scenario", () => {
    const id = "p2_dual_hub_sync";
    const state = useAppStore.getState;
    state().selectScenario(id);
    state().updateDraft({ mainHeadway: 12 });
    state().pinSnapshot();

    const imported = structuredClone(WEB_CATALOG.scenarios[id].scenario);
    expect(state().importScenarioJson(imported).ok).toBe(true);
    expect(state().isCustomScenario).toBe(true);
    state().updateDraft({ mainHeadway: 15 });
    state().selectScenario(id);

    expect(state().isCustomScenario).toBe(false);
    expect(state().draft.mainHeadway).toBe(12);
    expect(state().snapshot?.draft.mainHeadway).toBe(12);
    state().undoDraft();
    expect(state().draft.mainHeadway).toBe(10);
  });

  it("defaults to web runtime capabilities when Qt bridge is absent", async () => {
    const state = useAppStore.getState;
    await state().initCapabilities();
    expect(state().capabilities.runtime).toBe("web");
    expect(state().capabilities.features.live_milp).toBe(false);
    expect(state().capabilities.features.advanced_interleaving).toBe(false);
  });
});
