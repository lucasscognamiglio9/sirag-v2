import {
  getUnsyncedWeighings,
  markWeighingsSynced,
  type SiragOfflineDatabase,
} from "./db";
import type { AlertRecord, AnimalRecord, WeighingRecord } from "./types";

export interface SyncTransport {
  pushWeighings: (batch: WeighingRecord[]) => Promise<string[]>;
  pushAnimals?: (animals: AnimalRecord[]) => Promise<void>;
  pushAlerts?: (alerts: AlertRecord[]) => Promise<void>;
}

export interface SyncResult {
  status: "synced" | "offline_queued" | "no_remote_configured" | "error";
  pushedCount: number;
  remainingQueue: number;
  error?: string;
}

/**
 * Creates a Convex HTTP mutation transport when NEXT_PUBLIC_CONVEX_URL is configured.
 * Zero hard dependency on generated client stubs so builds stay 100% self-contained offline.
 */
export function createConvexHttpTransport(convexUrl: string): SyncTransport {
  const baseUrl = convexUrl.replace(/\/+$/, "");

  const callMutation = async <T>(path: string, args: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${baseUrl}/api/mutation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, args, format: "json" }),
    });
    if (!res.ok) {
      throw new Error(`Convex HTTP ${res.status}`);
    }
    const json = (await res.json()) as { status: string; value?: T; errorMessage?: string };
    if (json.status !== "success") {
      throw new Error(json.errorMessage ?? "Convex mutation failed");
    }
    return json.value as T;
  };

  return {
    pushWeighings: async (batch) => {
      const payload = batch.map((w) => ({
        id: w.id,
        timestamp: w.timestamp,
        rfid: w.rfid,
        raw_samples_kg: w.raw_samples_kg.slice(0, 80),
        filtered_weight_kg: w.filtered_weight_kg,
        camera_animal_count: w.camera_animal_count,
        camera_confidence: w.camera_confidence,
        audit_status: w.audit_status,
        stabilization_ms: w.stabilization_ms ?? null,
        std_dev_kg: w.std_dev_kg ?? null,
      }));
      const res = await callMutation<{ syncedIds: string[] }>(
        "station:ingestWeighingBatch",
        { weighings: payload },
      );
      return res.syncedIds;
    },
    pushAnimals: async (animals) => {
      await callMutation("station:upsertAnimals", { animals });
    },
    pushAlerts: async (alerts) => {
      await callMutation("station:upsertAlerts", { alerts });
    },
  };
}

/**
 * Flushes unsynced weighings from local Dexie IndexedDB to Convex (or custom transport).
 * Automatically preserves the local queue when offline or when no remote Convex URL is configured.
 */
export async function flushOfflineSyncQueue(
  db: SiragOfflineDatabase,
  options: {
    transport?: SyncTransport | null;
    isOnline?: boolean;
    batchSize?: number;
  } = {},
): Promise<SyncResult> {
  const isOnline =
    options.isOnline ??
    (typeof navigator !== "undefined" ? navigator.onLine : true);
  const unsynced = await getUnsyncedWeighings(db);

  if (!options.transport) {
    return {
      status: "no_remote_configured",
      pushedCount: 0,
      remainingQueue: unsynced.length,
    };
  }

  if (!isOnline) {
    return {
      status: "offline_queued",
      pushedCount: 0,
      remainingQueue: unsynced.length,
    };
  }

  if (unsynced.length === 0) {
    return { status: "synced", pushedCount: 0, remainingQueue: 0 };
  }

  const batchSize = options.batchSize ?? 50;
  let pushedCount = 0;

  try {
    for (let i = 0; i < unsynced.length; i += batchSize) {
      const slice = unsynced.slice(i, i + batchSize);
      const confirmedIds = await options.transport.pushWeighings(slice);
      if (confirmedIds.length > 0) {
        await markWeighingsSynced(db, confirmedIds);
        pushedCount += confirmedIds.length;
      }
    }

    if (options.transport.pushAnimals) {
      const animals = await db.animals.toArray();
      if (animals.length > 0) {
        await options.transport.pushAnimals(animals);
      }
    }

    if (options.transport.pushAlerts) {
      const alerts = await db.alerts.toArray();
      if (alerts.length > 0) {
        await options.transport.pushAlerts(alerts);
      }
    }

    const remaining = (await getUnsyncedWeighings(db)).length;
    return {
      status: "synced",
      pushedCount,
      remainingQueue: remaining,
    };
  } catch (err) {
    const remaining = (await getUnsyncedWeighings(db)).length;
    return {
      status: "error",
      pushedCount,
      remainingQueue: remaining,
      error: err instanceof Error ? err.message : "Error de sincronización",
    };
  }
}
