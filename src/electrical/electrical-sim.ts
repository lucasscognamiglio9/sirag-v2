/**
 * Real Electrical Physics & Power-Budget Simulator for S.I.R.A.G. v2.
 * Uses exact Ohm's Law, Kirchhoff's Laws, Wheatstone bridge equations, copper AWG
 * resistivity, MOSFET thermal dissipation, and 168-hour winter solar autonomy modeling.
 */

export const COPPER_RESISTIVITY_OHM_MM2_PER_M = 0.01724;

export const AWG_AREA_MM2: Record<number, number> = {
  10: 5.26,
  12: 3.31,
  14: 2.08,
  16: 1.31,
  18: 0.823,
  20: 0.518,
  22: 0.326,
  24: 0.205,
};

export interface WheatstoneResult {
  loadKg: number;
  excitationV: number;
  equivalentResistanceOhm: number;
  excitationCurrentMa: number;
  bridgePowerMw: number;
  differentialMv: number;
  hx711Counts: number;
  gramsPerCount: number;
  fullScaleMarginPct: number;
}

/**
 * Computes exact Wheatstone bridge output for 4 x 1,000 kg Zemic H8C shear-beam
 * load cells (350 Ohm, 2.0 mV/V) wired in parallel via summing junction box into HX711 (gain 128).
 */
export function simulateWheatstoneBridge(
  loadKg: number,
  options: {
    cellCount?: number;
    cellCapacityKg?: number;
    cellResistanceOhm?: number;
    sensitivityMvPerV?: number;
    excitationV?: number;
    hx711Gain?: number;
  } = {},
): WheatstoneResult {
  const cellCount = options.cellCount ?? 4;
  const cellCapacityKg = options.cellCapacityKg ?? 1000;
  const cellR = options.cellResistanceOhm ?? 350;
  const sensitivity = options.sensitivityMvPerV ?? 2.0; // mV/V
  const excitationV = options.excitationV ?? 5.0;
  const gain = options.hx711Gain ?? 128;

  const totalCapacityKg = cellCount * cellCapacityKg;
  const clampedLoad = Math.max(0, Math.min(totalCapacityKg, loadKg));

  const equivalentResistanceOhm = cellR / cellCount; // 87.5 Ohm for 4x 350 Ohm
  const excitationCurrentA = excitationV / equivalentResistanceOhm;
  const excitationCurrentMa = excitationCurrentA * 1000;
  const bridgePowerMw = excitationV * excitationCurrentMa;

  // Differential output in mV: V_exc * sensitivity * (load / totalCapacity)
  const differentialMv = excitationV * sensitivity * (clampedLoad / totalCapacityKg);

  // HX711 full-scale input range at gain G is +/- (0.5 * V_exc / G)
  const hx711FullScaleMv = (0.5 * excitationV * 1000) / gain; // 19.53125 mV at 5V, gain 128
  const maxCounts = 8_388_607; // 2^23 - 1 signed 24-bit
  const hx711Counts = Math.round((differentialMv / hx711FullScaleMv) * maxCounts);
  const fullScaleMarginPct = Math.max(
    0,
    (1 - differentialMv / hx711FullScaleMv) * 100,
  );

  // Theoretical resolution in grams per LSB
  const mvPerKg = (excitationV * sensitivity) / totalCapacityKg;
  const countsPerKg = (mvPerKg / hx711FullScaleMv) * maxCounts;
  const gramsPerCount = 1000 / countsPerKg;

  return {
    loadKg: clampedLoad,
    excitationV,
    equivalentResistanceOhm: Math.round(equivalentResistanceOhm * 100) / 100,
    excitationCurrentMa: Math.round(excitationCurrentMa * 100) / 100,
    bridgePowerMw: Math.round(bridgePowerMw * 10) / 10,
    differentialMv: Math.round(differentialMv * 1000) / 1000,
    hx711Counts,
    gramsPerCount: Math.round(gramsPerCount * 1000) / 1000,
    fullScaleMarginPct: Math.round(fullScaleMarginPct * 10) / 10,
  };
}

export interface AdcDividerResult {
  batteryV: number;
  r1Ohm: number;
  r2Ohm: number;
  vAdcV: number;
  drainMicroAmps: number;
  cutoffHz: number;
  esp32PinSafe: boolean;
  adcRaw12Bit: number;
}

/**
 * Evaluates the 12V battery sensing resistive divider (R1=100k, R2=22k, C=100nF, Zener 3.3V)
 * feeding ESP32-S3 GPIO4 (ADC1_CH3, max 3.3V, 11dB attenuation range ~0..3.1V).
 */
export function simulateBatteryAdcDivider(
  batteryV: number,
  r1Ohm = 100_000,
  r2Ohm = 22_000,
  filterCapFarads = 100e-9,
): AdcDividerResult {
  const ratio = r2Ohm / (r1Ohm + r2Ohm);
  const vAdcV = batteryV * ratio;
  const drainMicroAmps = (batteryV / (r1Ohm + r2Ohm)) * 1_000_000;
  const rThevenin = (r1Ohm * r2Ohm) / (r1Ohm + r2Ohm);
  const cutoffHz = 1 / (2 * Math.PI * rThevenin * filterCapFarads);
  const esp32PinSafe = vAdcV <= 3.1; // Safe headroom under 3.3V rail & 11dB ADC ceiling
  const adcRaw12Bit = Math.min(4095, Math.max(0, Math.round((vAdcV / 3.3) * 4095)));

  return {
    batteryV,
    r1Ohm,
    r2Ohm,
    vAdcV: Math.round(vAdcV * 1000) / 1000,
    drainMicroAmps: Math.round(drainMicroAmps * 10) / 10,
    cutoffHz: Math.round(cutoffHz * 10) / 10,
    esp32PinSafe,
    adcRaw12Bit,
  };
}

export interface MosfetDriverResult {
  supplyV: number;
  coilResistanceOhm: number;
  drainCurrentA: number;
  powerDissipatedMw: number;
  tempRiseC: number;
  flybackEnergyMj: number;
  thermallySafe: boolean;
}

/**
 * Evaluates logic-level N-MOSFET IRLZ44N (Rds_on = 0.028 Ohm @ Vgs=3.3V, RthJA=62 C/W)
 * driving the 12V entry-gate fail-safe solenoid with 1N4007 flyback protection.
 */
export function simulateMosfetSolenoidDriver(
  supplyV: number,
  coilResistanceOhm = 12,
  rdsOnOhm = 0.028,
  coilInductanceH = 0.05,
): MosfetDriverResult {
  const drainCurrentA = supplyV / (coilResistanceOhm + rdsOnOhm);
  const powerW = drainCurrentA * drainCurrentA * rdsOnOhm;
  const tempRiseC = powerW * 62; // TO-220 without heatsink in still air
  const flybackEnergyMj = 0.5 * coilInductanceH * drainCurrentA * drainCurrentA * 1000;

  return {
    supplyV,
    coilResistanceOhm,
    drainCurrentA: Math.round(drainCurrentA * 100) / 100,
    powerDissipatedMw: Math.round(powerW * 1000 * 10) / 10,
    tempRiseC: Math.round(tempRiseC * 100) / 100,
    flybackEnergyMj: Math.round(flybackEnergyMj * 10) / 10,
    thermallySafe: tempRiseC < 35,
  };
}

export interface WireRunResult {
  id: string;
  label: string;
  awg: number;
  lengthM: number;
  nominalV: number;
  currentA: number;
  roundTripOhm: number;
  voltageDropV: number;
  voltageDropPct: number;
  withinSpec: boolean;
}

/**
 * Computes round-trip copper wire resistance and voltage drop (spec < 3.0%) for each harness run.
 */
export function evaluateWireRun(input: {
  id: string;
  label: string;
  awg: number;
  lengthM: number;
  nominalV: number;
  currentA: number;
}): WireRunResult {
  const area = AWG_AREA_MM2[input.awg] ?? 0.823;
  const roundTripOhm = (COPPER_RESISTIVITY_OHM_MM2_PER_M * (2 * input.lengthM)) / area;
  const voltageDropV = input.currentA * roundTripOhm;
  const voltageDropPct = (voltageDropV / Math.max(0.1, input.nominalV)) * 100;

  return {
    ...input,
    roundTripOhm: Math.round(roundTripOhm * 10000) / 10000,
    voltageDropV: Math.round(voltageDropV * 1000) / 1000,
    voltageDropPct: Math.round(voltageDropPct * 100) / 100,
    withinSpec: voltageDropPct < 3.0,
  };
}

export function getDefaultHarnessRuns(batteryV = 12.8): WireRunResult[] {
  return [
    evaluateWireRun({
      id: "solar_mppt",
      label: "Panel Solar → MPPT",
      awg: 12,
      lengthM: 3.5,
      nominalV: 18.5,
      currentA: 5.8,
    }),
    evaluateWireRun({
      id: "bat_bus",
      label: "Batería 12V → Bornera Fusible 15A",
      awg: 12,
      lengthM: 0.6,
      nominalV: batteryV,
      currentA: 3.5,
    }),
    evaluateWireRun({
      id: "bus_solenoid",
      label: "MOSFET 12V → Solenoide Tranquera",
      awg: 18,
      lengthM: 2.6,
      nominalV: batteryV,
      currentA: 1.05,
    }),
    evaluateWireRun({
      id: "buck_luckfox",
      label: "Buck 5.1V → ESP32 + Luckfox",
      awg: 18,
      lengthM: 0.35,
      nominalV: 5.1,
      currentA: 0.85,
    }),
    evaluateWireRun({
      id: "cells_jbox",
      label: "Celdas Zemic → Caja Sumadora (Apantallado)",
      awg: 22,
      lengthM: 1.8,
      nominalV: 5.0,
      currentA: 0.057,
    }),
  ];
}

export type ConnectivityMode = "wifi" | "lora" | "4g";

export interface SolarPowerConfig {
  panelWatts: number; // 50, 100, 200
  batteryAh: number; // 24, 45, 65, 100
  cloudyDays: number; // 0..5 consecutive overcast days (15% irradiance)
  crossingsPerDay: number; // e.g. 200 (100 cows x 2 visits)
  includeCameraAi: boolean; // Luckfox Pico Ultra W + IP67 camera (woken on >80kg)
  connectivity: ConnectivityMode;
  winterPeakSunHours?: number; // Uruguay winter average ~3.4 HSP
}

export interface HourlyPowerPoint {
  hour: number;
  day: number;
  socPct: number;
  solarW: number;
  loadW: number;
  isCloudyDay: boolean;
}

export interface SolarSimulationResult {
  dailyConsumptionWh: number;
  averageLoadW: number;
  winterDailyGenerationWh: number;
  batteryCapacityWh: number;
  usableBatteryWh: number; // 80% DoD LiFePO4 / 60% safe margin -> 75% usable
  autonomyDaysNoSun: number;
  minSocPct: number;
  finalSocPct: number;
  status: "OPTIMO" | "AJUSTADO" | "RIESGO_CORTE";
  breakdownWh: Array<{ label: string; whPerDay: number; pct: number }>;
  hourlySeries: HourlyPowerPoint[];
}

/**
 * Simulates 7 days (168 hours) of real winter solar generation & station power consumption
 * with configurable consecutive overcast/rain days starting on day 2.
 */
export function simulateSolarPowerBudget(
  config: SolarPowerConfig,
): SolarSimulationResult {
  const winterHsp = config.winterPeakSunHours ?? 3.4; // Uruguay June/July average
  const mpptEfficiency = 0.92;
  const buckEfficiency = 0.88;
  const nominalBatteryV = 12.8;

  // Component daily Wh at battery 12.8V side
  const esp32Wh = (0.38 / buckEfficiency) * 24; // ~10.36 Wh/day (20 Hz DSP + active polling)
  const cellsHx711Wh = (0.29 / buckEfficiency) * 24; // ~7.91 Wh/day (4x 350 Ohm bridge + HX711)
  const rfidWh =
    ((0.35 * 23 + 1.8 * Math.min(1, (config.crossingsPerDay * 8) / 3600)) / buckEfficiency); // ~9.9 Wh/day

  // Smart ESP32-gated Luckfox + IP67 Camera: 0.12W sleep/standby + 2.2W during 10s crossing window
  const crossingHours = (config.crossingsPerDay * 10) / 3600;
  const cameraAiWh = config.includeCameraAi
    ? (0.12 * (24 - crossingHours) + 2.2 * crossingHours) / buckEfficiency
    : (0.28 * 24) / buckEfficiency; // Dual IP67 IR break-beam sensors if camera omitted

  const solenoidWh = 12.0 * ((config.crossingsPerDay * 5) / 3600); // 12W * 5s per crossing

  const radioWh =
    config.connectivity === "wifi"
      ? (0.15 * 24) / buckEfficiency
      : config.connectivity === "lora"
        ? (0.08 * 24) / buckEfficiency
        : (0.36 * 24) / buckEfficiency; // 4G LTE-M / NB-IoT with PSM

  const dailyConsumptionWh =
    esp32Wh + cellsHx711Wh + rfidWh + cameraAiWh + solenoidWh + radioWh;
  const averageLoadW = dailyConsumptionWh / 24;

  const batteryCapacityWh = config.batteryAh * nominalBatteryV;
  const usableBatteryWh = batteryCapacityWh * 0.75; // Keep 25% reserve for battery health
  const autonomyDaysNoSun = usableBatteryWh / Math.max(0.1, dailyConsumptionWh);
  const winterDailyGenerationWh = config.panelWatts * winterHsp * mpptEfficiency;

  // 168-hour simulation (starting at 85% SOC)
  let energyWh = batteryCapacityWh * 0.85;
  let minSocPct = 85;
  const hourlySeries: HourlyPowerPoint[] = [];

  for (let h = 0; h < 168; h++) {
    const day = Math.floor(h / 24);
    const hourOfDay = h % 24;
    const isCloudyDay = day >= 2 && day < 2 + config.cloudyDays;

    // Winter daylight bell curve from 08:00 to 17:00 (normalized so integral == winterHsp)
    let solarW = 0;
    if (hourOfDay >= 8 && hourOfDay <= 17) {
      const phase = ((hourOfDay - 8) / 9) * Math.PI;
      // Sum of sin(phase) for h=8..17 is ~5.67 -> normalize to winterHsp * panelWatts
      const clearW = (Math.sin(phase) / 5.67) * winterHsp * config.panelWatts * mpptEfficiency;
      solarW = isCloudyDay ? clearW * 0.15 : clearW;
    }

    // Slightly higher cattle watering load during daylight hours (07:00..19:00)
    const loadFactor = hourOfDay >= 7 && hourOfDay <= 19 ? 1.25 : 0.75;
    const loadW = averageLoadW * loadFactor;

    energyWh = Math.max(0, Math.min(batteryCapacityWh, energyWh + solarW - loadW));
    const socPct = (energyWh / batteryCapacityWh) * 100;
    if (socPct < minSocPct) minSocPct = socPct;

    hourlySeries.push({
      hour: h,
      day,
      socPct: Math.round(socPct * 10) / 10,
      solarW: Math.round(solarW * 10) / 10,
      loadW: Math.round(loadW * 10) / 10,
      isCloudyDay,
    });
  }

  const finalSocPct = hourlySeries[hourlySeries.length - 1]?.socPct ?? 0;
  const status: SolarSimulationResult["status"] =
    minSocPct >= 35 && winterDailyGenerationWh >= dailyConsumptionWh * 1.4
      ? "OPTIMO"
      : minSocPct >= 20
        ? "AJUSTADO"
        : "RIESGO_CORTE";

  const rawBreakdown = [
    { label: "ESP32-S3 (20 Hz DSP)", whPerDay: esp32Wh },
    { label: "Lector RFID 134,2 kHz", whPerDay: rfidWh },
    { label: "4 × Celdas + HX711", whPerDay: cellsHx711Wh },
    {
      label: config.includeCameraAi ? "Luckfox + Cámara IA (gatillada)" : "2 × Barreras IR IP67",
      whPerDay: cameraAiWh,
    },
    {
      label:
        config.connectivity === "wifi"
          ? "Wi-Fi nativo ESP32"
          : config.connectivity === "lora"
            ? "Radio LoRa 915 MHz"
            : "Módem 4G LTE-M IoT",
      whPerDay: radioWh,
    },
    { label: "Solenoide Traba 12V", whPerDay: solenoidWh },
  ];

  const breakdownWh = rawBreakdown.map((item) => ({
    label: item.label,
    whPerDay: Math.round(item.whPerDay * 10) / 10,
    pct: Math.round((item.whPerDay / dailyConsumptionWh) * 1000) / 10,
  }));

  return {
    dailyConsumptionWh: Math.round(dailyConsumptionWh * 10) / 10,
    averageLoadW: Math.round(averageLoadW * 100) / 100,
    winterDailyGenerationWh: Math.round(winterDailyGenerationWh * 10) / 10,
    batteryCapacityWh: Math.round(batteryCapacityWh * 10) / 10,
    usableBatteryWh: Math.round(usableBatteryWh * 10) / 10,
    autonomyDaysNoSun: Math.round(autonomyDaysNoSun * 10) / 10,
    minSocPct: Math.round(minSocPct * 10) / 10,
    finalSocPct: Math.round(finalSocPct * 10) / 10,
    status,
    breakdownWh,
    hourlySeries,
  };
}
