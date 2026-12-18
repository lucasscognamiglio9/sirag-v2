import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  getUnsyncedWeighings,
  markWeighingsSynced,
  seedDatabase,
  SiragOfflineDatabase,
} from "../db";
import {
  ANOMALY_FINISHING_LOT_ID,
  ANOMALY_WATER_ABSENCE_RFID,
  ANOMALY_WEIGHT_DROP_RFID,
  runHerdSimulation,
} from "../herd-simulator";

describe("herd-simulator (100 bovines x 30 days) + alerts-engine + Dexie offline DB", () => {
  it("simulates 100 feedlot cattle over 30 days and triggers all 3 injected anomalies accurately", () => {
    const sim = runHerdSimulation({ animalCount: 100, days: 30, seed: 20260419 });

    expect(sim.animals).toHaveLength(100);
    expect(sim.summary.totalWeighings).toBeGreaterThan(3000);
    expect(sim.summary.validWeighings).toBeGreaterThan(2800);
    expect(sim.summary.discardedDoubleAnimal).toBeGreaterThan(20);

    // Feedlot average daily gain should sit cleanly around ~1.2 kg/day
    expect(sim.summary.averageGdpKgPerDay).toBeGreaterThan(0.9);
    expect(sim.summary.averageGdpKgPerDay).toBeLessThan(1.5);

    // Anomaly 1: Water absence > 36h
    const waterAlerts = sim.alerts.filter(
      (a) => a.type === "AUSENCIA_AGUA_36H" && a.rfid === ANOMALY_WATER_ABSENCE_RFID,
    );
    expect(waterAlerts.length).toBeGreaterThanOrEqual(1);
    expect(waterAlerts[0].severity).toBe("ALTA");

    // Anomaly 2: 3 consecutive days of weight drop
    const dropAlerts = sim.alerts.filter(
      (a) => a.type === "CAIDA_PESO_3D" && a.rfid === ANOMALY_WEIGHT_DROP_RFID,
    );
    expect(dropAlerts.length).toBeGreaterThanOrEqual(1);
    expect(dropAlerts[0].severity).toBe("ALTA");

    // Anomaly 3: Finishing lot reaching 500 kg target weight
    const lotAlerts = sim.alerts.filter(
      (a) => a.type === "LOTE_LISTO_FAENA" && a.lot_id === ANOMALY_FINISHING_LOT_ID,
    );
    expect(lotAlerts.length).toBeGreaterThanOrEqual(1);

    const finishingAnimals = sim.animals.filter(
      (a) => a.lot_id === ANOMALY_FINISHING_LOT_ID,
    );
    expect(finishingAnimals.length).toBeGreaterThan(0);
    expect(finishingAnimals.every((a) => a.status === "LISTO_FAENA")).toBe(true);
  });

  it("persists animals, weighings, and alerts into Dexie offline IndexedDB with sync queue", async () => {
    const sim = runHerdSimulation({ animalCount: 20, days: 5, seed: 77 });
    const db = new SiragOfflineDatabase("sirag_test_db_" + Date.now());

    await seedDatabase(db, {
      animals: sim.animals,
      weighings: sim.weighings.slice(0, 25),
      alerts: sim.alerts,
    });

    const storedAnimals = await db.animals.count();
    const unsyncedBefore = await getUnsyncedWeighings(db);

    expect(storedAnimals).toBe(20);
    expect(unsyncedBefore).toHaveLength(25);

    const toSync = unsyncedBefore.slice(0, 10).map((w) => w.id);
    await markWeighingsSynced(db, toSync);

    const unsyncedAfter = await getUnsyncedWeighings(db);
    expect(unsyncedAfter).toHaveLength(15);

    await db.delete();
  });
});
