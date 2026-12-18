"use client";

import React from "react";
import type { StationState, WeighingRecord } from "@/core/types";

export interface TelemetryPoint {
  t: number;
  rawKg: number;
  filteredKg: number;
  cells: [number, number, number, number];
}

interface LoadCellChartProps {
  points: TelemetryPoint[];
  state: StationState;
  stdDevKg: number;
  detectedRfid: string | null;
  lockedWeightKg: number | null;
  lastEvent: WeighingRecord | null;
  isPaused: boolean;
}

const STEP_INDEX: Record<StationState, { idx: number; label: string }> = {
  ESPERA: { idx: 0, label: "En espera" },
  PESO_DETECTADO: { idx: 1, label: "Peso detectado" },
  AUDITORIA_CAMARA: { idx: 2, label: "Auditoría visual" },
  ESTABILIZACION_Y_RFID: { idx: 3, label: "Estabilizando peso" },
  GUARDAR: { idx: 4, label: "Ciclo registrado" },
};

const CORNER_LABELS = ["C1", "C2", "C3", "C4"];

function getStatus(
  state: StationState,
  lastEvent: WeighingRecord | null,
  isPaused: boolean,
): { text: string; dot: string; accent: string } {
  if (isPaused) {
    return {
      text: "En pausa",
      dot: "bg-amber-400",
      accent: "text-amber-300",
    };
  }
  if (state === "GUARDAR" && lastEvent) {
    if (lastEvent.audit_status === "DESCARTADA_DOBLE_ANIMAL") {
      return {
        text: "Descartada · Doble animal",
        dot: "bg-red-500",
        accent: "text-red-400",
      };
    }
    if (lastEvent.audit_status === "DESCARTADA_INESTABLE") {
      return {
        text: "Descartada · Inestable",
        dot: "bg-amber-500",
        accent: "text-amber-400",
      };
    }
    if (lastEvent.audit_status === "DESCARTADA_SIN_RFID") {
      return {
        text: "Descartada · Sin RFID",
        dot: "bg-amber-500",
        accent: "text-amber-400",
      };
    }
    return {
      text: "Pesada válida",
      dot: "bg-emerald-500",
      accent: "text-emerald-400",
    };
  }
  if (state === "ESPERA") {
    return { text: "Plataforma libre", dot: "bg-[#525252]", accent: "text-[#888888]" };
  }
  return {
    text: STEP_INDEX[state].label,
    dot: "bg-white animate-pulse",
    accent: "text-white",
  };
}

export function LoadCellChart({
  points,
  state,
  stdDevKg,
  detectedRfid,
  lockedWeightKg,
  lastEvent,
  isPaused,
}: LoadCellChartProps) {
  const width = 620;
  const height = 104;
  const padLeft = 34;
  const padRight = 8;
  const padTop = 8;
  const padBottom = 14;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const latest = points[points.length - 1];
  const latestRaw = latest?.rawKg ?? 0;
  const latestFiltered = latest?.filteredKg ?? 0;
  const latestCells = latest?.cells ?? [0, 0, 0, 0];

  const heroWeight = lockedWeightKg ?? (latestFiltered > 10 ? latestFiltered : latestRaw);
  const stepMeta = STEP_INDEX[state];
  const status = getStatus(state, lastEvent, isPaused);

  let maxVal = 600;
  for (const p of points) {
    if (p.rawKg > maxVal - 40) {
      maxVal = Math.min(1100, Math.ceil((p.rawKg + 80) / 100) * 100);
    }
  }

  const yOf = (kg: number) =>
    padTop + plotH - (Math.max(0, Math.min(maxVal, kg)) / maxVal) * plotH;
  const xOf = (idx: number, total: number) =>
    padLeft + (total <= 1 ? plotW : (idx / (total - 1)) * plotW);

  const rawPolyline = points
    .map((p, idx) => `${xOf(idx, points.length).toFixed(1)},${yOf(p.rawKg).toFixed(1)}`)
    .join(" ");

  const filteredPolyline = points
    .map(
      (p, idx) =>
        `${xOf(idx, points.length).toFixed(1)},${yOf(p.filteredKg).toFixed(1)}`,
    )
    .join(" ");

  const triggerY = yOf(80);
  const gridLevels = [0, Math.round(maxVal * 0.5), maxVal];

  return (
    <div className="grid grid-cols-1 border-t border-[#1f1f1f] bg-[#080808] sm:grid-cols-[248px_minmax(0,1fr)]">
      {/* Left: Hero Live Weight Readout + Status */}
      <div className="flex flex-col justify-between border-b border-[#1f1f1f] p-4 sm:border-r sm:border-b-0">
        <div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${status.dot}`} />
              <span className={`truncate text-xs font-medium ${status.accent}`}>
                {status.text}
              </span>
            </div>
            <span className="shrink-0 font-mono text-[10px] text-[#555555] tabular-nums">
              {stepMeta.idx + 1}/5
            </span>
          </div>

          <div className="mt-2 grid grid-cols-5 gap-1">
            {[0, 1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className={`h-[2px] rounded-full transition-colors ${
                  i < stepMeta.idx
                    ? "bg-[#525252]"
                    : i === stepMeta.idx
                      ? "bg-white"
                      : "bg-[#1a1a1a]"
                }`}
              />
            ))}
          </div>

          <div className="mt-3.5 flex items-baseline gap-1.5">
            <span className="font-mono text-3xl font-semibold tracking-tight text-white tabular-nums">
              {heroWeight.toFixed(1)}
            </span>
            <span className="text-xs text-[#666666]">kg</span>
          </div>
        </div>

        <div className="mt-3 flex flex-col gap-1 border-t border-[#161616] pt-2.5 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="text-[#666666]">Estabilidad</span>
            <span
              className={`font-mono tabular-nums ${
                Number.isFinite(stdDevKg) && stdDevKg < 1.5
                  ? "text-emerald-400"
                  : "text-[#a1a1aa]"
              }`}
            >
              {Number.isFinite(stdDevKg) ? `±${stdDevKg.toFixed(2)} kg` : "—"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#666666]">Caravana</span>
            <span className="truncate font-mono text-[#d4d4d4] tabular-nums">
              {detectedRfid ?? "—"}
            </span>
          </div>
        </div>
      </div>

      {/* Right: 20 Hz Live Signal Waveform + 4 Corner Load Balance */}
      <div className="flex flex-col justify-between p-4">
        <div className="mb-1.5 flex items-center justify-between text-[11px]">
          <span className="font-medium text-[#a1a1aa]">Señal dinámica 20 Hz</span>
          <div className="flex items-center gap-3 text-[#666666]">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-[1.5px] w-2.5 bg-[#666666]" />
              Cruda ({latestRaw.toFixed(0)} kg)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-[2px] w-2.5 bg-emerald-400" />
              Filtrada
            </span>
          </div>
        </div>

        <div className="overflow-hidden rounded border border-[#1a1a1a] bg-black">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-[96px] w-full"
            preserveAspectRatio="none"
          >
            {gridLevels.map((lvl) => {
              const y = yOf(lvl);
              return (
                <g key={lvl}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="#141414"
                    strokeWidth="1"
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="#525252"
                    fontSize="9"
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {lvl}
                  </text>
                </g>
              );
            })}

            <line
              x1={padLeft}
              y1={triggerY}
              x2={width - padRight}
              y2={triggerY}
              stroke="#2a2a2a"
              strokeDasharray="3 3"
              strokeWidth="1"
            />

            {points.length > 1 && (
              <polyline
                fill="none"
                stroke="#666666"
                strokeWidth="1.2"
                points={rawPolyline}
              />
            )}

            {points.length > 1 && (
              <polyline
                fill="none"
                stroke="#22c55e"
                strokeWidth="2"
                points={filteredPolyline}
              />
            )}
          </svg>
        </div>

        {/* Sleek inline 4-cell corner distribution */}
        <div className="mt-2.5 grid grid-cols-4 gap-2">
          {latestCells.map((kg, idx) => {
            const pct = Math.min(100, (kg / 320) * 100);
            return (
              <div key={CORNER_LABELS[idx]} className="flex flex-col gap-1">
                <div className="flex items-center justify-between font-mono text-[10px]">
                  <span className="text-[#666666]">{CORNER_LABELS[idx]}</span>
                  <span className="text-[#d4d4d4] tabular-nums">{kg.toFixed(0)} kg</span>
                </div>
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-[#1a1a1a]">
                  <div
                    className="h-full rounded-full bg-[#e5e5e5] transition-[width] duration-75"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
