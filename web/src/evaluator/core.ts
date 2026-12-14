import type {
  ClockMarker,
  DraftControls,
  EvalOutput,
  FlowWaitRow,
  GroupBreakdownRow,
  HeadwayStripSegment,
  OperatingScenario,
  ServicePatternSpec,
  TimeLike,
  TrainRunLine,
} from "./types";

const EPS = 1e-10;

export function parseTime(v: TimeLike | undefined | null, fallback = 0): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v === "number") return Number.isFinite(v) ? v : fallback;
  if (typeof v !== "string") return fallback;
  const s = v.trim();
  if (!s) return fallback;
  if (s.includes("/")) {
    const parts = s.split("/");
    if (parts.length !== 2) return fallback;
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return fallback;
    const out = num / den;
    return Number.isFinite(out) ? out : fallback;
  }
  const parsed = Number(s);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function buildP3CoreUniformPlan(
  scenario: OperatingScenario,
  cyclePeriod: number,
  seq: ("full" | "short")[],
  shortPatternId?: string | null,
  shortShift = 0,
  layoverFullEnd?: number,
): { depsF: number[]; depsS: number[]; idealShortLayover: number; kFull: number; kShort: number } {
  const fullPat = scenario.service_plan.patterns.find((p) => p.service_class === "full") ?? scenario.service_plan.patterns[0];
  const shortPat = shortPatternId
    ? scenario.service_plan.patterns.find((p) => p.id === shortPatternId)
    : scenario.service_plan.patterns.find((p) => p.service_class === "short_turn");
  const kinF = computePatternKinematics(scenario, fullPat, {}, undefined, layoverFullEnd);
  const m = Math.max(1, seq.length);
  const slotStep = cyclePeriod / m;
  const fAtStart = shortPat ? (kinF.fwd.find((c) => c.station === shortPat.stops[0])?.departure ?? 0) : 0;
  const depsF: number[] = [];
  const depsS: number[] = [];
  const fullSlots = new Set<number>();
  const shortSlots: number[] = [];
  for (let i = 0; i < seq.length; i++) {
    if (seq[i] === "full") {
      depsF.push(posMod(i * slotStep, cyclePeriod));
      fullSlots.add(i);
    } else if (shortPat) {
      depsS.push(posMod(fAtStart + i * slotStep + shortShift, cyclePeriod));
      shortSlots.push(i);
    }
  }
  let idealShortLayover = 4;
  if (shortPat && shortSlots.length > 0) {
    const kinS = computePatternKinematics(scenario, shortPat);
    const stEnd = scenario.infrastructure.stations.find((s) => s.id === shortPat.stops[shortPat.stops.length - 1]);
    const minTb = parseTime(stEnd?.min_turnback, 3) || 3;
    const fBwdAtEnd = kinF.bwd.find((c) => c.station === shortPat.stops[shortPat.stops.length - 1])?.departure ?? 0;
    const cFullBwd = kinF.fwdTotal + kinF.layoverEnd + fBwdAtEnd;
    const cShortBwd0 = fAtStart + shortShift + kinS.fwdTotal + minTb;
    const validShifts: number[] = [];
    for (let k = 0; k < m; k++) {
      if (shortSlots.every((s) => !fullSlots.has((s + k) % m))) validShifts.push(k);
    }
    if (validShifts.length === 0) validShifts.push(0);
    const cands = validShifts.map((k) => minTb + posMod(cFullBwd + k * slotStep - cShortBwd0, cyclePeriod));
    idealShortLayover = Math.min(...cands);
  }
  return { depsF, depsS, idealShortLayover, kFull: depsF.length, kShort: depsS.length };
}

export function getP2LayoverBounds(scenario: OperatingScenario, headway?: number) {
  const terminusId = scenario.service_plan.patterns[0]?.stops.at(-1);
  const terminus = scenario.infrastructure.stations.find((station) => station.id === terminusId);
  const min = parseTime(terminus?.min_turnback, 3) || 3;
  const h = headway ?? parseTime(scenario.service_plan.periodic_structure?.cycle_headway, 10);
  return { min, max: min + h };
}

export function getP5DepartureBounds(scenario: OperatingScenario) {
  const ap = scenario.timetable.aperiodic ?? {};
  const earlier = parseTime(ap.max_earlier_shift, 5);
  const later = parseTime(ap.max_later_shift, 15);
  const baselineFwd = parseTime(scenario.optimization.baseline?.dep_fwd ?? ap.baseline_dep_fwd);
  const baselineBwd = parseTime(scenario.optimization.baseline?.dep_bwd ?? ap.baseline_dep_bwd);
  const fwd = { baseline: baselineFwd, min: baselineFwd - earlier, max: baselineFwd + later };
  const bwd = { baseline: baselineBwd, min: baselineBwd - earlier, max: baselineBwd + later };
  const min = Math.max(fwd.min, bwd.min);
  const max = Math.min(fwd.max, bwd.max);
  return { fwd, bwd, shared: min <= max ? { min, max } : undefined };
}

const VALID_PROBLEM_TYPES = new Set(["P0", "P1", "P2", "P3", "P4", "P5", "P6", "P7"]);

/** Strictly validate an imported JSON payload (supports either raw OperatingScenario or { scenario, draft }). */
export function validateImportedPayload(
  raw: unknown,
): { ok: true; scenario: OperatingScenario; draft?: DraftControls } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "JSON 顶层必须是对象（支持场景文件或含 scenario/draft 的导出包）" };
  }
  const obj = raw as Record<string, unknown>;
  const scenRaw = obj.scenario && typeof obj.scenario === "object" ? obj.scenario : raw;
  const draftRaw = obj.scenario && obj.draft && typeof obj.draft === "object" ? (obj.draft as DraftControls) : undefined;
  const s = scenRaw as Partial<OperatingScenario>;

  if (!s.meta || typeof s.meta !== "object") return { ok: false, error: "缺少 meta 字段" };
  if (typeof s.meta.id !== "string" || !s.meta.id.trim()) return { ok: false, error: "缺少有效的 meta.id" };
  if (!VALID_PROBLEM_TYPES.has(String(s.meta.problem_type))) {
    return { ok: false, error: `不支持的问题类型：${String(s.meta.problem_type)}（仅支持 P0–P7）` };
  }
  if (!s.infrastructure || !Array.isArray(s.infrastructure.stations) || s.infrastructure.stations.length === 0) {
    return { ok: false, error: "infrastructure.stations 必须为非空数组" };
  }
  if (s.infrastructure.stations.length > 60) {
    return { ok: false, error: `站点数量 ${s.infrastructure.stations.length} 超过安全上限 60` };
  }
  const stIds = new Set<string>();
  for (const st of s.infrastructure.stations) {
    if (!st || typeof st.id !== "string" || !st.id.trim()) return { ok: false, error: "存在无效站点 id" };
    stIds.add(st.id);
    if (st.min_dwell !== undefined && parseTime(st.min_dwell, -1) < 0) return { ok: false, error: `站点 ${st.id} min_dwell 非法` };
    if (st.min_turnback !== undefined && parseTime(st.min_turnback, -1) < 0) return { ok: false, error: `站点 ${st.id} min_turnback 非法` };
  }
  if (s.infrastructure.segments !== undefined && (!Array.isArray(s.infrastructure.segments) || s.infrastructure.segments.length > 120)) {
    return { ok: false, error: "infrastructure.segments 必须为数组且长度不超过 120" };
  }
  const normalizedSegments = Array.isArray(s.infrastructure.segments) ? s.infrastructure.segments : [];
  if (normalizedSegments.length === 0 && s.infrastructure.topology_type !== "single_station") {
    return { ok: false, error: "非单站场景的 infrastructure.segments 不能为空" };
  }
  for (const seg of normalizedSegments) {
    if (!seg || !stIds.has(seg.from) || !stIds.has(seg.to)) {
      return { ok: false, error: `区间 ${seg?.from ?? "?"}-${seg?.to ?? "?"} 引用了不存在的站点` };
    }
    const rf = parseTime(seg.min_run_fwd, -1);
    if (!(rf > 0)) return { ok: false, error: `区间 ${seg.from}-${seg.to} min_run_fwd 必须为正数` };
    if (seg.min_run_bwd !== undefined && !(parseTime(seg.min_run_bwd, -1) > 0)) {
      return { ok: false, error: `区间 ${seg.from}-${seg.to} min_run_bwd 必须为正数` };
    }
  }
  if (!s.service_plan || !Array.isArray(s.service_plan.patterns) || s.service_plan.patterns.length === 0 || s.service_plan.patterns.length > 20) {
    return { ok: false, error: "service_plan.patterns 必须包含 1–20 条交路" };
  }
  for (const pat of s.service_plan.patterns) {
    if (!pat || !Array.isArray(pat.stops) || pat.stops.length === 0) {
      return { ok: false, error: `交路 ${pat?.id ?? "?"} 停站列表为空` };
    }
    for (const stopId of pat.stops) {
      if (!stIds.has(stopId)) return { ok: false, error: `交路 ${pat.id} 引用了未知站点 ${stopId}` };
    }
  }
  if (!s.timetable || typeof s.timetable !== "object") return { ok: false, error: "缺少 timetable 字段" };
  if (!s.demand || typeof s.demand !== "object") return { ok: false, error: "缺少 demand 字段" };
  if (!s.optimization || typeof s.optimization !== "object") return { ok: false, error: "缺少 optimization 字段" };

  if (draftRaw) {
    const checkFiniteRange = (v: unknown, name: string, lo: number, hi: number): string | null => {
      if (v === undefined) return null;
      if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) {
        return `draft.${name} 必须为 ${lo}–${hi} 之间的有限数值`;
      }
      return null;
    };
    const scalarChecks = [
      checkFiniteRange(draftRaw.cyclePeriod, "cyclePeriod", 1, 240),
      checkFiniteRange(draftRaw.mainHeadway, "mainHeadway", 1, 120),
      checkFiniteRange(draftRaw.mainPhase, "mainPhase", 0, 120),
      checkFiniteRange(draftRaw.layoverEnd, "layoverEnd", 0, 60),
      checkFiniteRange(draftRaw.layoverFullEnd, "layoverFullEnd", 0, 60),
      checkFiniteRange(draftRaw.layoverShortEnd, "layoverShortEnd", 0, 60),
      checkFiniteRange(draftRaw.kFull, "kFull", 0, 60),
      checkFiniteRange(draftRaw.kShort, "kShort", 0, 60),
      checkFiniteRange(draftRaw.kExpress, "kExpress", 0, 60),
      checkFiniteRange(draftRaw.kLocal, "kLocal", 0, 60),
      checkFiniteRange(draftRaw.offsetShort, "offsetShort", 0, 240),
      checkFiniteRange(draftRaw.expressOffset, "expressOffset", 0, 240),
      checkFiniteRange(draftRaw.depFwd, "depFwd", -30, 120),
      checkFiniteRange(draftRaw.depBwd, "depBwd", -30, 120),
      checkFiniteRange(draftRaw.curfew, "curfew", 5, 180),
      checkFiniteRange(draftRaw.plannedPhase, "plannedPhase", 0, 120),
      checkFiniteRange(draftRaw.holdCap, "holdCap", 0, 60),
      checkFiniteRange(draftRaw.maxLocalWait, "maxLocalWait", 1, 120),
      checkFiniteRange(draftRaw.fleetMaxOverride, "fleetMaxOverride", 1, 200),
      checkFiniteRange(draftRaw.maxTphLimit, "maxTphLimit", 1, 120),
      checkFiniteRange(draftRaw.p7ExpTurnbackExtra, "p7ExpTurnbackExtra", 0, 60),
      checkFiniteRange(draftRaw.p7LocTurnbackExtra, "p7LocTurnbackExtra", 0, 60),
    ];
    for (const err of scalarChecks) {
      if (err) return { ok: false, error: err };
    }
    if (draftRaw.departures && (!Array.isArray(draftRaw.departures) || draftRaw.departures.length > 120 || draftRaw.departures.some((x) => typeof x !== "number" || !Number.isFinite(x)))) {
      return { ok: false, error: "draft.departures 格式无效或班次超过 120" };
    }
    if (draftRaw.localDepartures && (!Array.isArray(draftRaw.localDepartures) || draftRaw.localDepartures.length > 60 || draftRaw.localDepartures.some((x) => typeof x !== "number" || !Number.isFinite(x)))) {
      return { ok: false, error: "draft.localDepartures 格式无效或超过 60 班" };
    }
    if (draftRaw.p4PatternTrips) {
      let totP4 = 0;
      for (const [k, cnt] of Object.entries(draftRaw.p4PatternTrips)) {
        if (typeof cnt !== "number" || !Number.isFinite(cnt) || cnt < 0 || cnt > 40) {
          return { ok: false, error: `draft.p4PatternTrips[${k}] 超出 0–40 范围` };
        }
        totP4 += cnt;
      }
      if (totP4 > 120) return { ok: false, error: "draft.p4PatternTrips 总班次超过 120 上限" };
    }
  }

  const normalizedScenario: OperatingScenario = {
    ...(s as OperatingScenario),
    infrastructure: {
      ...s.infrastructure,
      segments: normalizedSegments,
    },
  };
  return { ok: true, scenario: normalizedScenario, draft: draftRaw };
}

function intGcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/** Exact GCD on 1/120-min (0.5 s) rational clock grid, matching Python Fraction gcd for all planning times. */
export function fracGcd(a: number, b: number): number {
  const scale = 120;
  return intGcd(a * scale, b * scale) / scale;
}

export function posMod(x: number, m: number): number {
  if (m <= 0) return 0;
  const r = ((x % m) + m) % m;
  return Math.abs(r - m) < 1e-11 ? 0 : r;
}

/** Format relative simulation minutes as real HH:MM clock time when clockBaseMinute is provided. */
export function formatClockTime(minutes: number, clockBaseMinute?: number, showSeconds = false): string {
  if (clockBaseMinute === undefined) return `${minutes.toFixed(1)}m`;
  const totalMin = clockBaseMinute + minutes;
  const wrapped = ((totalMin % 1440) + 1440) % 1440;
  const hh = Math.floor(wrapped / 60);
  const mm = Math.floor(wrapped % 60);
  const ss = Math.round((wrapped - Math.floor(wrapped)) * 60);
  const hStr = String(hh).padStart(2, "0");
  const mStr = String(mm).padStart(2, "0");
  if (showSeconds && ss > 0 && ss < 60) {
    return `${hStr}:${mStr}:${String(ss).padStart(2, "0")}`;
  }
  return `${hStr}:${mStr}`;
}

/** Auto-interleave P4 trunk pattern departures using Bjorklund/largest-remainder spacing so patterns never collapse at 0m. */
export function autoStaggerP4Departures(
  scenario: OperatingScenario,
  T: number,
  tripsMap: Record<string, number>,
): Record<string, number[]> {
  const patMap = new Map(scenario.service_plan.patterns.map((p) => [p.id, p]));
  const trunkOrder = ["branch_primary", "trunk_core_short", "branch_secondary", "junction_turnback"];
  const trunkItems: { pid: string; pat: ServicePatternSpec; cnt: number }[] = [];
  for (const cls of trunkOrder) {
    for (const [pid, cnt] of Object.entries(tripsMap)) {
      if (cnt <= 0) continue;
      const p = patMap.get(pid);
      if (p && p.service_class === cls) trunkItems.push({ pid, pat: p, cnt });
    }
  }
  const out: Record<string, number[]> = {};
  const totalTrunk = trunkItems.reduce((s, x) => s + x.cnt, 0);
  if (totalTrunk > 0) {
    const rem: Record<string, number> = Object.fromEntries(trunkItems.map((x) => [x.pid, 0]));
    const seq: string[] = [];
    for (let i = 0; i < totalTrunk; i++) {
      let bestPid = trunkItems[0].pid;
      let bestVal = -1;
      for (const it of trunkItems) {
        rem[it.pid] += it.cnt;
        if (rem[it.pid] > bestVal) {
          bestVal = rem[it.pid];
          bestPid = it.pid;
        }
      }
      rem[bestPid] -= totalTrunk;
      seq.push(bestPid);
    }
    const primaryPat = scenario.service_plan.patterns.find((p) => p.service_class === "branch_primary");
    const kinRef = primaryPat ? computePatternKinematics(scenario, primaryPat) : null;
    const tbSt = scenario.infrastructure.stations.find((s) => s.roles.includes("turnback") && !s.roles.includes("junction"))?.id;
    const s4Shift = kinRef && tbSt ? kinRef.fwd.find((c) => c.station === tbSt)?.departure ?? 0 : 0;

    seq.forEach((pid, idx) => {
      const slot = (idx * T) / totalTrunk;
      const pat = patMap.get(pid)!;
      const dep = pat.stops[0] === tbSt ? posMod(slot + s4Shift, T) : posMod(slot, T);
      out[pid] = [...(out[pid] ?? []), Math.round(dep * 4) / 4];
    });
  }
  // Independent shuttle departures aligned with junction arrival
  for (const [pid, cnt] of Object.entries(tripsMap)) {
    if (cnt <= 0) continue;
    const p = patMap.get(pid);
    if (p && p.service_class === "branch_shuttle") {
      out[pid] = Array.from({ length: cnt }, (_, i) => Math.round(posMod((i * T) / cnt + 1, T) * 4) / 4);
    }
  }
  return out;
}

/** Pick a collision-free return layover for P4 branch_secondary (and trunk_core_short if needed) when counts/cycle change. */
export function autoChooseP4Layovers(
  scenario: OperatingScenario,
  T: number,
  tripsMap: Record<string, number>,
  depsMap: Record<string, number[]>,
  curLayovers: Record<string, number>,
): Record<string, number> {
  const patMap = new Map(scenario.service_plan.patterns.map((p) => [p.id, p]));
  const junction = scenario.infrastructure.stations.find((s) => s.roles.includes("junction"))?.id ?? "S10";
  const evalMinBwdGap = (lays: Record<string, number>) => {
    const arrs: number[] = [];
    for (const [pid, cnt] of Object.entries(tripsMap)) {
      if (cnt <= 0) continue;
      const pat = patMap.get(pid);
      if (!pat || pat.service_class === "branch_shuttle" || !pat.stops.includes(junction)) continue;
      const kin = computePatternKinematics(scenario, pat, {}, undefined, lays[pat.service_class]);
      const deps = depsMap[pid] ?? [];
      for (const d of deps) {
        arrs.push(posMod(stationTimes(kin, junction, d).bwd.arrival, T));
      }
    }
    if (arrs.length < 2) return T;
    return Math.min(...cyclicGaps(T, arrs));
  };
  let best = { ...curLayovers };
  let bestGap = evalMinBwdGap(best);
  if (bestGap >= 2 - EPS) return best;
  for (let lb2 = 2.5; lb2 <= 10.5; lb2 += 0.5) {
    for (let lcs = 2.5; lcs <= 8.5; lcs += 1.0) {
      const cand = { ...curLayovers, branch_secondary: lb2, trunk_core_short: lcs };
      const g = evalMinBwdGap(cand);
      if (g > bestGap + 1e-6) {
        bestGap = g;
        best = cand;
        if (bestGap >= 2.5) return best;
      }
    }
  }
  return best;
}

export interface StationOffset {
  station: string;
  arrival: number;
  departure: number;
}

export interface PatternKinematics {
  patternId: string;
  stops: string[];
  fwd: StationOffset[];
  bwd: StationOffset[];
  fwdTotal: number;
  bwdTotal: number;
  layoverEnd: number;
  layoverStart: number;
  turnaround: number;
}

export function computePatternKinematics(
  scenario: OperatingScenario,
  pattern: ServicePatternSpec,
  runSupplements: Record<string, number> = {},
  layoverStart?: number,
  layoverEnd?: number,
): PatternKinematics {
  const stMap = new Map(scenario.infrastructure.stations.map((s) => [s.id, s]));
  const segMap = new Map<string, { run: number }>();
  for (const seg of scenario.infrastructure.segments) {
    segMap.set(`${seg.from}-${seg.to}`, { run: parseTime(seg.min_run_fwd) });
    segMap.set(`${seg.to}-${seg.from}`, { run: parseTime(seg.min_run_bwd ?? seg.min_run_fwd) });
  }

  const stops = pattern.stops;
  if (stops.length < 2) {
    const only = stops.length === 1 ? [{ station: stops[0], arrival: 0, departure: 0 }] : [];
    return { patternId: pattern.id, stops, fwd: only, bwd: only, fwdTotal: 0, bwdTotal: 0, layoverEnd: 0, layoverStart: 0, turnaround: 0 };
  }

  const fwd: StationOffset[] = [{ station: stops[0], arrival: 0, departure: 0 }];
  let t = 0;
  for (let i = 0; i < stops.length - 1; i++) {
    const u = stops[i];
    const v = stops[i + 1];
    const base = segMap.get(`${u}-${v}`)?.run ?? 2;
    const supp = runSupplements[`${u}-${v}`] ?? 0;
    t += base + supp;
    const dwell = i + 1 === stops.length - 1 ? 0 : parseTime(stMap.get(v)?.min_dwell, 0.5);
    fwd.push({ station: v, arrival: t, departure: t + dwell });
    t += dwell;
  }
  const fwdTotal = fwd[fwd.length - 1].arrival;

  const rev = [...stops].reverse();
  const bwd: StationOffset[] = [{ station: rev[0], arrival: 0, departure: 0 }];
  t = 0;
  for (let i = 0; i < rev.length - 1; i++) {
    const u = rev[i];
    const v = rev[i + 1];
    const base = segMap.get(`${u}-${v}`)?.run ?? 2;
    const supp = runSupplements[`${u}-${v}`] ?? 0;
    t += base + supp;
    const dwell = i + 1 === rev.length - 1 ? 0 : parseTime(stMap.get(v)?.min_dwell, 0.5);
    bwd.push({ station: v, arrival: t, departure: t + dwell });
    t += dwell;
  }
  const bwdTotal = bwd[bwd.length - 1].arrival;

  const minEnd = parseTime(stMap.get(stops[stops.length - 1])?.min_turnback, 3);
  const minStart = parseTime(stMap.get(stops[0])?.min_turnback, 3);
  const lEnd = layoverEnd ?? minEnd;
  const lStart = layoverStart ?? minStart;
  return {
    patternId: pattern.id,
    stops,
    fwd,
    bwd,
    fwdTotal,
    bwdTotal,
    layoverEnd: lEnd,
    layoverStart: lStart,
    turnaround: fwdTotal + lEnd + bwdTotal + lStart,
  };
}

function stationTimes(kin: PatternKinematics, station: string, fwdOriginDep: number): { fwd: StationOffset; bwd: StationOffset } {
  const fc = kin.fwd.find((c) => c.station === station)!;
  const bc = kin.bwd.find((c) => c.station === station)!;
  const bwdOrigin = fwdOriginDep + kin.fwdTotal + kin.layoverEnd;
  return {
    fwd: { station, arrival: fwdOriginDep + fc.arrival, departure: fwdOriginDep + fc.departure },
    bwd: { station, arrival: bwdOrigin + bc.arrival, departure: bwdOrigin + bc.departure },
  };
}

export function exactPeriodicPooledFleet(cyclePeriod: number, trips: [number, number][]): number {
  if (trips.length === 0) return 0;
  const T = cyclePeriod;
  let baseWraps = 0;
  const events: [number, number][] = [];
  for (const [dep, dur] of trips) {
    if (dur <= EPS) continue;
    const full = Math.floor((dur + EPS) / T);
    const rem = Math.max(0, dur - full * T);
    baseWraps += full;
    if (rem <= EPS) continue;
    const a = posMod(dep, T);
    const b = a + rem;
    if (b <= T + EPS) {
      events.push([a, +1]);
      events.push([Math.min(T, b), -1]);
    } else {
      baseWraps += 1;
      events.push([b - T, -1]);
      events.push([a, +1]);
    }
  }
  if (events.length === 0) return baseWraps;
  events.sort((x, y) => (Math.abs(x[0] - y[0]) > 1e-9 ? x[0] - y[0] : x[1] - y[1]));
  let cur = baseWraps;
  let peak = cur;
  let i = 0;
  while (i < events.length) {
    const tv = events[i][0];
    while (i < events.length && Math.abs(events[i][0] - tv) <= 1e-9) {
      cur += events[i][1];
      i++;
    }
    if (cur > peak) peak = cur;
  }
  return peak;
}

export function exactTwoLineTransferWait(
  arrH: number,
  arrOff: number,
  depH: number,
  depOff: number,
  walk: number,
): { meanWait: number; maxWait: number; p90Wait: number } {
  const g = fracGcd(arrH, depH);
  const u = posMod(depOff - arrOff - walk, g);
  const steps = Math.max(1, Math.round(depH / g));
  const meanWait = u + (depH - g) / 2;
  const maxWait = u + depH - g;
  const ceilIdx = Math.max(0, Math.min(steps - 1, Math.floor((9 * steps + 9) / 10) - 1));
  const p90Wait = u + ceilIdx * g;
  return { meanWait, maxWait, p90Wait };
}

export function cyclicGaps(cyclePeriod: number, departures: number[]): number[] {
  if (departures.length === 0) return [];
  const norm = departures.map((d) => posMod(d, cyclePeriod)).sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 0; i < norm.length - 1; i++) gaps.push(norm[i + 1] - norm[i]);
  gaps.push(norm[0] + cyclePeriod - norm[norm.length - 1]);
  return gaps;
}

export function evaluateHeadwayStats(
  cyclePeriod: number,
  departures: number[],
  arrivalMode: "uniform" | "mixture" = "uniform",
  awareShare = 0.5,
  awareLead = 1.5,
): { gaps: number[]; meanWait: number; cv: number; p90Wait: number; maxWait: number } {
  const gaps = cyclicGaps(cyclePeriod, departures);
  if (gaps.length === 0) return { gaps: [], meanWait: 0, cv: 0, p90Wait: 0, maxWait: 0 };
  const m = gaps.length;
  const meanH = cyclePeriod / m;
  const sumSq = gaps.reduce((acc, g) => acc + g * g, 0);
  const meanUnif = sumSq / (2 * cyclePeriod);
  const varH = gaps.reduce((acc, g) => acc + (g - meanH) ** 2, 0) / m;
  const cv = meanH > 0 ? Math.sqrt(varH) / meanH : 0;

  // Exact analytical P90
  const sorted = [...gaps].sort((a, b) => a - b);
  let target = 0.9 * cyclePeriod;
  let cum = 0;
  let prev = 0;
  let p90 = sorted[sorted.length - 1];
  for (let idx = 0; idx < sorted.length; idx++) {
    const active = sorted.length - idx;
    const delta = sorted[idx] - prev;
    const area = delta * active;
    if (cum + area >= target - 1e-11) {
      p90 = prev + (target - cum) / active;
      break;
    }
    cum += area;
    prev = sorted[idx];
  }

  let meanEff = meanUnif;
  if (arrivalMode === "mixture" && awareShare > 0) {
    const awareW = gaps.reduce((acc, g) => acc + g * Math.min(awareLead, g / 2), 0) / cyclePeriod;
    meanEff = (1 - awareShare) * meanUnif + awareShare * awareW;
  }
  return { gaps, meanWait: meanEff, cv, p90Wait: p90, maxWait: sorted[sorted.length - 1] };
}

interface ServiceOpt {
  dep: number;
  fixedCost: number;
  isTransfer: boolean;
  ride: number;
  transferWait: number;
}

function evalOdChoice(
  T: number,
  direct: ServiceOpt[],
  transfer: ServiceOpt[],
  wWait: number,
  arrivalMode: "uniform" | "mixture",
  allowTransfer: boolean,
): { gen: number; wait: number; ride: number; xferShare: number } {
  const qAware = arrivalMode === "mixture" ? 0.5 : 0;
  const lead = 1.5;

  const evalFirst = (opts: ServiceOpt[]) => {
    const ordered = [...opts].sort((a, b) => posMod(a.dep, T) - posMod(b.dep, T));
    const n = ordered.length;
    let tGen = 0;
    let tWait = 0;
    let tRide = 0;
    let tXfer = 0;
    for (let i = 0; i < n; i++) {
      const prev = posMod(ordered[(i - 1 + n) % n].dep, T);
      const cur = posMod(ordered[i].dep, T);
      let gap = posMod(cur - prev, T);
      if (gap <= EPS && n === 1) gap = T;
      if (gap <= EPS) continue;
      const opt = ordered[i];
      const wEff = (1 - qAware) * (gap / 2) + qAware * Math.min(lead, gap / 2);
      tGen += gap * (wWait * wEff + opt.fixedCost);
      tWait += gap * (wEff + opt.transferWait);
      tRide += gap * opt.ride;
      if (opt.isTransfer) tXfer += gap;
    }
    return { gen: tGen / T, wait: tWait / T, ride: tRide / T, xferShare: tXfer / T };
  };

  const base = direct.length > 0 ? evalFirst(direct) : evalFirst(transfer);
  if (!allowTransfer || direct.length === 0 || transfer.length === 0) return base;

  const combined = [...direct, ...transfer];
  const pts = Array.from(new Set(combined.map((o) => Math.round(posMod(o.dep, T) * 1e6) / 1e6))).sort((a, b) => a - b);
  let tGen = 0;
  let tWait = 0;
  let tRide = 0;
  let tXfer = 0;
  for (let idx = 0; idx < pts.length; idx++) {
    const ta = pts[idx];
    const tb = idx + 1 < pts.length ? pts[idx + 1] : pts[0] + T;
    const gap = tb - ta;
    if (gap <= EPS) continue;
    const tMid = (ta + tb) / 2;
    let best = combined[0];
    let bestScore = Infinity;
    for (const o of combined) {
      const sc = wWait * posMod(o.dep - tMid, T) + o.fixedCost;
      if (sc < bestScore - 1e-11 || (Math.abs(sc - bestScore) <= 1e-11 && best.isTransfer && !o.isTransfer)) {
        bestScore = sc;
        best = o;
      }
    }
    let wLeft = posMod(best.dep - ta, T);
    if (wLeft <= EPS) wLeft = T;
    const wUnif = (wLeft + (wLeft - gap)) / 2;
    const wEff = (1 - qAware) * wUnif + qAware * Math.min(lead, wUnif);
    tGen += gap * (wWait * wEff + best.fixedCost);
    tWait += gap * (wEff + best.transferWait);
    tRide += gap * best.ride;
    if (best.isTransfer) tXfer += gap;
  }
  return { gen: tGen / T, wait: tWait / T, ride: tRide / T, xferShare: tXfer / T };
}

function intervalWait(blocks: { ts: number; te: number; rate: number }[], a: number, b: number): [number, number] {
  if (b <= a) return [0, 0];
  let w = 0;
  let q = 0;
  for (const blk of blocks) {
    const lo = Math.max(a, blk.ts);
    const hi = Math.min(b, blk.te);
    if (hi > lo) {
      const cnt = blk.rate * (hi - lo);
      w += cnt * (b - (lo + hi) / 2);
      q += cnt;
    }
  }
  return [w, q];
}

function fifoFleet(departures: number[], turnaround: number): number {
  const ordered = [...departures].sort((a, b) => a - b);
  let peak = 0;
  let left = 0;
  for (let r = 0; r < ordered.length; r++) {
    while (ordered[left] <= ordered[r] - turnaround + 1e-9) left++;
    peak = Math.max(peak, r - left + 1);
  }
  return peak;
}

export function defaultDraftFromBundle(
  scenario: OperatingScenario,
  source: Record<string, any>,
): DraftControls {
  const pt = scenario.meta.problem_type;
  const base: DraftControls = {
    arrivalMode: scenario.behavior?.arrival?.mode ?? "uniform",
    allowBranchTransfer: scenario.behavior?.choice?.allow_branch_transfer ?? false,
    sharedPool: scenario.service_plan.fleet?.shared_pool ?? false,
  };
  if (pt === "P0" || pt === "P1") {
    const horizon = parseTime(scenario.meta.horizon, 90);
    if (Array.isArray(source.departures) && source.departures.length > 0) {
      base.departures = source.departures.map((d: any) => parseTime(d, horizon));
    } else {
      const k = Math.max(1, Math.min(120, Math.round(Number(source.trips ?? Math.round(horizon / Math.max(1, parseTime(source.headway, 6)))))));
      base.departures = Array.from({ length: k }, (_, i) => Math.round((((i + 1) * horizon) / k) * 2) / 2);
      base.departures[base.departures.length - 1] = horizon;
    }
  } else if (pt === "P2") {
    base.mainHeadway = parseTime(source.main_headway ?? scenario.service_plan.periodic_structure?.cycle_headway, 10);
    base.mainPhase = parseTime(source.main_phase, 0);
    base.layoverEnd = parseTime(source.layover_end, getP2LayoverBounds(scenario, base.mainHeadway).min);
    base.runSupplements = { ...(source.run_supplements ?? {}) };
  } else if (pt === "P3") {
    const ps = scenario.service_plan.periodic_structure;
    base.cyclePeriod = parseTime(source.cycle_period ?? ps?.cycle_headway, 12);
    const fullPat = scenario.service_plan.patterns.find((p) => p.service_class === "full") ?? scenario.service_plan.patterns[0];
    const shortPats = scenario.service_plan.patterns.filter((p) => p.service_class === "short_turn");
    const ratios = (source.pattern_trips ?? source.ratios ?? ps?.ratios ?? {}) as Record<string, number>;
    base.kFull = Number(source.k_full ?? ratios[fullPat.id] ?? 2);
    const firstShortWithTrips = shortPats.find((p) => (ratios[p.id] ?? 0) > 0);
    base.kShort = Number(source.k_short ?? (firstShortWithTrips ? ratios[firstShortWithTrips.id] : 0));
    const matched = shortPats.find((p) =>
      source.turnback_station ? p.id.includes(source.turnback_station) : false,
    );
    base.shortPatternId = matched?.id ?? firstShortWithTrips?.id ?? (shortPats[0]?.id ?? null);
    base.offsetShort = parseTime(source.offset_short, base.cyclePeriod / 2);
    base.layoverFullEnd = parseTime(
      source.layover_full_end ?? scenario.infrastructure.stations[scenario.infrastructure.stations.length - 1]?.min_turnback,
      4,
    );
    base.layoverShortEnd = parseTime(source.layover_short_end, 4);
    if (Array.isArray(source.interleaving_sequence) && source.interleaving_sequence.length > 0) {
      base.p3InterleavingMode = "core_uniform";
      base.p3InterleavingSeq = source.interleaving_sequence.map((x: any) => (x === "short" ? "short" : "full"));
      base.p3CoreShift = 0;
    } else {
      base.p3InterleavingMode = "independent";
      base.p3InterleavingSeq = undefined;
      base.p3CoreShift = 0;
    }
  } else if (pt === "P4") {
    const ps = scenario.service_plan.periodic_structure;
    const T = parseTime(source.cycle_period ?? ps?.cycle_headway, 20);
    base.cyclePeriod = T;
    const rawTrips = (source.pattern_trips ?? source.ratios ?? ps?.ratios ?? {}) as Record<string, number>;
    const trips: Record<string, number> = { ...rawTrips };
    if (Object.values(trips).every((v) => !v || v <= 0)) {
      const p1 = scenario.service_plan.patterns.find((p) => p.service_class === "branch_primary");
      const p2 = scenario.service_plan.patterns.find((p) => p.service_class === "branch_secondary");
      if (p1) trips[p1.id] = 2;
      if (p2) trips[p2.id] = 1;
    }
    base.p4PatternTrips = trips;
    const autoDeps = autoStaggerP4Departures(scenario, T, trips);
    const srcDeps = source.pattern_departures as Record<string, number[]> | undefined;
    base.p4PatternDepartures =
      srcDeps && Object.keys(srcDeps).length > 0
        ? Object.fromEntries(Object.entries(srcDeps).map(([k, v]) => [k, [...v]]))
        : autoDeps;
    const srcLays = (source.branch_layovers ?? {}) as Record<string, number>;
    base.p4BranchLayovers =
      Object.keys(srcLays).length > 0 ? { ...srcLays } : autoChooseP4Layovers(scenario, T, trips, base.p4PatternDepartures, {});
  } else if (pt === "P5") {
    const { fwd, bwd } = getP5DepartureBounds(scenario);
    base.depFwd = parseTime(source.dep_fwd, fwd.baseline);
    base.depBwd = parseTime(source.dep_bwd, bwd.baseline);
    base.p5Symmetric = Math.abs(base.depFwd - base.depBwd) < 1e-6;
    base.extraHoldsFwd = { ...(source.extra_holds_fwd ?? {}) };
    base.extraHoldsBwd = { ...(source.extra_holds_bwd ?? {}) };
    base.curfew = parseTime(source.curfew ?? scenario.optimization.constraints?.maintenance_curfew, 36);
  } else if (pt === "P6") {
    base.plannedPhase = parseTime(source.phase ?? scenario.timetable.perturbation?.walk, 1.5);
    base.holdCap = parseTime(source.hold_cap, 0);
  } else if (pt === "P7") {
    const ps = scenario.service_plan.periodic_structure;
    const ratios = (source.ratios ?? ps?.ratios ?? {}) as Record<string, number>;
    const locPat = scenario.service_plan.patterns.find((p) => p.service_class === "local" || p.service_class === "full") ?? scenario.service_plan.patterns[0];
    const expPat = scenario.service_plan.patterns.find((p) => p.service_class === "express");
    base.cyclePeriod = parseTime(source.cycle_period ?? ps?.cycle_headway, 60);
    base.kExpress = Number(source.k_express ?? (expPat ? ratios[expPat.id] ?? 0 : 0));
    base.kLocal = Number(source.k_local ?? ratios[locPat.id] ?? 8);
    base.expressStops = [...(source.express_stops ?? expPat?.stops ?? locPat.stops)];
    base.expressOffset = parseTime(source.express_offset, 0);
    base.overtakeDwell = { ...(source.local_overtake_dwell ?? {}) };
    base.localDepartures = Array.isArray(source.local_departures) && source.local_departures.length > 0 ? [...source.local_departures] : undefined;
    base.maxLocalWait = parseTime(scenario.optimization.constraints?.max_local_wait ?? scenario.timetable.periodic?.max_local_wait, 12);
    base.p7Bidirectional = Boolean(source.bidirectional ?? false);
    base.p7ExpTurnbackExtra = parseTime(source.exp_turnback_extra, 0);
    base.p7LocTurnbackExtra = parseTime(source.loc_turnback_extra, 0);
  }
  return base;
}

/** Main unified TypeScript closed-form evaluator for P0 through P7. */
export function evaluateScenario(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
  const pt = scenario.meta.problem_type;
  switch (pt) {
    case "P0":
    case "P1":
      return evaluateP0P1(scenario, draft);
    case "P2":
      return evaluateP2(scenario, draft);
    case "P3":
      return evaluateP3(scenario, draft);
    case "P4":
      return evaluateP4(scenario, draft);
    case "P5":
      return evaluateP5(scenario, draft);
    case "P6":
      return evaluateP6(scenario, draft);
    case "P7":
      return evaluateP7(scenario, draft);
    default:
      return evaluateP2(scenario, draft);
  }
}

function evaluateP0P1(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
  const pt = scenario.meta.problem_type;
  const horizon = parseTime(scenario.meta.horizon, 90);
  const pat = scenario.service_plan.patterns[0];
  const kin = computePatternKinematics(scenario, pat);
  const stops = pat.stops;
  const ap = scenario.timetable.aperiodic ?? {};
  const hMin = parseTime(ap.min_headway, 3);
  const hMax = parseTime(ap.max_headway, 12);
  const deps = [...(draft.departures ?? [horizon])].sort((a, b) => a - b);

  const bySt = new Map<string, { ts: number; te: number; rate: number }[]>();
  for (const blk of scenario.demand.od_blocks ?? []) {
    const arr = bySt.get(blk.origin) ?? [];
    arr.push({ ts: parseTime(blk.t_start, 0), te: parseTime(blk.t_end), rate: parseTime(blk.rate) });
    bySt.set(blk.origin, arr);
  }

  let prev = 0;
  let totalW = 0;
  let totalQ = 0;
  let feasible = true;
  const infeasibilityReasons: string[] = [];
  const strip: HeadwayStripSegment[] = [];
  const gaps: number[] = [];

  for (let i = 0; i < deps.length; i++) {
    const d = deps[i];
    const gap = d - prev;
    if (gap < hMin - EPS) {
      feasible = false;
      if (infeasibilityReasons.length < 2) {
        infeasibilityReasons.push(`第 ${i + 1} 班间隔 ${gap.toFixed(1)}m 小于安全下限 ${hMin}m`);
      }
    } else if (gap > hMax + EPS) {
      feasible = false;
      if (infeasibilityReasons.length < 2) {
        infeasibilityReasons.push(`第 ${i + 1} 班间隔 ${gap.toFixed(1)}m 超过最大间隔 ${hMax}m`);
      }
    }
    gaps.push(gap);
    strip.push({ patternId: pat.id, serviceClass: "full", departure: d, gap });
    for (const [st, blks] of bySt.entries()) {
      const off = pt === "P0" ? 0 : kin.fwd.find((c) => c.station === st)?.departure ?? 0;
      const [w, q] = intervalWait(blks, prev + off, d + off);
      totalW += w;
      totalQ += q;
    }
    prev = d;
  }

  let unservedPax = 0;
  const lastDep = deps.length > 0 ? deps[deps.length - 1] : 0;
  if (deps.length === 0 || Math.abs(lastDep - horizon) > EPS) {
    feasible = false;
    if (lastDep < horizon - EPS) {
      for (const [st, blks] of bySt.entries()) {
        const off = pt === "P0" ? 0 : kin.fwd.find((c) => c.station === st)?.departure ?? 0;
        const [, qRem] = intervalWait(blks, lastDep + off, horizon + off);
        unservedPax += qRem;
      }
      infeasibilityReasons.push(
        `末班发车 ${lastDep.toFixed(1)}m 未覆盖统计期末 ${horizon}m${unservedPax > 0 ? `（约 ${Math.round(unservedPax)} 人滞留）` : ""}`,
      );
    } else {
      infeasibilityReasons.push(`末班发车 ${lastDep.toFixed(1)}m 超出统计期末 ${horizon}m`);
    }
  }

  const fleetUsed = pt === "P0" ? deps.length : fifoFleet(deps, kin.turnaround);
  const maxFl = scenario.service_plan.fleet?.max_trains;
  if (pt === "P1" && maxFl !== undefined && fleetUsed > maxFl) {
    feasible = false;
    infeasibilityReasons.push(`需要车底 ${fleetUsed} 列，超过上限 ${maxFl} 列`);
  }
  const meanW = totalQ > 0 ? totalW / totalQ : 0;
  const meanH = gaps.length > 0 ? horizon / gaps.length : 0;
  const cv = meanH > 0 ? Math.sqrt(gaps.reduce((a, g) => a + (g - meanH) ** 2, 0) / gaps.length) / meanH : 0;

  // Build aggregated arrival rate profile across time blocks
  const timeBounds = Array.from(
    new Set((scenario.demand.od_blocks ?? []).flatMap((b) => [parseTime(b.t_start, 0), parseTime(b.t_end)])),
  ).sort((a, b) => a - b);
  const demandProfile: { tStart: number; tEnd: number; rate: number }[] = [];
  for (let i = 0; i < timeBounds.length - 1; i++) {
    const ta = timeBounds[i];
    const tb = timeBounds[i + 1];
    if (tb <= ta + EPS) continue;
    let sumRate = 0;
    for (const b of scenario.demand.od_blocks ?? []) {
      if (parseTime(b.t_start, 0) <= ta + EPS && parseTime(b.t_end) >= tb - EPS) {
        sumRate += parseTime(b.rate);
      }
    }
    demandProfile.push({ tStart: ta, tEnd: tb, rate: sumRate });
  }

  const stationDemandRates: Record<string, number> = {};
  for (const [st, blks] of bySt.entries()) {
    const avgRate = blks.reduce((s, b) => s + b.rate * (b.te - b.ts), 0) / Math.max(1, horizon);
    stationDemandRates[st] = avgRate;
  }

  const trainRuns: TrainRunLine[] =
    pt === "P0"
      ? deps.map((d, idx) => ({
          id: `${pat.id}#${idx + 1}`,
          patternId: pat.id,
          serviceClass: "full",
          direction: "+",
          points: [
            { station: "S0", arrival: Math.max(0, d - 1.5), departure: Math.max(0, d - 1.5) },
            { station: "S1", arrival: Math.max(0, d - 0.3), departure: d },
            { station: "S2", arrival: d + 1.5, departure: d + 1.5 },
          ],
        }))
      : deps.map((d, idx) => ({
          id: `${pat.id}#${idx + 1}`,
          patternId: pat.id,
          serviceClass: "full",
          direction: "+",
          points: kin.fwd.map((c) => ({ station: c.station, arrival: d + c.arrival, departure: d + c.departure })),
        }));

  const demandBlocksByStation: Record<string, { tStart: number; tEnd: number; rate: number }[]> = {};
  for (const [st, blks] of bySt.entries()) {
    const key = pt === "P0" ? "S1" : st;
    demandBlocksByStation[key] = blks.map((b) => ({ tStart: b.ts, tEnd: b.te, rate: b.rate }));
  }

  return {
    problemType: pt,
    feasible,
    infeasibilityReasons,
    primaryMetricLabel: "平均候车 (min)",
    primaryMetricValue: meanW,
    lowerIsBetter: true,
    meanWait: meanW,
    meanGeneralized: meanW,
    fleetIndependent: fleetUsed,
    fleetPooled: fleetUsed,
    fleetActive: fleetUsed,
    fleetMax: maxFl,
    turnaroundTime: kin.turnaround,
    maxTph: gaps.length > 0 ? 60 / Math.min(...gaps) : 0,
    cv,
    cycleOrHorizon: horizon,
    playbackWindow: horizon,
    clockBaseMinute: 420,
    unservedPax: unservedPax > 0 ? Math.round(unservedPax) : undefined,
    demandProfile,
    demandBlocksByStation,
    stationDemandRates,
    groups: [{ name: "全线乘客", share: 1, meanWait: meanW, maxWait: Math.max(...gaps, 0), meanGeneralized: meanW }],
    flows: [],
    trainRuns,
    headwayStrip: strip,
    clockMarkers: [],
    stationOrder: pt === "P0" ? ["S0", "S1", "S2"] : stops,
    extraMetrics: { trips: deps.length, totalWaitPaxMin: Math.round(totalW * 10) / 10 },
  };
}

function evaluateP2(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
  const pat = scenario.service_plan.patterns[0];
  const hMain = draft.mainHeadway ?? parseTime(scenario.service_plan.periodic_structure?.cycle_headway, 10);
  const phiMain = draft.mainPhase ?? 0;
  const minTbEnd = getP2LayoverBounds(scenario, hMain).min;
  const lEnd = draft.layoverEnd ?? minTbEnd;
  const supps = draft.runSupplements ?? {};

  const kin = computePatternKinematics(scenario, pat, supps, undefined, lEnd);
  const fleetMain = Math.ceil((kin.turnaround - EPS) / hMain);
  const fleetSlack = fleetMain * hMain - kin.turnaround;
  const maxFl = scenario.service_plan.fleet?.max_trains;
  let feasible = true;
  const infeasibilityReasons: string[] = [];
  if (lEnd < minTbEnd - EPS) {
    feasible = false;
    infeasibilityReasons.push(`终点折返停留 ${lEnd.toFixed(1)}m 低于站点最小折返要求 ${minTbEnd}m`);
  }
  if (maxFl !== undefined && fleetMain > maxFl) {
    feasible = false;
    infeasibilityReasons.push(`需要车底 ${fleetMain} 列，超过上限 ${maxFl} 列`);
  }

  const wWait = parseTime(scenario.optimization.weights?.wait, 1.5);
  const wRide = parseTime(scenario.optimization.weights?.ride, 1);
  const extMap = new Map((scenario.infrastructure.external_lines ?? []).map((l) => [l.id, l]));

  let weightedWait = 0;
  let totalFlowW = 0;
  const flows: FlowWaitRow[] = [];
  const clockMarkers: ClockMarker[] = [];
  const seenHubs = new Set<string>();

  for (const fl of scenario.demand.transfer_flows ?? []) {
    const walk = parseTime(fl.walk_time, 0);
    const stT = stationTimes(kin, fl.hub, phiMain);
    const wt = parseTime(fl.weight);
    let arrH = hMain;
    let arrOff = 0;
    let depH = hMain;
    let depOff = 0;

    if (fl.from_line === "A") {
      const ext = extMap.get(fl.to_line)!;
      arrH = hMain;
      arrOff = fl.from_dir === "+" ? stT.fwd.arrival : stT.bwd.arrival;
      depH = parseTime(ext.baseline_headway);
      const call = (ext.hub_calls ?? []).find((c) => c.station === fl.hub && c.direction === fl.to_dir)!;
      depOff = parseTime(ext.baseline_phase, 0) + parseTime(call.departure_offset ?? call.arrival_offset);
    } else {
      const ext = extMap.get(fl.from_line)!;
      arrH = parseTime(ext.baseline_headway);
      const call = (ext.hub_calls ?? []).find((c) => c.station === fl.hub && c.direction === fl.from_dir)!;
      arrOff = parseTime(ext.baseline_phase, 0) + parseTime(call.arrival_offset);
      depH = hMain;
      depOff = fl.to_dir === "+" ? stT.fwd.departure : stT.bwd.departure;
    }

    const m = exactTwoLineTransferWait(arrH, arrOff, depH, depOff, walk);
    if (fl.max_wait !== undefined && m.maxWait > parseTime(fl.max_wait) + EPS) {
      feasible = false;
      infeasibilityReasons.push(`${fl.hub} 站 ${fl.from_line}${fl.from_dir}→${fl.to_line}${fl.to_dir} 最坏等车 ${m.maxWait.toFixed(1)}m 超出上限 ${parseTime(fl.max_wait)}m`);
    }
    weightedWait += wt * m.meanWait;
    totalFlowW += wt;
    flows.push({
      id: fl.id,
      hub: fl.hub,
      from: `${fl.from_line}${fl.from_dir}`,
      to: `${fl.to_line}${fl.to_dir}`,
      weight: wt,
      meanWait: m.meanWait,
      maxWait: m.maxWait,
    });

    if (!seenHubs.has(fl.hub)) {
      seenHubs.add(fl.hub);
      clockMarkers.push({ label: `${fl.hub} A+`, line: "A", direction: "+", minuteInCycle: posMod(stT.fwd.arrival, hMain), kind: "main_arr" });
      clockMarkers.push({ label: `${fl.hub} A-`, line: "A", direction: "-", minuteInCycle: posMod(stT.bwd.departure, hMain), kind: "main_dep" });
    }
    const extLine = fl.from_line === "A" ? fl.to_line : fl.from_line;
    const extDir = fl.from_line === "A" ? fl.to_dir : fl.from_dir;
    clockMarkers.push({
      label: `${fl.hub} ${extLine}${extDir}`,
      line: extLine,
      direction: extDir,
      minuteInCycle: posMod(fl.from_line === "A" ? depOff : arrOff + walk, hMain),
      kind: fl.from_line === "A" ? "ext_dep" : "ext_arr",
    });
  }

  let ridePen = 0;
  for (const [ek, sval] of Object.entries(supps)) {
    if (sval > 0) ridePen += wRide * parseTime(scenario.demand.through_loads?.[ek], 0) * sval;
  }

  const qEntry = parseTime(scenario.demand.entry_weights?.["A"], 0);
  const entryW = draft.arrivalMode === "mixture" ? 0.5 * (hMain / 2) + 0.5 * Math.min(1.5, hMain / 2) : hMain / 2;
  const entryCost = wWait * qEntry * entryW;
  const totalObj = wWait * weightedWait + ridePen + entryCost;
  const meanXferW = totalFlowW > 0 ? weightedWait / totalFlowW : 0;

  // Build steady-state bidirectional train runs spanning [0, playbackWindow]
  const playbackWindow = 60;
  const trainRuns: TrainRunLine[] = [];
  const startK = -Math.ceil((kin.fwdTotal + kin.layoverEnd + kin.bwdTotal) / hMain);
  const endK = Math.ceil(playbackWindow / hMain) + 1;
  for (let k = startK; k <= endK && trainRuns.length < 240; k++) {
    const d = phiMain + k * hMain;
    if (d + kin.fwdTotal >= 0 && d <= playbackWindow) {
      trainRuns.push({
        id: `A+${k}`,
        patternId: pat.id,
        serviceClass: "full",
        direction: "+",
        points: kin.fwd.map((c) => ({ station: c.station, arrival: d + c.arrival, departure: d + c.departure })),
      });
    }
    const bd = d + kin.fwdTotal + kin.layoverEnd;
    if (bd + kin.bwdTotal >= 0 && bd <= playbackWindow) {
      trainRuns.push({
        id: `A-${k}`,
        patternId: pat.id,
        serviceClass: "full",
        direction: "-",
        points: kin.bwd.map((c) => ({ station: c.station, arrival: bd + c.arrival, departure: bd + c.departure })),
      });
    }
  }

  const stationDemandRates: Record<string, number> = {};
  for (const s of pat.stops) {
    stationDemandRates[s] = scenario.demand.transfer_flows?.some((f) => f.hub === s) ? 1.8 : 0.8;
  }

  const totalCostDenom = Math.max(1e-6, totalObj);
  const groupsP2: GroupBreakdownRow[] = [
    ...flows.map((f) => ({
      name: `${f.hub} ${f.from}→${f.to} (${f.weight}人)`,
      share: (wWait * f.weight * f.meanWait) / totalCostDenom,
      meanWait: f.meanWait,
      maxWait: f.maxWait,
      meanGeneralized: wWait * f.weight * f.meanWait,
    })),
    ...(qEntry > 0
      ? [
          {
            name: `主线普通进站 (${qEntry}人)`,
            share: entryCost / totalCostDenom,
            meanWait: entryW,
            maxWait: hMain,
            meanGeneralized: entryCost,
          },
        ]
      : []),
    ...(ridePen > 0
      ? [
          {
            name: "车上直通多乘耗时",
            share: ridePen / totalCostDenom,
            meanWait: 0,
            meanGeneralized: ridePen,
          },
        ]
      : []),
  ];

  const bwdDep0 = posMod(phiMain + kin.fwdTotal + kin.layoverEnd, hMain);

  return {
    problemType: "P2",
    feasible,
    infeasibilityReasons,
    primaryMetricLabel: "换乘与出行总耗时 (人·min)",
    primaryMetricValue: totalObj,
    lowerIsBetter: true,
    meanWait: meanXferW,
    meanGeneralized: totalObj,
    fleetIndependent: fleetMain,
    fleetPooled: fleetMain,
    fleetActive: fleetMain,
    fleetMax: maxFl,
    fleetSlack,
    turnaroundTime: kin.turnaround,
    maxTph: 60 / hMain,
    cv: 0,
    cvBwd: 0,
    cycleOrHorizon: hMain,
    playbackWindow,
    stationDemandRates,
    groups: groupsP2,
    flows,
    trainRuns,
    headwayStrip: [{ patternId: pat.id, serviceClass: "full", departure: phiMain, gap: hMain }],
    headwayStripBwd: [{ patternId: pat.id, serviceClass: "full", departure: bwdDep0, gap: hMain }],
    clockMarkers,
    stationOrder: pat.stops,
    extraMetrics: {
      transferCost: Math.round(wWait * weightedWait * 100) / 100,
      ridePenalty: Math.round(ridePen * 100) / 100,
      supplementCost: Math.round(ridePen * 100) / 100,
      entryCost: Math.round(entryCost * 100) / 100,
      bwdDep0,
    },
  };
}

function evaluateP3(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
  const fullPat = scenario.service_plan.patterns.find((p) => p.service_class === "full")!;
  const shortPat = draft.shortPatternId
    ? scenario.service_plan.patterns.find((p) => p.id === draft.shortPatternId)
    : scenario.service_plan.patterns.find((p) => p.service_class === "short_turn");
  const T = draft.cyclePeriod ?? parseTime(scenario.service_plan.periodic_structure?.cycle_headway, 12);
  const useCoreUniform =
    draft.p3InterleavingMode === "core_uniform" &&
    Array.isArray(draft.p3InterleavingSeq) &&
    draft.p3InterleavingSeq.length > 0 &&
    Boolean(shortPat);
  const corePlan = useCoreUniform
    ? buildP3CoreUniformPlan(
        scenario,
        T,
        draft.p3InterleavingSeq!,
        shortPat?.id ?? null,
        draft.p3CoreShift ?? 0,
        draft.layoverFullEnd,
      )
    : null;
  const kFull = corePlan ? corePlan.kFull : Math.max(1, Math.round(draft.kFull ?? 2));
  const kShort = corePlan ? corePlan.kShort : Math.max(0, Math.round(draft.kShort ?? 0));
  const offShort = draft.offsetShort ?? T / 2;

  const kinF = computePatternKinematics(scenario, fullPat, {}, undefined, draft.layoverFullEnd);
  const depsF = corePlan ? corePlan.depsF : Array.from({ length: kFull }, (_, i) => posMod((i * T) / kFull, T));
  const kinS = shortPat && kShort > 0 ? computePatternKinematics(scenario, shortPat, {}, undefined, draft.layoverShortEnd) : null;
  const depsS = corePlan
    ? corePlan.depsS
    : shortPat && kShort > 0
      ? Array.from({ length: kShort }, (_, i) => posMod(offShort + (i * T) / kShort, T))
      : [];

  const nFull = exactPeriodicPooledFleet(T, depsF.map((d) => [d, kinF.turnaround]));
  const nShort = kinS ? exactPeriodicPooledFleet(T, depsS.map((d) => [d, kinS.turnaround])) : 0;
  const nInd = nFull + nShort;
  const sameOrigin = shortPat && shortPat.stops[0] === fullPat.stops[0];
  const nPool =
    kinS && sameOrigin
      ? exactPeriodicPooledFleet(T, [...depsF.map((d): [number, number] => [d, kinF.turnaround]), ...depsS.map((d): [number, number] => [d, kinS.turnaround])])
      : nInd;
  const activeFleet = draft.sharedPool ? nPool : nInd;
  const maxFl = scenario.service_plan.fleet?.max_trains;

  let feasible = true;
  const infeasibilityReasons: string[] = [];
  if (maxFl !== undefined && activeFleet > maxFl) {
    feasible = false;
    infeasibilityReasons.push(`需要车底 ${activeFleet} 列，超过上限 ${maxFl} 列`);
  }

  const coreSet = new Set(kinS && shortPat ? shortPat.stops : fullPat.stops);
  const anchor = kinS && shortPat ? shortPat.stops[Math.floor(shortPat.stops.length / 2)] : fullPat.stops[0];
  const anchorDeps: { dep: number; pid: string; cls: string }[] = [];
  const bwdDepsTyped: { dep: number; pid: string; cls: string }[] = [];
  for (const d of depsF) {
    const st = stationTimes(kinF, anchor, d);
    anchorDeps.push({ dep: posMod(st.fwd.departure, T), pid: fullPat.id, cls: "full" });
    bwdDepsTyped.push({ dep: posMod(st.bwd.departure, T), pid: fullPat.id, cls: "full" });
  }
  if (kinS && shortPat) {
    for (const d of depsS) {
      const st = stationTimes(kinS, anchor, d);
      anchorDeps.push({ dep: posMod(st.fwd.departure, T), pid: shortPat.id, cls: "short_turn" });
      bwdDepsTyped.push({ dep: posMod(st.bwd.departure, T), pid: shortPat.id, cls: "short_turn" });
    }
  }
  anchorDeps.sort((a, b) => a.dep - b.dep);
  bwdDepsTyped.sort((a, b) => a.dep - b.dep);
  const stFwd = evaluateHeadwayStats(T, anchorDeps.map((x) => x.dep), draft.arrivalMode);
  const stBwd = evaluateHeadwayStats(T, bwdDepsTyped.map((x) => x.dep), draft.arrivalMode);
  const minH = Math.max(...scenario.infrastructure.segments.map((s) => parseTime(s.min_headway, 2)), 2);
  const minGapFwd = stFwd.gaps.length > 0 ? Math.min(...stFwd.gaps) : T;
  const minGapBwd = stBwd.gaps.length > 0 ? Math.min(...stBwd.gaps) : T;
  if (minGapFwd < minH - EPS) {
    feasible = false;
    infeasibilityReasons.push(`正向重叠段最小追踪间隔 ${minGapFwd.toFixed(1)}m < ${minH}m`);
  }
  if (minGapBwd < minH - EPS) {
    feasible = false;
    infeasibilityReasons.push(`返程重叠段最小追踪间隔 ${minGapBwd.toFixed(1)}m < ${minH}m`);
  }

  // Frequency constraint check
  const shortEdges = new Set<string>();
  if (kinS && shortPat) {
    for (let i = 0; i < shortPat.stops.length - 1; i++) {
      shortEdges.add([shortPat.stops[i], shortPat.stops[i + 1]].sort().join("-"));
    }
  }
  const ovTph = (60 * (kFull + kShort)) / T;
  const outTph = (60 * kFull) / T;
  for (const seg of scenario.infrastructure.segments) {
    const ek = [seg.from, seg.to].sort().join("-");
    const tphHere = shortEdges.has(ek) ? ovTph : outTph;
    const reqTph = Math.max(parseTime(seg.min_freq_tph_fwd, 0), parseTime(seg.min_freq_tph_bwd, 0));
    if (tphHere < reqTph - EPS) {
      feasible = false;
      if (infeasibilityReasons.length < 3) {
        infeasibilityReasons.push(`区段 ${seg.from}-${seg.to} 开行 ${tphHere.toFixed(1)} 列/h，低于保底要求 ${reqTph} 列/h`);
      }
    }
  }

  const wWait = parseTime(scenario.optimization.weights?.wait, 1.5);
  const wRide = parseTime(scenario.optimization.weights?.ride, 1);
  const wWalk = parseTime(scenario.optimization.weights?.walk, 1.5);
  const xferPen = parseTime(scenario.optimization.weights?.transfer_penalty, 3);

  // Build trip maps
  const trips: { cmap: Map<string, [number, number]> }[] = [];
  const pushPat = (kin: PatternKinematics, deps: number[]) => {
    for (const d of deps) {
      const fm = new Map<string, [number, number]>();
      const bm = new Map<string, [number, number]>();
      for (const s of kin.stops) {
        const st = stationTimes(kin, s, d);
        fm.set(s, [st.fwd.arrival, st.fwd.departure]);
        bm.set(s, [st.bwd.arrival, st.bwd.departure]);
      }
      trips.push({ cmap: fm }, { cmap: bm });
    }
  };
  pushPat(kinF, depsF);
  if (kinS) pushPat(kinS, depsS);

  const tbEnds = kinS && shortPat
    ? [shortPat.stops[0], shortPat.stops[shortPat.stops.length - 1]].filter((s) => s !== fullPat.stops[0] && s !== fullPat.stops[fullPat.stops.length - 1])
    : [];

  const acc = {
    overlap: { q: 0, gen: 0, wait: 0, ride: 0, p90: 0, maxW: 0, xfer: 0 },
    outer: { q: 0, gen: 0, wait: 0, ride: 0, p90: 0, maxW: 0, xfer: 0 },
  };
  for (const blk of scenario.demand.od_blocks ?? []) {
    const vol = parseTime(blk.rate) * (parseTime(blk.t_end) - parseTime(blk.t_start, 0));
    if (vol <= 0 || blk.origin === blk.dest) continue;
    const grp = coreSet.has(blk.origin) && coreSet.has(blk.dest) ? "overlap" : "outer";
    const direct: ServiceOpt[] = [];
    for (const tr of trips) {
      const oc = tr.cmap.get(blk.origin);
      const dc = tr.cmap.get(blk.dest);
      if (oc && dc && oc[1] < dc[0]) {
        const ride = dc[0] - oc[1];
        direct.push({ dep: posMod(oc[1], T), fixedCost: wRide * ride, isTransfer: false, ride, transferWait: 0 });
      }
    }
    const xfer: ServiceOpt[] = [];
    if (draft.allowBranchTransfer && tbEnds.length > 0) {
      const io = fullPat.stops.indexOf(blk.origin);
      const id = fullPat.stops.indexOf(blk.dest);
      for (const xb of tbEnds) {
        const ix = fullPat.stops.indexOf(xb);
        if (!((io < ix && ix < id) || (id < ix && ix < io))) continue;
        const l1: [number, number, number][] = [];
        const l2: [number, number][] = [];
        for (const tr of trips) {
          const oc = tr.cmap.get(blk.origin);
          const xc = tr.cmap.get(xb);
          const dc = tr.cmap.get(blk.dest);
          if (oc && xc && !dc && oc[1] < xc[0]) l1.push([oc[1], xc[0], xc[0] - oc[1]]);
          if (xc && dc && xc[1] < dc[0]) l2.push([posMod(xc[1], T), dc[0] - xc[1]]);
        }
        l2.sort((a, b) => a[0] - b[0]);
        for (const [depO, arrX, r1] of l1) {
          if (l2.length === 0) continue;
          const ready = posMod(arrX + 0.5, T);
          const found = l2.find(([d2]) => d2 >= ready - EPS) ?? [l2[0][0] + T, l2[0][1]];
          const w2 = found[0] - ready;
          const totR = r1 + found[1];
          xfer.push({ dep: posMod(depO, T), fixedCost: wRide * totR + wWalk * 0.5 + xferPen + wWait * w2, isTransfer: true, ride: totR, transferWait: w2 });
        }
      }
    }
    const r = evalOdChoice(T, direct, xfer, wWait, draft.arrivalMode, draft.allowBranchTransfer);
    const hs = evaluateHeadwayStats(T, direct.map((o) => o.dep), draft.arrivalMode);
    const g = acc[grp];
    g.q += vol;
    g.gen += vol * r.gen;
    g.wait += vol * r.wait;
    g.ride += vol * r.ride;
    g.p90 += vol * hs.p90Wait;
    g.maxW = Math.max(g.maxW, hs.maxWait);
    g.xfer += vol * r.xferShare;
  }

  const totQ = acc.overlap.q + acc.outer.q;
  const meanGen = totQ > 0 ? (acc.overlap.gen + acc.outer.gen) / totQ : 0;
  const meanWait = totQ > 0 ? (acc.overlap.wait + acc.outer.wait) / totQ : 0;
  const groups: GroupBreakdownRow[] = (["overlap", "outer"] as const)
    .filter((k) => acc[k].q > 0)
    .map((k) => ({
      name: k === "overlap" ? "重叠核心段" : "外围区段",
      share: acc[k].q / totQ,
      meanWait: acc[k].wait / acc[k].q,
      p90Wait: acc[k].p90 / acc[k].q,
      maxWait: acc[k].maxW,
      meanRide: acc[k].ride / acc[k].q,
      meanGeneralized: acc[k].gen / acc[k].q,
      transferShare: acc[k].xfer / acc[k].q,
    }));

  const playbackWindow = 60;
  const trainRuns: TrainRunLine[] = [];
  const startC = -Math.ceil(kinF.turnaround / T);
  const endC = Math.ceil(playbackWindow / T) + 1;
  for (let c = startC; c <= endC && trainRuns.length < 240; c++) {
    depsF.forEach((d, idx) => {
      const t0 = d + c * T;
      if (t0 + kinF.fwdTotal >= 0 && t0 <= playbackWindow) {
        trainRuns.push({ id: `F+${c}_${idx}`, patternId: fullPat.id, serviceClass: "full", direction: "+", points: kinF.fwd.map((p) => ({ station: p.station, arrival: t0 + p.arrival, departure: t0 + p.departure })) });
      }
      const tb = t0 + kinF.fwdTotal + kinF.layoverEnd;
      if (tb + kinF.bwdTotal >= 0 && tb <= playbackWindow) {
        trainRuns.push({ id: `F-${c}_${idx}`, patternId: fullPat.id, serviceClass: "full", direction: "-", points: kinF.bwd.map((p) => ({ station: p.station, arrival: tb + p.arrival, departure: tb + p.departure })) });
      }
    });
    if (kinS && shortPat) {
      depsS.forEach((d, idx) => {
        const t0 = d + c * T;
        if (t0 + kinS.fwdTotal >= 0 && t0 <= playbackWindow) {
          trainRuns.push({ id: `S+${c}_${idx}`, patternId: shortPat.id, serviceClass: "short_turn", direction: "+", points: kinS.fwd.map((p) => ({ station: p.station, arrival: t0 + p.arrival, departure: t0 + p.departure })) });
        }
        const tb = t0 + kinS.fwdTotal + kinS.layoverEnd;
        if (tb + kinS.bwdTotal >= 0 && tb <= playbackWindow) {
          trainRuns.push({ id: `S-${c}_${idx}`, patternId: shortPat.id, serviceClass: "short_turn", direction: "-", points: kinS.bwd.map((p) => ({ station: p.station, arrival: tb + p.arrival, departure: tb + p.departure })) });
        }
      });
    }
  }

  const stationDemandRates: Record<string, number> = {};
  for (const s of fullPat.stops) stationDemandRates[s] = coreSet.has(s) ? 1.8 : 0.7;

  const strip: HeadwayStripSegment[] = anchorDeps.map((item, i) => ({
    patternId: item.pid,
    serviceClass: item.cls,
    departure: item.dep,
    gap: stFwd.gaps[i] ?? 0,
  }));
  const stripBwd: HeadwayStripSegment[] = bwdDepsTyped.map((item, i) => ({
    patternId: item.pid,
    serviceClass: item.cls,
    departure: item.dep,
    gap: stBwd.gaps[i] ?? 0,
  }));

  return {
    problemType: "P3",
    feasible,
    infeasibilityReasons,
    primaryMetricLabel: "人均综合耗时 (min)",
    primaryMetricValue: meanGen,
    lowerIsBetter: true,
    meanWait,
    meanGeneralized: meanGen,
    fleetIndependent: nInd,
    fleetPooled: nPool,
    fleetActive: activeFleet,
    fleetMax: maxFl,
    turnaroundTime: kinF.turnaround,
    maxTph: ovTph,
    cv: stFwd.cv,
    cvBwd: stBwd.cv,
    cycleOrHorizon: T,
    playbackWindow,
    stationDemandRates,
    groups,
    flows: [],
    trainRuns,
    headwayStrip: strip,
    headwayStripBwd: stripBwd,
    clockMarkers: anchorDeps.map((a, i) => ({ label: `${a.cls === "full" ? "大交路" : "小交路"} #${i + 1}`, line: a.cls === "full" ? "A" : "B", direction: "+", minuteInCycle: a.dep, kind: a.cls === "full" ? "main_dep" : "ext_dep" })),
    stationOrder: fullPat.stops,
    extraMetrics: { overlapTph: Math.round(ovTph * 10) / 10, outerTph: Math.round(outTph * 10) / 10, cvBwd: Math.round(stBwd.cv * 1000) / 1000 },
  };
}

function evaluateP4(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
  const T = draft.cyclePeriod ?? parseTime(scenario.service_plan.periodic_structure?.cycle_headway, 20);
  const patMap = new Map(scenario.service_plan.patterns.map((p) => [p.id, p]));
  const junction = scenario.infrastructure.stations.find((s) => s.roles.includes("junction"))?.id ?? "S10";
  const juncWalk = parseTime(scenario.infrastructure.transfers?.find((t) => t.hub === junction)?.walk_time, 1);

  const tripsMap = draft.p4PatternTrips ?? {};
  const autoDeps = autoStaggerP4Departures(scenario, T, tripsMap);
  const depsMap = draft.p4PatternDepartures ?? {};
  const layMap = draft.p4BranchLayovers ?? {};
  const trunkTb = scenario.infrastructure.stations.find((s) => s.roles.includes("turnback") && !s.roles.includes("junction"))?.id;
  const coreAnchor = trunkTb ?? "S0";

  const kinMap = new Map<string, PatternKinematics>();
  const byOrigin = new Map<string, [number, number][]>();
  let nInd = 0;
  const activePats: ServicePatternSpec[] = [];

  for (const [pid, cnt] of Object.entries(tripsMap)) {
    if (cnt <= 0) continue;
    let pat = patMap.get(pid);
    if (!pat) continue;
    activePats.push(pat);
    const lEnd = layMap[pat.service_class];
    const kin = computePatternKinematics(scenario, pat, {}, undefined, lEnd);
    kinMap.set(pid, kin);
    const deps = depsMap[pid] && depsMap[pid].length === cnt ? depsMap[pid] : autoDeps[pid] ?? Array.from({ length: cnt }, (_, i) => (i * T) / cnt);
    const intervals = deps.map((d): [number, number] => [d, kin.turnaround]);
    nInd += exactPeriodicPooledFleet(T, intervals);
    const org = pat.stops[0];
    byOrigin.set(org, [...(byOrigin.get(org) ?? []), ...intervals]);
  }
  let nPool = 0;
  for (const ivs of byOrigin.values()) nPool += exactPeriodicPooledFleet(T, ivs);
  const activeFleet = draft.sharedPool ? nPool : nInd;
  const maxFl = draft.fleetMaxOverride ?? scenario.service_plan.fleet?.max_trains;
  let feasible = true;
  const infeasibilityReasons: string[] = [];
  if (maxFl !== undefined && activeFleet > maxFl) {
    feasible = false;
    infeasibilityReasons.push(`需要车底 ${activeFleet} 列，超过上限 ${maxFl} 列`);
  }

  const playbackWindow = 60;
  const tripRecs: { pat: ServicePatternSpec; cmap: Map<string, [number, number]> }[] = [];
  const trainRuns: TrainRunLine[] = [];
  const coreDeps: { dep: number; pid: string; cls: string }[] = [];
  const coreDepsBwd: { dep: number; pid: string; cls: string }[] = [];
  const juncFwd: number[] = [];
  const juncBwd: number[] = [];

  for (const pat of activePats) {
    const kin = kinMap.get(pat.id)!;
    const cnt = tripsMap[pat.id];
    const deps = depsMap[pat.id] && depsMap[pat.id].length === cnt ? depsMap[pat.id] : autoDeps[pat.id] ?? Array.from({ length: cnt }, (_, i) => (i * T) / cnt);
    const startC = -Math.ceil(kin.turnaround / T);
    const endC = Math.ceil(playbackWindow / T) + 1;
    deps.forEach((d, idx) => {
      const fm = new Map<string, [number, number]>();
      const bm = new Map<string, [number, number]>();
      for (const s of kin.stops) {
        const st = stationTimes(kin, s, d);
        fm.set(s, [st.fwd.arrival, st.fwd.departure]);
        bm.set(s, [st.bwd.arrival, st.bwd.departure]);
      }
      tripRecs.push({ pat, cmap: fm }, { pat, cmap: bm });
      if (pat.stops.includes(coreAnchor) && pat.service_class !== "branch_shuttle") {
        const sc = stationTimes(kin, coreAnchor, d);
        coreDeps.push({ dep: posMod(sc.fwd.departure, T), pid: pat.id, cls: pat.service_class });
        coreDepsBwd.push({ dep: posMod(sc.bwd.departure, T), pid: pat.id, cls: pat.service_class });
      }
      if (pat.stops.includes(junction) && pat.service_class !== "branch_shuttle") {
        const sj = stationTimes(kin, junction, d);
        juncFwd.push(posMod(sj.fwd.departure, T));
        juncBwd.push(posMod(sj.bwd.arrival, T));
      }
      for (let c = startC; c <= endC && trainRuns.length < 240; c++) {
        const t0 = d + c * T;
        if (t0 + kin.fwdTotal >= 0 && t0 <= playbackWindow) {
          trainRuns.push({ id: `${pat.id}+${c}_${idx}`, patternId: pat.id, serviceClass: pat.service_class, direction: "+", points: kin.fwd.map((p) => ({ station: p.station, arrival: t0 + p.arrival, departure: t0 + p.departure })) });
        }
        const tb = t0 + kin.fwdTotal + kin.layoverEnd;
        if (tb + kin.bwdTotal >= 0 && tb <= playbackWindow) {
          trainRuns.push({ id: `${pat.id}-${c}_${idx}`, patternId: pat.id, serviceClass: pat.service_class, direction: "-", points: kin.bwd.map((p) => ({ station: p.station, arrival: tb + p.arrival, departure: tb + p.departure })) });
        }
      }
    });
  }

  coreDeps.sort((a, b) => a.dep - b.dep);
  coreDepsBwd.sort((a, b) => a.dep - b.dep);
  const stCore = evaluateHeadwayStats(T, coreDeps.map((x) => x.dep), draft.arrivalMode);
  const stCoreBwd = evaluateHeadwayStats(T, coreDepsBwd.map((x) => x.dep), draft.arrivalMode);
  const stJF = evaluateHeadwayStats(T, juncFwd);
  const stJB = evaluateHeadwayStats(T, juncBwd);
  const minJuncH = parseTime(scenario.infrastructure.stations.find((s) => s.id === junction)?.junction_min_headway, 2);
  const minGapJF = stJF.gaps.length > 0 ? Math.min(...stJF.gaps) : T;
  const minGapJB = stJB.gaps.length > 0 ? Math.min(...stJB.gaps) : T;
  if (minGapJF < minJuncH - EPS) {
    feasible = false;
    infeasibilityReasons.push(`分叉站 ${junction} 正向发车间隔 ${minGapJF.toFixed(1)}m < 安全下限 ${minJuncH}m`);
  }
  if (minGapJB < minJuncH - EPS) {
    feasible = false;
    infeasibilityReasons.push(`分叉站 ${junction} 返程汇合间隔 ${minGapJB.toFixed(1)}m < 安全下限 ${minJuncH}m`);
  }

  const wWait = parseTime(scenario.optimization.weights?.wait, 1.5);
  const wRide = parseTime(scenario.optimization.weights?.ride, 1);
  const wWalk = parseTime(scenario.optimization.weights?.walk, 1.5);
  const xferPen = parseTime(scenario.optimization.weights?.transfer_penalty, 3);

  let totQ = 0;
  let totGen = 0;
  let totWait = 0;
  const grpMap = new Map<string, { q: number; gen: number; wait: number; xfer: number }>();

  for (const blk of scenario.demand.od_blocks ?? []) {
    const vol = parseTime(blk.rate) * (parseTime(blk.t_end) - parseTime(blk.t_start, 0));
    if (vol <= 0 || blk.origin === blk.dest) continue;
    const direct: ServiceOpt[] = [];
    const l1: [number, number, number][] = [];
    const l2: [number, number][] = [];
    for (const tr of tripRecs) {
      const oc = tr.cmap.get(blk.origin);
      const dc = tr.cmap.get(blk.dest);
      const jc = tr.cmap.get(junction);
      if (oc && dc && oc[1] < dc[0]) {
        const r = dc[0] - oc[1];
        direct.push({ dep: posMod(oc[1], T), fixedCost: wRide * r, isTransfer: false, ride: r, transferWait: 0 });
      } else if (oc && jc && !dc && oc[1] < jc[0]) {
        l1.push([oc[1], jc[0], jc[0] - oc[1]]);
      }
      if (jc && dc && jc[1] < dc[0]) {
        l2.push([posMod(jc[1], T), dc[0] - jc[1]]);
      }
    }
    l2.sort((a, b) => a[0] - b[0]);
    const xfer: ServiceOpt[] = [];
    for (const [depO, arrJ, r1] of l1) {
      if (l2.length === 0) continue;
      const ready = posMod(arrJ + juncWalk, T);
      const found = l2.find(([d2]) => d2 >= ready - EPS) ?? [l2[0][0] + T, l2[0][1]];
      const w2 = found[0] - ready;
      const totR = r1 + found[1];
      xfer.push({ dep: posMod(depO, T), fixedCost: wRide * totR + wWalk * juncWalk + xferPen + wWait * w2, isTransfer: true, ride: totR, transferWait: w2 });
    }
    if (direct.length === 0 && xfer.length === 0) {
      feasible = false;
      if (!infeasibilityReasons.some((r) => r.includes("支线断联"))) {
        infeasibilityReasons.push(`存在支线断联（${blk.origin}→${blk.dest} 无车可达）`);
      }
      continue;
    }
    const r = evalOdChoice(T, direct, xfer, wWait, draft.arrivalMode, draft.allowBranchTransfer);
    totQ += vol;
    totGen += vol * r.gen;
    totWait += vol * r.wait;

    const oi = Number(blk.origin.slice(1));
    const di = Number(blk.dest.slice(1));
    const gname =
      (oi > 10 && oi <= 15 && di > 15) || (di > 10 && di <= 15 && oi > 15)
        ? "支线间换乘"
        : oi > 15 || di > 15
          ? "辅支线客流"
          : oi > 10 || di > 10
            ? "主支线客流"
            : oi >= 4 && oi <= 10 && di >= 4 && di <= 10
              ? "干线核心段(S4-S10)"
              : "干线外围段(S0-S4)";
    const acc = grpMap.get(gname) ?? { q: 0, gen: 0, wait: 0, xfer: 0 };
    acc.q += vol;
    acc.gen += vol * r.gen;
    acc.wait += vol * r.wait;
    acc.xfer += vol * r.xferShare;
    grpMap.set(gname, acc);
  }

  const groups: GroupBreakdownRow[] = Array.from(grpMap.entries()).map(([name, g]) => ({
    name,
    share: totQ > 0 ? g.q / totQ : 0,
    meanWait: g.wait / g.q,
    meanGeneralized: g.gen / g.q,
    transferShare: g.xfer / g.q,
  }));

  const strip: HeadwayStripSegment[] = coreDeps.map((item, i) => ({
    patternId: item.pid,
    serviceClass: item.cls,
    departure: item.dep,
    gap: stCore.gaps[i] ?? 0,
  }));
  const stripBwd: HeadwayStripSegment[] = coreDepsBwd.map((item, i) => ({
    patternId: item.pid,
    serviceClass: item.cls,
    departure: item.dep,
    gap: stCoreBwd.gaps[i] ?? 0,
  }));

  const stationDemandRates: Record<string, number> = {};
  for (const s of scenario.infrastructure.stations) {
    const idx = Number(s.id.slice(1));
    stationDemandRates[s.id] = idx >= 4 && idx <= 10 ? 1.8 : idx < 4 ? 0.9 : idx <= 15 ? 1.0 : 0.6;
  }

  const maxTphP4 = (60 * coreDeps.length) / T;
  if (typeof draft.maxTphLimit === "number" && Number.isFinite(draft.maxTphLimit) && maxTphP4 > draft.maxTphLimit + EPS) {
    feasible = false;
    infeasibilityReasons.push(`干线核心开行频率 ${maxTphP4.toFixed(1)} 列/h 超过上限 ${draft.maxTphLimit} 列/h`);
  }

  return {
    problemType: "P4",
    feasible,
    infeasibilityReasons,
    primaryMetricLabel: "人均综合耗时 (min)",
    primaryMetricValue: totQ > 0 ? totGen / totQ : 0,
    lowerIsBetter: true,
    meanWait: totQ > 0 ? totWait / totQ : 0,
    meanGeneralized: totQ > 0 ? totGen / totQ : 0,
    fleetIndependent: nInd,
    fleetPooled: nPool,
    fleetActive: activeFleet,
    fleetMax: maxFl,
    maxTph: maxTphP4,
    cv: stCore.cv,
    cvBwd: stCoreBwd.cv,
    cycleOrHorizon: T,
    playbackWindow,
    stationDemandRates,
    groups,
    flows: [],
    trainRuns,
    headwayStrip: strip,
    headwayStripBwd: stripBwd,
    clockMarkers: coreDeps.map((c, i) => ({
      label: `${c.cls === "branch_primary" ? "主支" : c.cls === "branch_secondary" ? "辅支" : c.cls === "trunk_core_short" ? "干线核心车" : "分叉区间"} #${i + 1}`,
      line: c.cls === "branch_primary" ? "A" : c.cls === "branch_secondary" ? "B" : "C",
      direction: "+",
      minuteInCycle: c.dep,
      kind: c.cls === "branch_primary" ? "main_dep" : "ext_dep",
    })),
    stationOrder: scenario.infrastructure.stations.map((s) => s.id),
    extraMetrics: {
      minJuncGapFwd: stJF.gaps.length ? Math.round(Math.min(...stJF.gaps) * 100) / 100 : T,
      minJuncGapBwd: stJB.gaps.length ? Math.round(Math.min(...stJB.gaps) * 100) / 100 : T,
    },
  };
}

function evaluateP5(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
  const pat = scenario.service_plan.patterns[0];
  const kin = computePatternKinematics(scenario, pat);
  const { fwd, bwd } = getP5DepartureBounds(scenario);
  const depF = draft.depFwd ?? fwd.baseline;
  const depB = draft.depBwd ?? bwd.baseline;
  const hf = draft.extraHoldsFwd ?? {};
  const hb = draft.extraHoldsBwd ?? {};
  const curfew = draft.curfew ?? parseTime(scenario.optimization.constraints?.maintenance_curfew, 36);

  const fwdMap = new Map<string, [number, number]>();
  let cum = 0;
  for (const c of kin.fwd) {
    const arr = depF + c.arrival + cum;
    const h = hf[c.station] ?? 0;
    const dep = depF + c.departure + cum + h;
    fwdMap.set(c.station, [arr, dep]);
    cum += h;
  }
  const termF = fwdMap.get(pat.stops[pat.stops.length - 1])![0];

  const bwdMap = new Map<string, [number, number]>();
  cum = 0;
  for (const c of kin.bwd) {
    const arr = depB + c.arrival + cum;
    const h = hb[c.station] ?? 0;
    const dep = depB + c.departure + cum + h;
    bwdMap.set(c.station, [arr, dep]);
    cum += h;
  }
  const termB = bwdMap.get(pat.stops[0])![0];
  const slack = curfew - Math.max(termF, termB);
  let feasible = slack >= -EPS;
  const infeasibilityReasons: string[] = [];
  if (termF > curfew + EPS) infeasibilityReasons.push(`上行末班终到 ${termF.toFixed(1)}m 超过维修天窗 ${curfew.toFixed(1)}m`);
  if (termB > curfew + EPS) infeasibilityReasons.push(`下行末班终到 ${termB.toFixed(1)}m 超过维修天窗 ${curfew.toFixed(1)}m`);

  const departureChecks = [
    { direction: "上行", departure: depF, bounds: fwd },
    { direction: "下行", departure: depB, bounds: bwd },
  ];
  for (const { direction, departure, bounds } of departureChecks) {
    if (departure < bounds.min - EPS || departure > bounds.max + EPS) {
      feasible = false;
      infeasibilityReasons.push(`${direction}末班始发 ${departure}m 超出调整范围 ${bounds.min}–${bounds.max}m`);
    }
  }

  const ap5 = scenario.timetable.aperiodic ?? {};
  const maxHold = parseTime(ap5.max_station_hold, 4);
  for (const [st, hv] of Object.entries(hf)) {
    if (hv < -EPS || hv > maxHold + EPS) {
      feasible = false;
      infeasibilityReasons.push(`上行 ${st} 站加停 ${hv.toFixed(1)}m 超过上限 ${maxHold}m`);
    }
  }
  for (const [st, hv] of Object.entries(hb)) {
    if (hv < -EPS || hv > maxHold + EPS) {
      feasible = false;
      infeasibilityReasons.push(`下行 ${st} 站加停 ${hv.toFixed(1)}m 超过上限 ${maxHold}m`);
    }
  }

  const extMap = new Map((scenario.infrastructure.external_lines ?? []).map((l) => [l.id, l]));
  const flows: FlowWaitRow[] = [];
  let reached = 0;
  let total = 0;
  for (const fl of scenario.demand.transfer_flows ?? []) {
    const walk = parseTime(fl.walk_time, 2);
    const wt = parseTime(fl.weight);
    const ext = extMap.get(fl.from_line === "A" ? fl.to_line : fl.from_line)!;
    const calls = ext.last_departures ?? ext.hub_calls ?? [];
    const call = calls.find((c) => c.station === fl.hub && c.direction === (fl.from_line === "A" ? fl.to_dir : fl.from_dir))!;
    let margin = 0;
    if (fl.from_line === "A") {
      const aArr = (fl.from_dir === "+" ? fwdMap : bwdMap).get(fl.hub)![0];
      margin = parseTime(call.departure_offset ?? call.arrival_offset) - (aArr + walk);
    } else {
      const aDep = (fl.to_dir === "+" ? fwdMap : bwdMap).get(fl.hub)![1];
      margin = aDep - (parseTime(call.arrival_offset) + walk);
    }
    const ok = margin >= -EPS;
    total += wt;
    if (ok) reached += wt;
    flows.push({ id: fl.id, hub: fl.hub, from: `${fl.from_line}${fl.from_dir}`, to: `${fl.to_line}${fl.to_dir}`, weight: wt, meanWait: ok ? margin : 99, connected: ok, margin });
  }

  const trainRuns: TrainRunLine[] = [
    { id: "A+末班", patternId: pat.id, serviceClass: "full", direction: "+", points: pat.stops.map((s) => ({ station: s, arrival: fwdMap.get(s)![0], departure: fwdMap.get(s)![1] })) },
    { id: "A-末班", patternId: pat.id, serviceClass: "full", direction: "-", points: [...pat.stops].reverse().map((s) => ({ station: s, arrival: bwdMap.get(s)![0], departure: bwdMap.get(s)![1] })) },
  ];

  const lastTrainCutoffByStation: Record<string, number> = {};
  const p5DirectionalCutoffs: Record<string, { fwd?: number; bwd?: number }> = {};
  pat.stops.forEach((s, idx) => {
    const fDep = fwdMap.get(s)?.[1] ?? 0;
    const bDep = bwdMap.get(s)?.[1] ?? 0;
    lastTrainCutoffByStation[s] = Math.max(fDep, bDep);
    p5DirectionalCutoffs[s] = {
      fwd: idx < pat.stops.length - 1 ? fDep : undefined,
      bwd: idx > 0 ? bDep : undefined,
    };
  });

  const feederMarkers: ClockMarker[] = [];
  for (const fl of scenario.demand.transfer_flows ?? []) {
    const ext = extMap.get(fl.from_line === "A" ? fl.to_line : fl.from_line)!;
    const calls = ext.last_departures ?? ext.hub_calls ?? [];
    const call = calls.find((c) => c.station === fl.hub && c.direction === (fl.from_line === "A" ? fl.to_dir : fl.from_dir));
    if (call) {
      feederMarkers.push({
        label: `${fl.hub}|${fl.from_line}${fl.from_dir}→${fl.to_line}${fl.to_dir}`,
        line: fl.from_line,
        direction: fl.to_dir,
        minuteInCycle: parseTime(call.arrival_offset) + parseTime(fl.walk_time, 2),
        kind: "ext_arr",
      });
    }
  }

  const depShift = Math.abs(depF - fwd.baseline) + Math.abs(depB - bwd.baseline);
  const extraHoldSum = Object.values(hf).reduce((s, v) => s + Math.max(0, v), 0) + Object.values(hb).reduce((s, v) => s + Math.max(0, v), 0);
  const netScore = reached - depShift - 2 * extraHoldSum;

  return {
    problemType: "P5",
    feasible,
    infeasibilityReasons,
    primaryMetricLabel: "末班综合得分",
    primaryMetricValue: netScore,
    lowerIsBetter: false,
    meanWait: 0,
    meanGeneralized: netScore,
    fleetIndependent: 2,
    fleetPooled: 2,
    fleetActive: 2,
    maxTph: 4,
    cv: 0,
    reachRate: total > 0 ? reached / total : 1,
    reachedWeight: reached,
    totalWeight: total,
    cycleOrHorizon: curfew,
    playbackWindow: Math.max(curfew + 4, Math.ceil(Math.max(termF, termB) / 5) * 5),
    clockBaseMinute: 1380,
    lastTrainCutoffByStation,
    p5DirectionalCutoffs,
    groups: flows.map((f) => ({ name: `${f.hub} ${f.from}→${f.to} (${f.weight}人)`, share: total > 0 ? f.weight / total : 0, meanWait: f.connected ? f.margin ?? 0 : 99, meanGeneralized: f.connected ? 0 : 1 })),
    flows,
    trainRuns,
    headwayStrip: [],
    clockMarkers: feederMarkers,
    stationOrder: pat.stops,
    extraMetrics: {
      curfewSlack: Math.round(slack * 100) / 100,
      termArrFwd: Math.round(termF * 100) / 100,
      termArrBwd: Math.round(termB * 100) / 100,
      depShift: Math.round(depShift * 100) / 100,
      extraHoldSum: Math.round(extraHoldSum * 100) / 100,
      netScore: Math.round(netScore * 100) / 100,
      maxHold,
    },
  };
}

/** Shared P6 playback window helper so global RAF clock and P6HubSchematic scrubber stay 100% synchronized. */
export function getP6PlaybackWindow(
  scenario: OperatingScenario,
  draft: DraftControls,
  activeScenarioIdx: number,
): number {
  const pert = scenario.timetable.perturbation ?? {};
  const H = parseTime(pert.headway, 10);
  const walk = parseTime(pert.walk, 1.5);
  const ph = draft.plannedPhase ?? walk;
  const cap = draft.holdCap ?? 0;
  const raw = (pert.delay_scenarios as { delay: number | string }[] | undefined) ?? [];
  const sc = raw[Math.min(Math.max(0, activeScenarioIdx), Math.max(0, raw.length - 1))];
  const delay = sc ? parseTime(sc.delay, 2) : 2;
  const ready = delay + walk;
  const caught = ready <= ph + cap + EPS;
  const hold = ready <= ph + EPS ? 0 : caught ? ready - ph : cap;
  const kNext = caught ? 0 : Math.max(1, Math.ceil((ready - ph - EPS) / H));
  const nextDep = ph + kNext * H;
  return Math.max(14, Math.ceil(Math.max(nextDep + 2, ph + hold + 8.5)));
}

function evaluateP6(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
  const pert = scenario.timetable.perturbation ?? {};
  const hB = parseTime(pert.headway, 10);
  const walk = parseTime(pert.walk, 1.5);
  const ph = draft.plannedPhase ?? walk;
  const cap = draft.holdCap ?? 0;

  const ob = scenario.demand.onboard_and_downstream ?? {};
  const nOn = parseTime(ob.onboard_passengers, 0);
  const lamDown = parseTime(ob.downstream_arrival_rate, 0);
  const rec = parseTime(ob.recovery_budget, 0);
  const nT = parseTime(scenario.demand.transfer_flows?.[0]?.weight, 1);
  const wWait = parseTime(scenario.optimization.weights?.wait, 1.5);
  const wRide = parseTime(scenario.optimization.weights?.ride, 1);

  let expTot = 0;
  let expTW = 0;
  let expTC = 0;
  let expOC = 0;
  let expDC = 0;
  let expHold = 0;
  let expNetDelay = 0;
  let catchP = 0;
  const flows: FlowWaitRow[] = [];

  for (const [idx, sc] of (pert.delay_scenarios ?? []).entries()) {
    const delay = parseTime(sc.delay);
    const prob = parseTime(sc.probability);
    const ready = delay + walk;
    let hold = 0;
    let caught = false;
    let tw = 0;
    if (ready <= ph + EPS) {
      hold = 0;
      caught = true;
      tw = Math.max(0, ph - ready);
    } else if (ready <= ph + cap + EPS) {
      hold = ready - ph;
      caught = true;
      tw = 0;
    } else {
      hold = cap;
      caught = false;
      const kNext = Math.max(1, Math.ceil((ready - ph - EPS) / hB));
      tw = ph + kNext * hB - ready;
    }
    const netD = Math.max(0, hold - rec);
    const tc = wWait * nT * tw;
    const oc = wRide * nOn * hold;
    const dc = wWait * lamDown * netD * netD;
    expTot += prob * (tc + oc + dc);
    expTW += prob * tw;
    expTC += prob * tc;
    expOC += prob * oc;
    expDC += prob * dc;
    expHold += prob * hold;
    expNetDelay += prob * netD;
    if (caught) catchP += prob;
    flows.push({
      id: delay === 0 ? `情景 ${idx + 1}（准点）` : `情景 ${idx + 1}（晚点 +${delay}m）`,
      hub: "S1",
      from: "A+",
      to: "B+",
      weight: prob * 100,
      meanWait: tw,
      connected: caught,
      margin: hold,
    });
  }

  return {
    problemType: "P6",
    feasible: true,
    infeasibilityReasons: [],
    primaryMetricLabel: "期望综合代价 (人·min)",
    primaryMetricValue: expTot,
    lowerIsBetter: true,
    meanWait: expTW,
    meanGeneralized: expTot,
    fleetIndependent: 1,
    fleetPooled: 1,
    fleetActive: 1,
    maxTph: 60 / hB,
    cv: 0,
    catchProbability: catchP,
    expectedHold: expHold,
    cycleOrHorizon: hB,
    playbackWindow: hB,
    groups: [
      { name: "换乘客流候车代价", share: expTot > 0 ? expTC / expTot : 0, meanWait: expTW, meanGeneralized: expTC },
      { name: "车上乘客等候延误", share: expTot > 0 ? expOC / expTot : 0, meanWait: expHold, meanGeneralized: expOC },
      { name: "下游乘客连带延误", share: expTot > 0 ? expDC / expTot : 0, meanWait: expNetDelay, meanGeneralized: expDC },
    ],
    flows,
    trainRuns: [],
    headwayStrip: [],
    clockMarkers: [
      { label: "B+ 计划发车", line: "B", direction: "+", minuteInCycle: posMod(ph, hB), kind: "ext_dep" },
      { label: "B+ 最晚等候", line: "B", direction: "+", minuteInCycle: posMod(ph + cap, hB), kind: "main_dep" },
    ],
    stationOrder: ["S0", "S1", "S2"],
    extraMetrics: { transferCost: Math.round(expTC * 100) / 100, onboardCost: Math.round(expOC * 100) / 100, downstreamCost: Math.round(expDC * 100) / 100 },
  };
}

function evaluateP7(scenario: OperatingScenario, draft: DraftControls): EvalOutput {
  const localPat = scenario.service_plan.patterns.find((p) => p.service_class === "local" || p.service_class === "full")!;
  const fullStops = localPat.stops;
  const revStops = [...fullStops].reverse();
  const expStops = draft.expressStops ?? scenario.service_plan.patterns.find((p) => p.service_class === "express")?.stops ?? fullStops;
  const expSet = new Set(expStops);
  const T = draft.cyclePeriod ?? parseTime(scenario.service_plan.periodic_structure?.cycle_headway, 60);
  const kExp = Math.max(0, Math.round(draft.kExpress ?? 0));
  const kLoc = Math.max(1, Math.round(draft.kLocal ?? 8));
  const offExp = draft.expressOffset ?? 0;
  const ovDwell = kExp > 0 ? (draft.overtakeDwell ?? {}) : {};
  const skipSaving = parseTime(scenario.timetable.periodic?.skip_saving_per_stop, 1);

  const stMap = new Map(scenario.infrastructure.stations.map((s) => [s.id, s]));
  const segRunMap = new Map<string, number>();
  for (const s of scenario.infrastructure.segments) {
    segRunMap.set(`${s.from}-${s.to}`, parseTime(s.min_run_fwd, 3));
    segRunMap.set(`${s.to}-${s.from}`, parseTime(s.min_run_bwd ?? s.min_run_fwd, 3));
  }

  const buildDirLocMap = (stopsSeq: string[], extraMap: Record<string, number>) => {
    const m = new Map<string, [number, number]>();
    m.set(stopsSeq[0], [0, 0]);
    let t = 0;
    for (let i = 0; i < stopsSeq.length - 1; i++) {
      const u = stopsSeq[i];
      const v = stopsSeq[i + 1];
      t += segRunMap.get(`${u}-${v}`) ?? 3;
      const dw = i + 1 === stopsSeq.length - 1 ? 0 : parseTime(stMap.get(v)?.min_dwell, 0.5) + (extraMap[v] ?? 0);
      m.set(v, [t, t + dw]);
      t += dw;
    }
    return { map: m, total: m.get(stopsSeq[stopsSeq.length - 1])![0] };
  };

  const buildDirExpMap = (stopsSeq: string[]) => {
    const m = new Map<string, [number, number]>();
    m.set(stopsSeq[0], [0, 0]);
    let t = 0;
    for (let i = 0; i < stopsSeq.length - 1; i++) {
      const u = stopsSeq[i];
      const v = stopsSeq[i + 1];
      let run = segRunMap.get(`${u}-${v}`) ?? 3;
      if (!expSet.has(v)) {
        run = Math.max(0.5, run - skipSaving);
        t += run;
        m.set(v, [t, t]);
      } else {
        t += run;
        const dw = i + 1 === stopsSeq.length - 1 ? 0 : parseTime(stMap.get(v)?.min_dwell, 0.5);
        m.set(v, [t, t + dw]);
        t += dw;
      }
    }
    return { map: m, total: m.get(stopsSeq[stopsSeq.length - 1])![0] };
  };

  const expFwdObj = buildDirExpMap(fullStops);
  const expBwdObj = buildDirExpMap(revStops);
  const expFwd = expFwdObj.map;
  const expBwd = expBwdObj.map;
  const expFwdTot = expFwdObj.total;
  const expBwdTot = expBwdObj.total;

  // Keep original local departure ordering so drag handle identity stays stable across 0m wrap (U08)
  const locDeps =
    draft.localDepartures && draft.localDepartures.length === kLoc
      ? draft.localDepartures.map((d) => posMod(d, T))
      : Array.from({ length: kLoc }, (_, i) => (i * T) / kLoc);
  const expDeps = Array.from({ length: kExp }, (_, i) => posMod(offExp + (i * T) / kExp, T));
  const minH = Math.max(...scenario.infrastructure.segments.map((s) => parseTime(s.min_headway, 2)), 2);
  const ovStationIds = scenario.infrastructure.stations.filter((s) => s.roles.includes("overtaking")).map((s) => s.id);
  const ovStations = new Set(ovStationIds);
  const ovClearList = ovStationIds.map((id) => parseTime(stMap.get(id)?.overtaking_clear_time, minH));
  const clearT = ovClearList.length > 0 ? Math.max(...ovClearList) : minH;
  const bidirectional = Boolean(draft.p7Bidirectional);
  const tb0 = parseTime(stMap.get(fullStops[0])?.min_turnback, 4);
  const tb1 = parseTime(stMap.get(fullStops[fullStops.length - 1])?.min_turnback, 4);
  const tb1Loc = tb1 + Math.max(0, draft.p7LocTurnbackExtra ?? 0);
  const tb1Exp = tb1 + Math.max(0, draft.p7ExpTurnbackExtra ?? 0);

  const checkDirOvertake = (
    stopsList: string[],
    lMaps: Map<string, [number, number]>[],
    lDeps: number[],
    eMap: Map<string, [number, number]>,
    eDeps: number[],
    dirLabel: string,
  ): { ok: boolean; overtook: boolean; counts: Record<string, number>; reason?: string } => {
    let overtookLocal = false;
    const counts: Record<string, number> = Object.fromEntries(ovStationIds.map((s) => [s, 0]));
    const seen = new Set<string>();
    for (let li = 0; li < lDeps.length; li++) {
      const ld = lDeps[li];
      const lm = lMaps[li];
      for (let ei = 0; ei < eDeps.length; ei++) {
        const ed = eDeps[ei];
        for (const shift of [-T, 0, T]) {
          const eds = ed + shift;
          let prevGap = eds + eMap.get(stopsList[0])![1] - (ld + lm.get(stopsList[0])![1]);
          if (Math.abs(prevGap) < minH - EPS) {
            return { ok: false, overtook: false, counts, reason: `${dirLabel}始发站快慢车发车间隔 ${Math.abs(prevGap).toFixed(1)}m < 安全下限 ${minH}m` };
          }
          for (let i = 1; i < stopsList.length; i++) {
            const st = stopsList[i];
            const [la, ld2] = [ld + lm.get(st)![0], ld + lm.get(st)![1]];
            const [ea, ed2] = [eds + eMap.get(st)![0], eds + eMap.get(st)![1]];
            const gArr = ea - la;
            const gDep = ed2 - ld2;
            if ((prevGap > 0 && gArr < minH - EPS) || (prevGap < 0 && gArr > -minH + EPS)) {
              return { ok: false, overtook: false, counts, reason: `${dirLabel}快车在 ${st} 站前追近慢车，到达间隔不足 ${minH}m` };
            }
            if (prevGap > 0 && gDep < 0) {
              if (!ovStations.has(st)) {
                return { ok: false, overtook: false, counts, reason: `${dirLabel} ${st} 站无越行线，快车无法在此超越慢车` };
              }
              if (ea - la < clearT - EPS || ld2 - ed2 < clearT - EPS) {
                return { ok: false, overtook: false, counts, reason: `${dirLabel} ${st} 站越行待避不足（需前 ${clearT}m + 停 0.5m + 后 ${clearT}m = ${(2 * clearT + 0.5).toFixed(1)}m）` };
              }
              overtookLocal = true;
              const key = `${li}|${ei}|${st}`;
              if (!seen.has(key)) {
                seen.add(key);
                counts[st] = (counts[st] ?? 0) + 1;
              }
            } else if (prevGap < 0 && gDep > 0) {
              return { ok: false, overtook: false, counts, reason: `${dirLabel}慢车在 ${st} 站反超快车，时刻冲突` };
            } else if (Math.abs(gDep) < minH - EPS) {
              return { ok: false, overtook: false, counts, reason: `${dirLabel} ${st} 站快慢车离站间隔 ${Math.abs(gDep).toFixed(1)}m < 安全下限 ${minH}m` };
            }
            prevGap = gDep;
          }
        }
      }
    }
    return { ok: true, overtook: overtookLocal, counts };
  };

  // Selective overtaking per direction: choose minimum-dwell feasible map; if infeasible, ONLY dwell where express closes in!
  const pickDirLocalMaps = (
    stopsSeq: string[],
    lDeps: number[],
    eMap: Map<string, [number, number]>,
    eDeps: number[],
    extraMap: Record<string, number>,
    dirLabel: string,
  ): { maps: Map<string, [number, number]>[]; totals: number[] } => {
    const locBase = buildDirLocMap(stopsSeq, {});
    const singleEntries = Object.entries(extraMap).filter(([, v]) => v > EPS);
    const hasExtra = singleEntries.length > 0;
    const locOv = hasExtra ? buildDirLocMap(stopsSeq, extraMap) : locBase;
    const singleMaps = singleEntries.map(([st, v]) => buildDirLocMap(stopsSeq, { [st]: v }));
    const candMaps = [locBase, ...singleMaps, ...(singleMaps.length !== 1 && hasExtra ? [locOv] : [])];

    const maps: Map<string, [number, number]>[] = [];
    const totals: number[] = [];
    for (const ld of lDeps) {
      if (eDeps.length > 0 && hasExtra) {
        let chosen: { map: Map<string, [number, number]>; total: number } | null = null;
        for (const cm of candMaps) {
          if (checkDirOvertake(stopsSeq, [cm.map], [ld], eMap, eDeps, dirLabel).ok) {
            chosen = cm;
            break;
          }
        }
        if (!chosen) {
          // Infeasible fallback: ONLY dwell at overtaking stations where an express actually passes/closes on this local!
          const needed: Record<string, number> = {};
          for (const [st, dw] of singleEntries) {
            const lArr = ld + locBase.map.get(st)![0];
            for (const ed of eDeps) {
              for (const shift of [-T, 0, T]) {
                const eArr = ed + shift + eMap.get(st)![0];
                if (eArr - lArr >= -minH && eArr - lArr <= dw + clearT + 1.0) {
                  needed[st] = dw;
                  break;
                }
              }
            }
          }
          chosen = Object.keys(needed).length > 0 ? buildDirLocMap(stopsSeq, needed) : locBase;
        }
        maps.push(chosen.map);
        totals.push(chosen.total);
      } else {
        const chosen = hasExtra ? locOv : locBase;
        maps.push(chosen.map);
        totals.push(chosen.total);
      }
    }
    return { maps, totals };
  };

  const fwdLoc = pickDirLocalMaps(fullStops, locDeps, expFwd, expDeps, ovDwell, "正向");
  const locMaps = fwdLoc.maps;
  const locTotals = fwdLoc.totals;

  const revLocDeps = locDeps.map((d, i) => posMod(d + locTotals[i] + tb1Loc, T));
  const revExpDeps = expDeps.map((d) => posMod(d + expFwdTot + tb1Exp, T));
  const bwdLoc = pickDirLocalMaps(revStops, revLocDeps, expBwd, revExpDeps, bidirectional ? ovDwell : {}, "返程");
  const revLocMaps = bwdLoc.maps;
  const revLocTotals = bwdLoc.totals;

  let feasible = true;
  const infeasibilityReasons: string[] = [];
  let overtook = false;
  let overtakeCounts: Record<string, number> = Object.fromEntries(ovStationIds.map((s) => [s, 0]));
  if (kExp > 0 && kLoc > 0) {
    const fwdOv = checkDirOvertake(fullStops, locMaps, locDeps, expFwd, expDeps, "正向");
    overtook = fwdOv.overtook;
    overtakeCounts = fwdOv.counts;
    if (!fwdOv.ok) {
      feasible = false;
      if (fwdOv.reason && !infeasibilityReasons.includes(fwdOv.reason)) infeasibilityReasons.push(fwdOv.reason);
    }
  }

  // Strict R01 final-event validation across EVERY station & active direction
  const maxWaitLim = draft.maxLocalWait ?? parseTime(scenario.optimization.constraints?.max_local_wait ?? scenario.timetable.periodic?.max_local_wait, 12);
  let maxLocalGap = 0;

  const validateDirEvents = (
    dirLabel: string,
    stopsList: string[],
    lMaps: Map<string, [number, number]>[],
    lDeps: number[],
    eMap: Map<string, [number, number]>,
    eDeps: number[],
  ) => {
    for (let idx = 0; idx < stopsList.length; idx++) {
      const st = stopsList[idx];
      const isLast = idx === stopsList.length - 1;
      const locStDeps = lDeps.map((d, i) => posMod(d + lMaps[i].get(st)![1], T));
      const expStDeps = eDeps.map((d) => posMod(d + eMap.get(st)![1], T));
      const allStDeps = [...locStDeps, ...expStDeps];
      const allStArrs = [
        ...lDeps.map((d, i) => posMod(d + lMaps[i].get(st)![0], T)),
        ...eDeps.map((d) => posMod(d + eMap.get(st)![0], T)),
      ];
      if (allStDeps.length >= 2 && !isLast) {
        const gAll = cyclicGaps(T, allStDeps);
        const minG = Math.min(...gAll);
        if (minG < minH - EPS) {
          feasible = false;
          const msg = `${dirLabel} ${st} 站同向发车最小间隔 ${minG.toFixed(1)}m < 安全下限 ${minH}m`;
          if (infeasibilityReasons.length < 4 && !infeasibilityReasons.includes(msg)) infeasibilityReasons.push(msg);
        }
      }
      if (allStArrs.length >= 2 && idx > 0) {
        const gArr = cyclicGaps(T, allStArrs);
        const minA = Math.min(...gArr);
        if (minA < minH - EPS) {
          feasible = false;
          const msg = `${dirLabel} ${st} 站同向到达最小间隔 ${minA.toFixed(1)}m < 安全下限 ${minH}m`;
          if (infeasibilityReasons.length < 4 && !infeasibilityReasons.includes(msg)) infeasibilityReasons.push(msg);
        }
      }
      if (locStDeps.length > 0 && !isLast) {
        const gLoc = cyclicGaps(T, locStDeps);
        const mx = Math.max(...gLoc);
        if (mx > maxLocalGap) maxLocalGap = mx;
        if (mx > maxWaitLim + EPS) {
          feasible = false;
          const msg = `${dirLabel} ${st} 站慢车最大间隔 ${mx.toFixed(1)}m 超过上限 ${maxWaitLim}m`;
          if (infeasibilityReasons.length < 4 && !infeasibilityReasons.includes(msg)) infeasibilityReasons.push(msg);
        }
      }
    }
  };

  validateDirEvents("正向", fullStops, locMaps, locDeps, expFwd, expDeps);

  if (bidirectional) {
    if (kExp > 0 && kLoc > 0) {
      const bwdOv = checkDirOvertake(revStops, revLocMaps, revLocDeps, expBwd, revExpDeps, "返程");
      if (!bwdOv.ok) {
        feasible = false;
        if (bwdOv.reason && infeasibilityReasons.length < 4 && !infeasibilityReasons.includes(bwdOv.reason)) {
          infeasibilityReasons.push(bwdOv.reason);
        }
      }
    }
    validateDirEvents("返程", revStops, revLocMaps, revLocDeps, expBwd, revExpDeps);
  }

  const cExp = expFwdTot + tb1Exp + expBwdTot + tb0;
  const locIntervals: [number, number][] = locDeps.map((d, i) => [d, locTotals[i] + tb1Loc + revLocTotals[i] + tb0]);
  const expIntervals: [number, number][] = expDeps.map((d) => [d, cExp]);
  const nLoc = exactPeriodicPooledFleet(T, locIntervals);
  const nExp = kExp > 0 ? exactPeriodicPooledFleet(T, expIntervals) : 0;
  const nInd = nLoc + nExp;
  const nPool = exactPeriodicPooledFleet(T, [...locIntervals, ...expIntervals]);
  const activeFl = draft.sharedPool ? nPool : nInd;
  const maxFl = draft.fleetMaxOverride ?? scenario.service_plan.fleet?.max_trains;
  if (maxFl !== undefined && activeFl > maxFl) {
    feasible = false;
    infeasibilityReasons.push(`需要车底 ${activeFl} 列，超过上限 ${maxFl} 列`);
  }
  const maxTphP7 = (60 * (kLoc + kExp)) / T;
  if (typeof draft.maxTphLimit === "number" && Number.isFinite(draft.maxTphLimit) && maxTphP7 > draft.maxTphLimit + EPS) {
    feasible = false;
    infeasibilityReasons.push(`断面开行频率 ${maxTphP7.toFixed(1)} 列/h 超过上限 ${draft.maxTphLimit} 列/h`);
  }
  // Segment minimum frequency check (matches Python p7_express_local.py!)
  for (const seg of scenario.infrastructure.segments) {
    const reqMin = Math.max(parseTime(seg.min_freq_tph_fwd, 0), parseTime(seg.min_freq_tph_bwd, 0));
    if (reqMin > 0 && maxTphP7 < reqMin - EPS) {
      feasible = false;
      const msg = `区段 ${seg.from}-${seg.to} 开行 ${maxTphP7.toFixed(1)} 列/h，低于最低频率要求 ${reqMin} 列/h`;
      if (infeasibilityReasons.length < 4 && !infeasibilityReasons.includes(msg)) infeasibilityReasons.push(msg);
      break;
    }
  }

  const wWait = parseTime(scenario.optimization.weights?.wait, 1.5);
  const wRide = parseTime(scenario.optimization.weights?.ride, 1);

  const acc = {
    exp: { q: 0, gen: 0, wait: 0, ride: 0, p90: 0, maxW: 0 },
    loc: { q: 0, gen: 0, wait: 0, ride: 0, p90: 0, maxW: 0 },
  };
  for (const blk of scenario.demand.od_blocks ?? []) {
    const vol = parseTime(blk.rate) * (parseTime(blk.t_end) - parseTime(blk.t_start, 0));
    if (vol <= 0 || blk.origin === blk.dest) continue;
    const io = fullStops.indexOf(blk.origin);
    const id = fullStops.indexOf(blk.dest);
    const isFwdOd = id > io;
    const dirLocDeps = isFwdOd ? locDeps : revLocDeps;
    const dirLocMaps = isFwdOd ? locMaps : revLocMaps;
    const dirExpDeps = isFwdOd ? expDeps : revExpDeps;
    const dirExpMap = isFwdOd ? expFwd : expBwd;
    const oSt = blk.origin;
    const dSt = blk.dest;
    const direct: ServiceOpt[] = [];
    dirLocDeps.forEach((ld, li) => {
      const lm = dirLocMaps[li];
      const rLoc = lm.get(dSt)![0] - lm.get(oSt)![1];
      direct.push({ dep: posMod(ld + lm.get(oSt)![1], T), fixedCost: wRide * rLoc, isTransfer: false, ride: rLoc, transferWait: 0 });
    });
    const expOk = kExp > 0 && expSet.has(oSt) && expSet.has(dSt);
    if (expOk) {
      const rExp = dirExpMap.get(dSt)![0] - dirExpMap.get(oSt)![1];
      for (const ed of dirExpDeps) direct.push({ dep: posMod(ed + dirExpMap.get(oSt)![1], T), fixedCost: wRide * rExp, isTransfer: false, ride: rExp, transferWait: 0 });
    }
    const r = evalOdChoice(T, direct, [], wWait, draft.arrivalMode, false);
    const hsOd = evaluateHeadwayStats(T, direct.map((o) => o.dep), draft.arrivalMode);
    const g = expOk ? acc.exp : acc.loc;
    g.q += vol;
    g.gen += vol * r.gen;
    g.wait += vol * r.wait;
    g.ride += vol * r.ride;
    g.p90 += vol * hsOd.p90Wait;
    g.maxW = Math.max(g.maxW, hsOd.maxWait);
  }

  const totQ = acc.exp.q + acc.loc.q;
  const meanGen = totQ > 0 ? (acc.exp.gen + acc.loc.gen) / totQ : 0;
  const meanWait = totQ > 0 ? (acc.exp.wait + acc.loc.wait) / totQ : 0;

  const playbackWindow = 60;
  const trainRuns: TrainRunLine[] = [];
  const maxDur = Math.max(...locTotals, ...revLocTotals, expFwdTot, expBwdTot, 10);
  const startC = -Math.ceil((2 * maxDur + tb0 + Math.max(tb1Loc, tb1Exp)) / T);
  const endC = Math.ceil(playbackWindow / T) + 1;

  for (let c = startC; c <= endC && trainRuns.length < 240; c++) {
    locDeps.forEach((d, idx) => {
      const lm = locMaps[idx];
      const lTot = locTotals[idx];
      const rlm = revLocMaps[idx];
      const rlTot = revLocTotals[idx];
      const t0 = d + c * T;
      if (t0 + lTot >= 0 && t0 <= playbackWindow) {
        trainRuns.push({
          id: `L+${c}_${idx}`,
          patternId: localPat.id,
          serviceClass: "local",
          direction: "+",
          points: fullStops.map((s) => ({ station: s, arrival: t0 + lm.get(s)![0], departure: t0 + lm.get(s)![1] })),
        });
      }
      if (bidirectional) {
        const tb = t0 + lTot + tb1Loc;
        if (tb + rlTot >= 0 && tb <= playbackWindow) {
          trainRuns.push({
            id: `L-${c}_${idx}`,
            patternId: localPat.id,
            serviceClass: "local",
            direction: "-",
            points: revStops.map((s) => ({ station: s, arrival: tb + rlm.get(s)![0], departure: tb + rlm.get(s)![1] })),
          });
        }
      }
    });
    expDeps.forEach((d, idx) => {
      const t0 = d + c * T;
      if (t0 + expFwdTot >= 0 && t0 <= playbackWindow) {
        trainRuns.push({
          id: `E+${c}_${idx}`,
          patternId: "express",
          serviceClass: "express",
          direction: "+",
          points: fullStops.map((s) => ({ station: s, arrival: t0 + expFwd.get(s)![0], departure: t0 + expFwd.get(s)![1] })),
        });
      }
      if (bidirectional) {
        const tb = t0 + expFwdTot + tb1Exp;
        if (tb + expBwdTot >= 0 && tb <= playbackWindow) {
          trainRuns.push({
            id: `E-${c}_${idx}`,
            patternId: "express",
            serviceClass: "express",
            direction: "-",
            points: revStops.map((s) => ({ station: s, arrival: tb + expBwd.get(s)![0], departure: tb + expBwd.get(s)![1] })),
          });
        }
      }
    });
  }

  const allDeps = [
    ...locDeps.map((d) => ({ dep: d, pid: localPat.id, cls: "local" })),
    ...expDeps.map((d) => ({ dep: d, pid: "express", cls: "express" })),
  ].sort((a, b) => a.dep - b.dep);
  const hs = evaluateHeadwayStats(T, allDeps.map((x) => x.dep), draft.arrivalMode);

  const stationDemandRates: Record<string, number> = {};
  for (const s of fullStops) stationDemandRates[s] = expSet.has(s) ? 1.8 : 0.8;

  return {
    problemType: "P7",
    feasible,
    infeasibilityReasons,
    primaryMetricLabel: "人均综合耗时 (min)",
    primaryMetricValue: meanGen,
    lowerIsBetter: true,
    meanWait,
    meanGeneralized: meanGen,
    fleetIndependent: nInd,
    fleetPooled: nPool,
    fleetActive: activeFl,
    fleetMax: maxFl,
    overtakingOccurred: overtook,
    overtakeCounts,
    maxTph: maxTphP7,
    cv: hs.cv,
    cycleOrHorizon: T,
    playbackWindow,
    stationDemandRates,
    groups: [
      ...(acc.exp.q > 0 ? [{ name: "快车直达大站客流", share: acc.exp.q / totQ, meanWait: acc.exp.wait / acc.exp.q, p90Wait: acc.exp.p90 / acc.exp.q, maxWait: acc.exp.maxW, meanRide: acc.exp.ride / acc.exp.q, meanGeneralized: acc.exp.gen / acc.exp.q }] : []),
      ...(acc.loc.q > 0 ? [{ name: "慢车小站客流", share: acc.loc.q / totQ, meanWait: acc.loc.wait / acc.loc.q, p90Wait: acc.loc.p90 / acc.loc.q, maxWait: acc.loc.maxW, meanRide: acc.loc.ride / acc.loc.q, meanGeneralized: acc.loc.gen / acc.loc.q }] : []),
    ],
    flows: [],
    trainRuns,
    headwayStrip: allDeps.map((d, i) => ({ patternId: d.pid, serviceClass: d.cls, departure: d.dep, gap: hs.gaps[i] ?? 0 })),
    clockMarkers: allDeps.slice(0, 12).map((d, i) => ({ label: `${d.cls === "express" ? "快车" : "慢车"} #${i + 1}`, line: d.cls === "express" ? "B" : "A", direction: "+", minuteInCycle: d.dep, kind: d.cls === "express" ? "ext_dep" : "main_dep" })),
    stationOrder: fullStops,
    extraMetrics: {
      localRunTime: Math.max(...locTotals, 0),
      expressRunTime: expFwdTot,
      maxLocalGap: Math.round(maxLocalGap * 10) / 10,
      overtaking: overtook ? "发生物理越行" : "无越行",
      mode: bidirectional ? "双向优化" : "单向优化",
    },
  };
}
