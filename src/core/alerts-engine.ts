import type { AlertRecord, AnimalRecord, WeighingRecord } from "./types";

export const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 86_400_000;
export const WATER_ABSENCE_THRESHOLD_HOURS = 36;
export const WEIGHT_DROP_CONSECUTIVE_DAYS = 3;

/**
 * Calculates the 7-day rolling Average Daily Gain (GDP - Ganancia Diaria de Peso, kg/day)
 * for an individual animal using ordinary least squares linear regression across valid weighings
 * within [asOfTimestamp - 7d, asOfTimestamp].
 */
export function calculateRollingGdp7d(
  weighings: WeighingRecord[],
  rfid: string,
  asOfTimestamp: number,
): number | null {
  const windowStart = asOfTimestamp - 7 * MS_PER_DAY;
  const valid = weighings
    .filter(
      (w) =>
        w.rfid === rfid &&
        w.audit_status === "OK" &&
        w.filtered_weight_kg !== null &&
        w.timestamp >= windowStart &&
        w.timestamp <= asOfTimestamp,
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  if (valid.length < 2) return null;

  const t0 = valid[0].timestamp;
  const spanDays = (valid[valid.length - 1].timestamp - t0) / MS_PER_DAY;
  if (spanDays < 1.0) return null;

  const xs = valid.map((w) => (w.timestamp - t0) / MS_PER_DAY);
  const ys = valid.map((w) => w.filtered_weight_kg as number);

  const n = xs.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    num += dx * (ys[i] - meanY);
    den += dx * dx;
  }

  if (den === 0) return null;
  return Math.round((num / den) * 1000) / 1000;
}

interface DailyWeightPoint {
  dayIndex: number;
  avgWeightKg: number;
  lastTimestamp: number;
}

function getDailyWeightSeries(
  weighings: WeighingRecord[],
  rfid: string,
  asOfTimestamp: number,
): DailyWeightPoint[] {
  const buckets = new Map<number, { sum: number; count: number; lastTs: number }>();

  for (const w of weighings) {
    if (
      w.rfid !== rfid ||
      w.audit_status !== "OK" ||
      w.filtered_weight_kg === null ||
      w.timestamp > asOfTimestamp
    ) {
      continue;
    }
    const dayIndex = Math.floor(w.timestamp / MS_PER_DAY);
    const existing = buckets.get(dayIndex);
    if (existing) {
      existing.sum += w.filtered_weight_kg;
      existing.count += 1;
      existing.lastTs = Math.max(existing.lastTs, w.timestamp);
    } else {
      buckets.set(dayIndex, {
        sum: w.filtered_weight_kg,
        count: 1,
        lastTs: w.timestamp,
      });
    }
  }

  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([dayIndex, b]) => ({
      dayIndex,
      avgWeightKg: b.sum / b.count,
      lastTimestamp: b.lastTs,
    }));
}

export interface AlertEvaluationInput {
  animals: AnimalRecord[];
  weighings: WeighingRecord[];
  existingAlerts: AlertRecord[];
  nowTimestamp: number;
}

export interface AlertEvaluationResult {
  newAlerts: AlertRecord[];
  updatedAnimals: AnimalRecord[];
}

/**
 * Evaluates all business rules and generates non-duplicated alerts:
 *  1. AUSENCIA_AGUA_36H (ALTA): animal has not crossed to water for > 36 hours.
 *  2. CAIDA_PESO_3D (ALTA): animal lost weight for 3 consecutive days.
 *  3. LOTE_LISTO_FAENA (INFO): lot average current weight reached target_weight_kg (500 kg).
 */
export function evaluateAlerts(input: AlertEvaluationInput): AlertEvaluationResult {
  const { animals, weighings, existingAlerts, nowTimestamp } = input;
  const newAlerts: AlertRecord[] = [];

  const hasUnresolvedAlert = (
    type: AlertRecord["type"],
    key: { rfid?: string; lot_id?: string },
  ): boolean => {
    const all = [...existingAlerts, ...newAlerts];
    return all.some((a) => {
      if (a.resolved || a.type !== type) return false;
      if (key.lot_id && a.lot_id) return a.lot_id === key.lot_id;
      if (key.rfid) return a.rfid === key.rfid;
      return false;
    });
  };

  // Index latest crossing timestamp & latest valid weight per RFID
  const lastSeenByRfid = new Map<string, number>();
  const lastWeightByRfid = new Map<string, { weight: number; timestamp: number }>();

  for (const w of weighings) {
    if (!w.rfid || w.timestamp > nowTimestamp) continue;
    const prevSeen = lastSeenByRfid.get(w.rfid) ?? -Infinity;
    if (w.timestamp > prevSeen) {
      lastSeenByRfid.set(w.rfid, w.timestamp);
    }
    if (w.audit_status === "OK" && w.filtered_weight_kg !== null) {
      const prevW = lastWeightByRfid.get(w.rfid);
      if (!prevW || w.timestamp > prevW.timestamp) {
        lastWeightByRfid.set(w.rfid, {
          weight: w.filtered_weight_kg,
          timestamp: w.timestamp,
        });
      }
    }
  }

  const updatedAnimals: AnimalRecord[] = animals.map((animal) => {
    const lastSeen = lastSeenByRfid.get(animal.rfid) ?? animal.last_seen_at ?? null;
    const lastW = lastWeightByRfid.get(animal.rfid)?.weight ?? animal.last_weight_kg ?? null;
    const gdp7d = calculateRollingGdp7d(weighings, animal.rfid, nowTimestamp);
    let nextStatus = animal.status;

    // Rule 1: AUSENCIA_AGUA_36H (> 36h without water crossing)
    if (lastSeen !== null) {
      const hoursSinceWater = (nowTimestamp - lastSeen) / MS_PER_HOUR;
      if (hoursSinceWater > WATER_ABSENCE_THRESHOLD_HOURS) {
        nextStatus = "ALERTA_SALUD";
        if (!hasUnresolvedAlert("AUSENCIA_AGUA_36H", { rfid: animal.rfid })) {
          newAlerts.push({
            id: `alert_water_${animal.rfid}_${nowTimestamp}`,
            rfid: animal.rfid,
            lot_id: animal.lot_id,
            created_at: nowTimestamp,
            severity: "ALTA",
            type: "AUSENCIA_AGUA_36H",
            resolved: false,
            message: `Animal ${animal.rfid} sin cruzar al bebedero hace ${hoursSinceWater.toFixed(1)} h (>36 h).`,
          });
        }
      }
    }

    // Rule 2: CAIDA_PESO_3D (3 consecutive days of weight loss)
    const daily = getDailyWeightSeries(weighings, animal.rfid, nowTimestamp);
    if (daily.length >= WEIGHT_DROP_CONSECUTIVE_DAYS + 1) {
      const recent = daily.slice(-(WEIGHT_DROP_CONSECUTIVE_DAYS + 1));
      let consecutiveDrops = 0;
      for (let i = 1; i < recent.length; i++) {
        // Must be consecutive or near-consecutive calendar days and strictly decreasing by > 0.5 kg
        const dayGap = recent[i].dayIndex - recent[i - 1].dayIndex;
        const delta = recent[i].avgWeightKg - recent[i - 1].avgWeightKg;
        if (dayGap <= 2 && delta < -0.5) {
          consecutiveDrops += 1;
        }
      }

      const baseline = recent[0].avgWeightKg;
      const latest = recent[recent.length - 1].avgWeightKg;
      const dropKg = baseline - latest;
      const dropPct = baseline > 0 ? (dropKg / baseline) * 100 : 0;

      if (consecutiveDrops >= WEIGHT_DROP_CONSECUTIVE_DAYS && dropKg >= 3.0) {
        nextStatus = "ALERTA_SALUD";
        if (!hasUnresolvedAlert("CAIDA_PESO_3D", { rfid: animal.rfid })) {
          newAlerts.push({
            id: `alert_drop_${animal.rfid}_${nowTimestamp}`,
            rfid: animal.rfid,
            lot_id: animal.lot_id,
            created_at: nowTimestamp,
            severity: "ALTA",
            type: "CAIDA_PESO_3D",
            resolved: false,
            message: `Animal ${animal.rfid} bajó de peso 3 días consecutivos (-${dropKg.toFixed(1)} kg / -${dropPct.toFixed(1)}%).`,
          });
        }
      }
    }

    return {
      ...animal,
      status: nextStatus,
      last_seen_at: lastSeen,
      last_weight_kg: lastW,
      gdp_7d_kg: gdp7d,
    };
  });

  // Rule 3: LOTE_LISTO_FAENA (lot average reaches target weight, e.g. 500 kg)
  const lots = new Map<string, AnimalRecord[]>();
  for (const a of updatedAnimals) {
    const list = lots.get(a.lot_id) ?? [];
    list.push(a);
    lots.set(a.lot_id, list);
  }

  for (const [lotId, members] of lots.entries()) {
    const weighedMembers = members.filter(
      (m) => m.last_weight_kg !== null && m.last_weight_kg !== undefined,
    );
    if (weighedMembers.length === 0) continue;

    const avgWeight =
      weighedMembers.reduce((acc, m) => acc + (m.last_weight_kg ?? 0), 0) /
      weighedMembers.length;
    const avgTarget =
      weighedMembers.reduce((acc, m) => acc + m.target_weight_kg, 0) /
      weighedMembers.length;

    if (avgWeight >= avgTarget) {
      for (const m of members) {
        if (m.status === "ACTIVO") {
          m.status = "LISTO_FAENA";
        }
      }
      if (!hasUnresolvedAlert("LOTE_LISTO_FAENA", { lot_id: lotId })) {
        newAlerts.push({
          id: `alert_lot_${lotId}_${nowTimestamp}`,
          rfid: weighedMembers[0].rfid,
          lot_id: lotId,
          created_at: nowTimestamp,
          severity: "INFO",
          type: "LOTE_LISTO_FAENA",
          resolved: false,
          message: `Lote ${lotId} alcanzó peso promedio objetivo (${avgWeight.toFixed(1)} kg / ${avgTarget.toFixed(0)} kg) con ${members.length} cabezas listas para faena.`,
        });
      }
    }
  }

  return { newAlerts, updatedAnimals };
}
