import type { FourCellSample } from "./types";

export const SAMPLE_RATE_HZ = 20;
export const SAMPLE_INTERVAL_MS = 1000 / SAMPLE_RATE_HZ; // 50 ms
export const CELL_MAX_CAPACITY_KG = 1000;
export const TRIGGER_THRESHOLD_KG = 80;
export const RESET_THRESHOLD_KG = 20;
export const MAX_STABLE_STD_DEV_KG = 1.5;
export const MAX_STABILIZATION_MS = 2000;

/**
 * Deterministic PRNG (Mulberry32) so simulations and tests are 100% reproducible.
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Box-Muller Gaussian noise generator.
 */
export function gaussianNoise(rng: () => number, stdDev: number): number {
  const u1 = Math.max(rng(), 1e-10);
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return z * stdDev;
}

export interface FourCellPhysicsInput {
  /** Total animal mass currently supported on the platform (kg). */
  supportedMassKg: number;
  /** Longitudinal center-of-mass normalized position on platform [0 = rear, 1 = front]. */
  comLongitudinal: number;
  /** Lateral center-of-mass normalized position on platform [0 = left, 1 = right]. */
  comLateral: number;
  /** Walking gait phase in radians. */
  gaitPhaseRad: number;
  /** Walking speed factor (0 = standing still, 1 = normal walk, 1.5 = brisk trot). */
  walkIntensity: number;
  /** Timestamp in ms. */
  timestampMs: number;
  /** Optional deterministic RNG for electronic noise & hoof spikes. */
  rng?: () => number;
  /** Optional override for transient hoof spike probability per sample (default 0.08). */
  spikeProbability?: number;
}

/**
 * Computes a single 20 Hz reading across the 4 x 1,000 kg shear-beam load cells
 * supporting the rigid weighing platform, including gait inertia, hoof-strike spikes,
 * and HX711 electronic noise.
 */
export function computeFourCellFrame(input: FourCellPhysicsInput): FourCellSample {
  const rng = input.rng ?? Math.random;
  const u = Math.min(1, Math.max(0, input.comLongitudinal));
  const v = Math.min(1, Math.max(0, input.comLateral));
  const mass = Math.max(0, input.supportedMassKg);

  // Vertical gait inertial oscillation (bovine stride ~1.5-1.8 Hz)
  const gaitDynamicKg =
    mass > 10
      ? input.walkIntensity *
        (Math.sin(input.gaitPhaseRad) * (mass * 0.042) +
          Math.sin(input.gaitPhaseRad * 2.0 + 0.7) * (mass * 0.015))
      : 0;

  // Occasional sharp hoof-impact / unloading transient on one load cell (zero-mean over gait)
  const spikeProb = input.spikeProbability ?? 0.08;
  const spikeCellIdx = mass > 40 && rng() < spikeProb ? Math.floor(rng() * 4) : -1;
  const spikeMagnitudeKg =
    spikeCellIdx >= 0 ? (rng() < 0.5 ? 1 : -1) * (20 + rng() * 32) : 0;

  const effectiveTotal = Math.max(0, mass + gaitDynamicKg);

  // Bilinear load distribution across rigid platform corners: FL, FR, RL, RR
  const rawWeights: [number, number, number, number] = [
    effectiveTotal * u * (1 - v),
    effectiveTotal * u * v,
    effectiveTotal * (1 - u) * (1 - v),
    effectiveTotal * (1 - u) * v,
  ];

  const cells: [number, number, number, number] = [0, 0, 0, 0];
  let sum = 0;

  for (let i = 0; i < 4; i++) {
    // HX711 + mechanical floor noise (~0.65 kg sigma per cell under load, ~0.12 kg unloaded)
    const noiseSigma = mass > 10 ? 0.65 : 0.12;
    const noise = gaussianNoise(rng, noiseSigma);
    const spike = i === spikeCellIdx ? spikeMagnitudeKg : 0;
    const val = Math.min(CELL_MAX_CAPACITY_KG, Math.max(0, rawWeights[i] + noise + spike));
    cells[i] = Math.round(val * 100) / 100;
    sum += cells[i];
  }

  return {
    timestamp_ms: input.timestampMs,
    cells_kg: cells,
    total_kg: Math.round(sum * 100) / 100,
  };
}

export interface WalkingSignalOptions {
  trueWeightKg: number;
  startTimestampMs?: number;
  /** Duration of full-support walk on platform in ms (default 2100 ms). */
  dwellMs?: number;
  /** Entry ramp duration in ms (default 250 ms). */
  rampInMs?: number;
  /** Exit ramp duration in ms (default 250 ms). */
  rampOutMs?: number;
  /** Gait frequency in Hz (default 1.65 Hz). */
  gaitHz?: number;
  /** Walk intensity multiplier (default 1.0). */
  walkIntensity?: number;
  /** Optional second animal overlapping mass (kg) for double-animal scenarios. */
  secondAnimalWeightKg?: number;
  /** Seed for reproducible noise. */
  seed?: number;
}

/**
 * Generates a realistic 20 Hz 4-load-cell time series for a bovine crossing the
 * single rigid platform (approach -> ramp-in -> walking dwell -> ramp-out -> clear).
 */
export function generateWalkingSignal(options: WalkingSignalOptions): FourCellSample[] {
  const rng = createSeededRng(options.seed ?? 42);
  const startMs = options.startTimestampMs ?? 0;
  const rampInMs = options.rampInMs ?? 250;
  const dwellMs = options.dwellMs ?? 2100;
  const rampOutMs = options.rampOutMs ?? 250;
  const gaitHz = options.gaitHz ?? 1.65;
  const walkIntensity = options.walkIntensity ?? 1.0;
  const phaseOffset = rng() * Math.PI * 2;

  const preIdleMs = 150;
  const postIdleMs = 200;
  const totalMs = preIdleMs + rampInMs + dwellMs + rampOutMs + postIdleMs;
  const totalSteps = Math.ceil(totalMs / SAMPLE_INTERVAL_MS);

  const samples: FourCellSample[] = [];
  const baseMass = options.trueWeightKg + (options.secondAnimalWeightKg ?? 0);

  for (let step = 0; step <= totalSteps; step++) {
    const elapsed = step * SAMPLE_INTERVAL_MS;
    let supportedMass = 0;
    let u = 0.5;
    let v = 0.5;
    let activeWalk = 0;

    if (elapsed < preIdleMs) {
      supportedMass = 0;
    } else if (elapsed < preIdleMs + rampInMs) {
      const p = (elapsed - preIdleMs) / rampInMs;
      // Smoothstep ramp as front then rear hooves step onto the steel deck
      const smooth = p * p * (3 - 2 * p);
      supportedMass = baseMass * smooth;
      u = 0.1 + 0.15 * p;
      v = 0.5 + 0.04 * Math.sin(p * Math.PI * 2);
      activeWalk = walkIntensity * 0.8;
    } else if (elapsed < preIdleMs + rampInMs + dwellMs) {
      const p = (elapsed - preIdleMs - rampInMs) / dwellMs;
      supportedMass = baseMass;
      u = 0.25 + 0.55 * p;
      v = 0.5 + 0.06 * Math.sin(2 * Math.PI * gaitHz * (elapsed / 1000) + phaseOffset);
      activeWalk = walkIntensity;
    } else if (elapsed < preIdleMs + rampInMs + dwellMs + rampOutMs) {
      const p = (elapsed - preIdleMs - rampInMs - dwellMs) / rampOutMs;
      const smooth = 1 - p * p * (3 - 2 * p);
      supportedMass = baseMass * smooth;
      u = 0.8 + 0.15 * p;
      v = 0.5;
      activeWalk = walkIntensity * 0.8;
    } else {
      supportedMass = 0;
    }

    const gaitPhaseRad = 2 * Math.PI * gaitHz * (elapsed / 1000) + phaseOffset;

    samples.push(
      computeFourCellFrame({
        supportedMassKg: supportedMass,
        comLongitudinal: u,
        comLateral: v,
        gaitPhaseRad,
        walkIntensity: activeWalk,
        timestampMs: startMs + elapsed,
        rng,
      }),
    );
  }

  return samples;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

function trimmedMean(values: number[], trimFraction = 0.2): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const trimCount = Math.floor(sorted.length * trimFraction);
  const slice = sorted.slice(trimCount, sorted.length - trimCount);
  if (slice.length === 0) return median(sorted);
  let sum = 0;
  for (const val of slice) sum += val;
  return sum / slice.length;
}

function standardDeviation(values: number[]): number {
  if (values.length < 2) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / values.length;
  let sqDiff = 0;
  for (const v of values) {
    const d = v - mean;
    sqDiff += d * d;
  }
  return Math.sqrt(sqDiff / values.length);
}

export interface FilterConfig {
  /** Rolling median kernel size for hoof-spike removal (default 5 samples = 250ms). */
  medianWindow?: number;
  /** First moving-average stage tuned to bovine gait frequency ~1.67 Hz (default 12 samples @ 20 Hz). */
  gaitNotchWindow?: number;
  /** Second trimmed/smoothing stage (default 10 samples = 500ms). */
  smoothWindow?: number;
  /** Number of consecutive filtered outputs checked for stability (default 6 samples = 300ms). */
  stabilityWindow?: number;
  /** Maximum allowed standard deviation across stability window in kg (default 1.5 kg). */
  maxStdDevKg?: number;
  /** Maximum allowed filtered drift across stability window in kg (default 2.2 kg). */
  maxWindowDriftKg?: number;
  /** Trigger threshold in kg to begin tracking stabilization elapsed time (default 80 kg). */
  triggerThresholdKg?: number;
}

export interface FilterUpdateResult {
  rawKg: number;
  despikedKg: number;
  filteredKg: number;
  stdDevKg: number;
  isStable: boolean;
  stabilizedInMs: number | null;
}

/**
 * Real-time dynamic walk-over weighing filter (20 Hz).
 * Pipeline:
 *   1. 5-sample rolling median despiker (eliminates transient hoof-strike impulses)
 *   2. 12-sample moving average (spectral notch at 20/12 = 1.67 Hz bovine stride frequency)
 *   3. 10-sample 20%-trimmed moving average (removes residual harmonics & HX711 noise)
 *   4. Stability gate: verifies rolling stdDev < 1.5 kg AND near-zero slope (excludes ramp-in/out)
 */
export class DynamicWeightFilter {
  private readonly medianWindow: number;
  private readonly gaitNotchWindow: number;
  private readonly smoothWindow: number;
  private readonly stabilityWindow: number;
  private readonly maxStdDevKg: number;
  private readonly maxWindowDriftKg: number;
  private readonly triggerThresholdKg: number;

  private rawBuffer: number[] = [];
  private despikedBuffer: number[] = [];
  private notchBuffer: number[] = [];
  private filteredHistory: number[] = [];
  private triggerTimestampMs: number | null = null;
  private samplesSinceTrigger = 0;
  private peakFilteredKg = 0;
  private stabilizedTimestampMs: number | null = null;
  private lockedWeightKg: number | null = null;
  private lockedStdDevKg: number | null = null;

  constructor(config: FilterConfig = {}) {
    this.medianWindow = config.medianWindow ?? 5;
    this.gaitNotchWindow = config.gaitNotchWindow ?? 12;
    this.smoothWindow = config.smoothWindow ?? 8;
    this.stabilityWindow = config.stabilityWindow ?? 6;
    this.maxStdDevKg = config.maxStdDevKg ?? MAX_STABLE_STD_DEV_KG;
    this.maxWindowDriftKg = config.maxWindowDriftKg ?? 1.5;
    this.triggerThresholdKg = config.triggerThresholdKg ?? TRIGGER_THRESHOLD_KG;
  }

  reset(): void {
    this.rawBuffer = [];
    this.despikedBuffer = [];
    this.notchBuffer = [];
    this.filteredHistory = [];
    this.triggerTimestampMs = null;
    this.samplesSinceTrigger = 0;
    this.peakFilteredKg = 0;
    this.stabilizedTimestampMs = null;
    this.lockedWeightKg = null;
    this.lockedStdDevKg = null;
  }

  push(totalKg: number, timestampMs: number): FilterUpdateResult {
    if (this.triggerTimestampMs === null && totalKg >= this.triggerThresholdKg) {
      this.triggerTimestampMs = timestampMs;
      this.samplesSinceTrigger = 0;
    }

    if (this.triggerTimestampMs !== null) {
      this.samplesSinceTrigger += 1;
    }

    this.rawBuffer.push(totalKg);
    // Stage 1: 3-point isolated impulse despiker (1-sample = 50ms latency).
    // Only flags prev1 as a spike when it jumps >12 kg away from BOTH neighbors in the same direction,
    // ensuring a spike never corrupts its adjacent clean neighbors.
    let despikedKg = totalKg;
    const n = this.rawBuffer.length;
    if (n >= 3) {
      const prev2 = this.rawBuffer[n - 3];
      const prev1 = this.rawBuffer[n - 2];
      const curr = this.rawBuffer[n - 1];
      const dLeft = prev1 - prev2;
      const dRight = prev1 - curr;
      const isIsolatedSpike =
        dLeft * dRight > 0 && Math.abs(dLeft) > 12 && Math.abs(dRight) > 12;
      despikedKg = isIsolatedSpike ? (prev2 + curr) / 2 : prev1;
    } else if (n === 2) {
      despikedKg = this.rawBuffer[0];
    }
    this.despikedBuffer.push(despikedKg);

    // Stage 2: 12-sample moving average (exact notch at 1.67 Hz gait stride)
    const notchSlice = this.despikedBuffer.slice(-this.gaitNotchWindow);
    let notchSum = 0;
    for (const v of notchSlice) notchSum += v;
    const notchKg = notchSum / notchSlice.length;
    this.notchBuffer.push(notchKg);

    // Stage 3: 8-sample trimmed mean for clean residual smoothing
    const smoothSlice = this.notchBuffer.slice(-this.smoothWindow);
    const filteredKg = trimmedMean(smoothSlice, 0.2);

    if (filteredKg > this.peakFilteredKg) {
      this.peakFilteredKg = filteredKg;
    }

    // If rear hooves just stepped onto the scale (major step-up > +25 kg above an earlier front-hoof lock),
    // clear the earlier front-hoof lock so we lock onto the true 100% 4-hoof body weight plateau.
    if (this.lockedWeightKg !== null && filteredKg > this.lockedWeightKg + 25) {
      this.lockedWeightKg = null;
      this.lockedStdDevKg = null;
      this.stabilizedTimestampMs = null;
    }

    // Wait until ramp-in (~5 samples) + notch (12) + smoother (8) have flushed ramp bias
    const minSamplesSinceTrigger =
      5 + this.gaitNotchWindow + Math.ceil(this.smoothWindow * 0.75);
    if (
      this.samplesSinceTrigger >= minSamplesSinceTrigger &&
      filteredKg >= this.triggerThresholdKg &&
      totalKg >= this.triggerThresholdKg
    ) {
      this.filteredHistory.push(filteredKg);
    }

    let stdDevKg = Number.POSITIVE_INFINITY;
    let isStable = false;

    if (this.filteredHistory.length >= this.stabilityWindow) {
      const recentFiltered = this.filteredHistory.slice(-this.stabilityWindow);
      stdDevKg = standardDeviation(recentFiltered);

      const driftKg = Math.abs(
        recentFiltered[recentFiltered.length - 1] - recentFiltered[0],
      );

      // Ensure raw despiked spread isn't absurdly large (e.g. violent jumping or falling off)
      const recentDespiked = this.despikedBuffer.slice(-this.gaitNotchWindow);
      const despikedStd = standardDeviation(recentDespiked);

      // Must sit on the highest observed plateau (>= 94% of peak) to prevent locking on exit descent
      const onPeakPlateau = filteredKg >= this.peakFilteredKg * 0.94;

      if (
        onPeakPlateau &&
        stdDevKg < this.maxStdDevKg &&
        driftKg <= this.maxWindowDriftKg &&
        despikedStd < filteredKg * 0.1
      ) {
        isStable = true;
        const roundedKg = Math.round(filteredKg * 100) / 100;
        const roundedStd = Math.round(stdDevKg * 1000) / 1000;

        if (this.stabilizedTimestampMs === null && this.triggerTimestampMs !== null) {
          this.stabilizedTimestampMs = timestampMs;
          this.lockedWeightKg = roundedKg;
          this.lockedStdDevKg = roundedStd;
        } else if (
          this.lockedWeightKg !== null &&
          roundedKg > this.lockedWeightKg + 1.0
        ) {
          // Refine lock if the full 4-hoof plateau settled slightly higher than early lock
          this.lockedWeightKg = roundedKg;
          this.lockedStdDevKg = roundedStd;
        }
      }
    }

    const stabilizedInMs =
      this.stabilizedTimestampMs !== null && this.triggerTimestampMs !== null
        ? this.stabilizedTimestampMs - this.triggerTimestampMs
        : null;

    return {
      rawKg: totalKg,
      despikedKg: Math.round(despikedKg * 100) / 100,
      filteredKg: Math.round(filteredKg * 100) / 100,
      stdDevKg: Number.isFinite(stdDevKg) ? Math.round(stdDevKg * 1000) / 1000 : stdDevKg,
      isStable,
      stabilizedInMs,
    };
  }

  getLockedEstimate(): {
    weightKg: number | null;
    stdDevKg: number | null;
    stabilizedInMs: number | null;
  } {
    return {
      weightKg: this.lockedWeightKg,
      stdDevKg: this.lockedStdDevKg,
      stabilizedInMs:
        this.stabilizedTimestampMs !== null && this.triggerTimestampMs !== null
          ? this.stabilizedTimestampMs - this.triggerTimestampMs
          : null,
    };
  }
}

export interface BatchFilterResult {
  filteredWeightKg: number | null;
  stdDevKg: number | null;
  stabilizedInMs: number | null;
  isStable: boolean;
  series: FilterUpdateResult[];
}

/**
 * Convenience function to evaluate a full 20 Hz sample array (or FourCellSample array).
 */
export function filterWeighingSamples(
  samples: Array<number | FourCellSample>,
  config?: FilterConfig,
): BatchFilterResult {
  const filter = new DynamicWeightFilter(config);
  const series: FilterUpdateResult[] = [];

  for (let i = 0; i < samples.length; i++) {
    const item = samples[i];
    const kg = typeof item === "number" ? item : item.total_kg;
    const ts = typeof item === "number" ? i * SAMPLE_INTERVAL_MS : item.timestamp_ms;
    series.push(filter.push(kg, ts));
  }

  const locked = filter.getLockedEstimate();
  return {
    filteredWeightKg: locked.weightKg,
    stdDevKg: locked.stdDevKg,
    stabilizedInMs: locked.stabilizedInMs,
    isStable: locked.weightKg !== null,
    series,
  };
}
