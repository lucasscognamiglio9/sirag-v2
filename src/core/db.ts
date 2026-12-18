import Dexie, { type EntityTable } from "dexie";
import type { AlertRecord, AnimalRecord, WeighingRecord } from "./types";

export class SiragOfflineDatabase extends Dexie {
  animals!: EntityTable<AnimalRecord, "rfid">;
  weighings!: EntityTable<WeighingRecord, "id">;
  alerts!: EntityTable<AlertRecord, "id">;

  constructor(name = "sirag_v2_offline") {
    super(name);
    this.version(1).stores({
      animals: "rfid, lot_id, status, last_seen_at",
      weighings: "id, timestamp, rfid, audit_status, synced, [rfid+timestamp]",
      alerts: "id, rfid, lot_id, created_at, severity, type, resolved",
    });
  }
}

let defaultDb: SiragOfflineDatabase | null = null;

export function getSiragDb(): SiragOfflineDatabase {
  if (!defaultDb) {
    defaultDb = new SiragOfflineDatabase();
  }
  return defaultDb;
}

export async function seedDatabase(
  db: SiragOfflineDatabase,
  data: {
    animals: AnimalRecord[];
    weighings: WeighingRecord[];
    alerts: AlertRecord[];
  },
): Promise<void> {
  await db.transaction("rw", db.animals, db.weighings, db.alerts, async () => {
    await db.animals.clear();
    await db.weighings.clear();
    await db.alerts.clear();
    await db.animals.bulkPut(data.animals);
    await db.weighings.bulkPut(data.weighings);
    await db.alerts.bulkPut(data.alerts);
  });
}

export async function getUnsyncedWeighings(
  db: SiragOfflineDatabase,
): Promise<WeighingRecord[]> {
  return db.weighings.filter((w) => w.synced !== true).toArray();
}

export async function markWeighingsSynced(
  db: SiragOfflineDatabase,
  ids: string[],
): Promise<void> {
  await db.transaction("rw", db.weighings, async () => {
    for (const id of ids) {
      await db.weighings.update(id, { synced: true });
    }
  });
}
