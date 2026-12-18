import {
  DynamicWeightFilter,
  RESET_THRESHOLD_KG,
  TRIGGER_THRESHOLD_KG,
} from "./loadcell-filter";
import type {
  AuditStatus,
  CameraAuditInput,
  StationState,
  WeighingRecord,
} from "./types";

export interface StateMachineTickInput {
  timestamp_ms: number;
  total_weight_kg: number;
  /** Real vision output from YOLO overhead camera (null if no new frame this tick). */
  camera?: CameraAuditInput | null;
  /** RFID ISO 11784/5 read from 134.2 kHz reader (null if not detected yet). */
  rfid?: string | null;
}

export interface StateMachineConfig {
  triggerThresholdKg?: number;
  resetThresholdKg?: number;
  /** Minimum stabilization window duration in ms (default 1500 ms). */
  stabilizationWindowMs?: number;
  /** Maximum time to wait for camera audit frame in ms (default 600 ms). */
  cameraAuditTimeoutMs?: number;
  /** Maximum time to wait for stabilization + RFID before marking unstable (default 3500 ms). */
  maxCrossingDurationMs?: number;
  /** Optional custom event ID generator. */
  idGenerator?: (timestampMs: number) => string;
}

export interface StateMachineSnapshot {
  state: StationState;
  awaitingPlatformClear: boolean;
  currentRawKg: number;
  currentFilteredKg: number;
  currentStdDevKg: number;
  detectedRfid: string | null;
  lastCameraAudit: CameraAuditInput | null;
  lastEvent: WeighingRecord | null;
}

export interface StateMachineTickResult {
  state: StationState;
  previousState: StationState;
  emittedEvent: WeighingRecord | null;
  snapshot: StateMachineSnapshot;
}

/**
 * Deterministic Walk-over Weighing Station State Machine:
 *   ESPERA (load > 80 kg)
 *     -> PESO_DETECTADO
 *     -> AUDITORIA_CAMARA (requires count === 1 && inside_roi; if >= 2 emits DESCARTADA_DOBLE_ANIMAL and resets below 20 kg)
 *     -> ESTABILIZACION_Y_RFID (1.5s dynamic filter window + 134.2 kHz RFID read)
 *     -> GUARDAR (emits WeighingRecord, locks until load < 20 kg, then returns to ESPERA)
 */
export class WeighingStateMachine {
  private readonly triggerThresholdKg: number;
  private readonly resetThresholdKg: number;
  private readonly stabilizationWindowMs: number;
  private readonly maxCrossingDurationMs: number;
  private readonly idGenerator: (ts: number) => string;

  private state: StationState = "ESPERA";
  private awaitingPlatformClear = false;
  private filter = new DynamicWeightFilter();

  private crossingStartedAt: number | null = null;
  private rawSamplesKg: number[] = [];
  private detectedRfid: string | null = null;
  private lastCameraAudit: CameraAuditInput | null = null;
  private currentRawKg = 0;
  private currentFilteredKg = 0;
  private currentStdDevKg = Number.POSITIVE_INFINITY;
  private peakRawKg = 0;
  private lastEvent: WeighingRecord | null = null;
  private eventSeq = 0;

  constructor(config: StateMachineConfig = {}) {
    this.triggerThresholdKg = config.triggerThresholdKg ?? TRIGGER_THRESHOLD_KG;
    this.resetThresholdKg = config.resetThresholdKg ?? RESET_THRESHOLD_KG;
    this.stabilizationWindowMs = config.stabilizationWindowMs ?? 1500;
    this.maxCrossingDurationMs = config.maxCrossingDurationMs ?? 6000;
    this.idGenerator =
      config.idGenerator ??
      ((ts: number) => {
        this.eventSeq += 1;
        return `w_${ts}_${this.eventSeq}`;
      });
  }

  getState(): StationState {
    return this.state;
  }

  getSnapshot(): StateMachineSnapshot {
    return {
      state: this.state,
      awaitingPlatformClear: this.awaitingPlatformClear,
      currentRawKg: this.currentRawKg,
      currentFilteredKg: this.currentFilteredKg,
      currentStdDevKg: this.currentStdDevKg,
      detectedRfid: this.detectedRfid,
      lastCameraAudit: this.lastCameraAudit,
      lastEvent: this.lastEvent,
    };
  }

  reset(): void {
    this.state = "ESPERA";
    this.awaitingPlatformClear = false;
    this.clearCrossingBuffers();
  }

  private clearCrossingBuffers(): void {
    this.filter.reset();
    this.crossingStartedAt = null;
    this.rawSamplesKg = [];
    this.detectedRfid = null;
    this.lastCameraAudit = null;
    this.currentFilteredKg = 0;
    this.currentStdDevKg = Number.POSITIVE_INFINITY;
    this.peakRawKg = 0;
  }

  private emitAndLock(
    timestampMs: number,
    auditStatus: AuditStatus,
    filteredWeightKg: number | null,
    stabilizationMs: number | null,
    stdDevKg: number | null,
  ): WeighingRecord {
    const cam = this.lastCameraAudit;
    const record: WeighingRecord = {
      id: this.idGenerator(timestampMs),
      timestamp: timestampMs,
      rfid: this.detectedRfid,
      raw_samples_kg: [...this.rawSamplesKg],
      filtered_weight_kg: filteredWeightKg,
      camera_animal_count: cam ? cam.animal_count : 0,
      camera_confidence: cam ? Math.round(cam.confidence * 1000) / 1000 : 0,
      audit_status: auditStatus,
      stabilization_ms: stabilizationMs,
      std_dev_kg:
        stdDevKg !== null && Number.isFinite(stdDevKg)
          ? Math.round(stdDevKg * 1000) / 1000
          : null,
      synced: false,
    };

    this.lastEvent = record;
    this.state = "GUARDAR";
    this.awaitingPlatformClear = true;
    return record;
  }

  tick(input: StateMachineTickInput): StateMachineTickResult {
    const previousState = this.state;
    const { timestamp_ms: ts, total_weight_kg: kg } = input;
    this.currentRawKg = kg;

    // After saving or discarding, stay latched until platform load drops below 20 kg
    if (this.awaitingPlatformClear) {
      if (kg < this.resetThresholdKg) {
        this.awaitingPlatformClear = false;
        this.state = "ESPERA";
        this.clearCrossingBuffers();
      }
      return {
        state: this.state,
        previousState,
        emittedEvent: null,
        snapshot: this.getSnapshot(),
      };
    }

    // Latch any valid RFID seen during the active crossing
    if (input.rfid && this.state !== "ESPERA") {
      this.detectedRfid = input.rfid;
    }

    // Update latest camera observation if provided
    if (input.camera) {
      this.lastCameraAudit = input.camera;
    }

    let emittedEvent: WeighingRecord | null = null;

    if (this.state === "ESPERA") {
      if (kg > this.triggerThresholdKg) {
        this.clearCrossingBuffers();
        this.crossingStartedAt = ts;
        if (input.rfid) this.detectedRfid = input.rfid;
        if (input.camera) this.lastCameraAudit = input.camera;
        this.rawSamplesKg.push(kg);
        const f = this.filter.push(kg, ts);
        this.currentFilteredKg = f.filteredKg;
        this.currentStdDevKg = f.stdDevKg;
        this.state = "PESO_DETECTADO";
      }
    } else if (this.state === "PESO_DETECTADO") {
      this.rawSamplesKg.push(kg);
      const f = this.filter.push(kg, ts);
      this.currentFilteredKg = f.filteredKg;
      this.currentStdDevKg = f.stdDevKg;

      if (kg < this.resetThresholdKg) {
        // False brief touch / left immediately before camera audit
        this.state = "ESPERA";
        this.clearCrossingBuffers();
      } else {
        // Wake overhead camera audit (Luckfox Pico Ultra W NPU) for the next tick
        this.state = "AUDITORIA_CAMARA";
      }
    } else if (this.state === "AUDITORIA_CAMARA") {
      this.rawSamplesKg.push(kg);
      const f = this.filter.push(kg, ts);
      this.currentFilteredKg = f.filteredKg;
      this.currentStdDevKg = f.stdDevKg;

      if (kg < this.resetThresholdKg) {
        emittedEvent = this.emitAndLock(ts, "DESCARTADA_INESTABLE", null, null, null);
      } else {
        emittedEvent = this.evaluateCameraAudit(ts);
      }
    } else if (this.state === "ESTABILIZACION_Y_RFID") {
      this.rawSamplesKg.push(kg);
      if (kg > this.peakRawKg) this.peakRawKg = kg;
      const f = this.filter.push(kg, ts);
      this.currentFilteredKg = f.filteredKg;
      this.currentStdDevKg = f.stdDevKg;

      // Continuous overhead vision guard: if a second animal steps onto the platform mid-weighing, abort!
      if (input.camera && input.camera.animal_count >= 2) {
        emittedEvent = this.emitAndLock(
          ts,
          "DESCARTADA_DOBLE_ANIMAL",
          null,
          null,
          null,
        );
      } else if (kg < this.resetThresholdKg) {
        // Animal walked off: commit locked plateau weight if achieved, else unstable
        const locked = this.filter.getLockedEstimate();
        if (locked.weightKg !== null) {
          if (this.detectedRfid) {
            emittedEvent = this.emitAndLock(
              ts,
              "OK",
              locked.weightKg,
              locked.stabilizedInMs,
              locked.stdDevKg,
            );
          } else {
            emittedEvent = this.emitAndLock(
              ts,
              "DESCARTADA_SIN_RFID",
              locked.weightKg,
              locked.stabilizedInMs,
              locked.stdDevKg,
            );
          }
        } else {
          emittedEvent = this.emitAndLock(ts, "DESCARTADA_INESTABLE", null, null, null);
        }
        // Platform is already below 20 kg, so unlock immediately after emitting
        this.awaitingPlatformClear = false;
        this.state = "ESPERA";
      } else {
        const elapsedSinceCrossing =
          this.crossingStartedAt !== null ? ts - this.crossingStartedAt : 0;
        const locked = this.filter.getLockedEstimate();

        // Commit as soon as:
        //  (a) filter has locked on the full-body plateau (current raw is near peak, not mid front-hoof ramp)
        //      AND stabilization window from crossing start is met AND (RFID read or exiting ramp), OR
        //  (b) animal begins stepping off the exit ramp (kg < peak * 0.78) with a valid locked weight
        const isOnFullBody = kg >= this.peakRawKg * 0.88 && locked.weightKg !== null && locked.weightKg >= this.peakRawKg * 0.85;
        const isSteppingOff = this.peakRawKg > 180 && kg < this.peakRawKg * 0.78;
        const readyToCommit =
          locked.weightKg !== null &&
          ((isOnFullBody &&
            elapsedSinceCrossing >= this.stabilizationWindowMs &&
            (this.detectedRfid !== null || elapsedSinceCrossing >= this.stabilizationWindowMs + 400)) ||
            isSteppingOff);

        if (readyToCommit) {
          if (this.detectedRfid) {
            emittedEvent = this.emitAndLock(
              ts,
              "OK",
              locked.weightKg,
              locked.stabilizedInMs,
              locked.stdDevKg,
            );
          } else {
            emittedEvent = this.emitAndLock(
              ts,
              "DESCARTADA_SIN_RFID",
              locked.weightKg,
              locked.stabilizedInMs,
              locked.stdDevKg,
            );
          }
        } else if (elapsedSinceCrossing >= this.maxCrossingDurationMs) {
          emittedEvent = this.emitAndLock(ts, "DESCARTADA_INESTABLE", null, null, null);
        }
      }
    }

    return {
      state: this.state,
      previousState,
      emittedEvent,
      snapshot: this.getSnapshot(),
    };
  }

  private evaluateCameraAudit(ts: number): WeighingRecord | null {
    const cam = this.lastCameraAudit;
    if (!cam) return null;

    if (cam.animal_count >= 2) {
      return this.emitAndLock(ts, "DESCARTADA_DOBLE_ANIMAL", null, null, null);
    }

    if (cam.animal_count === 1 && cam.inside_roi) {
      this.state = "ESTABILIZACION_Y_RFID";
      return null;
    }

    // If count === 1 but outside ROI (paws outside platform) and load has been on > 2.2s -> unstable/outside
    if (
      cam.animal_count === 1 &&
      !cam.inside_roi &&
      this.crossingStartedAt !== null &&
      ts - this.crossingStartedAt > 2200
    ) {
      return this.emitAndLock(ts, "DESCARTADA_INESTABLE", null, null, null);
    }

    return null;
  }
}
