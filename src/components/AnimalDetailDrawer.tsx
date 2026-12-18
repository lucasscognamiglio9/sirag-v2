"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import type { AlertRecord, AnimalRecord, WeighingRecord } from "@/core";

interface AnimalDetailDrawerProps {
  animal: AnimalRecord;
  lotDisplayName: string;
  lotStage: string;
  weighings: WeighingRecord[];
  liveRfidTimestamps: Set<string>;
  alerts: AlertRecord[];
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  positionLabel?: string;
}

interface DailyPoint {
  day: number;
  timestamp: number;
  kg: number;
  deltaFromPrev: number | null;
  stdDevKg: number | null;
  isLive: boolean;
}

function shortTag(rfid: string): string {
  return rfid.length > 6 ? rfid.slice(-4) : rfid;
}

function estimateDaysToTarget(
  weightKg: number | null,
  targetKg: number,
  gdp: number | null,
): string {
  if (weightKg === null) return "—";
  if (weightKg >= targetKg) return "Listo hoy";
  if (gdp === null || gdp <= 0.05) return "En revisión";
  const days = Math.ceil((targetKg - weightKg) / gdp);
  return days > 365 ? "> 1 año" : `${days} días`;
}

export function AnimalDetailDrawer({
  animal,
  lotDisplayName,
  lotStage,
  weighings,
  liveRfidTimestamps,
  alerts,
  onClose,
  onPrev,
  onNext,
  positionLabel,
}: AnimalDetailDrawerProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Keyboard support: Escape closes, Left/Right arrows step through animals
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && onPrev) onPrev();
      else if (e.key === "ArrowRight" && onNext) onNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onPrev, onNext]);

  const series = useMemo<DailyPoint[]>(() => {
    const valid = weighings
      .filter(
        (w) =>
          w.rfid === animal.rfid &&
          w.audit_status === "OK" &&
          w.filtered_weight_kg !== null,
      )
      .sort((a, b) => a.timestamp - b.timestamp);

    if (valid.length === 0) return [];
    const t0 = valid[0].timestamp;

    return valid.map((w, idx) => {
      const kg = w.filtered_weight_kg as number;
      const prevKg = idx > 0 ? (valid[idx - 1].filtered_weight_kg as number) : null;
      return {
        day: (w.timestamp - t0) / 86_400_000,
        timestamp: w.timestamp,
        kg,
        deltaFromPrev: prevKg !== null ? kg - prevKg : null,
        stdDevKg: w.std_dev_kg ?? null,
        isLive: liveRfidTimestamps.has(w.id),
      };
    });
  }, [animal.rfid, weighings, liveRfidTimestamps]);

  // Detect any water absence gap > 36 hours to highlight directly on the chart
  const waterGaps = useMemo(() => {
    const gaps: Array<{ fromDay: number; toDay: number; hours: number }> = [];
    for (let i = 1; i < series.length; i++) {
      const gapHours = (series[i].timestamp - series[i - 1].timestamp) / 3_600_000;
      if (gapHours > 36) {
        gaps.push({
          fromDay: series[i - 1].day,
          toDay: series[i].day,
          hours: gapHours,
        });
      }
    }
    return gaps;
  }, [series]);

  const animalAlerts = useMemo(
    () => alerts.filter((a) => a.rfid === animal.rfid && a.type !== "LOTE_LISTO_FAENA"),
    [alerts, animal.rfid],
  );

  const firstKg = series[0]?.kg ?? animal.entry_weight_kg;
  const currentKg = animal.last_weight_kg ?? series[series.length - 1]?.kg ?? null;
  const gain30d = currentKg !== null ? currentKg - firstKg : null;
  const progressPct =
    currentKg !== null
      ? Math.min(100, Math.max(0, (currentKg / animal.target_weight_kg) * 100))
      : 0;

  // Chart geometry
  const width = 440;
  const height = 188;
  const padL = 38;
  const padR = 12;
  const padT = 16;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const minKg =
    series.length > 0
      ? Math.floor(Math.min(...series.map((p) => p.kg)) - 8)
      : 300;
  const maxKg =
    series.length > 0
      ? Math.ceil(Math.max(...series.map((p) => p.kg), animal.target_weight_kg) + 6)
      : 520;
  const maxDay = Math.max(1, series[series.length - 1]?.day ?? 30);

  const xOf = (d: number) => padL + (d / maxDay) * plotW;
  const yOf = (kg: number) =>
    padT + plotH - ((kg - minKg) / Math.max(1, maxKg - minKg)) * plotH;

  const linePoints = series
    .map((p) => `${xOf(p.day).toFixed(1)},${yOf(p.kg).toFixed(1)}`)
    .join(" ");

  const areaPath =
    series.length >= 2
      ? `M ${xOf(series[0].day).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${series
          .map((p) => `${xOf(p.day).toFixed(1)} ${yOf(p.kg).toFixed(1)}`)
          .join(" L ")} L ${xOf(series[series.length - 1].day).toFixed(1)} ${(
          padT + plotH
        ).toFixed(1)} Z`
      : "";

  const strokeColor =
    animal.status === "ALERTA_SALUD"
      ? "#ef4444"
      : animal.status === "LISTO_FAENA" || (currentKg ?? 0) >= animal.target_weight_kg
        ? "#22c55e"
        : "#ffffff";

  const targetY = yOf(animal.target_weight_kg);

  const handleChartPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current || series.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * width;
    const targetDay = ((relX - padL) / plotW) * maxDay;

    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < series.length; i++) {
      const d = Math.abs(series[i].day - targetDay);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const activePoint =
    hoverIdx !== null && series[hoverIdx]
      ? series[hoverIdx]
      : series[series.length - 1] ?? null;

  const recentWeighings = useMemo(
    () => [...series].reverse().slice(0, 8),
    [series],
  );

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={`Ficha caravana ${animal.rfid}`}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[490px] flex-col border-l border-[#1f1f1f] bg-[#060606] shadow-2xl"
      >
        {/* Top Navigation Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#1f1f1f] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              className={`h-2 w-2 rounded-full ${
                animal.status === "ALERTA_SALUD"
                  ? "bg-red-500"
                  : animal.status === "LISTO_FAENA"
                    ? "bg-emerald-500"
                    : "bg-[#525252]"
              }`}
            />
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm font-semibold text-white">
                  Caravana #{shortTag(animal.rfid)}
                </span>
                <span className="rounded bg-[#141414] px-1.5 py-0.5 text-[10px] text-[#a1a1aa]">
                  {lotDisplayName}
                </span>
              </div>
              <div className="font-mono text-[10px] text-[#666666]">
                SNIG {animal.rfid} · {lotStage}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {positionLabel && (
              <span className="mr-1.5 hidden font-mono text-[10px] text-[#525252] sm:inline">
                {positionLabel}
              </span>
            )}
            {onPrev && (
              <button
                onClick={onPrev}
                aria-label="Animal anterior"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-[#1f1f1f] text-[#888888] transition hover:border-[#333333] hover:text-white"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
            )}
            {onNext && (
              <button
                onClick={onNext}
                aria-label="Siguiente animal"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-[#1f1f1f] text-[#888888] transition hover:border-[#333333] hover:text-white"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="Cerrar ficha"
              className="ml-1 flex h-7 w-7 items-center justify-center rounded-md border border-[#1f1f1f] text-[#888888] transition hover:border-[#333333] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
          {/* Active Health Alert Banner */}
          {animalAlerts.map((al) => (
            <div
              key={al.id}
              className="flex items-start gap-2.5 rounded-lg border border-red-500/25 bg-red-500/[0.06] p-3.5"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <div>
                <div className="text-xs font-medium text-red-300">
                  {al.type === "AUSENCIA_AGUA_36H"
                    ? "Alerta sanitaria · Ausencia al agua"
                    : "Alerta sanitaria · Caída de peso sostenida"}
                </div>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[#a1a1aa]">
                  {al.message}
                </p>
              </div>
            </div>
          ))}

          {animal.status === "LISTO_FAENA" && (
            <div className="flex items-center gap-2.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-3.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <div className="text-xs text-emerald-300">
                Alcanzó la meta de faena ({animal.target_weight_kg} kg). Listo para apartar.
              </div>
            </div>
          )}

          {/* 4 Individual KPIs */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-lg border border-[#1a1a1a] bg-[#0b0b0b] p-3.5">
              <div className="text-[11px] text-[#666666]">Peso actual</div>
              <div className="mt-1 font-mono text-xl font-semibold text-white tabular-nums">
                {currentKg !== null ? `${currentKg.toFixed(1)}` : "—"}{" "}
                <span className="text-xs font-normal text-[#666666]">kg</span>
              </div>
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[#1a1a1a]">
                <div
                  className={`h-full rounded-full ${
                    progressPct >= 100 ? "bg-emerald-500" : "bg-white/75"
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            <div className="rounded-lg border border-[#1a1a1a] bg-[#0b0b0b] p-3.5">
              <div className="text-[11px] text-[#666666]">GDP últimos 7 días</div>
              <div
                className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                  (animal.gdp_7d_kg ?? 0) < 0 ? "text-red-400" : "text-emerald-400"
                }`}
              >
                {animal.gdp_7d_kg !== null && animal.gdp_7d_kg !== undefined
                  ? `${animal.gdp_7d_kg >= 0 ? "+" : ""}${animal.gdp_7d_kg.toFixed(2)}`
                  : "—"}{" "}
                <span className="text-xs font-normal text-[#666666]">kg/d</span>
              </div>
              <div className="mt-1 text-[10px] text-[#525252]">
                {gain30d !== null
                  ? `${gain30d >= 0 ? "+" : ""}${gain30d.toFixed(1)} kg en el período`
                  : "Sin historial"}
              </div>
            </div>

            <div className="rounded-lg border border-[#1a1a1a] bg-[#0b0b0b] p-3">
              <div className="text-[11px] text-[#666666]">Peso de ingreso</div>
              <div className="mt-0.5 font-mono text-sm font-medium text-[#d4d4d8] tabular-nums">
                {animal.entry_weight_kg.toFixed(1)} kg
              </div>
            </div>

            <div className="rounded-lg border border-[#1a1a1a] bg-[#0b0b0b] p-3">
              <div className="text-[11px] text-[#666666]">
                Estimado a {animal.target_weight_kg} kg
              </div>
              <div className="mt-0.5 font-mono text-sm font-medium text-[#d4d4d8] tabular-nums">
                {estimateDaysToTarget(currentKg, animal.target_weight_kg, animal.gdp_7d_kg ?? null)}
              </div>
            </div>
          </div>

          {/* Interactive 30-Day Weight Evolution Chart */}
          <div className="rounded-lg border border-[#1a1a1a] bg-[#0b0b0b] p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-white">
                Evolución de peso ({series.length} pesadas)
              </span>
              {activePoint && (
                <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="text-[#737373]">Día {Math.round(activePoint.day)}</span>
                  <span className="font-medium text-white">
                    {activePoint.kg.toFixed(1)} kg
                  </span>
                  {activePoint.deltaFromPrev !== null && (
                    <span
                      className={
                        activePoint.deltaFromPrev < -0.5
                          ? "text-red-400"
                          : activePoint.deltaFromPrev > 0.5
                            ? "text-emerald-400"
                            : "text-[#666666]"
                      }
                    >
                      {activePoint.deltaFromPrev >= 0 ? "+" : ""}
                      {activePoint.deltaFromPrev.toFixed(1)}
                    </span>
                  )}
                </div>
              )}
            </div>

            {series.length < 2 ? (
              <div className="flex h-40 items-center justify-center text-xs text-[#666666]">
                Sin suficientes pesadas para graficar.
              </div>
            ) : (
              <svg
                ref={svgRef}
                viewBox={`0 0 ${width} ${height}`}
                onPointerMove={handleChartPointer}
                onPointerDown={handleChartPointer}
                onPointerLeave={() => setHoverIdx(null)}
                className="h-[188px] w-full cursor-crosshair touch-none select-none"
              >
                <defs>
                  <linearGradient id="animalAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={strokeColor} stopOpacity="0.16" />
                    <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
                  </linearGradient>
                </defs>

                {/* Highlight any >36h water-absence gap directly on the timeline */}
                {waterGaps.map((g, i) => (
                  <g key={i}>
                    <rect
                      x={xOf(g.fromDay)}
                      y={padT}
                      width={Math.max(4, xOf(g.toDay) - xOf(g.fromDay))}
                      height={plotH}
                      fill="#ef4444"
                      fillOpacity="0.12"
                    />
                    <text
                      x={(xOf(g.fromDay) + xOf(g.toDay)) / 2}
                      y={padT + 11}
                      textAnchor="middle"
                      fill="#f87171"
                      fontSize="8.5"
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                    >
                      {Math.round(g.hours)}h sin agua
                    </text>
                  </g>
                ))}

                {/* Y axis grid */}
                {[minKg, Math.round((minKg + maxKg) / 2), maxKg].map((val) => {
                  const y = yOf(val);
                  return (
                    <g key={val}>
                      <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#171717" />
                      <text
                        x={padL - 7}
                        y={y + 3}
                        textAnchor="end"
                        fill="#525252"
                        fontSize="9"
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                      >
                        {val}
                      </text>
                    </g>
                  );
                })}

                {/* Target slaughter weight hairline */}
                {targetY >= padT && targetY <= padT + plotH && (
                  <g>
                    <line
                      x1={padL}
                      y1={targetY}
                      x2={width - padR}
                      y2={targetY}
                      stroke="#2a2a2a"
                      strokeDasharray="3 3"
                    />
                    <text
                      x={width - padR}
                      y={targetY - 4}
                      textAnchor="end"
                      fill="#666666"
                      fontSize="8.5"
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                    >
                      Meta {animal.target_weight_kg} kg
                    </text>
                  </g>
                )}

                {/* X axis day ticks */}
                {[0, 10, 20, 30].map((d) => (
                  <text
                    key={d}
                    x={xOf(Math.min(d, maxDay))}
                    y={height - 6}
                    textAnchor="middle"
                    fill="#525252"
                    fontSize="9"
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    Día {d}
                  </text>
                ))}

                {/* Smooth area + curve */}
                <path d={areaPath} fill="url(#animalAreaGrad)" />
                <polyline
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  points={linePoints}
                />

                {/* Interactive hover hairline & dot */}
                {activePoint && (
                  <g>
                    <line
                      x1={xOf(activePoint.day)}
                      y1={padT}
                      x2={xOf(activePoint.day)}
                      y2={padT + plotH}
                      stroke="rgba(255,255,255,0.22)"
                      strokeDasharray="2 2"
                    />
                    <circle
                      cx={xOf(activePoint.day)}
                      cy={yOf(activePoint.kg)}
                      r="4"
                      fill={strokeColor}
                      stroke="#060606"
                      strokeWidth="1.5"
                    />
                  </g>
                )}
              </svg>
            )}
            <p className="mt-1 text-[10px] text-[#525252]">
              Deslizá sobre la curva para inspeccionar cada pasada auditada.
            </p>
          </div>

          {/* Recent Audited Weighings */}
          <div className="rounded-lg border border-[#1a1a1a] bg-[#0b0b0b]">
            <div className="border-b border-[#171717] px-3.5 py-2.5 text-xs font-medium text-white">
              Últimas pesadas válidas
            </div>
            <div className="divide-y divide-[#141414]">
              {recentWeighings.map((pt, i) => (
                <div
                  key={`${pt.timestamp}-${i}`}
                  className="flex items-center justify-between px-3.5 py-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-[#737373] tabular-nums">
                      Día {Math.round(pt.day)}
                    </span>
                    {pt.isLive && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] text-emerald-400">
                        EN VIVO
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 font-mono tabular-nums">
                    {pt.stdDevKg !== null && (
                      <span className="text-[10px] text-[#525252]">
                        ±{pt.stdDevKg.toFixed(2)} kg
                      </span>
                    )}
                    <span className="font-medium text-white">{pt.kg.toFixed(1)} kg</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
