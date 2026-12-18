"use client";

import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Cloud,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type {
  AlertRecord,
  AnimalRecord,
  AnimalStatus,
  HerdSimulationOutput,
  WeighingRecord,
} from "@/core";
import { AnimalDetailDrawer } from "./AnimalDetailDrawer";

export interface HerdAnalyticsViewProps {
  sim: HerdSimulationOutput;
  liveWeighings?: WeighingRecord[];
  dbStats: {
    animals: number;
    weighings: number;
    alerts: number;
    unsynced: number;
  };
  syncMessage: string;
  isSyncing: boolean;
  onRerunSimulation: () => void;
  onSyncNow: () => void;
}

type SortKey = "priority" | "weight_desc" | "gdp_desc" | "gdp_asc";

interface WeightBucket {
  id: string;
  label: string;
  min: number;
  max: number;
  isTarget?: boolean;
}

const WEIGHT_BUCKETS: WeightBucket[] = [
  { id: "b1", label: "< 360", min: 0, max: 360 },
  { id: "b2", label: "360–400", min: 360, max: 400 },
  { id: "b3", label: "400–450", min: 400, max: 450 },
  { id: "b4", label: "450–500", min: 450, max: 500 },
  { id: "b5", label: "≥ 500 kg", min: 500, max: Number.POSITIVE_INFINITY, isTarget: true },
];

const LOT_DISPLAY_NAMES: Record<string, { name: string; stage: string }> = {
  LOTE_RECRIA_A: { name: "Recría A", stage: "Potrero Norte" },
  LOTE_ENGORDE_B: { name: "Engorde B", stage: "Corral Central" },
  LOTE_TERMINACION_C: { name: "Terminación C", stage: "Corral Salida" },
};

function formatLotName(lotId: string): string {
  return LOT_DISPLAY_NAMES[lotId]?.name ?? lotId.replace(/^LOTE_/, "").replaceAll("_", " ");
}

function formatLotStage(lotId: string): string {
  return LOT_DISPLAY_NAMES[lotId]?.stage ?? "Feedlot";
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
  if (weightKg >= targetKg) return "Listo";
  if (gdp === null || gdp <= 0.05) return "Revisión";
  const days = Math.ceil((targetKg - weightKg) / gdp);
  return days > 365 ? "> 1 año" : `${days} d`;
}

function formatAlertSummary(alert: AlertRecord): {
  title: string;
  action: string;
  tag: string;
} {
  if (alert.type === "AUSENCIA_AGUA_36H") {
    return {
      title: `Caravana #${shortTag(alert.rfid)} sin ir al bebedero`,
      action: "Más de 36 h sin cruzar al agua · revisar por fiebre o renquera",
      tag: formatLotName(alert.lot_id ?? ""),
    };
  }
  if (alert.type === "CAIDA_PESO_3D") {
    const dropMatch = alert.message?.match(/-\d+(?:\.\d+)?\s*kg/);
    const dropText = dropMatch ? ` (${dropMatch[0]})` : "";
    return {
      title: `Caravana #${shortTag(alert.rfid)} bajó de peso 3 días${dropText}`,
      action: "Pérdida sostenida en pesadas diarias · controlar consumo",
      tag: formatLotName(alert.lot_id ?? ""),
    };
  }
  return {
    title: `${formatLotName(alert.lot_id ?? "")} listo para faena`,
    action: "Peso promedio del lote alcanzó la meta de 500 kg",
    tag: "Meta 500 kg",
  };
}

interface LotSummary {
  lotId: string;
  name: string;
  stage: string;
  count: number;
  avgWeightKg: number;
  targetKg: number;
  avgGdp: number;
  progressPct: number;
  readyCount: number;
  alertCount: number;
  daysToTarget: string;
}

export function HerdAnalyticsView({
  sim,
  liveWeighings = [],
  syncMessage,
  isSyncing,
  onRerunSimulation,
  onSyncNow,
}: HerdAnalyticsViewProps) {
  const [statusFilter, setStatusFilter] = useState<"ALL" | AnimalStatus>("ALL");
  const [lotFilter, setLotFilter] = useState<string | null>(null);
  const [bucketFilter, setBucketFilter] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("priority");
  const [search, setSearch] = useState("");
  const [showAllRows, setShowAllRows] = useState(false);
  const [selectedRfid, setSelectedRfid] = useState<string | null>(null);

  // Merge live valid weighings from the 3D station seamlessly into the herd records
  const { mergedAnimals, allWeighings, liveWeighingIds, liveRfids } = useMemo(() => {
    const liveValid = liveWeighings.filter(
      (w) => w.rfid && w.audit_status === "OK" && w.filtered_weight_kg !== null,
    );
    const liveByRfid = new Map<string, WeighingRecord>();
    const idSet = new Set<string>();
    const rfidSet = new Set<string>();

    const lastSimTs =
      sim.weighings.length > 0
        ? sim.weighings[sim.weighings.length - 1].timestamp
        : 0;

    const normalizedLive: WeighingRecord[] = liveValid.map((w, idx) => {
      idSet.add(w.id);
      if (w.rfid) rfidSet.add(w.rfid);
      // Place newly recorded live station crossings right at the latest day of the 30-day timeline
      return {
        ...w,
        timestamp: lastSimTs + (idx + 1) * 60_000,
      };
    });

    for (const w of normalizedLive) {
      if (!w.rfid) continue;
      const existing = liveByRfid.get(w.rfid);
      if (!existing || w.timestamp > existing.timestamp) {
        liveByRfid.set(w.rfid, w);
      }
    }

    const animals = sim.animals.map((a) => {
      const live = liveByRfid.get(a.rfid);
      if (!live || live.filtered_weight_kg === null) return a;
      return {
        ...a,
        last_weight_kg: live.filtered_weight_kg,
        last_seen_at: Math.max(a.last_seen_at ?? 0, live.timestamp),
      };
    });

    return {
      mergedAnimals: animals,
      allWeighings:
        normalizedLive.length > 0 ? [...sim.weighings, ...normalizedLive] : sim.weighings,
      liveWeighingIds: idSet,
      liveRfids: rfidSet,
    };
  }, [sim.animals, sim.weighings, liveWeighings]);

  const kpis = useMemo(() => {
    const weighed = mergedAnimals.filter((a) => a.last_weight_kg !== null);
    const avgWeight =
      weighed.length > 0
        ? weighed.reduce((acc, a) => acc + (a.last_weight_kg ?? 0), 0) / weighed.length
        : 0;
    const avgEntry =
      weighed.length > 0
        ? weighed.reduce((acc, a) => acc + a.entry_weight_kg, 0) / weighed.length
        : 0;
    const readyCount = mergedAnimals.filter(
      (a) => a.status === "LISTO_FAENA" || (a.last_weight_kg ?? 0) >= a.target_weight_kg,
    ).length;
    const alertCount = mergedAnimals.filter((a) => a.status === "ALERTA_SALUD").length;

    return {
      avgWeight,
      gainSinceEntry: avgWeight - avgEntry,
      avgGdp: sim.summary.averageGdpKgPerDay,
      readyCount,
      alertCount,
      totalCount: mergedAnimals.length,
    };
  }, [mergedAnimals, sim.summary.averageGdpKgPerDay]);

  const lots = useMemo<LotSummary[]>(() => {
    const groups = new Map<string, AnimalRecord[]>();
    for (const a of mergedAnimals) {
      const list = groups.get(a.lot_id) ?? [];
      list.push(a);
      groups.set(a.lot_id, list);
    }

    return Array.from(groups.entries()).map(([lotId, members]) => {
      const weighed = members.filter((m) => m.last_weight_kg !== null);
      const avgWeightKg =
        weighed.length > 0
          ? weighed.reduce((s, m) => s + (m.last_weight_kg ?? 0), 0) / weighed.length
          : 0;
      const targetKg = members[0]?.target_weight_kg ?? 500;
      const gdpList = members
        .map((m) => m.gdp_7d_kg)
        .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
      const avgGdp =
        gdpList.length > 0 ? gdpList.reduce((s, v) => s + v, 0) / gdpList.length : 0;
      const readyCount = members.filter(
        (m) => m.status === "LISTO_FAENA" || (m.last_weight_kg ?? 0) >= targetKg,
      ).length;
      const alertCount = members.filter((m) => m.status === "ALERTA_SALUD").length;

      return {
        lotId,
        name: formatLotName(lotId),
        stage: formatLotStage(lotId),
        count: members.length,
        avgWeightKg,
        targetKg,
        avgGdp,
        progressPct: Math.min(100, Math.max(0, (avgWeightKg / targetKg) * 100)),
        readyCount,
        alertCount,
        daysToTarget: estimateDaysToTarget(avgWeightKg, targetKg, avgGdp),
      };
    });
  }, [mergedAnimals]);

  // Weight distribution histogram across the active lot (or whole herd)
  const distribution = useMemo(() => {
    const scope = lotFilter
      ? mergedAnimals.filter((a) => a.lot_id === lotFilter)
      : mergedAnimals;
    const counts = WEIGHT_BUCKETS.map((b) => {
      const n = scope.filter((a) => {
        const w = a.last_weight_kg;
        return w != null && w >= b.min && w < b.max;
      }).length;
      return { ...b, count: n };
    });
    const maxCount = Math.max(1, ...counts.map((c) => c.count));
    return { counts, maxCount, total: scope.length };
  }, [mergedAnimals, lotFilter]);

  const activeBucket = useMemo(
    () => WEIGHT_BUCKETS.find((b) => b.id === bucketFilter) ?? null,
    [bucketFilter],
  );

  const filteredAnimals = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mergedAnimals
      .filter((a) => {
        if (lotFilter && a.lot_id !== lotFilter) return false;
        if (statusFilter === "LISTO_FAENA") {
          const isReady =
            a.status === "LISTO_FAENA" || (a.last_weight_kg ?? 0) >= a.target_weight_kg;
          if (!isReady) return false;
        } else if (statusFilter !== "ALL" && a.status !== statusFilter) {
          return false;
        }
        if (activeBucket) {
          const w = a.last_weight_kg;
          if (w == null || w < activeBucket.min || w >= activeBucket.max) return false;
        }
        if (q) {
          const lotName = formatLotName(a.lot_id).toLowerCase();
          if (!a.rfid.toLowerCase().includes(q) && !lotName.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortKey === "weight_desc") {
          return (b.last_weight_kg ?? 0) - (a.last_weight_kg ?? 0);
        }
        if (sortKey === "gdp_desc") {
          return (b.gdp_7d_kg ?? -99) - (a.gdp_7d_kg ?? -99);
        }
        if (sortKey === "gdp_asc") {
          return (a.gdp_7d_kg ?? 99) - (b.gdp_7d_kg ?? 99);
        }
        // Default priority: health alerts first, then live-updated, then heaviest
        const pa = a.status === "ALERTA_SALUD" ? 0 : liveRfids.has(a.rfid) ? 1 : 2;
        const pb = b.status === "ALERTA_SALUD" ? 0 : liveRfids.has(b.rfid) ? 1 : 2;
        if (pa !== pb) return pa - pb;
        return (b.last_weight_kg ?? 0) - (a.last_weight_kg ?? 0);
      });
  }, [mergedAnimals, lotFilter, statusFilter, activeBucket, search, sortKey, liveRfids]);

  const selectedIndex = useMemo(
    () =>
      selectedRfid ? filteredAnimals.findIndex((a) => a.rfid === selectedRfid) : -1,
    [filteredAnimals, selectedRfid],
  );

  const selectedAnimal = useMemo(() => {
    if (!selectedRfid) return null;
    return mergedAnimals.find((a) => a.rfid === selectedRfid) ?? null;
  }, [mergedAnimals, selectedRfid]);

  const visibleAnimals = showAllRows ? filteredAnimals : filteredAnimals.slice(0, 25);
  const hasAnyFilter =
    statusFilter !== "ALL" || lotFilter !== null || bucketFilter !== null || search.trim() !== "";

  const clearAllFilters = () => {
    setStatusFilter("ALL");
    setLotFilter(null);
    setBucketFilter(null);
    setSearch("");
  };

  return (
    <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-6 px-4 py-5 pb-12 sm:px-6 sm:py-6">
      {/* Clean Vercel-style Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-semibold tracking-[-0.025em] text-white sm:text-xl">
              Rodeo
            </h1>
            {liveRfids.size > 0 && (
              <span className="flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                {liveRfids.size} {liveRfids.size === 1 ? "pesada hoy" : "pesadas hoy"}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[#737373]">
            {kpis.totalCount} cabezas · {lots.length} lotes · últimos 30 días
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={onSyncNow}
            disabled={isSyncing}
            title={syncMessage}
            className="flex h-8 items-center gap-1.5 rounded-md border border-[#1f1f1f] bg-[#0a0a0a] px-2.5 text-[11px] font-medium text-[#a1a1aa] transition hover:border-[#333333] hover:text-white disabled:opacity-50"
          >
            <Cloud className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">
              {isSyncing ? "Sincronizando..." : syncMessage}
            </span>
          </button>

          <button
            onClick={onRerunSimulation}
            title="Generar nuevo período de 30 días"
            className="flex h-8 items-center gap-1.5 rounded-md border border-[#1f1f1f] bg-[#0a0a0a] px-2.5 text-[11px] font-medium text-[#a1a1aa] transition hover:border-[#333333] hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {/* 4 Actionable Ranch KPIs */}
      <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-[#1f1f1f] bg-[#0a0a0a] lg:grid-cols-4">
        <div className="border-r border-b border-[#1f1f1f] p-4 sm:p-5 lg:border-b-0">
          <div className="text-[11px] font-medium text-[#737373]">Peso promedio</div>
          <div className="mt-1.5 flex items-baseline gap-1 font-mono text-2xl font-semibold tracking-tight text-white tabular-nums">
            {kpis.avgWeight.toFixed(1)}
            <span className="text-xs font-normal text-[#666666]">kg</span>
          </div>
          <div className="mt-1 text-[11px] text-[#666666]">
            +{kpis.gainSinceEntry.toFixed(1)} kg desde ingreso
          </div>
        </div>

        <div className="border-b border-[#1f1f1f] p-4 sm:p-5 lg:border-r lg:border-b-0">
          <div className="text-[11px] font-medium text-[#737373]">Ganancia diaria</div>
          <div className="mt-1.5 flex items-baseline gap-1 font-mono text-2xl font-semibold tracking-tight text-emerald-400 tabular-nums">
            +{kpis.avgGdp.toFixed(2)}
            <span className="text-xs font-normal text-[#666666]">kg/d</span>
          </div>
          <div className="mt-1 text-[11px] text-[#666666]">Promedio últimos 7 días</div>
        </div>

        <button
          onClick={() => {
            setLotFilter(null);
            setBucketFilter(null);
            setStatusFilter(statusFilter === "LISTO_FAENA" ? "ALL" : "LISTO_FAENA");
          }}
          className={`border-r border-[#1f1f1f] p-4 text-left transition hover:bg-[#111111] sm:p-5 ${
            statusFilter === "LISTO_FAENA" ? "bg-[#121212]" : ""
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-[#737373]">
            <span>Listos para faena</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#444444]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 font-mono text-2xl font-semibold tracking-tight text-white tabular-nums">
            {kpis.readyCount}
            <span className="text-xs font-normal text-[#666666]">cab.</span>
          </div>
          <div className="mt-1 text-[11px] text-emerald-500/80">Meta ≥ 500 kg</div>
        </button>

        <button
          onClick={() => {
            setLotFilter(null);
            setBucketFilter(null);
            setStatusFilter(statusFilter === "ALERTA_SALUD" ? "ALL" : "ALERTA_SALUD");
          }}
          className={`p-4 text-left transition hover:bg-[#111111] sm:p-5 ${
            statusFilter === "ALERTA_SALUD" ? "bg-[#121212]" : ""
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-[#737373]">
            <span>Requieren atención</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#444444]" />
          </div>
          <div
            className={`mt-1.5 flex items-baseline gap-1.5 font-mono text-2xl font-semibold tracking-tight tabular-nums ${
              kpis.alertCount > 0 ? "text-red-400" : "text-emerald-400"
            }`}
          >
            {kpis.alertCount}
            <span className="text-xs font-normal text-[#666666]">
              {kpis.alertCount === 1 ? "animal" : "animales"}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#666666]">
            {kpis.alertCount > 0 ? "Filtrar alertas sanitarias" : "Sin alertas activas"}
          </div>
        </button>
      </div>

      {/* Priority Attention Cards */}
      {sim.alerts.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium text-[#a1a1aa]">Atención hoy</h2>
            <span className="text-[11px] text-[#525252]">1 clic para ver detalle</span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {sim.alerts.map((alert) => {
              const info = formatAlertSummary(alert);
              const isHigh = alert.severity === "ALTA";
              return (
                <button
                  key={alert.id}
                  onClick={() => {
                    if (alert.type === "LOTE_LISTO_FAENA" && alert.lot_id) {
                      setLotFilter(alert.lot_id);
                      setBucketFilter(null);
                      setStatusFilter("ALL");
                    } else {
                      setSelectedRfid(alert.rfid);
                    }
                  }}
                  className="group flex flex-col justify-between gap-2 rounded-lg border border-[#1f1f1f] bg-[#0a0a0a] p-4 text-left transition hover:border-[#383838] hover:bg-[#101010]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {isHigh ? (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      )}
                      <span className="text-xs font-medium text-white">{info.title}</span>
                    </div>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#525252] transition group-hover:translate-x-0.5 group-hover:text-white" />
                  </div>
                  <p className="text-[11px] leading-relaxed text-[#737373]">{info.action}</p>
                  <div className="flex items-center justify-between pt-0.5 text-[10px]">
                    <span className="rounded bg-[#141414] px-1.5 py-0.5 font-mono text-[#a1a1aa]">
                      {info.tag}
                    </span>
                    <span className={isHigh ? "text-red-400/90" : "text-emerald-400/90"}>
                      {isHigh ? "Abrir ficha →" : "Ver lote →"}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Lots + Interactive Weight Distribution Row */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.55fr_1fr]">
        {/* Lots Progress */}
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium text-[#a1a1aa]">Avance por lote</h2>
            {lotFilter && (
              <button
                onClick={() => setLotFilter(null)}
                className="flex items-center gap-1 text-[11px] text-[#a1a1aa] hover:text-white"
              >
                <X className="h-3 w-3" />
                Ver todos los lotes
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {lots.map((lot) => {
              const active = lotFilter === lot.lotId;
              const isReady = lot.avgWeightKg >= lot.targetKg;
              return (
                <button
                  key={lot.lotId}
                  onClick={() => setLotFilter(active ? null : lot.lotId)}
                  className={`flex flex-col justify-between gap-3 rounded-lg border p-4 text-left transition ${
                    active
                      ? "border-white/40 bg-[#121212]"
                      : "border-[#1f1f1f] bg-[#0a0a0a] hover:border-[#333333]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-white">{lot.name}</span>
                        {lot.alertCount > 0 && (
                          <span
                            title={`${lot.alertCount} alerta sanitaria`}
                            className="h-1.5 w-1.5 rounded-full bg-red-500"
                          />
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#666666]">
                        {lot.count} cab. · {lot.stage}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] ${
                        isReady
                          ? "bg-emerald-500/10 text-emerald-400"
                          : "bg-[#161616] text-[#888888]"
                      }`}
                    >
                      {isReady ? "Listo" : lot.daysToTarget}
                    </span>
                  </div>

                  <div>
                    <div className="flex items-baseline justify-between font-mono tabular-nums">
                      <span className="text-base font-semibold text-white">
                        {lot.avgWeightKg.toFixed(1)}{" "}
                        <span className="text-[10px] font-normal text-[#666666]">kg</span>
                      </span>
                      <span className="text-[11px] text-emerald-400">
                        +{lot.avgGdp.toFixed(2)}/d
                      </span>
                    </div>

                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#1a1a1a]">
                      <div
                        className={`h-full rounded-full transition-all ${
                          isReady ? "bg-emerald-500" : "bg-white/75"
                        }`}
                        style={{ width: `${lot.progressPct}%` }}
                      />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Interactive Weight Distribution Histogram */}
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium text-[#a1a1aa]">
              Distribución de peso
              {lotFilter ? ` · ${formatLotName(lotFilter)}` : ""}
            </h2>
            {bucketFilter ? (
              <button
                onClick={() => setBucketFilter(null)}
                className="flex items-center gap-1 text-[11px] text-[#a1a1aa] hover:text-white"
              >
                <X className="h-3 w-3" />
                Limpiar franja
              </button>
            ) : (
              <span className="text-[11px] text-[#525252]">Tocá una barra para filtrar</span>
            )}
          </div>

          <div className="flex flex-1 flex-col justify-end rounded-lg border border-[#1f1f1f] bg-[#0a0a0a] px-4 pt-4 pb-3">
            <div className="grid h-[108px] grid-cols-5 items-end gap-2">
              {distribution.counts.map((b) => {
                const heightPct =
                  b.count === 0 ? 4 : Math.max(12, Math.round((b.count / distribution.maxCount) * 100));
                const active = bucketFilter === b.id;
                return (
                  <button
                    key={b.id}
                    onClick={() => setBucketFilter(active ? null : b.id)}
                    className="group flex h-full flex-col items-center justify-end gap-1.5"
                  >
                    <span
                      className={`font-mono text-[10px] tabular-nums transition ${
                        active
                          ? "font-semibold text-white"
                          : b.count > 0
                            ? "text-[#737373] group-hover:text-white"
                            : "text-[#333333]"
                      }`}
                    >
                      {b.count}
                    </span>
                    <div className="flex w-full flex-1 items-end">
                      <div
                        className={`w-full rounded-t-sm transition-all ${
                          active
                            ? b.isTarget
                              ? "bg-emerald-400"
                              : "bg-white"
                            : b.isTarget
                              ? "bg-emerald-500/45 group-hover:bg-emerald-400/75"
                              : "bg-white/20 group-hover:bg-white/45"
                        }`}
                        style={{ height: `${heightPct}%` }}
                      />
                    </div>
                    <span
                      className={`whitespace-nowrap font-mono text-[9px] transition ${
                        active ? "text-white" : "text-[#666666] group-hover:text-[#a1a1aa]"
                      }`}
                    >
                      {b.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {/* Zero-Friction Herd Directory (Mobile Cards + Desktop Table) */}
      <section className="overflow-hidden rounded-lg border border-[#1f1f1f] bg-[#0a0a0a]">
        {/* Unified Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#1f1f1f] px-4 py-3">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ["ALL", `Todos (${mergedAnimals.length})`],
                ["ALERTA_SALUD", `Atención (${kpis.alertCount})`],
                ["LISTO_FAENA", `Listos (${kpis.readyCount})`],
              ] as Array<["ALL" | AnimalStatus, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setStatusFilter(key)}
                className={`rounded-md px-2.5 py-1 text-xs transition ${
                  statusFilter === key
                    ? "bg-[#1c1c1c] font-medium text-white"
                    : "text-[#737373] hover:text-white"
                }`}
              >
                {label}
              </button>
            ))}

            {hasAnyFilter && (
              <button
                onClick={clearAllFilters}
                className="ml-1 flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#737373] transition hover:text-white"
              >
                <X className="h-3 w-3" />
                Limpiar
              </button>
            )}
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto">
            {/* Sort selector */}
            <div className="relative flex items-center">
              <ArrowUpDown className="pointer-events-none absolute left-2.5 h-3 w-3 text-[#525252]" />
              <select
                aria-label="Ordenar animales"
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as SortKey)}
                className="h-8 appearance-none rounded-md border border-[#1f1f1f] bg-black pr-6 pl-7 text-[11px] text-[#d4d4d8] outline-none focus:border-[#404040]"
              >
                <option value="priority">Prioridad</option>
                <option value="weight_desc">Mayor peso</option>
                <option value="gdp_desc">Mejor GDP</option>
                <option value="gdp_asc">Menor GDP</option>
              </select>
            </div>

            {/* Search input */}
            <div className="relative flex-1 sm:w-52 sm:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#525252]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Caravana o lote..."
                className="h-8 w-full rounded-md border border-[#1f1f1f] bg-black pr-7 pl-8 text-xs text-white placeholder-[#525252] outline-none focus:border-[#404040]"
              />
              {search && (
                <button
                  onClick={() => setSearch("")}
                  aria-label="Limpiar búsqueda"
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-[#525252] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Empty state */}
        {filteredAnimals.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <p className="text-xs text-[#737373]">
              Ningún animal coincide con los filtros actuales.
            </p>
            <button
              onClick={clearAllFilters}
              className="rounded-md border border-[#262626] px-3 py-1 text-xs text-white transition hover:bg-[#141414]"
            >
              Ver todo el rodeo
            </button>
          </div>
        ) : (
          <>
            {/* Mobile-First Touch List (< 640px, zero horizontal scroll) */}
            <div className="divide-y divide-[#141414] sm:hidden">
              {visibleAnimals.map((animal) => {
                const isLive = liveRfids.has(animal.rfid);
                return (
                  <button
                    key={animal.rfid}
                    onClick={() => setSelectedRfid(animal.rfid)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left active:bg-[#141414]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          animal.status === "ALERTA_SALUD"
                            ? "bg-red-500"
                            : animal.status === "LISTO_FAENA"
                              ? "bg-emerald-500"
                              : "bg-[#3f3f46]"
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-white">
                            #{shortTag(animal.rfid)}
                          </span>
                          {isLive && (
                            <span className="rounded bg-emerald-500/15 px-1 py-0.5 font-mono text-[9px] text-emerald-400">
                              VIVO
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#666666]">
                          {formatLotName(animal.lot_id)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 font-mono tabular-nums">
                      <div className="text-right">
                        <div className="text-xs font-semibold text-white">
                          {animal.last_weight_kg?.toFixed(1) ?? "—"} kg
                        </div>
                        <div
                          className={`text-[11px] ${
                            (animal.gdp_7d_kg ?? 0) < 0 ? "text-red-400" : "text-emerald-400"
                          }`}
                        >
                          {animal.gdp_7d_kg !== null && animal.gdp_7d_kg !== undefined
                            ? `${animal.gdp_7d_kg >= 0 ? "+" : ""}${animal.gdp_7d_kg.toFixed(2)}/d`
                            : "—"}
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 text-[#404040]" />
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Desktop Precision Table (>= 640px) */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-[#1a1a1a] bg-[#0a0a0a] text-[11px] text-[#666666]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Caravana</th>
                    <th className="px-4 py-2.5 font-medium">Lote</th>
                    <th className="px-4 py-2.5 font-medium">Progreso a 500 kg</th>
                    <th className="px-4 py-2.5 text-right font-medium">Peso actual</th>
                    <th className="px-4 py-2.5 text-right font-medium">GDP 7d</th>
                    <th className="px-4 py-2.5 text-right font-medium">Est. faena</th>
                    <th className="px-4 py-2.5 text-right font-medium">Estado</th>
                    <th className="w-8 px-2 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#141414]">
                  {visibleAnimals.map((animal) => {
                    const isLive = liveRfids.has(animal.rfid);
                    const pct =
                      animal.last_weight_kg != null
                        ? Math.min(100, Math.max(0, (animal.last_weight_kg / animal.target_weight_kg) * 100))
                        : 0;
                    const isReady =
                      animal.status === "LISTO_FAENA" ||
                      (animal.last_weight_kg ?? 0) >= animal.target_weight_kg;

                    return (
                      <tr
                        key={animal.rfid}
                        onClick={() => setSelectedRfid(animal.rfid)}
                        className="group cursor-pointer transition hover:bg-[#111111]"
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-medium text-white">
                              #{shortTag(animal.rfid)}
                            </span>
                            <span className="font-mono text-[10px] text-[#525252]">
                              {animal.rfid}
                            </span>
                            {isLive && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] text-emerald-400">
                                EN VIVO
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-[#a1a1aa]">
                          {formatLotName(animal.lot_id)}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#1a1a1a]">
                              <div
                                className={`h-full rounded-full ${
                                  animal.status === "ALERTA_SALUD"
                                    ? "bg-red-500"
                                    : isReady
                                      ? "bg-emerald-500"
                                      : "bg-white/70"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="font-mono text-[10px] text-[#666666] tabular-nums">
                              {Math.round(pct)}%
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-medium text-white tabular-nums">
                          {animal.last_weight_kg?.toFixed(1) ?? "—"} kg
                        </td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono tabular-nums ${
                            (animal.gdp_7d_kg ?? 0) < 0 ? "text-red-400" : "text-emerald-400"
                          }`}
                        >
                          {animal.gdp_7d_kg !== null && animal.gdp_7d_kg !== undefined
                            ? `${animal.gdp_7d_kg >= 0 ? "+" : ""}${animal.gdp_7d_kg.toFixed(2)} kg/d`
                            : "—"}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-[#737373] tabular-nums">
                          {estimateDaysToTarget(
                            animal.last_weight_kg ?? null,
                            animal.target_weight_kg,
                            animal.gdp_7d_kg ?? null,
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <span
                            className={`inline-flex items-center gap-1.5 text-[11px] ${
                              animal.status === "ALERTA_SALUD"
                                ? "text-red-400"
                                : isReady
                                  ? "text-emerald-400"
                                  : "text-[#737373]"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                animal.status === "ALERTA_SALUD"
                                  ? "bg-red-500"
                                  : isReady
                                    ? "bg-emerald-500"
                                    : "bg-[#525252]"
                              }`}
                            />
                            {animal.status === "ALERTA_SALUD"
                              ? "Atención"
                              : isReady
                                ? "Listo"
                                : "Normal"}
                          </span>
                        </td>
                        <td className="px-2 py-2.5 text-right">
                          <ChevronRight className="h-3.5 w-3.5 text-[#3f3f46] transition group-hover:translate-x-0.5 group-hover:text-white" />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Expand / Collapse Footer */}
            {filteredAnimals.length > 25 && (
              <div className="border-t border-[#141414] px-4 py-2.5 text-center">
                <button
                  onClick={() => setShowAllRows((prev) => !prev)}
                  className="text-xs font-medium text-[#a1a1aa] transition hover:text-white"
                >
                  {showAllRows
                    ? "Mostrar primeros 25"
                    : `Ver los ${filteredAnimals.length} animales`}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Slide-Over Individual Animal Detail Drawer */}
      {selectedAnimal && (
        <AnimalDetailDrawer
          animal={selectedAnimal}
          lotDisplayName={formatLotName(selectedAnimal.lot_id)}
          lotStage={formatLotStage(selectedAnimal.lot_id)}
          weighings={allWeighings}
          liveRfidTimestamps={liveWeighingIds}
          alerts={sim.alerts}
          onClose={() => setSelectedRfid(null)}
          onPrev={
            selectedIndex > 0
              ? () => setSelectedRfid(filteredAnimals[selectedIndex - 1].rfid)
              : undefined
          }
          onNext={
            selectedIndex >= 0 && selectedIndex < filteredAnimals.length - 1
              ? () => setSelectedRfid(filteredAnimals[selectedIndex + 1].rfid)
              : undefined
          }
          positionLabel={
            selectedIndex >= 0
              ? `${selectedIndex + 1} / ${filteredAnimals.length}`
              : undefined
          }
        />
      )}
    </div>
  );
}
