"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Layers,
  RotateCcw,
  X,
  Zap,
} from "lucide-react";
import {
  simulateBatteryAdcDivider,
  simulateMosfetSolenoidDriver,
  simulateSolarPowerBudget,
  simulateWheatstoneBridge,
} from "@/electrical/electrical-sim";
import { BUILD_STEPS, SIRAG_BOM } from "@/electrical/hardware-blueprint";
import {
  ESP32_FIRMWARE_CPP,
  WOKWI_DIAGRAM_JSON,
  WOKWI_PLATFORMIO_INI,
} from "@/electrical/wokwi-assets";
import {
  ElectricalCabinet3DEngine,
  type ElectricalPartId,
} from "@/sim3d/ElectricalCabinet3DEngine";

type RailTab = "part" | "bom" | "build";

interface PartInspectorMeta {
  id: ElectricalPartId;
  shortName: string;
  title: string;
  rail: string;
  bomIds: string[];
  summary: string;
  wires: Array<{ label: string; awg: string; color: string }>;
  note: string;
}

const PART_CATALOG: PartInspectorMeta[] = [
  {
    id: "esp32",
    shortName: "ESP32-S3",
    title: "ESP32-S3 DevKitC-1",
    rail: "3.3V · Wi-Fi + BLE",
    bomIds: ["esp32_s3", "microsd_spi"],
    summary: "Cerebro 20 Hz: corre el filtro dinámico, máquina de estados, RFID y cola offline en MicroSD.",
    wires: [
      { label: "GPIO 4 ← Divisor 100k/22k (Batería)", awg: "22 AWG", color: "#eab308" },
      { label: "GPIO 5/6 ← HX711 DOUT / SCK", awg: "22 AWG", color: "#22c55e" },
      { label: "GPIO 7 → Gate MOSFET Solenoide", awg: "22 AWG", color: "#f97316" },
      { label: "GPIO 17/18 ↔ UART1 RFID · 15/16 ↔ Luckfox", awg: "22 AWG", color: "#a855f7" },
    ],
    note: "Usa Wi-Fi integrado gratis en feedlots cercanos; bus SPI/UART libre para LoRa o 4G.",
  },
  {
    id: "cells_hx711",
    shortName: "4× Celdas + HX711",
    title: "4 × Zemic H8C + Sumadora + HX711",
    rail: "5.0V → 0–10 mV",
    bomIds: ["zemic_h8c", "summing_jbox", "hx711_shield"],
    summary: "Puente de Wheatstone de 4.000 kg (87,5 Ω). Los 4 trim-pots azules igualan las esquinas.",
    wires: [
      { label: "Rojo = E+ (5V) · Negro = E− (GND)", awg: "22 AWG", color: "#ef4444" },
      { label: "Verde = S+ (mV) · Blanco = S− (mV)", awg: "22 AWG", color: "#22c55e" },
      { label: "Malla apantallada a GND solo en gabinete", awg: "Blindaje", color: "#737373" },
    ],
    note: "Puenteá pin 15 (RATE) del HX711 a VCC para 80 SPS reales (en 10 SPS pierde precisión).",
  },
  {
    id: "protections",
    shortName: "PCB + Solenoide",
    title: "Protecciones PCB + Solenoide 12V",
    rail: "12V ↔ 3.3V Aislado",
    bomIds: ["passives_kit", "mosfet_solenoid", "ir_beams"],
    summary: "Protege los pines de 3.3V del ESP32 contra el bus de 12V y picos inductivos del solenoide.",
    wires: [
      { label: "R1 100kΩ / R2 22kΩ + 100nF + Zener 3.3V", awg: "1% Metal", color: "#eab308" },
      { label: "IRLZ44N (R 100Ω + 10kΩ) + Flyback 1N4007", awg: "18 AWG", color: "#f97316" },
      { label: "2 × Optoacopladores PC817 (Barreras IR 12V)", awg: "20 AWG", color: "#22c55e" },
    ],
    note: "El diodo 1N4007 en antiparalelo sobre la bobina del solenoide es obligatorio.",
  },
  {
    id: "bucks",
    shortName: "Doble Buck 5V",
    title: "2 × Conversores Buck 12V → 5V",
    rail: "5.00V #1 · 5.10V #2",
    bomIds: ["buck_5v"],
    summary: "Separa alimentación limpia (ESP32 + HX711 con ferrita) de cargas ruidosas (RFID + Luckfox).",
    wires: [
      { label: "Buck #1 (5.00V) + Ferrita → ESP32 & HX711", awg: "18 AWG", color: "#38bdf8" },
      { label: "Buck #2 (5.10V) → RFID & Luckfox", awg: "18 AWG", color: "#0ea5e9" },
    ],
    note: "Calibrar ambos tornillos de bronce con multímetro ANTES de conectar ninguna placa.",
  },
  {
    id: "mppt",
    shortName: "Regulador MPPT",
    title: "Controlador Solar MPPT 12V + Panel 100W",
    rail: "18.5V PV → 12V",
    bomIds: ["mppt_10a", "solar_panel"],
    summary: "Extrae ~25% más energía que PWM en invierno nublado y protege la batería con corte 11.4V.",
    wires: [
      { label: "Panel Solar 100W (35° Norte) → PV +/−", awg: "12 AWG", color: "#f59e0b" },
      { label: "MPPT LOAD → Bornera 12V + TVS SMBJ15A", awg: "14 AWG", color: "#ef4444" },
    ],
    note: "100W cubre de sobra el consumo de 2–4W con 4 días nublados seguidos en Uruguay.",
  },
  {
    id: "battery",
    shortName: "Batería 12V 45Ah",
    title: "Batería 12V 45Ah Ciclo Profundo + Fusible 15A",
    rail: "12.8V · 576 Wh",
    bomIds: ["battery_12v", "enclosure_ip65", "cables_din"],
    summary: "Almacena 576 Wh reales (más de 4 días de autonomía total sin sol) dentro del gabinete IP65.",
    wires: [
      { label: "Borne + → Fusible 15A (< 10 cm) → MPPT BAT+", awg: "12 AWG", color: "#ef4444" },
      { label: "Borne − → Masa común única", awg: "12 AWG", color: "#525252" },
    ],
    note: "Nunca usar batería de arranque de auto; usar AGM o LiFePO4 de ciclo profundo.",
  },
  {
    id: "luckfox",
    shortName: "Luckfox IA",
    title: "Luckfox Pico Ultra W + Cámara IP67",
    rail: "5.1V · NPU 1 TOPS",
    bomIds: ["luckfox_cam", "cam_mast"],
    summary: "Módulo opcional de visión cenital: corre YOLO11n al despertar por pulso del ESP32 (> 80 kg).",
    wires: [
      { label: "UART2 (115200 bps) ↔ ESP32 GPIO 15/16", awg: "22 AWG", color: "#a855f7" },
      { label: "Alimentación 5.1V conmutada por GPIO 8", awg: "18 AWG", color: "#0ea5e9" },
    ],
    note: "Al dormir entre cruces consume apenas ~1.5 Wh/día en lugar de 52 Wh/día.",
  },
  {
    id: "rfid_panel",
    shortName: "Antena RFID",
    title: "Panel Lector RFID 134,2 kHz ISO (SNIG)",
    rail: "5.1V · UART1",
    bomIds: ["rfid_134", "steel_platform"],
    summary: "Lee caravanas electrónicas SNIG a 35–55 cm justo cuando las 4 patas pisan la plataforma.",
    wires: [
      { label: "TX/RX par trenzado apantallado → GPIO 18/17", awg: "22 AWG", color: "#a855f7" },
      { label: "Alimentación desde Buck #2 (aislado del HX711)", awg: "18 AWG", color: "#0ea5e9" },
    ],
    note: "Montar con separadores de madera/polietileno ≥ 5 cm del hierro del pasillo.",
  },
];

const STEP_TO_PART: Record<string, ElectricalPartId> = {
  step_1_power: "bucks",
  step_2_protections: "protections",
  step_3_cells: "cells_hx711",
  step_4_firmware: "esp32",
  step_5_field: "mppt",
};

const BOM_TO_PART: Record<string, ElectricalPartId> = {
  esp32_s3: "esp32",
  microsd_spi: "esp32",
  zemic_h8c: "cells_hx711",
  summing_jbox: "cells_hx711",
  hx711_shield: "cells_hx711",
  rfid_134: "rfid_panel",
  solar_panel: "mppt",
  mppt_10a: "mppt",
  battery_12v: "battery",
  buck_5v: "bucks",
  mosfet_solenoid: "protections",
  passives_kit: "protections",
  ir_beams: "protections",
  cables_din: "battery",
  luckfox_cam: "luckfox",
  cam_mast: "luckfox",
  enclosure_ip65: "battery",
  steel_platform: "rfid_panel",
};

const BUILD_STORAGE_KEY = "sirag_v2_build_checklist_v1";
const BOM_STORAGE_KEY = "sirag_v2_bom_purchased_v1";

function loadBoolMap(key: string): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function ElectricalBlueprintView() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<ElectricalCabinet3DEngine | null>(null);

  const [railTab, setRailTab] = useState<RailTab>("part");
  const [selectedPart, setSelectedPart] = useState<ElectricalPartId>("esp32");
  const [hoveredPart, setHoveredPart] = useState<ElectricalPartId | null>(null);
  const [exploded, setExploded] = useState(false);
  const [crossingActive, setCrossingActive] = useState(true);
  const [includeCameraAi, setIncludeCameraAi] = useState(true);

  const [purchasedBom, setPurchasedBom] = useState<Record<string, boolean>>(() =>
    loadBoolMap(BOM_STORAGE_KEY),
  );
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>(() =>
    loadBoolMap(BUILD_STORAGE_KEY),
  );
  const [openStepId, setOpenStepId] = useState<string>(BUILD_STEPS[0].id);
  const [bomCopied, setBomCopied] = useState(false);

  const [showWokwiModal, setShowWokwiModal] = useState(false);
  const [codeTab, setCodeTab] = useState<"main.cpp" | "diagram.json" | "platformio.ini">(
    "main.cpp",
  );
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new ElectricalCabinet3DEngine(canvas, {
      onSelectPart: (id) => {
        setSelectedPart(id);
        setRailTab("part");
      },
      onHoverPart: (id) => setHoveredPart(id),
    });
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleToggleExploded = () => {
    const next = !exploded;
    setExploded(next);
    engineRef.current?.setExploded(next);
  };

  const handleToggleLoad = () => {
    const next = !crossingActive;
    setCrossingActive(next);
    engineRef.current?.setCrossingActive(next);
  };

  const handleToggleCamera = () => {
    const next = !includeCameraAi;
    setIncludeCameraAi(next);
    engineRef.current?.setCameraAiVisible(next);
    if (!next && selectedPart === "luckfox") {
      setSelectedPart("esp32");
      engineRef.current?.selectPart("esp32", false);
    }
  };

  const focusPart = (id: ElectricalPartId) => {
    setSelectedPart(id);
    engineRef.current?.selectPart(id, true);
  };

  const togglePurchased = (id: string) => {
    setPurchasedBom((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        window.localStorage.setItem(BOM_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore quota
      }
      return next;
    });
  };

  const toggleStep = (id: string) => {
    setCheckedSteps((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        window.localStorage.setItem(BUILD_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore quota
      }
      return next;
    });
  };

  // Real physical values for the live bottom telemetry strip
  const simLoadKg = crossingActive ? 450 : 0;
  const wheatstone = useMemo(() => simulateWheatstoneBridge(simLoadKg), [simLoadKg]);
  const adcDiv = useMemo(() => simulateBatteryAdcDivider(12.8), []);
  const mosfet = useMemo(() => simulateMosfetSolenoidDriver(12.8), []);
  const solar = useMemo(
    () =>
      simulateSolarPowerBudget({
        panelWatts: 100,
        batteryAh: 45,
        cloudyDays: 4,
        crossingsPerDay: 200,
        includeCameraAi,
        connectivity: "wifi",
      }),
    [includeCameraAi],
  );

  const activeBom = useMemo(
    () =>
      SIRAG_BOM.filter(
        (i) => i.module === "base" || (i.module === "camera" && includeCameraAi),
      ),
    [includeCameraAi],
  );
  const totalBomUsd = useMemo(
    () => activeBom.reduce((acc, i) => acc + i.qty * i.unitUsd, 0),
    [activeBom],
  );
  const purchasedUsd = useMemo(
    () =>
      activeBom.reduce(
        (acc, i) => (purchasedBom[i.id] ? acc + i.qty * i.unitUsd : acc),
        0,
      ),
    [activeBom, purchasedBom],
  );

  const currentMeta = useMemo(
    () => PART_CATALOG.find((p) => p.id === selectedPart) ?? PART_CATALOG[0],
    [selectedPart],
  );
  const currentPartBomItems = useMemo(
    () => activeBom.filter((b) => currentMeta.bomIds.includes(b.id)),
    [activeBom, currentMeta.bomIds],
  );

  const hoveredTitle = hoveredPart
    ? PART_CATALOG.find((p) => p.id === hoveredPart)?.title
    : null;

  const completedSteps = BUILD_STEPS.filter((s) => checkedSteps[s.id]).length;

  const handleCopyBom = async () => {
    const text = [
      `S.I.R.A.G. v2 · Lista de Compra ($${totalBomUsd} USD)`,
      ...activeBom.map(
        (i) =>
          `${purchasedBom[i.id] ? "[x]" : "[ ]"} ${i.qty}× ${i.name} ($${i.qty * i.unitUsd})`,
      ),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setBomCopied(true);
      setTimeout(() => setBomCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const activeCodeText =
    codeTab === "main.cpp"
      ? ESP32_FIRMWARE_CPP
      : codeTab === "diagram.json"
        ? WOKWI_DIAGRAM_JSON
        : WOKWI_PLATFORMIO_INI;

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(activeCodeText);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-black">
      {/* Minimalist Single-Row Control Strip (exact native sibling of Estación) */}
      <div className="shrink-0 border-b border-[#1f1f1f] bg-[#050505]">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-5">
          <div className="flex items-center gap-2">
            <button
              onClick={handleToggleExploded}
              className={`flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition ${
                exploded
                  ? "bg-white text-black"
                  : "border border-[#222222] bg-black text-[#ededed] hover:border-[#444444]"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Vista explodida
            </button>

            <button
              onClick={handleToggleLoad}
              className={`flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition ${
                crossingActive
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                  : "border-[#222222] bg-black text-[#888888] hover:text-white"
              }`}
            >
              <Zap className="h-3.5 w-3.5" />
              {crossingActive ? "Vaca 450 kg" : "Reposo 0 kg"}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => engineRef.current?.resetView()}
              title="Centrar vista 3D"
              className="flex h-8 items-center gap-1.5 rounded-md border border-[#222222] bg-black px-2.5 text-xs text-[#a1a1aa] transition hover:border-[#444444] hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Centrar</span>
            </button>

            <button
              onClick={() => setShowWokwiModal(true)}
              className="flex h-8 items-center gap-1.5 rounded-md border border-[#222222] bg-black px-3 text-xs font-medium text-[#ededed] transition hover:border-[#444444]"
            >
              <Cpu className="h-3.5 w-3.5" />
              Wokwi · C++
            </button>
          </div>
        </div>
      </div>

      {/* Main Split Studio: 3D Hardware Hero (Left) + Clean Inspector Rail (Right) */}
      <div className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col lg:flex-row lg:overflow-hidden">
        {/* LEFT: High-Detail 3D IP65 Electrical Cabinet + Live Physics Footer */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:border-r lg:border-[#1f1f1f]">
          <div className="relative h-[360px] min-h-[320px] w-full overflow-hidden bg-[#09090b] lg:h-auto lg:min-h-[420px] lg:flex-1">
            <canvas
              ref={canvasRef}
              className="absolute inset-0 block h-full w-full cursor-grab active:cursor-grabbing"
            />

            {/* Whisper-quiet floating caption */}
            <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2 rounded-md border border-white/10 bg-black/65 px-2.5 py-1 text-[11px] text-[#d4d4d8] backdrop-blur-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span>{hoveredTitle ?? currentMeta.title}</span>
              <span className="hidden text-[#737373] sm:inline">· Tocá una pieza para inspeccionar</span>
            </div>
          </div>

          {/* Crisp Single-Row Live Electrical Strip */}
          <div className="grid shrink-0 grid-cols-2 border-t border-[#1f1f1f] bg-[#060606] font-mono text-xs tabular-nums sm:grid-cols-4">
            <div className="border-r border-b border-[#181818] px-4 py-3 sm:border-b-0">
              <div className="text-[10px] text-[#666666]">Puente 4 Celdas</div>
              <div className="mt-0.5 font-semibold text-white">
                {wheatstone.differentialMv.toFixed(3)} mV
              </div>
            </div>
            <div className="border-b border-[#181818] px-4 py-3 sm:border-r sm:border-b-0">
              <div className="text-[10px] text-[#666666]">ADC Batería (GPIO4)</div>
              <div className="mt-0.5 font-semibold text-emerald-400">
                {adcDiv.vAdcV.toFixed(2)} V · OK
              </div>
            </div>
            <div className="border-r border-[#181818] px-4 py-3">
              <div className="text-[10px] text-[#666666]">Solenoide MOSFET</div>
              <div className="mt-0.5 font-semibold text-white">
                {crossingActive ? `${mosfet.drainCurrentA.toFixed(2)} A · Trabada` : "0.00 A · Libre"}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[10px] text-[#666666]">Autonomía Solar</div>
              <div className="mt-0.5 font-semibold text-emerald-400">
                {solar.autonomyDaysNoSun}d sin sol ({solar.dailyConsumptionWh} Wh/d)
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: Clean 376px Native Rail (Pieza · BOM · Armar) */}
        <aside className="flex min-h-0 w-full shrink-0 flex-col bg-[#050505] lg:w-[376px] lg:overflow-hidden">
          {/* Minimal 3-way Rail Switcher */}
          <div className="grid shrink-0 grid-cols-3 border-b border-[#1f1f1f] px-3 pt-2">
            {(
              [
                ["part", "Pieza"],
                ["bom", `BOM · $${totalBomUsd}`],
                ["build", `Armar · ${completedSteps}/5`],
              ] as Array<[RailTab, string]>
            ).map(([tab, label]) => (
              <button
                key={tab}
                onClick={() => setRailTab(tab)}
                className={`relative pb-2.5 text-center text-xs font-medium transition ${
                  railTab === tab
                    ? "text-white"
                    : "text-[#666666] hover:text-[#d4d4d8]"
                }`}
              >
                {label}
                {railTab === tab && (
                  <span className="absolute right-2 bottom-0 left-2 h-[2px] bg-white" />
                )}
              </button>
            ))}
          </div>

          {/* RAIL TAB 1: SELECTED 3D PART INSPECTOR */}
          {railTab === "part" && (
            <div className="flex min-h-0 flex-1 flex-col justify-between gap-4 overflow-y-auto p-4">
              <div className="flex flex-col gap-4">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-white">{currentMeta.title}</h2>
                    <span className="shrink-0 rounded bg-[#141414] px-2 py-0.5 font-mono text-[10px] text-[#a1a1aa]">
                      {currentMeta.rail}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#888888]">
                    {currentMeta.summary}
                  </p>
                </div>

                {/* Exact color-coded wires */}
                <div className="flex flex-col gap-1.5">
                  <div className="text-[10px] font-medium tracking-wide text-[#525252] uppercase">
                    Conexiones
                  </div>
                  {currentMeta.wires.map((w, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-2 rounded-md border border-[#191919] bg-[#0a0a0a] px-2.5 py-2 text-[11px]"
                    >
                      <div className="flex min-w-0 items-center gap-2 text-[#e5e5e5]">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full border border-white/20"
                          style={{ backgroundColor: w.color }}
                        />
                        <span className="truncate font-mono">{w.label}</span>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-[#666666]">
                        {w.awg}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Critical engineering tip */}
                <p className="rounded-md border border-[#1a1a1a] bg-[#0a0a0a] px-3 py-2 text-[11px] leading-relaxed text-[#a1a1aa]">
                  {currentMeta.note}
                </p>

                {/* Direct buy links for this exact 3D component */}
                {currentPartBomItems.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {currentPartBomItems.map((item) => (
                      <a
                        key={item.id}
                        href={item.buyUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between rounded-md border border-[#1f1f1f] bg-black px-3 py-2 text-xs transition hover:border-white/35"
                      >
                        <span className="truncate text-[#d4d4d8]">
                          {item.qty}× {item.name.split("(")[0].trim()}
                        </span>
                        <span className="ml-2 flex shrink-0 items-center gap-1 font-mono text-[11px] text-white">
                          ${item.qty * item.unitUsd}
                          <ExternalLink className="h-3 w-3 text-[#737373]" />
                        </span>
                      </a>
                    ))}
                  </div>
                )}
              </div>

              {/* Clean 8-part quick jump grid */}
              <div className="border-t border-[#181818] pt-3">
                <div className="mb-2 text-[10px] font-medium tracking-wide text-[#525252] uppercase">
                  Componentes del tablero
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {PART_CATALOG.filter((p) => includeCameraAi || p.id !== "luckfox").map((p) => (
                    <button
                      key={p.id}
                      onClick={() => focusPart(p.id)}
                      className={`truncate rounded-md border px-2.5 py-1.5 text-left text-[11px] transition ${
                        selectedPart === p.id
                          ? "border-white/40 bg-[#141414] font-medium text-white"
                          : "border-[#1a1a1a] bg-[#0a0a0a] text-[#888888] hover:text-white"
                      }`}
                    >
                      {p.shortName}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* RAIL TAB 2: COMPACT SHOPPING LIST (BOM) */}
          {railTab === "bom" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#181818] px-4 py-2.5">
                <button
                  onClick={handleToggleCamera}
                  className={`flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] transition ${
                    includeCameraAi
                      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                      : "border-[#222222] text-[#737373]"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      includeCameraAi ? "bg-emerald-400" : "bg-[#525252]"
                    }`}
                  />
                  Cámara IA
                </button>

                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-[#737373] tabular-nums">
                    ${purchasedUsd}/${totalBomUsd}
                  </span>
                  <button
                    onClick={() => void handleCopyBom()}
                    className="flex items-center gap-1 rounded border border-[#242424] bg-black px-2 py-1 text-[11px] text-[#d4d4d8] hover:text-white"
                  >
                    {bomCopied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {bomCopied ? "Copiado" : "Copiar"}
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 divide-y divide-[#141414] overflow-y-auto">
                {activeBom.map((item) => {
                  const bought = Boolean(purchasedBom[item.id]);
                  const partId = BOM_TO_PART[item.id];
                  return (
                    <div
                      key={item.id}
                      onClick={() => partId && focusPart(partId)}
                      className="flex cursor-pointer items-center justify-between gap-2.5 px-4 py-2.5 transition hover:bg-[#0e0e0e]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePurchased(item.id);
                          }}
                          aria-label={`Marcar ${item.name}`}
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                            bought
                              ? "border-emerald-500 bg-emerald-500 text-black"
                              : "border-[#333333] bg-black text-transparent"
                          }`}
                        >
                          <Check className="h-3 w-3 stroke-[3]" />
                        </button>
                        <div className="min-w-0">
                          <div
                            className={`truncate text-xs ${
                              bought ? "text-[#666666] line-through" : "text-white"
                            }`}
                          >
                            {item.qty}× {item.name.split("(")[0].trim()}
                          </div>
                          <div className="truncate font-mono text-[10px] text-[#666666]">
                            {item.spec}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                        <span className="text-[#d4d4d8]">${item.qty * item.unitUsd}</span>
                        <a
                          href={item.buyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Comprar ${item.name}`}
                          className="text-[#666666] hover:text-white"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* RAIL TAB 3: CONCISE 5-STEP BUILD GUIDE (FOCUSES 3D ON EACH STEP) */}
          {railTab === "build" && (
            <div className="min-h-0 flex-1 divide-y divide-[#141414] overflow-y-auto">
              {BUILD_STEPS.map((step, idx) => {
                const done = Boolean(checkedSteps[step.id]);
                const isOpen = openStepId === step.id;
                return (
                  <div key={step.id} className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <button
                        onClick={() => toggleStep(step.id)}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                          done
                            ? "border-emerald-500 bg-emerald-500 text-black"
                            : "border-[#333333] bg-black text-transparent"
                        }`}
                      >
                        <Check className="h-3 w-3 stroke-[3]" />
                      </button>
                      <button
                        onClick={() => {
                          setOpenStepId(isOpen ? "" : step.id);
                          const target = STEP_TO_PART[step.id];
                          if (target) focusPart(target);
                        }}
                        className="flex min-w-0 flex-1 flex-col text-left"
                      >
                        <span className="font-mono text-[10px] text-[#666666]">
                          0{idx + 1} · {step.duration}
                        </span>
                        <span
                          className={`text-xs font-medium ${
                            done ? "text-[#666666] line-through" : "text-white"
                          }`}
                        >
                          {step.title}
                        </span>
                      </button>
                    </div>

                    {isOpen && (
                      <div className="mt-2.5 flex flex-col gap-2.5 pl-6">
                        {step.wireCode && (
                          <div className="flex flex-wrap gap-1.5">
                            {step.wireCode.map((wc) => (
                              <span
                                key={wc.label}
                                className="flex items-center gap-1 rounded bg-[#111111] px-1.5 py-0.5 font-mono text-[9px] text-[#d4d4d8]"
                              >
                                <span
                                  className="h-2 w-2 rounded-full border border-white/20"
                                  style={{ backgroundColor: wc.color }}
                                />
                                {wc.label}
                              </span>
                            ))}
                          </div>
                        )}

                        <ol className="flex flex-col gap-1.5 pl-3.5 text-[11px] leading-relaxed text-[#a1a1aa]">
                          {step.instructions.map((line, i) => (
                            <li key={i} className="list-decimal">
                              {line}
                            </li>
                          ))}
                        </ol>

                        <div className="flex items-start gap-1.5 rounded border border-emerald-500/20 bg-emerald-500/[0.05] p-2 text-[11px] text-emerald-200/90">
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          <span>{step.verification}</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      </div>

      {/* Clean Modal for Wokwi & Full C++ Firmware (zero main-screen clutter) */}
      {showWokwiModal && (
        <div
          onClick={() => setShowWokwiModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-[#242424] bg-[#080808] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#1a1a1a] px-4 py-3">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-emerald-400" />
                <span className="text-xs font-semibold text-white">
                  Firmware ESP32-S3 (C++) & Circuito Wokwi
                </span>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href="/hardware/main.cpp"
                  download="sirag_esp32s3_main.cpp"
                  className="flex h-7 items-center gap-1 rounded border border-[#242424] px-2 text-[11px] text-[#d4d4d8] hover:text-white"
                >
                  <Download className="h-3 w-3" />
                  main.cpp
                </a>
                <a
                  href="https://wokwi.com/projects/new/esp32-s3"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-7 items-center gap-1 rounded bg-white px-2.5 text-[11px] font-medium text-black hover:bg-[#e5e5e5]"
                >
                  Abrir Wokwi
                  <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  onClick={() => setShowWokwiModal(false)}
                  aria-label="Cerrar"
                  className="flex h-7 w-7 items-center justify-center rounded border border-[#1f1f1f] text-[#888888] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between border-b border-[#181818] bg-[#0c0c0c] px-4 py-2">
              <div className="flex items-center gap-1">
                {(["main.cpp", "diagram.json", "platformio.ini"] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => setCodeTab(t)}
                    className={`rounded px-2.5 py-1 font-mono text-[11px] ${
                      codeTab === t
                        ? "bg-[#1e1e1e] text-white"
                        : "text-[#737373] hover:text-white"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <button
                onClick={() => void handleCopyCode()}
                className="flex items-center gap-1 rounded border border-[#222222] px-2.5 py-1 text-[11px] text-[#a1a1aa] hover:text-white"
              >
                {copiedCode ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copiedCode ? "Copiado" : "Copiar"}
              </button>
            </div>

            <pre className="min-h-0 flex-1 overflow-auto p-4 font-mono text-[11px] leading-relaxed text-[#d4d4d8]">
              <code>{activeCodeText}</code>
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
