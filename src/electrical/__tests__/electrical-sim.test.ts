import { describe, expect, it } from "vitest";
import {
  getDefaultHarnessRuns,
  simulateBatteryAdcDivider,
  simulateMosfetSolenoidDriver,
  simulateSolarPowerBudget,
  simulateWheatstoneBridge,
} from "../electrical-sim";

describe("electrical-sim (real Ohm/Kirchhoff/Wheatstone/Solar physics)", () => {
  it("computes exact Wheatstone bridge mV and HX711 counts for 4x 1000kg Zemic H8C cells", () => {
    const empty = simulateWheatstoneBridge(0);
    expect(empty.equivalentResistanceOhm).toBe(87.5);
    expect(empty.excitationCurrentMa).toBeCloseTo(57.14, 1);
    expect(empty.differentialMv).toBe(0);

    const steer450 = simulateWheatstoneBridge(450);
    // 5V * 2mV/V * (450 / 4000) = 1.125 mV
    expect(steer450.differentialMv).toBeCloseTo(1.125, 3);
    expect(steer450.hx711Counts).toBeGreaterThan(450_000);
    expect(steer450.gramsPerCount).toBeLessThan(1.5);
    expect(steer450.fullScaleMarginPct).toBeGreaterThan(90);
  });

  it("keeps ESP32-S3 ADC pin strictly under 3.1V even at 14.8V solar absorption peak", () => {
    const nominal = simulateBatteryAdcDivider(12.8);
    expect(nominal.vAdcV).toBeCloseTo(2.308, 2);
    expect(nominal.esp32PinSafe).toBe(true);
    expect(nominal.drainMicroAmps).toBeLessThan(150);

    const peakCharge = simulateBatteryAdcDivider(14.8);
    expect(peakCharge.vAdcV).toBeLessThan(2.75);
    expect(peakCharge.esp32PinSafe).toBe(true);
  });

  it("verifies IRLZ44N MOSFET solenoid driver thermal safety and harness voltage drops < 3%", () => {
    const mosfet = simulateMosfetSolenoidDriver(13.8);
    expect(mosfet.drainCurrentA).toBeCloseTo(1.15, 2);
    expect(mosfet.tempRiseC).toBeLessThan(5);
    expect(mosfet.thermallySafe).toBe(true);

    const runs = getDefaultHarnessRuns(12.8);
    for (const run of runs) {
      expect(run.withinSpec).toBe(true);
      expect(run.voltageDropPct).toBeLessThan(3.0);
    }
  });

  it("confirms 100W solar + 45Ah battery survives 4 consecutive cloudy winter days with camera AI", () => {
    const res = simulateSolarPowerBudget({
      panelWatts: 100,
      batteryAh: 45,
      cloudyDays: 4,
      crossingsPerDay: 200,
      includeCameraAi: true,
      connectivity: "wifi",
    });

    expect(res.hourlySeries).toHaveLength(168);
    expect(res.autonomyDaysNoSun).toBeGreaterThan(4.5);
    expect(res.minSocPct).toBeGreaterThan(35);
    expect(res.status).toBe("OPTIMO");
  });
});
