import React, { useMemo, useRef, useState } from "react";
import * as d3 from "d3";
import type { DraftControls, EvalOutput, OperatingScenario, TrainRunLine } from "../evaluator/types";
import { autoStaggerP4Departures, formatClockTime, getP2LayoverBounds, getP5DepartureBounds, posMod } from "../evaluator/core";
import { CLASS_STYLE } from "./SchematicView";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  evalOut: EvalOutput;
  simTime: number;
  onDraftChange: (patch: Partial<DraftControls>, record?: boolean) => void;
  onCommitHistory?: (prevDraft: DraftControls) => void;
  onSeekTime?: (t: number) => void;
  onPauseForScrub?: () => void;
  // Optional workbench overlays (omitted in Web sandbox)
  ghostRuns?: TrainRunLine[];
  diffRefRuns?: TrainRunLine[];
  focusedCoord?: { station: string; timeMin: number; label: string } | null;
  workbenchMode?: boolean;
  onCursorMove?: (coord: { station: string; timeMin: number } | null) => void;
}

interface DragState {
  startX: number;
  baseVal: number;
  baseArr?: number[];
  kind: string;
  patternId?: string;
  depIndex?: number;
  label: string;
  liveVal: number;
  anchorX: number;
  anchorY: number;
  draftBefore: DraftControls;
  changed: boolean;
}

const DRAG_HINT_BY_PT: Record<string, string> = {
  P0: "左右拖动圆点移动单班发车时刻（末班固定于期末）",
  P1: "左右拖动起点圆点移动单班发车时刻（末班固定于期末）",
  P2: "拖正向点调相位，拖返程点调折返，拖橙色菱形调附加时分",
  P3: "拖正向点调小交路错位，拖大/小交路返程点调对应折返停留",
  P4: "拖任意交路正向点调相位，拖任意返程点调该交路终点折返",
  P5: "拖动首末站圆点对准外线换乘三角，拖红点调天窗",
  P7: "拖橙点调快车偏移，拖绿点微调慢车；双向模式下可拖返程点调 S14 折返",
};

export const OperatingDiagramView: React.FC<Props> = ({
  scenario,
  draft,
  evalOut,
  simTime,
  onDraftChange,
  onCommitHistory,
  onSeekTime,
  onPauseForScrub,
  ghostRuns,
  diffRefRuns,
  focusedCoord,
  workbenchMode,
  onCursorMove,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragInfo, setDragInfo] = useState<DragState | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dirFilter, setDirFilter] = useState<"both" | "+" | "-">("both");

  const pt = scenario.meta.problem_type;
  const isY = scenario.infrastructure.topology_type === "y_branch";
  const W = workbenchMode ? 960 : 820;
  const H = workbenchMode ? (isY ? 460 : pt === "P0" ? 320 : 410) : isY ? 396 : pt === "P0" ? 270 : 326;
  const pad = { top: 22, right: 24, bottom: 34, left: 54 };
  const maxTime = Math.max(10, evalOut.playbackWindow);

  const xScale = useMemo(() => d3.scaleLinear().domain([0, maxTime]).range([pad.left, W - pad.right]), [maxTime]);

  const { upperStations, lowerStations, yUpper, yLower, splitY } = useMemo(() => {
    const allSt = evalOut.stationOrder.length > 0 ? evalOut.stationOrder : scenario.infrastructure.stations.map((s) => s.id);
    if (!isY) {
      return {
        upperStations: allSt,
        lowerStations: [] as string[],
        yUpper: d3.scalePoint<string>().domain(allSt).range([pad.top, H - pad.bottom]).padding(0.18),
        yLower: null as d3.ScalePoint<string> | null,
        splitY: H - pad.bottom,
      };
    }
    const jIdx = scenario.infrastructure.stations.findIndex((s) => s.roles.includes("junction"));
    const trunk = allSt.slice(0, jIdx >= 0 ? jIdx + 1 : 11);
    const rest = allSt.slice(trunk.length);
    const half = Math.ceil(rest.length / 2);
    const b1 = rest.slice(0, half);
    const b2 = rest.slice(half);
    const up = [...trunk, ...b1];
    const lo = [trunk[trunk.length - 1], ...b2];
    const upperBottom = 238;
    const lowerTop = 266;
    return {
      upperStations: up,
      lowerStations: lo,
      yUpper: d3.scalePoint<string>().domain(up).range([pad.top, upperBottom]).padding(0.15),
      yLower: d3.scalePoint<string>().domain(lo).range([lowerTop, H - pad.bottom]).padding(0.18),
      splitY: 252,
    };
  }, [evalOut.stationOrder, scenario.infrastructure.stations, isY, H]);

  const p2LayBounds = getP2LayoverBounds(scenario, draft.mainHeadway);
  const p5DepartureBounds = getP5DepartureBounds(scenario);

  const p3LayMax = useMemo(() => {
    const T = draft.cyclePeriod ?? 12;
    if (draft.p3InterleavingMode === "core_uniform") {
      return Math.round((2.5 + Math.min(24, T)) * 2) / 2;
    }
    const hEff = T / Math.max(1, draft.kShort ?? 1);
    return Math.round((2.5 + Math.min(16, hEff)) * 2) / 2;
  }, [draft.cyclePeriod, draft.kShort, draft.p3InterleavingMode]);

  const p3FullLayMax = useMemo(() => {
    const hEff = (draft.cyclePeriod ?? 12) / Math.max(1, draft.kFull ?? 1);
    return Math.round((2.5 + Math.min(16, hEff)) * 2) / 2;
  }, [draft.cyclePeriod, draft.kFull]);

  const p4LayMaxForClass = (cls: string): number => {
    const pat = scenario.service_plan.patterns.find((p) => p.service_class === cls);
    const trips = pat ? Math.max(1, draft.p4PatternTrips?.[pat.id] ?? 1) : 1;
    const hEff = (draft.cyclePeriod ?? 20) / trips;
    return Math.round((2.5 + Math.min(16, hEff)) * 2) / 2;
  };

  const getRunDragMeta = (
    run: TrainRunLine,
    idx: number,
  ): { ok: boolean; kind: string; baseVal: number; baseArr?: number[]; label: string; patternId?: string; depIndex?: number } => {
    if (pt === "P0" || pt === "P1") {
      const deps = draft.departures ?? [];
      if (idx < deps.length - 1) {
        return { ok: true, kind: "p01_dep", baseVal: deps[idx], label: `第 ${idx + 1} 班发车`, depIndex: idx };
      }
      return { ok: false, kind: "", baseVal: 0, label: "" };
    }
    if (pt === "P2") {
      if (run.direction === "+") return { ok: true, kind: "p2_phase", baseVal: draft.mainPhase ?? 0, label: "正向相位" };
      return { ok: true, kind: "p2_layover", baseVal: draft.layoverEnd ?? p2LayBounds.min, label: "终点折返" };
    }
    if (pt === "P3") {
      if (run.serviceClass === "short_turn") {
        if (run.direction === "+") {
          if (draft.p3InterleavingMode === "core_uniform") {
            return { ok: true, kind: "p3_core_shift", baseVal: draft.p3CoreShift ?? 0, label: "交错小交路微调" };
          }
          return { ok: true, kind: "p3_offset", baseVal: draft.offsetShort ?? 6, label: "小交路错位" };
        }
        return { ok: true, kind: "p3_layover", baseVal: draft.layoverShortEnd ?? 4, label: "小交路折返" };
      }
      if (run.serviceClass === "full" && run.direction === "-") {
        return { ok: true, kind: "p3_full_layover", baseVal: draft.layoverFullEnd ?? 4, label: "大交路折返" };
      }
      return { ok: false, kind: "", baseVal: 0, label: "" };
    }
    if (pt === "P4") {
      if (run.direction === "+") {
        const T = draft.cyclePeriod ?? 20;
        const auto = autoStaggerP4Departures(scenario, T, draft.p4PatternTrips ?? {});
        const curArr = draft.p4PatternDepartures?.[run.patternId] ?? auto[run.patternId] ?? [0];
        return {
          ok: true,
          kind: "p4_pat_shift",
          baseVal: curArr[0] ?? 0,
          baseArr: [...curArr],
          patternId: run.patternId,
          label: `${CLASS_STYLE[run.serviceClass]?.label ?? run.patternId}相位`,
        };
      }
      if (run.direction === "-") {
        return {
          ok: true,
          kind: "p4_cls_layover",
          baseVal: draft.p4BranchLayovers?.[run.serviceClass] ?? 4,
          patternId: run.serviceClass,
          label: `${CLASS_STYLE[run.serviceClass]?.label ?? run.serviceClass}折返`,
        };
      }
      return { ok: false, kind: "", baseVal: 0, label: "" };
    }
    if (pt === "P5") {
      return run.direction === "+"
        ? { ok: true, kind: "p5_fwd", baseVal: draft.depFwd ?? p5DepartureBounds.fwd.baseline, label: "上行末班" }
        : { ok: true, kind: "p5_bwd", baseVal: draft.depBwd ?? p5DepartureBounds.bwd.baseline, label: "下行末班" };
    }
    if (pt === "P7") {
      if (run.direction === "+") {
        if (run.serviceClass === "express") {
          return { ok: true, kind: "p7_offset", baseVal: draft.expressOffset ?? 0, label: "快车偏移" };
        }
        if (run.serviceClass === "local") {
          const m = run.id.match(/_(\d+)$/);
          const locIdx = m ? Number(m[1]) : 0;
          const T = draft.cyclePeriod ?? 60;
          const kLoc = Math.max(1, Math.round(draft.kLocal ?? 8));
          const curDeps =
            draft.localDepartures && draft.localDepartures.length === kLoc
              ? [...draft.localDepartures]
              : Array.from({ length: kLoc }, (_, i) => (i * T) / kLoc);
          return {
            ok: true,
            kind: "p7_local_dep",
            baseVal: curDeps[locIdx] ?? 0,
            baseArr: curDeps,
            depIndex: locIdx,
            label: `慢车 #${locIdx + 1} 时刻`,
          };
        }
      } else if (run.direction === "-") {
        if (run.serviceClass === "express") {
          return { ok: true, kind: "p7_exp_tb", baseVal: draft.p7ExpTurnbackExtra ?? 0, label: "快车 S14 折返附加" };
        }
        if (run.serviceClass === "local") {
          return { ok: true, kind: "p7_loc_tb", baseVal: draft.p7LocTurnbackExtra ?? 0, label: "慢车 S14 折返附加" };
        }
      }
    }
    return { ok: false, kind: "", baseVal: 0, label: "" };
  };

  const startDrag = (
    e: React.PointerEvent,
    kind: string,
    baseVal: number,
    label: string,
    anchorX: number,
    anchorY: number,
    opts?: { depIndex?: number; patternId?: string; baseArr?: number[] },
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const safeBase = Number.isFinite(baseVal) ? baseVal : 0;
    const safeX = Number.isFinite(anchorX) ? anchorX : pad.left + 80;
    const safeY = Number.isFinite(anchorY) ? anchorY : pad.top + 30;
    svgRef.current?.setPointerCapture(e.pointerId);
    setDragInfo({
      startX: e.clientX,
      baseVal: safeBase,
      baseArr: opts?.baseArr,
      kind,
      patternId: opts?.patternId,
      depIndex: opts?.depIndex,
      label,
      liveVal: safeBase,
      anchorX: safeX,
      anchorY: safeY,
      draftBefore: draft,
      changed: false,
    });
  };

  const clientToSvg = (clientX: number, clientY: number): { x: number; y: number; scaleX: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (ctm && Math.abs(ctm.a) > 1e-6) {
      const inv = ctm.inverse();
      const ptSvg = svg.createSVGPoint();
      ptSvg.x = clientX;
      ptSvg.y = clientY;
      const mapped = ptSvg.matrixTransform(inv);
      return { x: mapped.x, y: mapped.y, scaleX: ctm.a };
    }
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * W,
      y: ((clientY - rect.top) / rect.height) * H,
      scaleX: rect.width / W,
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const mapped = clientToSvg(e.clientX, e.clientY);
    if (mapped && onCursorMove) {
      const timeMin = xScale.invert(mapped.x);
      if (timeMin >= 0 && timeMin <= maxTime) {
        const allPts = [
          ...upperStations.map((st) => ({ st, y: yUpper(st) ?? 0 })),
          ...(yLower ? lowerStations.map((st) => ({ st, y: yLower(st) ?? 0 })) : []),
        ];
        let nearest = allPts[0]?.st ?? "";
        let bestDist = Infinity;
        for (const item of allPts) {
          const d = Math.abs(item.y - mapped.y);
          if (d < bestDist) {
            bestDist = d;
            nearest = item.st;
          }
        }
        onCursorMove({ station: nearest, timeMin: Math.round(timeMin * 4) / 4 });
      } else {
        onCursorMove(null);
      }
    }
    if (!dragInfo || !mapped) return;
    const pxPerMin = ((W - pad.left - pad.right) / maxTime) * mapped.scaleX;
    const deltaMin = (e.clientX - dragInfo.startX) / Math.max(1, pxPerMin);
    const snapQ = (v: number) => Math.round(v * 4) / 4;
    const snapH = (v: number) => Math.round(v * 2) / 2;

    if (dragInfo.kind === "sim_time") {
      const nv = Math.max(0, Math.min(maxTime, Math.round((dragInfo.baseVal + deltaMin) * 4) / 4));
      onSeekTime?.(nv);
      setDragInfo({ ...dragInfo, liveVal: nv, anchorX: xScale(nv), changed: true });
      return;
    }

    if (dragInfo.kind === "p01_dep" && dragInfo.depIndex !== undefined) {
      const deps = [...(draft.departures ?? [])];
      const i = dragInfo.depIndex;
      const lo = i === 0 ? 1 : deps[i - 1] + 1;
      const hi = i < deps.length - 1 ? deps[i + 1] - 1 : maxTime;
      const nv = Math.max(lo, Math.min(hi, snapH(dragInfo.baseVal + deltaMin)));
      deps[i] = nv;
      onDraftChange({ departures: deps }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, anchorX: xScale(nv), changed: true });
    } else if (dragInfo.kind === "p2_phase") {
      const h = draft.mainHeadway ?? 10;
      const nv = snapQ(posMod(dragInfo.baseVal + deltaMin, h));
      onDraftChange({ mainPhase: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p2_layover") {
      const nv = Math.max(p2LayBounds.min, Math.min(p2LayBounds.max, snapH(dragInfo.baseVal + deltaMin)));
      onDraftChange({ layoverEnd: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p2_supp") {
      const nv = Math.max(0, Math.min(1, snapQ(dragInfo.baseVal + deltaMin * 0.5)));
      onDraftChange({ runSupplements: nv > 0 ? { "S3-S4": nv, "S4-S3": nv } : {} }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p3_core_shift") {
      const T = draft.cyclePeriod ?? 12;
      const m = Math.max(1, draft.p3InterleavingSeq?.length ?? 2);
      const lim = Math.max(0.5, Math.round((T / (2 * m)) * 4) / 4);
      const nv = Math.max(-lim, Math.min(lim, snapQ(dragInfo.baseVal + deltaMin)));
      onDraftChange({ p3CoreShift: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p3_offset") {
      const T = draft.cyclePeriod ?? 12;
      const nv = snapQ(posMod(dragInfo.baseVal + deltaMin, T));
      onDraftChange({ offsetShort: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p3_layover") {
      const nv = Math.max(2.5, Math.min(p3LayMax, snapH(dragInfo.baseVal + deltaMin)));
      onDraftChange({ layoverShortEnd: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p3_full_layover") {
      const nv = Math.max(2.5, Math.min(p3FullLayMax, snapH(dragInfo.baseVal + deltaMin)));
      onDraftChange({ layoverFullEnd: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p4_pat_shift" && dragInfo.patternId && dragInfo.baseArr) {
      const T = draft.cyclePeriod ?? 20;
      const shifted = dragInfo.baseArr.map((v) => snapQ(posMod(v + deltaMin, T)));
      const auto = autoStaggerP4Departures(scenario, T, draft.p4PatternTrips ?? {});
      const merged = { ...auto, ...(draft.p4PatternDepartures ?? {}), [dragInfo.patternId]: shifted };
      onDraftChange({ p4PatternDepartures: merged }, false);
      setDragInfo({ ...dragInfo, liveVal: shifted[0] ?? 0, changed: true });
    } else if (dragInfo.kind === "p4_cls_layover" && dragInfo.patternId) {
      const maxL = p4LayMaxForClass(dragInfo.patternId);
      const nv = Math.max(2.5, Math.min(maxL, snapH(dragInfo.baseVal + deltaMin)));
      onDraftChange({ p4BranchLayovers: { ...(draft.p4BranchLayovers ?? {}), [dragInfo.patternId]: nv } }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p7_exp_tb") {
      const nv = Math.max(0, Math.min(10, snapH(dragInfo.baseVal + deltaMin)));
      onDraftChange({ p7ExpTurnbackExtra: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p7_loc_tb") {
      const nv = Math.max(0, Math.min(10, snapH(dragInfo.baseVal + deltaMin)));
      onDraftChange({ p7LocTurnbackExtra: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p5_fwd" || dragInfo.kind === "p5_bwd") {
      const isFwd = dragInfo.kind === "p5_fwd";
      const shared = draft.p5Symmetric ? p5DepartureBounds.shared : undefined;
      const { min, max } = shared ?? (isFwd ? p5DepartureBounds.fwd : p5DepartureBounds.bwd);
      const nv = Math.max(min, Math.min(max, snapH(dragInfo.baseVal + deltaMin)));
      onDraftChange(shared ? { depFwd: nv, depBwd: nv } : isFwd ? { depFwd: nv } : { depBwd: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, anchorX: xScale(nv), changed: true });
    } else if (dragInfo.kind === "p5_curfew") {
      const nv = Math.max(30, Math.min(44, snapH(dragInfo.baseVal + deltaMin)));
      onDraftChange({ curfew: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, anchorX: xScale(nv), changed: true });
    } else if (dragInfo.kind === "p7_offset") {
      const T = draft.cyclePeriod ?? 60;
      const nv = snapH(posMod(dragInfo.baseVal + deltaMin, T));
      onDraftChange({ expressOffset: nv }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    } else if (dragInfo.kind === "p7_local_dep" && dragInfo.depIndex !== undefined && dragInfo.baseArr) {
      const T = draft.cyclePeriod ?? 60;
      const next = [...dragInfo.baseArr];
      const nv = snapH(posMod(dragInfo.baseVal + deltaMin, T));
      next[dragInfo.depIndex] = nv;
      onDraftChange({ localDepartures: next }, false);
      setDragInfo({ ...dragInfo, liveVal: nv, changed: true });
    }
  };

  const handlePointerUp = () => {
    if (dragInfo?.changed && dragInfo.kind !== "sim_time" && onCommitHistory) {
      onCommitHistory(dragInfo.draftBefore);
    }
    setDragInfo(null);
  };

  const handlePointerCancel = () => {
    if (dragInfo?.changed && dragInfo.kind !== "sim_time") {
      onDraftChange(dragInfo.draftBefore, false);
    }
    setDragInfo(null);
  };

  const startTimeScrub = (e: React.PointerEvent, targetTime?: number) => {
    if (!onSeekTime) return;
    onPauseForScrub?.();
    const tInit =
      targetTime !== undefined
        ? Math.max(0, Math.min(maxTime, Math.round(targetTime * 4) / 4))
        : Math.max(0, Math.min(maxTime, simTime));
    if (targetTime !== undefined) onSeekTime(tInit);
    startDrag(e, "sim_time", tInit, "时刻", xScale(tInit), pad.top + 8);
  };

  // Pre-index departures by station for fast live playback telemetry (active trains + waiting queue)
  const stationDepIndex = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const run of evalOut.trainRuns) {
      for (const p of run.points) {
        const list = map.get(p.station) ?? [];
        list.push(p.departure);
        map.set(p.station, list);
      }
    }
    for (const list of map.values()) list.sort((a, b) => a - b);
    return map;
  }, [evalOut.trainRuns]);

  const liveTelemetry = useMemo(() => {
    const tCur = Math.max(0, Math.min(maxTime, simTime));
    let activeFwd = 0;
    let activeBwd = 0;
    for (const run of evalOut.trainRuns) {
      if (run.points.length === 0) continue;
      const t0 = run.points[0].arrival;
      const t1 = run.points[run.points.length - 1].departure;
      if (tCur >= t0 - 1e-6 && tCur <= t1 + 1e-6) {
        if (run.direction === "+") activeFwd += 1;
        else activeBwd += 1;
      }
    }
    let totalWaiting = 0;
    let busiestSt = "";
    let busiestCnt = 0;
    const stations =
      pt === "P0"
        ? ["S1"]
        : evalOut.stationOrder.length > 0
          ? evalOut.stationOrder
          : scenario.infrastructure.stations.map((s) => s.id);
    for (const stId of stations) {
      const deps = stationDepIndex.get(stId) ?? [];
      let prevDep = 0;
      for (const d of deps) {
        if (d <= tCur + 1e-6) prevDep = d;
        else break;
      }
      let q = 0;
      const blocks = evalOut.demandBlocksByStation?.[stId];
      if (blocks && blocks.length > 0) {
        for (const b of blocks) {
          const lo = Math.max(prevDep, b.tStart);
          const hi = Math.min(tCur, b.tEnd);
          if (hi > lo) q += (hi - lo) * b.rate;
        }
      } else {
        const rate = evalOut.stationDemandRates?.[stId] ?? 0;
        const cutoff = evalOut.lastTrainCutoffByStation?.[stId];
        const effT = cutoff !== undefined ? Math.min(tCur, cutoff) : tCur;
        const dt = Math.max(0, effT - prevDep);
        q = dt * rate;
      }
      totalWaiting += q;
      if (q > busiestCnt) {
        busiestCnt = q;
        busiestSt = stId;
      }
    }
    const timeText =
      evalOut.clockBaseMinute !== undefined
        ? formatClockTime(tCur, evalOut.clockBaseMinute, true)
        : `${tCur.toFixed(1)}m`;
    return {
      timeText,
      activeTotal: activeFwd + activeBwd,
      activeFwd,
      activeBwd,
      totalWaiting: Math.round(totalWaiting),
      busiestSt,
      busiestCnt: Math.round(busiestCnt),
    };
  }, [simTime, maxTime, evalOut, pt, scenario.infrastructure.stations, stationDepIndex]);

  const ticks = xScale.ticks(10);
  const usedClasses = Array.from(new Set(evalOut.trainRuns.map((r) => r.serviceClass)));
  const hasBwd = evalOut.trainRuns.some((r) => r.direction === "-");
  const activeDirFilter = hasBwd ? dirFilter : "both";
  const visibleRuns = activeDirFilter === "both" ? evalOut.trainRuns : evalOut.trainRuns.filter((r) => r.direction === activeDirFilter);

  if (evalOut.trainRuns.length === 0) return null;

  const buildPanelPath = (
    run: TrainRunLine,
    scaleY: d3.ScalePoint<string>,
  ): { d: string; handlePt: { x: number; y: number } | null; suppPt: { x: number; y: number } | null } => {
    const parts: string[] = [];
    let handlePt: { x: number; y: number } | null = null;
    let suppPt: { x: number; y: number } | null = null;
    let penDown = false;
    for (const p of run.points) {
      const y = scaleY(p.station);
      if (y === undefined) {
        penDown = false;
        continue;
      }
      const xArr = xScale(p.arrival);
      const xDep = xScale(p.departure);
      if (!penDown) {
        parts.push(`M ${xArr} ${y}`);
        penDown = true;
      } else {
        parts.push(`L ${xArr} ${y}`);
      }
      if (Math.abs(xDep - xArr) > 0.2) parts.push(`L ${xDep} ${y}`);

      const isHandleStation = pt === "P0" ? p.station === "S1" : p === run.points[0];
      if (isHandleStation && p.departure >= -0.05 && p.departure <= maxTime - 0.1) {
        handlePt = { x: xScale(Math.max(0, p.departure)), y };
      }
      if (pt === "P2" && run.direction === "+" && p.station === "S7" && p.arrival >= 4 && p.arrival <= maxTime - 4) {
        suppPt = { x: xArr, y };
      }
    }
    return { d: parts.join(" "), handlePt, suppPt };
  };

  const maxDemandRate = evalOut.demandProfile ? Math.max(1, ...evalOut.demandProfile.map((b) => b.rate)) : 1;

  return (
    <div
      className={
        workbenchMode
          ? "flex min-h-[300px] flex-1 flex-col rounded-xl border border-[#ccd8d1] bg-white p-3"
          : "rounded-xl border border-[#ccd8d1] bg-white p-3"
      }
    >
      <div className={`${workbenchMode ? "mb-2 shrink-0" : "mb-2"} flex flex-wrap items-center justify-between gap-2`}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold leading-normal text-[#172822]">列车运行图</h3>
          <span className="text-xs leading-normal text-[#4b6158]">{DRAG_HINT_BY_PT[pt] ?? ""}</span>
        </div>
        {/* Live real-time telemetry synced with simTime (stable width so playback never wraps/jumps!) */}
        <div
          className="inline-flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-[#cfe0d7] bg-[#f4f9f6] px-2.5 py-0.5 font-mono text-[11px] leading-normal text-[#124f40] tabular-nums"
          title="拖动运行图中的绿色时刻线可查看任意时刻的在途列车与站台候车情况"
        >
          <span className="min-w-[66px] font-bold">时刻 {liveTelemetry.timeText}</span>
          <span className="text-[#9cb5a8]">|</span>
          <span>
            在途 <b>{liveTelemetry.activeTotal}</b> {pt === "P0" ? "班" : "列"}
            {hasBwd && ` (+${liveTelemetry.activeFwd}/-${liveTelemetry.activeBwd})`}
          </span>
          <span className="text-[#9cb5a8]">|</span>
          <span className="min-w-[138px]">
            站台候车 <b>{liveTelemetry.totalWaiting}</b> 人
            {liveTelemetry.busiestSt && liveTelemetry.busiestCnt > 0 ? ` · 峰值 ${liveTelemetry.busiestSt}(${liveTelemetry.busiestCnt})` : " · 畅通"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-[#4b6158]">
          {usedClasses.map((cls) => {
            const st = CLASS_STYLE[cls] ?? CLASS_STYLE.full;
            return (
              <span key={cls} className="inline-flex items-center gap-1.5">
                <svg width="20" height="8">
                  <line x1="0" y1="4" x2="20" y2="4" stroke={st.color} strokeWidth="2.5" strokeDasharray={st.dash} />
                </svg>
                {st.label}
              </span>
            );
          })}
          {hasBwd && (
            <div className="inline-flex items-center overflow-hidden rounded-lg border border-[#ccd8d1] bg-[#f4f6f4] text-[11px]" role="group" aria-label="运行图方向筛选">
              {(
                [
                  ["both", "双向"],
                  ["+", "仅正向 (+)"],
                  ["-", "仅返程 (-)"],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  aria-pressed={activeDirFilter === val}
                  onClick={() => setDirFilter(val)}
                  className={`px-2 py-0.5 font-semibold transition ${
                    activeDirFilter === val ? "bg-[#124f40] text-white" : "text-[#4b6158] hover:bg-[#e9f2ec]"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}
          {evalOut.demandProfile && (
            <span className="inline-flex items-center gap-1 text-[11px]">
              <span className="inline-block h-2.5 w-3 rounded-sm border border-[#e76f51]/60 bg-[#e76f51]/30" />
              阴影越高=客流越集中
            </span>
          )}
        </div>
      </div>

      <div className={workbenchMode ? "flex min-h-0 flex-1 items-center justify-center overflow-hidden" : "w-full"}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="xMidYMid meet"
          className={`${workbenchMode ? "h-full w-full" : "h-auto w-full"} touch-none ${dragInfo ? "select-none" : ""}`}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => onCursorMove?.(null)}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          role="img"
          aria-label="列车运行图"
        >
        <defs>
          <clipPath id="diagram-plot-clip">
            <rect x={pad.left - 8} y={pad.top - 10} width={W - pad.left - pad.right + 16} height={H - pad.top - pad.bottom + 20} />
          </clipPath>
        </defs>

        {/* P0 / P1 Demand Arrival Rate Overlay (clean background, no overlapping text!) */}
        {evalOut.demandProfile && (
          <g clipPath="url(#diagram-plot-clip)">
            {evalOut.demandProfile.map((blk, i) => {
              const x1 = xScale(blk.tStart);
              const x2 = xScale(blk.tEnd);
              const barMaxH = (H - pad.bottom - pad.top) * 0.55;
              const barH = (blk.rate / maxDemandRate) * barMaxH;
              const yTop = H - pad.bottom - barH;
              return (
                <rect
                  key={i}
                  x={x1}
                  y={yTop}
                  width={Math.max(1, x2 - x1)}
                  height={barH}
                  fill="#e76f51"
                  opacity={0.13 + 0.16 * (blk.rate / maxDemandRate)}
                />
              );
            })}
          </g>
        )}

        {/* Upper panel station grid lines */}
        {upperStations.map((st, idx) => {
          const y = yUpper(st) ?? 0;
          const stObj = scenario.infrastructure.stations.find((s) => s.id === st);
          const special =
            (pt === "P0" && st === "S1") ||
            Boolean(stObj && (stObj.roles.includes("hub") || stObj.roles.includes("junction") || stObj.roles.includes("turnback") || stObj.roles.includes("overtaking")));
          const showText = special || idx === 0 || idx === upperStations.length - 1 || upperStations.length <= 14 || idx % 2 === 0;
          return (
            <g key={`u-${st}`}>
              <line x1={pad.left} y1={y} x2={W - pad.right} y2={y} stroke={special ? "#9fb9ab" : "#e6ece8"} strokeWidth={special ? 1.25 : 0.8} />
              {showText && (
                <text x={pad.left - 8} y={y + 3.5} textAnchor="end" fontSize={10} fontWeight={special ? 700 : 400} fill={special ? "#124f40" : "#4b6158"}>
                  {pt === "P0" ? (st === "S1" ? "站台" : st === "S0" ? "进站" : "出站") : st}
                </text>
              )}
            </g>
          );
        })}

        {/* Y-branch divider & lower panel stations (S10..S20) */}
        {isY && yLower && (
          <g>
            <line x1={pad.left} y1={splitY} x2={W - pad.right} y2={splitY} stroke="#124f40" strokeWidth={1} strokeDasharray="4 4" opacity={0.4} />
            <rect x={pad.left + 2} y={splitY - 14} width={118} height={13} rx={3} fill="#ffffff" opacity={0.88} />
            <text x={pad.left + 6} y={splitY - 4} fontSize={9.5} fontWeight={600} fill="#124f40">
              干线与主支（S0–S15）
            </text>
            <rect x={pad.left + 2} y={splitY + 2} width={96} height={13} rx={3} fill="#ffffff" opacity={0.88} />
            <text x={pad.left + 6} y={splitY + 11.5} fontSize={9.5} fontWeight={600} fill="#1d5e8a">
              辅支线（S10–S20）
            </text>
            {lowerStations.map((st, idx) => {
              const y = yLower(st) ?? 0;
              const isJ = idx === 0;
              return (
                <g key={`l-${st}`}>
                  <line x1={pad.left} y1={y} x2={W - pad.right} y2={y} stroke={isJ ? "#9fb9ab" : "#e6ece8"} strokeWidth={isJ ? 1.2 : 0.8} />
                  <text x={pad.left - 8} y={y + 3.5} textAnchor="end" fontSize={10} fontWeight={isJ ? 700 : 400} fill={isJ ? "#1d5e8a" : "#4b6158"}>
                    {st}
                  </text>
                </g>
              );
            })}
          </g>
        )}

        {/* Vertical time grid & clock-anchored labels */}
        {ticks.map((tk) => {
          const x = xScale(tk);
          return (
            <g key={tk}>
              <line x1={x} y1={pad.top} x2={x} y2={H - pad.bottom} stroke="#edf2ee" strokeWidth={0.9} />
              <text x={x} y={H - 11} textAnchor="middle" fontSize={10} fill="#4b6158" className="tabular-nums">
                {evalOut.clockBaseMinute !== undefined ? formatClockTime(tk, evalOut.clockBaseMinute) : `${tk}m`}
              </text>
            </g>
          );
        })}

        {/* P5 external feeder last-train arrival triangles on operating diagram */}
        {pt === "P5" &&
          evalOut.clockMarkers.map((mk, idx) => {
            const [hub, dirText] = mk.label.split("|");
            const y = yUpper(hub);
            if (y === undefined) return null;
            const x = xScale(mk.minuteInCycle);
            const flow = evalOut.flows[idx];
            const ok = flow?.connected ?? false;
            const col = ok ? "#15803d" : "#b91c1c";
            return (
              <g key={`feeder-${idx}`} transform={`translate(${x}, ${y})`}>
                <polygon points="0,-6 6,5 -6,5" fill={col} stroke="#ffffff" strokeWidth={1} />
                <title>{`${dirText ?? mk.label} 乘客到位 ${formatClockTime(mk.minuteInCycle, evalOut.clockBaseMinute)}（${ok ? "已接上" : "未接上"}）`}</title>
              </g>
            );
          })}

        {/* P5 curfew draggable vertical red line */}
        {pt === "P5" && draft.curfew !== undefined && (
          <g>
            <line x1={xScale(draft.curfew)} y1={pad.top} x2={xScale(draft.curfew)} y2={H - pad.bottom} stroke="#b91c1c" strokeWidth={2.2} strokeDasharray="5 3" />
            <circle
              cx={xScale(draft.curfew)}
              cy={pad.top}
              r={6.5}
              fill="#b91c1c"
              stroke="#ffffff"
              strokeWidth={2}
              className="cursor-ew-resize"
              onPointerDown={(e) => startDrag(e, "p5_curfew", draft.curfew ?? 36, "天窗截止", xScale(draft.curfew ?? 36), pad.top)}
            />
            <text x={xScale(draft.curfew) + 9} y={pad.top + 4} fontSize={10} fontWeight={700} fill="#b91c1c">
              天窗 {formatClockTime(draft.curfew, evalOut.clockBaseMinute)}
            </text>
          </g>
        )}

        {/* Clickable bottom time ruler to scrub simulation time */}
        {onSeekTime && (
          <rect
            x={pad.left}
            y={H - pad.bottom}
            width={W - pad.left - pad.right}
            height={pad.bottom}
            fill="transparent"
            className="cursor-ew-resize"
            onPointerDown={(e) => {
              const mapped = clientToSvg(e.clientX, e.clientY);
              if (!mapped) return;
              startTimeScrub(e, xScale.invert(mapped.x));
            }}
          >
            <title>点击或左右拖动时间轴查看任意时刻的运行状态</title>
          </rect>
        )}

        {/* Current simulation time vertical needle + interactive drag handle */}
        {(() => {
          const curX = xScale(Math.max(0, Math.min(maxTime, simTime)));
          return (
            <g className={onSeekTime ? "cursor-ew-resize" : "pointer-events-none"}>
              <line
                x1={curX}
                y1={pad.top}
                x2={curX}
                y2={H - pad.bottom}
                stroke="#15803d"
                strokeWidth={dragInfo?.kind === "sim_time" ? 2.4 : 1.8}
                opacity={0.78}
              />
              {onSeekTime && (
                <>
                  <rect
                    x={curX - 7}
                    y={pad.top}
                    width={14}
                    height={H - pad.top - pad.bottom}
                    fill="transparent"
                    onPointerDown={(e) => startTimeScrub(e)}
                  />
                  <g
                    transform={`translate(${curX}, ${pad.top - 2})`}
                    onPointerDown={(e) => startTimeScrub(e)}
                  >
                    <polygon points="-6,-9 6,-9 6,-2 0,3 -6,-2" fill="#15803d" stroke="#ffffff" strokeWidth={1.2} />
                    <title>左右拖动绿色时间轴标尺定位任意时刻</title>
                  </g>
                </>
              )}
            </g>
          );
        })()}

        {/* Train trajectories & explicit grab handles */}
        <g clipPath="url(#diagram-plot-clip)">
          {(() => {
            let p2SuppRendered = 0;
            return visibleRuns.map((run, idx) => {
            const st = CLASS_STYLE[run.serviceClass] ?? CLASS_STYLE.full;
            const strokeColor = run.direction === "+" ? st.color : st.colorBwd;
            const dragMeta = getRunDragMeta(run, idx);
            const isHovered = hoveredId === run.id;
            const upper = buildPanelPath(run, yUpper);
            const lower = isY && yLower ? buildPanelPath(run, yLower) : { d: "", handlePt: null, suppPt: null };
            const useLowerHandle =
              isY &&
              (run.serviceClass === "branch_shuttle" || (run.serviceClass === "branch_secondary" && run.direction === "-"));
            const handlePt = useLowerHandle ? lower.handlePt : upper.handlePt;
            const dragOpts = { depIndex: dragMeta.depIndex, patternId: dragMeta.patternId, baseArr: dragMeta.baseArr };
            const showP2Supp = pt === "P2" && upper.suppPt !== null && p2SuppRendered < 3;
            if (showP2Supp) p2SuppRendered++;

            return (
              <g key={run.id}>
                {upper.d && (
                  <path
                    d={upper.d}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={isHovered && dragMeta.ok ? 3.2 : run.direction === "+" ? 2.2 : 1.8}
                    strokeDasharray={st.dash}
                    opacity={run.direction === "+" ? 0.94 : 0.72}
                  />
                )}
                {lower.d && (
                  <path
                    d={lower.d}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={isHovered && dragMeta.ok ? 3.2 : run.direction === "+" ? 2.2 : 1.8}
                    strokeDasharray={st.dash}
                    opacity={run.direction === "+" ? 0.94 : 0.72}
                  />
                )}
                {dragMeta.ok && upper.d && (
                  <path
                    d={upper.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={11}
                    className="cursor-ew-resize"
                    onPointerEnter={() => setHoveredId(run.id)}
                    onPointerLeave={() => setHoveredId(null)}
                    onPointerDown={(e) =>
                      startDrag(e, dragMeta.kind, dragMeta.baseVal, dragMeta.label, handlePt?.x ?? xScale(0), handlePt?.y ?? pad.top, dragOpts)
                    }
                  />
                )}
                {dragMeta.ok && lower.d && (
                  <path
                    d={lower.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={11}
                    className="cursor-ew-resize"
                    onPointerEnter={() => setHoveredId(run.id)}
                    onPointerLeave={() => setHoveredId(null)}
                    onPointerDown={(e) =>
                      startDrag(e, dragMeta.kind, dragMeta.baseVal, dragMeta.label, handlePt?.x ?? xScale(0), handlePt?.y ?? splitY, dragOpts)
                    }
                  />
                )}
                {dragMeta.ok && handlePt && (
                  <g
                    className="cursor-ew-resize"
                    onPointerEnter={() => setHoveredId(run.id)}
                    onPointerLeave={() => setHoveredId(null)}
                    onPointerDown={(e) => startDrag(e, dragMeta.kind, dragMeta.baseVal, dragMeta.label, handlePt.x, handlePt.y, dragOpts)}
                  >
                    <circle cx={handlePt.x} cy={handlePt.y} r={isHovered ? 8 : 5.8} fill={strokeColor} stroke="#ffffff" strokeWidth={2} />
                    <circle cx={handlePt.x} cy={handlePt.y} r={2} fill="#ffffff" />
                  </g>
                )}
                {/* P2 direct run-supplement diamond handle at S7 on visible forward runs */}
                {showP2Supp && upper.suppPt && (
                  <g
                    className="cursor-ew-resize"
                    transform={`translate(${upper.suppPt.x}, ${upper.suppPt.y})`}
                    onPointerDown={(e) =>
                      startDrag(
                        e,
                        "p2_supp",
                        draft.runSupplements?.["S3-S4"] ?? 0,
                        "运行附加时分",
                        upper.suppPt!.x,
                        upper.suppPt!.y,
                      )
                    }
                  >
                    <polygon points="0,-6 6,0 0,6 -6,0" fill="#d97706" stroke="#ffffff" strokeWidth={1.6} />
                    <title>左右拖动橙色菱形调整 S3–S7 枢纽间运行附加时分 (0–1 min)</title>
                  </g>
                )}
              </g>
            );
          });
          })()}

          {/* Stage 4.5 Diff Reference Variant Layer (slate dashed, non-interactive) */}
          {diffRefRuns &&
            diffRefRuns
              .filter((r) => activeDirFilter === "both" || r.direction === activeDirFilter)
              .map((run) => {
                const up = buildPanelPath(run, yUpper);
                const lo = yLower ? buildPanelPath(run, yLower) : { d: "" };
                return (
                  <g key={`diff_${run.id}`} className="pointer-events-none">
                    {up.d && <path d={up.d} fill="none" stroke="#64748b" strokeWidth={1.6} strokeDasharray="6 3" opacity={0.5} />}
                    {lo.d && <path d={lo.d} fill="none" stroke="#64748b" strokeWidth={1.6} strokeDasharray="6 3" opacity={0.5} />}
                  </g>
                );
              })}

          {/* Stage 4.5 Candidate / Alignment Ghost Overlay Layer (steel-blue dotted + hollow markers) */}
          {ghostRuns &&
            ghostRuns
              .filter((r) => activeDirFilter === "both" || r.direction === activeDirFilter)
              .map((run) => {
                const up = buildPanelPath(run, yUpper);
                const lo = yLower ? buildPanelPath(run, yLower) : { d: "", handlePt: null };
                const hp = up.handlePt ?? lo.handlePt;
                return (
                  <g key={`ghost_${run.id}`} className="pointer-events-none">
                    {up.d && <path d={up.d} fill="none" stroke="#1d5e8a" strokeWidth={2.0} strokeDasharray="3 3" opacity={0.52} />}
                    {lo.d && <path d={lo.d} fill="none" stroke="#1d5e8a" strokeWidth={2.0} strokeDasharray="3 3" opacity={0.52} />}
                    {hp && <circle cx={hp.x} cy={hp.y} r={4.2} fill="#ffffff" stroke="#1d5e8a" strokeWidth={1.8} opacity={0.85} />}
                  </g>
                );
              })}

          {/* Stage 4.5 Audit Diagnostics Jump Crosshair (static, prefers-reduced-motion compliant) */}
          {focusedCoord && (() => {
            const fy = yUpper(focusedCoord.station) ?? yLower?.(focusedCoord.station);
            const fx = xScale(Math.max(0, Math.min(maxTime, focusedCoord.timeMin)));
            if (fy === undefined) return null;
            return (
              <g className="pointer-events-none">
                <rect x={pad.left} y={fy - 8} width={W - pad.left - pad.right} height={16} fill="#fef2f2" opacity={0.72} />
                <line x1={fx} y1={pad.top} x2={fx} y2={H - pad.bottom} stroke="#b91c1c" strokeWidth={1.4} strokeDasharray="4 3" />
                <circle cx={fx} cy={fy} r={6.5} fill="none" stroke="#b91c1c" strokeWidth={2} />
                <rect x={Math.min(W - 140, fx + 8)} y={Math.max(pad.top, fy - 18)} width={132} height={18} rx={3} fill="#b91c1c" />
                <text x={Math.min(W - 134, fx + 14)} y={Math.max(pad.top + 12, fy - 6)} fontSize={9.5} fontWeight={600} fill="#ffffff">
                  {focusedCoord.station} · {focusedCoord.label.slice(0, 14)}
                </text>
              </g>
            );
          })()}
        </g>

        {/* Live floating value pill while dragging */}
        {dragInfo && Number.isFinite(dragInfo.anchorX) && Number.isFinite(dragInfo.anchorY) && Number.isFinite(dragInfo.liveVal) && (
          <g transform={`translate(${Math.min(W - 140, Math.max(70, dragInfo.anchorX))}, ${Math.max(26, dragInfo.anchorY - 16)})`}>
            <rect x={-62} y={-14} width={124} height={22} rx={6} fill="#12372e" opacity={0.94} />
            <text x={0} y={1} textAnchor="middle" fontSize={10.5} fontWeight={600} fill="#ffffff" className="tabular-nums">
              {dragInfo.label}{" "}
              {evalOut.clockBaseMinute !== undefined && dragInfo.kind.startsWith("p5_")
                ? formatClockTime(dragInfo.liveVal, evalOut.clockBaseMinute)
                : `${dragInfo.liveVal.toFixed(2)}m`}
            </text>
          </g>
        )}
      </svg>
      </div>
    </div>
  );
};
