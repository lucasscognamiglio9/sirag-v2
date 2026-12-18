import { describe, expect, it } from "vitest";
import {
  CELL_MAX_CAPACITY_KG,
  computeFourCellFrame,
  createSeededRng,
  filterWeighingSamples,
  generateWalkingSignal,
  MAX_STABILIZATION_MS,
  MAX_STABLE_STD_DEV_KG,
  SAMPLE_INTERVAL_MS,
} from "../loadcell-filter";

describe("loadcell-filter (4 x 1000kg cells @ 20 Hz + dynamic filter)", () => {
  it("generates physically valid 4-cell readings whose sum equals total_kg", () => {
    const samples = generateWalkingSignal({
      trueWeightKg: 435,
      seed: 101,
    });

    expect(samples.length).toBeGreaterThan(40);

    for (const s of samples) {
      expect(s.cells_kg).toHaveLength(4);
      for (const c of s.cells_kg) {
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(CELL_MAX_CAPACITY_KG);
      }
      const sum = s.cells_kg[0] + s.cells_kg[1] + s.cells_kg[2] + s.cells_kg[3];
      expect(Math.abs(sum - s.total_kg)).toBeLessThan(0.05);
    }
  });

  it("stabilizes walking cattle weight with error < 1.5 kg and stdDev < 1.5 kg in < 2 seconds", () => {
    const testCases = [
      { trueWeightKg: 332, seed: 11 },
      { trueWeightKg: 398, seed: 22 },
      { trueWeightKg: 452, seed: 33 },
      { trueWeightKg: 512, seed: 44 },
      { trueWeightKg: 478, seed: 55 },
    ];

    for (const tc of testCases) {
      const samples = generateWalkingSignal({
        trueWeightKg: tc.trueWeightKg,
        dwellMs: 2100,
        seed: tc.seed,
      });

      const result = filterWeighingSamples(samples);

      expect(result.isStable).toBe(true);
      expect(result.filteredWeightKg).not.toBeNull();
      expect(result.stdDevKg).not.toBeNull();
      expect(result.stabilizedInMs).not.toBeNull();

      const absError = Math.abs((result.filteredWeightKg as number) - tc.trueWeightKg);
      expect(absError).toBeLessThan(1.5);
      expect(result.stdDevKg as number).toBeLessThan(MAX_STABLE_STD_DEV_KG);
      expect(result.stabilizedInMs as number).toBeLessThan(MAX_STABILIZATION_MS);
    }
  });

  it("does not stabilize when crossing is too short / aborted", () => {
    const abortedSamples = generateWalkingSignal({
      trueWeightKg: 420,
      dwellMs: 350, // animal turns back / rushes off in 0.35s
      seed: 99,
    });

    const result = filterWeighingSamples(abortedSamples);
    expect(result.isStable).toBe(false);
    expect(result.filteredWeightKg).toBeNull();
  });

  it("ignores front-hoof 54% partial plateau and locks onto full 4-hoof 100% weight (< 1.5 kg error)", () => {
    const trueWeightKg = 468;
    const rng = createSeededRng(707);
    const samples = [];
    // Simulate real 2.80 m walk-over platform crossing @ 0.75 m/s:
    //   0..200 ms: idle
    //   200..450 ms: front hooves step on (0 -> 54%)
    //   450..1350 ms: front-hooves-only partial plateau (54% = ~252 kg)
    //   1350..1600 ms: rear hooves step on (54% -> 100%)
    //   1600..3950 ms: full 4-hoof body plateau (100% = 468 kg)
    //   3950..4200 ms: front hooves step off (100% -> 46%)
    //   4200..4600 ms: rear hooves exit (46% -> 0%)
    for (let step = 0; step <= 96; step++) {
      const ts = step * SAMPLE_INTERVAL_MS;
      let frac = 0;
      if (ts < 200) frac = 0;
      else if (ts < 450) frac = 0.54 * ((ts - 200) / 250);
      else if (ts < 1350) frac = 0.54;
      else if (ts < 1600) frac = 0.54 + 0.46 * ((ts - 1350) / 250);
      else if (ts < 3950) frac = 1.0;
      else if (ts < 4200) frac = 1.0 - 0.54 * ((ts - 3950) / 250);
      else if (ts < 4600) frac = 0.46 * (1 - (ts - 4200) / 400);

      samples.push(
        computeFourCellFrame({
          supportedMassKg: trueWeightKg * frac,
          comLongitudinal: Math.min(1, Math.max(0, (ts - 200) / 4400)),
          comLateral: 0.5,
          gaitPhaseRad: 2 * Math.PI * 1.65 * (ts / 1000),
          walkIntensity: frac > 0 ? 0.95 : 0,
          timestampMs: ts,
          rng,
        }),
      );
    }

    const result = filterWeighingSamples(samples);
    expect(result.isStable).toBe(true);
    expect(result.filteredWeightKg).not.toBeNull();
    expect(Math.abs((result.filteredWeightKg as number) - trueWeightKg)).toBeLessThan(1.5);
  });
});
