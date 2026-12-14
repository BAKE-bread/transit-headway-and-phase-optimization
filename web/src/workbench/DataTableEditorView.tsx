import React, { useMemo, useState } from "react";
import { ClipboardPaste, Plus } from "lucide-react";
import type { DraftControls, OperatingScenario } from "../evaluator/types";
import { parseTime } from "../evaluator/core";

interface Props {
  scenario: OperatingScenario;
  draft: DraftControls;
  onUpdateScenario: (updater: (prev: OperatingScenario) => OperatingScenario) => void;
  onUpdateDraft: (patch: Partial<DraftControls>) => void;
}

type TableId = "stations" | "segments" | "patterns" | "external" | "demand" | "special";

export const DataTableEditorView: React.FC<Props> = ({ scenario, draft, onUpdateScenario, onUpdateDraft }) => {
  const pt = scenario.meta.problem_type;
  const [activeTable, setActiveTable] = useState<TableId>("stations");
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);

  const tables: { id: TableId; label: string; count: number; visible: boolean }[] = useMemo(
    () => [
      { id: "stations", label: "车站与设施", count: scenario.infrastructure.stations.length, visible: true },
      { id: "segments", label: "区间运时与约束", count: scenario.infrastructure.segments.length, visible: scenario.infrastructure.segments.length > 0 },
      { id: "patterns", label: "交路与停站矩阵", count: scenario.service_plan.patterns.length, visible: scenario.service_plan.patterns.length > 0 },
      {
        id: "external",
        label: "外线与换乘通道",
        count: (scenario.infrastructure.external_lines?.length ?? 0) + (scenario.demand.transfer_flows?.length ?? 0),
        visible: ["P2", "P5", "P6"].includes(pt),
      },
      { id: "demand", label: "客流与 OD 需求", count: scenario.demand.od_blocks?.length ?? 0, visible: (scenario.demand.od_blocks?.length ?? 0) > 0 },
      {
        id: "special",
        label: pt === "P6" ? "延误概率分布表" : pt === "P7" ? "越行待避指定表" : "发车时刻明细表",
        count: pt === "P6" ? ((scenario.timetable.perturbation?.delay_scenarios as any[])?.length ?? 0) : (draft.departures?.length ?? 0),
        visible: ["P0", "P1", "P6", "P7"].includes(pt),
      },
    ],
    [scenario, pt, draft.departures],
  );

  const visibleTables = tables.filter((t) => t.visible);
  const effTable = visibleTables.some((t) => t.id === activeTable) ? activeTable : visibleTables[0].id;

  // Support Ctrl+V CSV/TSV paste on OD demand table
  const handleDemandPaste = (e: React.ClipboardEvent) => {
    const raw = e.clipboardData.getData("text");
    if (!raw || !raw.includes("\n")) return;
    e.preventDefault();
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const parsed: { origin: string; dest: string; t_start: number; t_end: number; rate: number }[] = [];
    for (const line of lines) {
      const cols = line.split(/[\t,]/).map((c) => c.trim());
      if (cols.length >= 3 && cols[0].startsWith("S") && cols[1].startsWith("S")) {
        const rate = Number(cols[cols.length - 1]);
        if (Number.isFinite(rate) && rate >= 0) {
          parsed.push({
            origin: cols[0],
            dest: cols[1],
            t_start: cols.length >= 5 ? Number(cols[2]) || 0 : 0,
            t_end: cols.length >= 5 ? Number(cols[3]) || 60 : 60,
            rate,
          });
        }
      }
    }
    if (parsed.length > 0) {
      onUpdateScenario((s) => {
        s.demand.od_blocks = parsed;
        return s;
      });
      setPasteNotice(`已从剪贴板导入 ${parsed.length} 条 OD 记录`);
    }
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-[164px_minmax(0,1fr)] divide-x divide-[#dce6e0] bg-white text-xs text-[#172822]">
      {/* Left table directory */}
      <div className="overflow-y-auto bg-[#f8faf9] p-2 space-y-1">
        <div className="px-1.5 py-1 text-[10.5px] font-bold text-[#4b6158]">数据表目录 ({pt})</div>
        {visibleTables.map((tb) => (
          <button
            key={tb.id}
            type="button"
            onClick={() => {
              setActiveTable(tb.id);
              setPasteNotice(null);
            }}
            className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] font-medium ${
              effTable === tb.id ? "bg-[#124f40] text-white" : "text-[#172822] hover:bg-[#e9f2ec]"
            }`}
          >
            <span className="truncate">{tb.label}</span>
            <span className={`font-mono text-[10px] ${effTable === tb.id ? "text-emerald-100" : "text-[#4b6158]"}`}>
              {tb.count}
            </span>
          </button>
        ))}
      </div>

      {/* Right dense spreadsheet grid */}
      <div className="flex min-h-0 flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#e5ece8] bg-[#fafcfb] px-3 py-1.5 text-[11px]">
          <span className="font-bold text-[#172822]">{visibleTables.find((t) => t.id === effTable)?.label}</span>
          <div className="flex items-center gap-2 text-[10.5px] text-[#4b6158]">
            {pasteNotice && <span className="rounded bg-[#e9f2ec] px-1.5 py-0.5 font-semibold text-[#124f40]">{pasteNotice}</span>}
            {effTable === "demand" && (
              <span className="inline-flex items-center gap-1">
                <ClipboardPaste className="h-3 w-3" /> 支持表格区 Ctrl+V 粘贴 CSV/TSV
              </span>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto" onPaste={effTable === "demand" ? handleDemandPaste : undefined}>
          {/* 1. Stations Table */}
          {effTable === "stations" && (
            <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
              <thead className="sticky top-0 bg-[#f4f6f4] text-[#4b6158]">
                <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                  <th className="px-2">站号</th>
                  <th className="px-2">角色标记</th>
                  <th className="px-2 text-right">最小停站 (m)</th>
                  <th className="px-2 text-right">最小折返 (m)</th>
                  <th className="px-2 text-right">折返上限 (列/h)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef2f0]">
                {scenario.infrastructure.stations.map((st, idx) => (
                  <tr key={st.id} className="leading-normal hover:bg-[#fafcfb] [&>td]:py-1">
                    <td className="px-2 font-bold text-[#124f40]">{st.id}</td>
                    <td className="px-2">
                      <div className="flex flex-wrap gap-1">
                        {(["hub", "turnback", "overtaking"] as const).map((role) => {
                          const has = st.roles.includes(role);
                          return (
                            <button
                              key={role}
                              type="button"
                              onClick={() =>
                                onUpdateScenario((s) => {
                                  const cur = s.infrastructure.stations[idx].roles;
                                  s.infrastructure.stations[idx].roles = has
                                    ? cur.filter((r) => r !== role)
                                    : [...cur, role];
                                  return s;
                                })
                              }
                              className={`rounded px-1.5 py-0.5 text-[10px] ${
                                has ? "bg-[#124f40] text-white" : "border border-[#dce6e0] text-[#64748b]"
                              }`}
                            >
                              {role === "hub" ? "枢纽" : role === "turnback" ? "折返" : "越行"}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(st.min_dwell, 0.5)}
                        min={0}
                        max={5}
                        step={0.25}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            s.infrastructure.stations[idx].min_dwell = v;
                            return s;
                          })
                        }
                      />
                    </td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(st.min_turnback, 3)}
                        min={1}
                        max={12}
                        step={0.5}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            s.infrastructure.stations[idx].min_turnback = v;
                            return s;
                          })
                        }
                      />
                    </td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(st.turnback_max_tph, 24)}
                        min={6}
                        max={42}
                        step={2}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            s.infrastructure.stations[idx].turnback_max_tph = v;
                            return s;
                          })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {/* 2. Segments Table */}
          {effTable === "segments" && (
            <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
              <thead className="sticky top-0 bg-[#f4f6f4] text-[#4b6158]">
                <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                  <th className="px-2">区间</th>
                  <th className="px-2 text-right">正向运时 (m)</th>
                  <th className="px-2 text-right">反向运时 (m)</th>
                  <th className="px-2 text-right">最小追踪 (m)</th>
                  <th className="px-2 text-right">正向保底 (列/h)</th>
                  <th className="px-2 text-right">反向保底 (列/h)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef2f0]">
                {scenario.infrastructure.segments.map((seg, idx) => (
                  <tr key={`${seg.from}-${seg.to}`} className="leading-normal hover:bg-[#fafcfb] [&>td]:py-1">
                    <td className="px-2 font-bold text-[#172822]">
                      {seg.from} → {seg.to}
                    </td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(seg.min_run_fwd, 2)}
                        min={0.5}
                        max={20}
                        step={0.25}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            s.infrastructure.segments[idx].min_run_fwd = v;
                            return s;
                          })
                        }
                      />
                    </td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(seg.min_run_bwd ?? seg.min_run_fwd, 2)}
                        min={0.5}
                        max={20}
                        step={0.25}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            s.infrastructure.segments[idx].min_run_bwd = v;
                            return s;
                          })
                        }
                      />
                    </td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(seg.min_headway, 2)}
                        min={1.5}
                        max={10}
                        step={0.25}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            s.infrastructure.segments[idx].min_headway = v;
                            return s;
                          })
                        }
                      />
                    </td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(seg.min_freq_tph_fwd, 0)}
                        min={0}
                        max={36}
                        step={1}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            s.infrastructure.segments[idx].min_freq_tph_fwd = v;
                            return s;
                          })
                        }
                      />
                    </td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(seg.min_freq_tph_bwd, 0)}
                        min={0}
                        max={36}
                        step={1}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            s.infrastructure.segments[idx].min_freq_tph_bwd = v;
                            return s;
                          })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {/* 3. Patterns & Stopping Matrix */}
          {effTable === "patterns" && (
            <div className="p-3 space-y-2">
              {scenario.service_plan.patterns.map((p) => (
                <div key={p.id} className="rounded border border-[#dce6e0] p-2">
                  <div className="mb-1 flex items-center justify-between font-mono text-[11px]">
                    <span className="font-bold text-[#124f40]">{p.id}</span>
                    <span className="text-[#4b6158]">
                      类别: {p.service_class} · 停靠 {p.stops.length} 站 ({p.stops[0]}–{p.stops[p.stops.length - 1]})
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                    {p.stops.map((st) => (
                      <span key={st} className="rounded bg-[#f4f6f4] px-1.5 py-0.5 text-[#172822]">
                        {st}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 4. External Lines & Transfer Flows (P2/P5/P6) */}
          {effTable === "external" && (
            <div className="space-y-3 p-3">
              {(scenario.demand.transfer_flows?.length ?? 0) > 0 && (
                <div>
                  <div className="mb-1 text-[11px] font-bold text-[#172822]">换乘客流表</div>
                  <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                    <thead className="bg-[#f4f6f4] text-[#4b6158]">
                      <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                        <th className="px-2">ID</th>
                        <th className="px-2">枢纽</th>
                        <th className="px-2">方向流向</th>
                        <th className="px-2 text-right">客流权重 (人)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eef2f0]">
                      {(scenario.demand.transfer_flows ?? []).map((fl, idx) => (
                        <tr key={fl.id} className="h-7">
                          <td className="px-2 font-bold text-[#124f40]">{fl.id}</td>
                          <td className="px-2">{fl.hub}</td>
                          <td className="px-2">
                            {fl.from_line}
                            {fl.from_dir} → {fl.to_line}
                            {fl.to_dir}
                          </td>
                          <td className="px-2 text-right">
                            <CellNum
                              value={parseTime(fl.weight, 50)}
                              min={0}
                              max={2000}
                              step={5}
                              onChange={(v) =>
                                onUpdateScenario((s) => {
                                  if (s.demand.transfer_flows) s.demand.transfer_flows[idx].weight = v;
                                  return s;
                                })
                              }
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {(scenario.infrastructure.transfers?.length ?? 0) > 0 && (
                <div>
                  <div className="mb-1 text-[11px] font-bold text-[#172822]">换乘通道步行时间</div>
                  <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                    <thead className="bg-[#f4f6f4] text-[#4b6158]">
                      <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                        <th className="px-2">枢纽</th>
                        <th className="px-2">通道</th>
                        <th className="px-2 text-right">步行时间 (m)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eef2f0]">
                      {(scenario.infrastructure.transfers ?? []).map((tr, idx) => (
                        <tr key={idx} className="h-7">
                          <td className="px-2 font-bold">{tr.hub}</td>
                          <td className="px-2">
                            {tr.from_line}
                            {tr.from_dir} → {tr.to_line}
                            {tr.to_dir}
                          </td>
                          <td className="px-2 text-right">
                            <CellNum
                              value={parseTime(tr.walk_time, 2)}
                              min={0.5}
                              max={10}
                              step={0.25}
                              onChange={(v) =>
                                onUpdateScenario((s) => {
                                  if (s.infrastructure.transfers) s.infrastructure.transfers[idx].walk_time = v;
                                  return s;
                                })
                              }
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* 5. OD Demand Table */}
          {effTable === "demand" && (
            <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
              <thead className="sticky top-0 bg-[#f4f6f4] text-[#4b6158]">
                <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                  <th className="px-2">起点</th>
                  <th className="px-2">讫点</th>
                  <th className="px-2 text-right">起始 (m)</th>
                  <th className="px-2 text-right">终止 (m)</th>
                  <th className="px-2 text-right">到达率 (人/m)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eef2f0]">
                {(scenario.demand.od_blocks ?? []).map((blk, idx) => (
                  <tr key={idx} className="leading-normal hover:bg-[#fafcfb] [&>td]:py-1">
                    <td className="px-2 font-bold text-[#124f40]">{blk.origin}</td>
                    <td className="px-2">{blk.dest}</td>
                    <td className="px-2 text-right">{parseTime(blk.t_start, 0)}</td>
                    <td className="px-2 text-right">{parseTime(blk.t_end, 60)}</td>
                    <td className="px-2 text-right">
                      <CellNum
                        value={parseTime(blk.rate, 1)}
                        min={0}
                        max={200}
                        step={0.5}
                        onChange={(v) =>
                          onUpdateScenario((s) => {
                            if (s.demand.od_blocks) s.demand.od_blocks[idx].rate = v;
                            return s;
                          })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {/* 6. Special Table (P0/P1 departures, P6 delay scenarios, P7 overtake dwells) */}
          {effTable === "special" && (
            <div className="p-3 space-y-2">
              {pt === "P6" && (
                <>
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#172822]">A 线离散晚点分布（概率和须等于 1.00）</span>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateScenario((s) => {
                          const list = (s.timetable.perturbation?.delay_scenarios as any[]) ?? [];
                          list.push({ delay: 4, probability: 0 });
                          return s;
                        })
                      }
                      className="inline-flex items-center gap-0.5 rounded border border-[#ccd8d1] px-2 py-0.5 text-[10.5px]"
                    >
                      <Plus className="h-3 w-3" /> 添加情景
                    </button>
                  </div>
                  <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                    <thead className="bg-[#f4f6f4] text-[#4b6158]">
                      <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                        <th className="px-2">情景 #</th>
                        <th className="px-2 text-right">晚点时长 (m)</th>
                        <th className="px-2 text-right">发生概率</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eef2f0]">
                      {((scenario.timetable.perturbation?.delay_scenarios as any[]) ?? []).map((sc, idx) => (
                        <tr key={idx} className="h-7">
                          <td className="px-2 font-bold">#{idx + 1}</td>
                          <td className="px-2 text-right">
                            <CellNum
                              value={parseTime(sc.delay, 0)}
                              min={0}
                              max={20}
                              step={0.5}
                              onChange={(v) =>
                                onUpdateScenario((s) => {
                                  (s.timetable.perturbation!.delay_scenarios as any[])[idx].delay = v;
                                  return s;
                                })
                              }
                            />
                          </td>
                          <td className="px-2 text-right">
                            <CellNum
                              value={parseTime(sc.probability, 0)}
                              min={0}
                              max={1}
                              step={0.05}
                              onChange={(v) =>
                                onUpdateScenario((s) => {
                                  (s.timetable.perturbation!.delay_scenarios as any[])[idx].probability = v;
                                  return s;
                                })
                              }
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              {(pt === "P0" || pt === "P1") && (
                <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                  <thead className="bg-[#f4f6f4] text-[#4b6158]">
                    <tr className="border-b border-[#ccd8d1] leading-normal [&>th]:py-1.5">
                      <th className="px-2">班次</th>
                      <th className="px-2 text-right">始发时刻 (m)</th>
                      <th className="px-2 text-right">与前班间隔 (m)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eef2f0]">
                    {(draft.departures ?? []).map((d, idx, arr) => (
                      <tr key={idx} className="h-7">
                        <td className="px-2 font-bold text-[#124f40]">#{idx + 1}</td>
                        <td className="px-2 text-right">
                          <CellNum
                            value={d}
                            min={idx === 0 ? 1 : arr[idx - 1] + 1}
                            max={idx === arr.length - 1 ? d : arr[idx + 1] - 1}
                            step={0.5}
                            disabled={idx === arr.length - 1}
                            onChange={(v) => {
                              const next = [...arr];
                              next[idx] = v;
                              onUpdateDraft({ departures: next });
                            }}
                          />
                        </td>
                        <td className="px-2 text-right text-[#4b6158]">{(idx === 0 ? d : d - arr[idx - 1]).toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {pt === "P7" && (
                <div className="space-y-2 text-[11px]">
                  <div className="font-semibold text-[#172822]">越行站待避加停时长 (min)</div>
                  {scenario.infrastructure.stations
                    .filter((s) => s.roles.includes("overtaking"))
                    .map((st) => (
                      <div key={st.id} className="flex items-center justify-between rounded border border-[#e5ece8] px-3 py-1.5">
                        <span className="font-mono font-bold text-[#124f40]">{st.id} 越行站</span>
                        <CellNum
                          value={draft.overtakeDwell?.[st.id] ?? 0}
                          min={0}
                          max={8}
                          step={0.5}
                          onChange={(v) => {
                            const next = { ...(draft.overtakeDwell ?? {}) };
                            if (v > 0) next[st.id] = v;
                            else delete next[st.id];
                            onUpdateDraft({ overtakeDwell: next });
                          }}
                        />
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const CellNum: React.FC<{
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}> = ({ value, min, max, step, disabled, onChange }) => (
  <input
    type="number"
    min={min}
    max={max}
    step={step}
    disabled={disabled}
    value={Number(value.toFixed(2))}
    onChange={(e) => {
      const n = Number(e.target.value);
      if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n)));
    }}
    className="w-20 rounded border border-[#dce6e0] bg-white px-1.5 py-0.5 text-right font-mono text-[11px] focus:border-[#124f40] focus:outline-none disabled:bg-[#f4f6f4] disabled:text-[#64748b]"
  />
);
