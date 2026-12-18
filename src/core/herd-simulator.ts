import { evaluateAlerts, MS_PER_DAY, MS_PER_HOUR } from "./alerts-engine";
import { createSeededRng, generateWalkingSignal } from "./loadcell-filter";
import { WeighingStateMachine } from "./state-machine";
import type { AlertRecord, AnimalRecord, WeighingRecord } from "./types";

export const ANOMALY_WATER_ABSENCE_RFID = "8580001045901";
export const ANOMALY_WEIGHT_DROP_RFID = "8580001045902";
export const ANOMALY_FINISHING_LOT_ID = "LOTE_TERMINACION_C";

export interface HerdSimulationConfig {
  animalCount?: number;
  days?: number;
  seed?: number;
  startTimestampMs?: number;
}

export interface HerdSimulationSummary {
  animalCount: number;
  days: number;
  totalWeighings: number;
  validWeighings: number;
  discardedDoubleAnimal: number;
  discardedUnstable: number;
  discardedNoRfid: number;
  averageGdpKgPerDay: number;
  alertsTriggered: AlertRecord[];
}

export interface HerdSimulationOutput {
  animals: AnimalRecord[];
  weighings: WeighingRecord[];
  alerts: AlertRecord[];
  summary: HerdSimulationSummary;
  anomalies: {
    waterAbsenceRfid: string;
    weightDropRfid: string;
    finishingLotId: string;
  };
}

interface InternalAnimalProfile {
  record: AnimalRecord;
  day0WeightKg: number;
  dailyGainKg: number;
}

/**
 * Generates a realistic 30-day feedlot simulation of 100 bovines crossing the water trough
 * station, passing every crossing through the 4-cell 20 Hz signal generator, dynamic filter,
 * state machine, and alerts engine.
 *
 * Injected anomalies:
 *  1. ANOMALY_WATER_ABSENCE_RFID (8580001045901): stops crossing for 48 hours on days 18-19 -> AUSENCIA_AGUA_36H
 *  2. ANOMALY_WEIGHT_DROP_RFID (8580001045902): drops weight 3 consecutive days on days 20-23 -> CAIDA_PESO_3D
 *  3. ANOMALY_FINISHING_LOT_ID (LOTE_TERMINACION_C): finishing lot crosses 500 kg avg weight -> LOTE_LISTO_FAENA
 */
export function runHerdSimulation(
  config: HerdSimulationConfig = {},
): HerdSimulationOutput {
  const animalCount = config.animalCount ?? 100;
  const days = config.days ?? 30;
  const seed = config.seed ?? 20260419;
  const startTimestampMs =
    config.startTimestampMs ?? Date.UTC(2026, 10, 1, 6, 0, 0);

  const rng = createSeededRng(seed);
  const profiles: InternalAnimalProfile[] = [];

  for (let i = 0; i < animalCount; i++) {
    const rfid = `858000104${String(5901 + i).padStart(4, "0")}`;
    let lotId = "LOTE_RECRIA_A";
    const entryWeightKg = Math.round((320 + rng() * 40) * 10) / 10; // 320..360 kg
    let day0WeightKg = entryWeightKg;
    let dailyGainKg = 1.05 + rng() * 0.35; // ~1.22 kg/day average

    if (i >= 45 && i < 85) {
      lotId = "LOTE_ENGORDE_B";
      day0WeightKg = Math.round((335 + rng() * 25) * 10) / 10;
    } else if (i >= 85) {
      // Finishing lot: entered feedlot at 320-360 kg months earlier, now at ~468-476 kg
      // so at ~1.25 kg/day they genuinely reach the 500 kg target around day 24-27.
      lotId = ANOMALY_FINISHING_LOT_ID;
      day0WeightKg = Math.round((468 + rng() * 8) * 10) / 10;
      dailyGainKg = 1.15 + rng() * 0.25;
    }

    // Keep the two individually tracked anomaly animals in predictable active lots
    if (rfid === ANOMALY_WATER_ABSENCE_RFID || rfid === ANOMALY_WEIGHT_DROP_RFID) {
      lotId = "LOTE_RECRIA_A";
      day0WeightKg = 345;
      dailyGainKg = 1.2;
    }

    profiles.push({
      record: {
        rfid,
        lot_id: lotId,
        entry_weight_kg: entryWeightKg,
        target_weight_kg: 500,
        status: "ACTIVO",
        last_weight_kg: null,
        last_seen_at: null,
        gdp_7d_kg: null,
      },
      day0WeightKg,
      dailyGainKg,
    });
  }

  let animals: AnimalRecord[] = profiles.map((p) => ({ ...p.record }));
  const weighings: WeighingRecord[] = [];
  const alerts: AlertRecord[] = [];
  const stateMachine = new WeighingStateMachine({
    stabilizationWindowMs: 1400,
  });

  // Track exact simulated weight per animal day-by-day
  const currentTrueWeight = new Map<string, number>();
  for (const p of profiles) {
    currentTrueWeight.set(p.record.rfid, p.day0WeightKg);
  }

  for (let day = 0; day < days; day++) {
    const dayStartMs = startTimestampMs + day * MS_PER_DAY;

    // Update true biological weights for the day
    for (const p of profiles) {
      const rfid = p.record.rfid;
      let w = currentTrueWeight.get(rfid) ?? p.day0WeightKg;

      if (day > 0) {
        if (rfid === ANOMALY_WEIGHT_DROP_RFID && day >= 20 && day <= 23) {
          // Anomaly #2: 3+ consecutive days of clear weight loss (illness / acidosis)
          w -= 4.8 + rng() * 0.8;
        } else {
          // Normal feedlot daily weight gain with minor gut-fill fluctuation
          w += p.dailyGainKg + (rng() - 0.5) * 0.3;
        }
      }
      currentTrueWeight.set(rfid, Math.round(w * 10) / 10);
    }

    // Generate daily water-trough crossings for each animal
    for (let idx = 0; idx < profiles.length; idx++) {
      const p = profiles[idx];
      const rfid = p.record.rfid;

      // Anomaly #1: Animal skips water trough completely on days 18 and 19 (>48h absence)
      if (rfid === ANOMALY_WATER_ABSENCE_RFID && (day === 18 || day === 19)) {
        continue;
      }

      // Healthy feedlot cattle visit the water trough 1-2 times/day (~12-24h interval)
      const visitsToday = rng() < 0.65 ? 2 : 1;

      for (let visit = 0; visit < visitsToday; visit++) {
        const hourOffset =
          visit === 0 ? 2 + rng() * 5 : 10 + rng() * 5;
        const crossingTs = Math.floor(dayStartMs + hourOffset * MS_PER_HOUR);
        const trueWeight = currentTrueWeight.get(rfid) ?? p.day0WeightKg;

        // ~2.5% chance of double animal sneaking in behind (never block our anomaly animals on critical days)
        const isCriticalAnomaly =
          (rfid === ANOMALY_WEIGHT_DROP_RFID && day >= 19 && day <= 24) ||
          (rfid === ANOMALY_WATER_ABSENCE_RFID && day >= 17 && day <= 20);
        const isDoubleAnimal = !isCriticalAnomaly && rng() < 0.025;
        const isMissingRfid =
          !isCriticalAnomaly && !isDoubleAnimal && visitsToday > 1 && rng() < 0.01;

        const samples = generateWalkingSignal({
          trueWeightKg: trueWeight,
          secondAnimalWeightKg: isDoubleAnimal ? 340 + rng() * 90 : undefined,
          startTimestampMs: crossingTs,
          dwellMs: 2100,
          seed: Math.floor(rng() * 1_000_000_000),
        });

        stateMachine.reset();
        let emitted: WeighingRecord | null = null;

        for (const sample of samples) {
          const onPlatform = sample.total_kg > 80;
          const res = stateMachine.tick({
            timestamp_ms: sample.timestamp_ms,
            total_weight_kg: sample.total_kg,
            rfid: onPlatform && !isMissingRfid ? rfid : null,
            camera: onPlatform
              ? {
                  animal_count: isDoubleAnimal ? 2 : 1,
                  confidence: isDoubleAnimal ? 0.88 : 0.94,
                  inside_roi: true,
                  timestamp_ms: sample.timestamp_ms,
                }
              : null,
          });
          if (res.emittedEvent) {
            emitted = res.emittedEvent;
          }
        }

        if (emitted) {
          // Keep full 20 Hz samples for recent weighings & anomaly animals, compact for older history to stay memory-light
          if (
            day < days - 3 &&
            rfid !== ANOMALY_WATER_ABSENCE_RFID &&
            rfid !== ANOMALY_WEIGHT_DROP_RFID
          ) {
            emitted.raw_samples_kg = emitted.raw_samples_kg.slice(0, 45);
          }
          weighings.push(emitted);
        }
      }
    }

    // End-of-day alert evaluation pass (runs continuously in real station)
    const evalTime = dayStartMs + 22 * MS_PER_HOUR;
    const evalResult = evaluateAlerts({
      animals,
      weighings,
      existingAlerts: alerts,
      nowTimestamp: evalTime,
    });
    animals = evalResult.updatedAnimals;
    alerts.push(...evalResult.newAlerts);
  }

  // Sort weighings chronologically
  weighings.sort((a, b) => a.timestamp - b.timestamp);

  const validWeighings = weighings.filter((w) => w.audit_status === "OK").length;
  const discardedDoubleAnimal = weighings.filter(
    (w) => w.audit_status === "DESCARTADA_DOBLE_ANIMAL",
  ).length;
  const discardedUnstable = weighings.filter(
    (w) => w.audit_status === "DESCARTADA_INESTABLE",
  ).length;
  const discardedNoRfid = weighings.filter(
    (w) => w.audit_status === "DESCARTADA_SIN_RFID",
  ).length;

  const gdpValues = animals
    .map((a) => a.gdp_7d_kg)
    .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
  const averageGdpKgPerDay =
    gdpValues.length > 0
      ? Math.round(
          (gdpValues.reduce((acc, v) => acc + v, 0) / gdpValues.length) * 100,
        ) / 100
      : 0;

  return {
    animals,
    weighings,
    alerts,
    summary: {
      animalCount: animals.length,
      days,
      totalWeighings: weighings.length,
      validWeighings,
      discardedDoubleAnimal,
      discardedUnstable,
      discardedNoRfid,
      averageGdpKgPerDay,
      alertsTriggered: alerts,
    },
    anomalies: {
      waterAbsenceRfid: ANOMALY_WATER_ABSENCE_RFID,
      weightDropRfid: ANOMALY_WEIGHT_DROP_RFID,
      finishingLotId: ANOMALY_FINISHING_LOT_ID,
    },
  };
}
