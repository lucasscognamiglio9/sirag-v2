import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { seedDatabase, SiragOfflineDatabase } from "../db";
import { runHerdSimulation } from "../herd-simulator";
import { flushOfflineSyncQueue, type SyncTransport } from "../sync-client";

describe("sync-client (offline-first Dexie -> Convex queue)", () => {
  it("keeps weighings queued while offline and drains them cleanly when transport comes online", async () => {
    const sim = runHerdSimulation({ animalCount: 10, days: 3, seed: 91 });
    const db = new SiragOfflineDatabase("sirag_sync_test_" + Date.now());
    const subset = sim.weighings.slice(0, 18);

    await seedDatabase(db, {
      animals: sim.animals,
      weighings: subset,
      alerts: sim.alerts,
    });

    const pushedBatches: string[][] = [];
    const mockTransport: SyncTransport = {
      pushWeighings: async (batch) => {
        const ids = batch.map((w) => w.id);
        pushedBatches.push(ids);
        return ids;
      },
      pushAnimals: async () => {},
      pushAlerts: async () => {},
    };

    // Offline attempt preserves full queue
    const offlineRes = await flushOfflineSyncQueue(db, {
      transport: mockTransport,
      isOnline: false,
    });
    expect(offlineRes.status).toBe("offline_queued");
    expect(offlineRes.pushedCount).toBe(0);
    expect(offlineRes.remainingQueue).toBe(18);

    // Online flush drains queue in batches
    const onlineRes = await flushOfflineSyncQueue(db, {
      transport: mockTransport,
      isOnline: true,
      batchSize: 10,
    });
    expect(onlineRes.status).toBe("synced");
    expect(onlineRes.pushedCount).toBe(18);
    expect(onlineRes.remainingQueue).toBe(0);
    expect(pushedBatches).toHaveLength(2);

    await db.delete();
  });
});
