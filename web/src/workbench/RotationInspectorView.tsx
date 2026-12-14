import React, { useEffect, useState } from "react";
import { RefreshCw, AlertTriangle } from "lucide-react";
import type { RotationInspectResult } from "../bridge/client";

interface Props {
  rotationResult: RotationInspectResult | null;
  sharedPool: boolean;
  onRefresh: (poolMode?: string) => void;
  onJumpToStation: (station: string, timeMin: number, label: string) => void;
}

export const RotationInspectorView: React.FC<Props> = ({
  rotationResult,
  sharedPool,
  onRefresh,
  onJumpToStation,
}) => {
  const [poolMode, setPoolMode] = useState<string>(sharedPool ? "endpoint_pool" : "independent");

  useEffect(() => {
    onRefresh(poolMode);
  }, [poolMode]);

  const vehicles = rotationResult?.vehicles ?? [];
  const maxTime = Math.max(
    40,
    ...(vehicles.flatMap((v) => v.legs.map((l) => l.cycle_end)) || [60]),
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-white text-xs text-[#172822]">
      {/* Top F2 Marginal Slack & Pool Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dce6e0] bg-[#f8faf9] px-3 py-2">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center rounded border border-[#ccd8d1] bg-white p-0.5 text-[11px]">
            {(
              [
                ["independent", "各交路独立配车"],
                ["endpoint_pool", "端点共池套跑"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setPoolMode(k)}
                className={`rounded px-2 py-0.5 font-semibold ${
                  poolMode === k ? "bg-[#124f40] text-white" : "text-[#4b6158] hover:bg-[#f4f6f4]"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {rotationResult && (
            <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
              <span>
                总车底 <b className="text-[#124f40]">{rotationResult.total_fleet}</b>
                {rotationResult.fleet_max ? ` / ${rotationResult.fleet_max}` : ""} 列
              </span>
              <span className="rounded border border-[#dce6e0] bg-white px-2 py-0.5 text-[#1d5e8a]">
                F2 阶跃边际：缩短 {rotationResult.marginal_fleet_slack.reduction_to_save_one_min.toFixed(2)}m 周转可减 1 列
              </span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => onRefresh(poolMode)}
          className="inline-flex items-center gap-1 rounded border border-[#ccd8d1] bg-white px-2 py-1 text-[11px] font-semibold hover:bg-[#f4f6f4]"
        >
          <RefreshCw className="h-3 w-3" /> 刷新周转链
        </button>
      </div>

      {/* Turnaround Buffer Warnings */}
      {rotationResult && rotationResult.min_buffer_warnings.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-amber-200 bg-amber-50/70 px-3 py-1.5 text-[11px] text-amber-950">
          {rotationResult.min_buffer_warnings.map((w, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => onJumpToStation(w.station, 0, w.code)}
              className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 font-medium hover:bg-amber-100"
            >
              <AlertTriangle className="h-3 w-3 text-[#b45309]" />
              {w.message}
            </button>
          ))}
        </div>
      )}

      {/* Gantt Chart */}
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {vehicles.length === 0 ? (
          <div className="py-12 text-center text-[#4b6158]">暂无车底周转链数据，请点击右上角「刷新周转链」。</div>
        ) : (
          <div className="space-y-1.5">
            {vehicles.map((veh) => (
              <div key={veh.vehicle_id} className="grid grid-cols-[64px_minmax(0,1fr)_120px] items-center gap-2">
                <span className="font-mono text-[11px] font-bold text-[#124f40]">{veh.vehicle_id}</span>
                <div className="relative h-7 w-full rounded border border-[#e5ece8] bg-[#f4f6f4]">
                  {veh.legs.map((leg, li) => {
                    const leftF = (leg.fwd_start / maxTime) * 100;
                    const wF = Math.max(1.5, ((leg.fwd_end - leg.fwd_start) / maxTime) * 100);
                    const leftTb = (leg.fwd_end / maxTime) * 100;
                    const wTb = Math.max(1, ((leg.bwd_start - leg.fwd_end) / maxTime) * 100);
                    const leftB = (leg.bwd_start / maxTime) * 100;
                    const wB = Math.max(1.5, ((leg.bwd_end - leg.bwd_start) / maxTime) * 100);
                    const tbTight = leg.tb_end_buffer < 0.5 && leg.tb_end_buffer >= 0;
                    const tbErr = leg.tb_end_buffer < 0;
                    return (
                      <React.Fragment key={li}>
                        <div
                          style={{ left: `${leftF}%`, width: `${wF}%` }}
                          title={`正向 ${leg.pattern_id} (${leg.origin}→${leg.terminus}) ${leg.fwd_start}–${leg.fwd_end}m`}
                          className="absolute top-0.5 bottom-0.5 flex items-center truncate rounded-l bg-[#124f40] px-1 text-[10px] leading-normal text-white"
                        >
                          {leg.origin}→{leg.terminus}
                        </div>
                        <button
                          type="button"
                          onClick={() => onJumpToStation(leg.terminus, leg.fwd_end, `折返 ${leg.tb_end_duration}m`)}
                          style={{ left: `${leftTb}%`, width: `${wTb}%` }}
                          title={`终点 ${leg.terminus} 折返 ${leg.tb_end_duration}m（最小 ${leg.tb_end_min}m，余量 ${leg.tb_end_buffer}m）`}
                          className={`absolute top-0.5 bottom-0.5 flex items-center justify-center border font-mono text-[9.5px] font-bold leading-none ${
                            tbErr
                              ? "border-[#b91c1c] bg-red-200 text-red-900"
                              : tbTight
                                ? "border-[#b45309] bg-amber-100 text-amber-900"
                                : "border-[#cbd5e1] bg-[#e2e8f0] text-[#334155]"
                          }`}
                        >
                          {tbErr ? "■" : tbTight ? "▲" : ""}
                        </button>
                        <div
                          style={{ left: `${leftB}%`, width: `${wB}%` }}
                          title={`返程 ${leg.pattern_id} (${leg.terminus}→${leg.origin}) ${leg.bwd_start}–${leg.bwd_end}m`}
                          className="absolute top-0.5 bottom-0.5 flex items-center truncate rounded-r bg-[#3b8272] px-1 text-[10px] leading-normal text-white"
                        >
                          {leg.terminus}→{leg.origin}
                        </div>
                      </React.Fragment>
                    );
                  })}
                </div>
                <span className="truncate text-right font-mono text-[10px] text-[#4b6158] tabular-nums">
                  {veh.legs[0]?.pattern_id} · 折返 {veh.legs[0]?.tb_end_duration}m
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
