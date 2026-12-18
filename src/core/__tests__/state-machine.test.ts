import { describe, expect, it } from "vitest";
import { generateWalkingSignal } from "../loadcell-filter";
import { WeighingStateMachine } from "../state-machine";
import type { StationState, WeighingRecord } from "../types";

describe("WeighingStateMachine", () => {
  it("executes full happy path ESPERA -> PESO_DETECTADO -> AUDITORIA_CAMARA -> ESTABILIZACION_Y_RFID -> GUARDAR -> ESPERA", () => {
    const sm = new WeighingStateMachine({ stabilizationWindowMs: 1400 });
    const samples = generateWalkingSignal({
      trueWeightKg: 448,
      dwellMs: 2200,
      seed: 7,
    });

    const visitedStates: StationState[] = [sm.getState()];
    let emitted: WeighingRecord | null = null;

    for (const s of samples) {
      const onPlatform = s.total_kg > 80;
      const res = sm.tick({
        timestamp_ms: s.timestamp_ms,
        total_weight_kg: s.total_kg,
        rfid: onPlatform ? "8580001045921" : null,
        camera: onPlatform
          ? {
              animal_count: 1,
              confidence: 0.94,
              inside_roi: true,
              timestamp_ms: s.timestamp_ms,
            }
          : null,
      });

      if (visitedStates[visitedStates.length - 1] !== res.state) {
        visitedStates.push(res.state);
      }
      if (res.emittedEvent) {
        emitted = res.emittedEvent;
      }
    }

    expect(visitedStates).toEqual([
      "ESPERA",
      "PESO_DETECTADO",
      "AUDITORIA_CAMARA",
      "ESTABILIZACION_Y_RFID",
      "GUARDAR",
      "ESPERA",
    ]);

    expect(emitted).not.toBeNull();
    expect(emitted?.audit_status).toBe("OK");
    expect(emitted?.rfid).toBe("8580001045921");
    expect(emitted?.camera_animal_count).toBe(1);
    expect(Math.abs((emitted?.filtered_weight_kg ?? 0) - 448)).toBeLessThan(1.5);
  });

  it("discards double-animal crossings as DESCARTADA_DOBLE_ANIMAL and resets only after load < 20 kg", () => {
    const sm = new WeighingStateMachine();
    const samples = generateWalkingSignal({
      trueWeightKg: 430,
      secondAnimalWeightKg: 380,
      dwellMs: 2000,
      seed: 19,
    });

    const emittedEvents: WeighingRecord[] = [];
    let stayedLockedWhileLoaded = true;

    for (const s of samples) {
      const onPlatform = s.total_kg > 80;
      const res = sm.tick({
        timestamp_ms: s.timestamp_ms,
        total_weight_kg: s.total_kg,
        rfid: onPlatform ? "8580001045921" : null,
        camera: onPlatform
          ? {
              animal_count: 2,
              confidence: 0.91,
              inside_roi: true,
              timestamp_ms: s.timestamp_ms,
            }
          : null,
      });

      if (res.emittedEvent) {
        emittedEvents.push(res.emittedEvent);
      }

      if (emittedEvents.length === 1 && s.total_kg >= 20 && res.state === "ESPERA") {
        stayedLockedWhileLoaded = false;
      }
    }

    expect(emittedEvents).toHaveLength(1);
    expect(emittedEvents[0].audit_status).toBe("DESCARTADA_DOBLE_ANIMAL");
    expect(emittedEvents[0].filtered_weight_kg).toBeNull();
    expect(emittedEvents[0].camera_animal_count).toBe(2);
    expect(stayedLockedWhileLoaded).toBe(true);
    expect(sm.getState()).toBe("ESPERA");
  });

  it("discards reading as DESCARTADA_SIN_RFID when camera and weight pass but no RFID is read", () => {
    const sm = new WeighingStateMachine({ stabilizationWindowMs: 1400 });
    const samples = generateWalkingSignal({
      trueWeightKg: 410,
      dwellMs: 2200,
      seed: 31,
    });

    let emitted: WeighingRecord | null = null;
    for (const s of samples) {
      const onPlatform = s.total_kg > 80;
      const res = sm.tick({
        timestamp_ms: s.timestamp_ms,
        total_weight_kg: s.total_kg,
        rfid: null,
        camera: onPlatform
          ? {
              animal_count: 1,
              confidence: 0.92,
              inside_roi: true,
              timestamp_ms: s.timestamp_ms,
            }
          : null,
      });
      if (res.emittedEvent) emitted = res.emittedEvent;
    }

    expect(emitted).not.toBeNull();
    expect(emitted?.audit_status).toBe("DESCARTADA_SIN_RFID");
    expect(emitted?.rfid).toBeNull();
  });

  it("discards reading as DESCARTADA_INESTABLE when cow leaves before stabilizing", () => {
    const sm = new WeighingStateMachine();
    const samples = generateWalkingSignal({
      trueWeightKg: 390,
      dwellMs: 400,
      seed: 55,
    });

    let emitted: WeighingRecord | null = null;
    for (const s of samples) {
      const onPlatform = s.total_kg > 80;
      const res = sm.tick({
        timestamp_ms: s.timestamp_ms,
        total_weight_kg: s.total_kg,
        rfid: onPlatform ? "8580001045930" : null,
        camera: onPlatform
          ? {
              animal_count: 1,
              confidence: 0.9,
              inside_roi: true,
              timestamp_ms: s.timestamp_ms,
            }
          : null,
      });
      if (res.emittedEvent) emitted = res.emittedEvent;
    }

    expect(emitted).not.toBeNull();
    expect(emitted?.audit_status).toBe("DESCARTADA_INESTABLE");
    expect(emitted?.filtered_weight_kg).toBeNull();
    expect(sm.getState()).toBe("ESPERA");
  });
});
