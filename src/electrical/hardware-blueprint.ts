export type BomCategory =
  | "control"
  | "pesaje"
  | "energia"
  | "proteccion"
  | "vision"
  | "conectividad"
  | "estructura";

export interface BomItem {
  id: string;
  name: string;
  spec: string;
  category: BomCategory;
  qty: number;
  unitUsd: number;
  /** "base" = always needed; "camera" = AI vision module; "lora" | "4g" = connectivity add-on */
  module: "base" | "camera" | "lora" | "4g";
  supplierLabel: string;
  buyUrl: string;
  engineeringNote: string;
}

export interface PinoutEntry {
  gpio: string;
  signal: string;
  direction: "IN" | "OUT" | "BIDIR" | "ADC" | "PWR";
  voltage: string;
  protection: string;
  destination: string;
  wireColor: string;
}

export interface SchematicNode {
  id: string;
  title: string;
  subtitle: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rail: "12V" | "5V" | "3.3V" | "SIG" | "OPT";
  specs: string[];
  wires: Array<{ from: string; to: string; color: string; awg: string; note: string }>;
}

export interface BuildStep {
  id: string;
  phase: string;
  title: string;
  duration: string;
  safetyCritical?: boolean;
  bomIds: string[];
  wireCode?: Array<{ label: string; color: string }>;
  instructions: string[];
  verification: string;
}

export const BOM_CATEGORY_LABELS: Record<BomCategory, string> = {
  control: "Cómputo & Control",
  pesaje: "Pesaje & RFID SNIG",
  energia: "Energía Solar 12V",
  proteccion: "Protecciones, Resistencias & Cables",
  vision: "Visión Cenital IA (Opcional)",
  conectividad: "Conectividad de Campo",
  estructura: "Gabinete IP65 & Herrería",
};

export const SIRAG_BOM: BomItem[] = [
  // Control
  {
    id: "esp32_s3",
    name: "ESP32-S3 DevKitC-1 (N16R8)",
    spec: "Dual-core 240 MHz · Wi-Fi + BLE · 16MB Flash · 8MB PSRAM",
    category: "control",
    qty: 1,
    unitUsd: 11,
    module: "base",
    supplierLabel: "MercadoLibre / AliExpress",
    buyUrl: "https://www.aliexpress.com/w/wholesale-esp32-s3-devkitc-1-n16r8.html",
    engineeringNote: "Ejecuta el DSP 20 Hz, máquina de estados, RFID y Wi-Fi nativo.",
  },
  {
    id: "microsd_spi",
    name: "Módulo MicroSD SPI + SD Industrial 16 GB",
    spec: "3.3V SPI · clase industrial (-25°C a 85°C)",
    category: "control",
    qty: 1,
    unitUsd: 9,
    module: "base",
    supplierLabel: "DigiKey / ML",
    buyUrl: "https://www.digikey.com/en/products/result?keywords=industrial+microsd+16gb",
    engineeringNote: "Buffer offline-first: guarda > 6 meses de cruces si se corta la señal.",
  },

  // Pesaje & RFID
  {
    id: "zemic_h8c",
    name: "Celdas de carga Zemic H8C 1.000 kg (IP67)",
    spec: "Acero niquelado · 350 Ω · 2.0 mV/V · cable apantallado 4 m",
    category: "pesaje",
    qty: 4,
    unitUsd: 42,
    module: "base",
    supplierLabel: "AliExpress / Distribuidor Balanzas UY",
    buyUrl: "https://www.aliexpress.com/w/wholesale-zemic-h8c-1000kg-load-cell.html",
    engineeringNote: "4 × 1.000 kg = 4.000 kg de capacidad total; margen 8× contra impactos de pezuña.",
  },
  {
    id: "summing_jbox",
    name: "Caja Sumadora IP67 de 4 canales con Trim-Pots",
    spec: "Acero inox / ABS IP67 · 4 potenciómetros multivuelta de esquina",
    category: "pesaje",
    qty: 1,
    unitUsd: 24,
    module: "base",
    supplierLabel: "AliExpress / Balanzas",
    buyUrl: "https://www.aliexpress.com/w/wholesale-4-channel-load-cell-junction-box-ip67.html",
    engineeringNote: "Iguala la sensibilidad de las 4 esquinas para que el peso no varíe según dónde pise.",
  },
  {
    id: "hx711_shield",
    name: "Módulo ADC HX711 (24-bit) con blindaje metálico",
    spec: "Ganancia 128× · pin RATE puenteado a VCC para 80 SPS (submuestreado a 20 Hz)",
    category: "pesaje",
    qty: 1,
    unitUsd: 4,
    module: "base",
    supplierLabel: "MercadoLibre / AliExpress",
    buyUrl: "https://www.aliexpress.com/w/wholesale-hx711-metal-shield-module.html",
    engineeringNote: "IMPORTANTE: levantar pin 15 (RATE) a VCC (80 Hz) para lectura dinámica real; por defecto viene en 10 Hz.",
  },
  {
    id: "rfid_134",
    name: "Lector Panel RFID 134,2 kHz ISO 11784/5 (FDX-B / HDX)",
    spec: "UART TTL / RS232 · lectura 35–55 cm · compatible caravana SNIG Uruguay",
    category: "pesaje",
    qty: 1,
    unitUsd: 135,
    module: "base",
    supplierLabel: "AliExpress Industrial RFID",
    buyUrl: "https://www.aliexpress.com/w/wholesale-134.2khz-rfid-animal-panel-reader-iso11784.html",
    engineeringNote: "Montar sobre madera/plástico o separado ≥ 5 cm de caños de acero para no desafinar la bobina.",
  },

  // Energía Solar 12V
  {
    id: "solar_panel",
    name: "Panel Solar Monocristalino 100W (12V)",
    spec: "Vmp 18.5V · Imp 5.4A · Voc 22.1V · marco aluminio anodizado",
    category: "energia",
    qty: 1,
    unitUsd: 68,
    module: "base",
    supplierLabel: "MercadoLibre UY",
    buyUrl: "https://listado.mercadolibre.com.uy/panel-solar-100w-monocristalino",
    engineeringNote: "100W sobra para consumo 3–5W en invierno uruguayo (subir a 200W solo si cámara 24/7).",
  },
  {
    id: "mppt_10a",
    name: "Controlador de Carga Solar MPPT 12V 10A–20A",
    spec: "Eficiencia ≥ 92% · salida Load con corte por baja tensión (11.2V)",
    category: "energia",
    qty: 1,
    unitUsd: 32,
    module: "base",
    supplierLabel: "MercadoLibre UY / AliExpress",
    buyUrl: "https://listado.mercadolibre.com.uy/regulador-solar-mppt-20a",
    engineeringNote: "MPPT real rinde ~25% más que PWM en días fríos y nublados de invierno.",
  },
  {
    id: "battery_12v",
    name: "Batería 12V 45Ah Ciclo Profundo (AGM o LiFePO4)",
    spec: "12.8V · 576 Wh totales · 4+ días de autonomía sin sol",
    category: "energia",
    qty: 1,
    unitUsd: 85,
    module: "base",
    supplierLabel: "MercadoLibre UY",
    buyUrl: "https://listado.mercadolibre.com.uy/bateria-ciclo-profundo-12v-45ah",
    engineeringNote: "Nunca usar batería de arranque de auto; muere en 3 meses con descargas diarias.",
  },
  {
    id: "buck_5v",
    name: "Conversor Buck DC-DC 12V → 5.1V 5A (XL4015 / LM2596S-HV)",
    spec: "Entrada 8–32V · salida regulada 5.1V · eficiencia 88–92%",
    category: "energia",
    qty: 2,
    unitUsd: 5,
    module: "base",
    supplierLabel: "MercadoLibre / AliExpress",
    buyUrl: "https://www.aliexpress.com/w/wholesale-dc-dc-buck-converter-12v-to-5v-5a-waterproof.html",
    engineeringNote: "Usar 2 bucks separados: #1 dedicado a ESP32+HX711 (limpio) y #2 para RFID+Luckfox (ruidoso).",
  },

  // Protecciones, Resistencias, MOSFET y Cables
  {
    id: "mosfet_solenoid",
    name: "Kit Driver Solenoide + Traba 12V Fail-Safe",
    spec: "Solenoide 12V 1A + 2× MOSFET IRLZ44N + 2× diodo 1N4007 + R 100Ω + R 10kΩ",
    category: "proteccion",
    qty: 1,
    unitUsd: 24,
    module: "base",
    supplierLabel: "DigiKey / Electrónica UY",
    buyUrl: "https://www.digikey.com/en/products/result?keywords=IRLZ44N",
    engineeringNote: "El diodo 1N4007 en antiparalelo con la bobina es OBLIGATORIO; sin él el pico inductivo quema el MOSFET.",
  },
  {
    id: "passives_kit",
    name: "Kit Protecciones & Pasivos (Resistencias, Zener, Optos, Ferritas)",
    spec: "R 100kΩ & 22kΩ 1% · Zener 3.3V · Cap 100nF & 10µF · 2× PC817 · 2× Ferrita · TVS SMBJ15A · Portafusibles 15A + 3A",
    category: "proteccion",
    qty: 1,
    unitUsd: 16,
    module: "base",
    supplierLabel: "DigiKey / MercadoLibre",
    buyUrl: "https://www.digikey.com/en/products/result?keywords=SMBJ15A",
    engineeringNote: "Garantiza que ningún pin del ESP32-S3 reciba > 3.1V y bloquea ruido EMI del RFID.",
  },
  {
    id: "ir_beams",
    name: "Par de Barreras Infrarrojas Industriales IP67 (12V)",
    spec: "Alcance 2 m · salida NPN/relé · inmune a luz solar",
    category: "proteccion",
    qty: 2,
    unitUsd: 14,
    module: "base",
    supplierLabel: "MercadoLibre / AliExpress",
    buyUrl: "https://www.aliexpress.com/w/wholesale-ip67-photoelectric-beam-sensor-12v.html",
    engineeringNote: "Respaldo nocturno de doble animal y detección de ingreso; aisladas vía optoacoplador PC817.",
  },
  {
    id: "cables_din",
    name: "Cableado AWG + Riel DIN + Borneras + Prensacables PG",
    spec: "12 AWG solar (4 m) · 18 AWG potencia (5 m) · 22 AWG apantallado (4 m) · borneras Wago/DIN",
    category: "proteccion",
    qty: 1,
    unitUsd: 28,
    module: "base",
    supplierLabel: "Ferretería Eléctrica UY",
    buyUrl: "https://listado.mercadolibre.com.uy/cable-solar-4mm-bornera-riel-din",
    engineeringNote: "Malla de cable apantallado conectada a GND solo del lado de la caja IP65 (evita lazos de tierra).",
  },

  // Visión Cenital IA (Opcional)
  {
    id: "luckfox_cam",
    name: "Luckfox Pico Ultra W + Cámara SC3336 3MP IP67",
    spec: "RV1106G3 · NPU 1 TOPS INT8 · Wi-Fi 6 · ~1.5W al despertar por GPIO",
    category: "vision",
    qty: 1,
    unitUsd: 48,
    module: "camera",
    supplierLabel: "AliExpress / Waveshare",
    buyUrl: "https://www.waveshare.com/luckfox-pico-ultra.htm",
    engineeringNote: "Corre YOLO11n INT8 en < 60 ms. Se energiza por MOSFET solo cuando el ESP32 detecta > 80 kg.",
  },
  {
    id: "cam_mast",
    name: "Mástil 3,8 m + Carcasa IP67 + Visera Solar Cámara",
    spec: "Caño estructural 60×60 mm + soporte solar orientable 35° Norte",
    category: "vision",
    qty: 1,
    unitUsd: 34,
    module: "camera",
    supplierLabel: "Barraca / Herrería Local",
    buyUrl: "https://listado.mercadolibre.com.uy/cano-estructural-60x60",
    engineeringNote: "Cámara a 3,75 m con inclinación ~67° para mirar sobre los caños del pasillo.",
  },

  // Conectividad
  {
    id: "lora_sx1262",
    name: "Par Módulos LoRa 915 MHz SX1262 + Antena 5 dBi",
    spec: "SPI 3.3V · alcance 3–8 km en campo abierto · consumo mínimo",
    category: "conectividad",
    qty: 1,
    unitUsd: 26,
    module: "lora",
    supplierLabel: "AliExpress / Waveshare",
    buyUrl: "https://www.aliexpress.com/w/wholesale-sx1262-915mhz-lora-module-antenna.html",
    engineeringNote: "Ideal cuando el bebedero no tiene 4G pero el casco de la estancia sí tiene internet.",
  },
  {
    id: "modem_4g",
    name: "Módem 4G LTE-M / NB-IoT SIM7080G + Antena SMA",
    spec: "UART AT · bajo consumo PSM · compatible bandas Antel/Claro/Movistar",
    category: "conectividad",
    qty: 1,
    unitUsd: 24,
    module: "4g",
    supplierLabel: "AliExpress / Waveshare",
    buyUrl: "https://www.waveshare.com/sim7080g-cat-m-nb-iot-hat.htm",
    engineeringNote: "Requiere SIM M2M de datos (~$5–8 USD/mes). Enviar telemetría en lotes cada 15 min o ante alerta.",
  },

  // Gabinete & Herrería
  {
    id: "enclosure_ip65",
    name: "Gabinete Estanco NEMA / IP65 con Placa de Montaje",
    spec: "400 × 300 × 200 mm · cierre con burlete EPDM + prensaestopas abajo",
    category: "estructura",
    qty: 1,
    unitUsd: 42,
    module: "base",
    supplierLabel: "MercadoLibre UY",
    buyUrl: "https://listado.mercadolibre.com.uy/gabinete-estanco-ip65-40x30x20",
    engineeringNote: "Perforar SIEMPRE por la cara inferior para los cables; jamás entrar cables por arriba.",
  },
  {
    id: "steel_platform",
    name: "Herrería Modular: Plataforma 2,80 m + Pasillo + Tranquera 1-vía",
    spec: "Chapa antideslizante 3,2 mm + perfil C galvanizado + caño 2\" + embudo V",
    category: "estructura",
    qty: 1,
    unitUsd: 250,
    module: "base",
    supplierLabel: "Herrería Local (plano modular)",
    buyUrl: "https://listado.mercadolibre.com.uy/chapa-semilla-de-melon-3.2mm",
    engineeringNote: "Ancho libre interno 75–85 cm y largo 2,80 m para garantizar > 2,2 s con las 4 patas sobre la báscula.",
  },
];

export const ESP32_S3_PINOUT: PinoutEntry[] = [
  {
    gpio: "GPIO 4 (ADC1_CH3)",
    signal: "BAT_SENSE",
    direction: "ADC",
    voltage: "1.80–2.63 V",
    protection: "Divisor 100kΩ / 22kΩ (1%) + C 100nF + Zener 3.3V",
    destination: "Bus Batería 12V (+)",
    wireColor: "Amarillo",
  },
  {
    gpio: "GPIO 5",
    signal: "HX711_DOUT",
    direction: "IN",
    voltage: "3.3 V",
    protection: "Alimentar HX711 VCC digital a 3.3V (AVDD analógico a 5V limpio)",
    destination: "HX711 pin DOUT",
    wireColor: "Verde",
  },
  {
    gpio: "GPIO 6",
    signal: "HX711_SCK",
    direction: "OUT",
    voltage: "3.3 V",
    protection: "R serie 330 Ω + cable trenzado corto (< 15 cm)",
    destination: "HX711 pin PD_SCK",
    wireColor: "Azul",
  },
  {
    gpio: "GPIO 17 (UART1 TX)",
    signal: "RFID_TX",
    direction: "OUT",
    voltage: "3.3 V",
    protection: "Conversor RS232↔TTL (MAX3232 3.3V) si lector es RS232",
    destination: "Lector RFID 134,2 kHz RX",
    wireColor: "Naranja",
  },
  {
    gpio: "GPIO 18 (UART1 RX)",
    signal: "RFID_RX",
    direction: "IN",
    voltage: "3.3 V",
    protection: "Divisor 10kΩ/20kΩ si lector entrega 5V TTL",
    destination: "Lector RFID 134,2 kHz TX",
    wireColor: "Marrón",
  },
  {
    gpio: "GPIO 15 (UART2 TX)",
    signal: "LUCKFOX_TX",
    direction: "OUT",
    voltage: "3.3 V",
    protection: "Directo 3.3V TTL (115200 bps JSON)",
    destination: "Luckfox Pico Ultra W UART RX",
    wireColor: "Blanco",
  },
  {
    gpio: "GPIO 16 (UART2 RX)",
    signal: "LUCKFOX_RX",
    direction: "IN",
    voltage: "3.3 V",
    protection: "Directo 3.3V TTL (115200 bps JSON)",
    destination: "Luckfox Pico Ultra W UART TX",
    wireColor: "Gris",
  },
  {
    gpio: "GPIO 7",
    signal: "SOLENOID_GATE",
    direction: "OUT",
    voltage: "3.3 V → 12V",
    protection: "R gate 100Ω + R pull-down 10kΩ + MOSFET IRLZ44N + Flyback 1N4007",
    destination: "Solenoide Traba Tranquera 12V",
    wireColor: "Violeta",
  },
  {
    gpio: "GPIO 8",
    signal: "NPU_WAKE_EN",
    direction: "OUT",
    voltage: "3.3 V → 5V",
    protection: "R gate 100Ω + pull-down 10kΩ + MOSFET P-ch / Enable Buck #2",
    destination: "Encendido Luckfox + Cámara IP67",
    wireColor: "Celeste",
  },
  {
    gpio: "GPIO 9 / 10",
    signal: "IR_IN / IR_OUT",
    direction: "IN",
    voltage: "3.3 V aislado",
    protection: "Optoacoplador PC817 (R LED 1kΩ @ 12V) + pull-up interno",
    destination: "Barreras IR Entrada y Salida (12V)",
    wireColor: "Rosa / Blanco",
  },
  {
    gpio: "GPIO 11–14 (SPI)",
    signal: "SD_MOSI/MISO/SCK/CS",
    direction: "BIDIR",
    voltage: "3.3 V",
    protection: "R pull-up 10kΩ en CS + capacitor 10µF en VCC SD",
    destination: "Módulo MicroSD Industrial (+ bus compartido LoRa)",
    wireColor: "Cinta SPI",
  },
];

export const SCHEMATIC_NODES: SchematicNode[] = [
  {
    id: "solar",
    title: "Panel Solar 100W",
    subtitle: "18.5V Vmp · 5.4A",
    x: 24,
    y: 34,
    w: 170,
    h: 78,
    rail: "12V",
    specs: [
      "Monocristalino 100W (orientación Norte, 35° inclinación en Uruguay)",
      "Cable solar 12 AWG UV resistente (caída < 0.8%)",
      "Fusible DC inline 10A en cable positivo",
    ],
    wires: [
      { from: "PV (+)", to: "MPPT PV (+)", color: "#ef4444", awg: "12 AWG", note: "Fusible 10A DC" },
      { from: "PV (−)", to: "MPPT PV (−)", color: "#737373", awg: "12 AWG", note: "Retorno negativo" },
    ],
  },
  {
    id: "mppt",
    title: "Regulador MPPT",
    subtitle: "12V · 10–20A",
    x: 235,
    y: 34,
    w: 165,
    h: 78,
    rail: "12V",
    specs: [
      "Eficiencia ≥ 92% en días nublados de invierno",
      "Salida LOAD configurada con corte LVD en 11.4V",
      "Protección de polaridad inversa + TVS SMBJ15A en bornera 12V",
    ],
    wires: [
      { from: "BAT (+/−)", to: "Batería 12V 45Ah", color: "#f59e0b", awg: "12 AWG", note: "Fusible 15A a < 10 cm del borne +" },
      { from: "LOAD (+/−)", to: "Bus 12V Protegido", color: "#f59e0b", awg: "14 AWG", note: "TVS SMBJ15A + llave corte" },
    ],
  },
  {
    id: "battery",
    title: "Batería 12V 45Ah",
    subtitle: "AGM / LiFePO4 · 576 Wh",
    x: 440,
    y: 34,
    w: 175,
    h: 78,
    rail: "12V",
    specs: [
      "4+ días de autonomía total sin sol en invierno",
      "Fusible principal 15A montado a menos de 10 cm del borne positivo",
      "Sensado de voltaje hacia ESP32 GPIO4 vía divisor 100kΩ / 22kΩ + Zener 3.3V",
    ],
    wires: [
      { from: "Borne +", to: "Divisor 100kΩ/22kΩ → GPIO4", color: "#eab308", awg: "22 AWG", note: "12.8V → 2.31V seguro en ADC" },
    ],
  },
  {
    id: "bucks",
    title: "Doble Buck 12V → 5V",
    subtitle: "Rail Limpio + Rail Potencia",
    x: 655,
    y: 34,
    w: 185,
    h: 78,
    rail: "5V",
    specs: [
      "Buck #1 (Limpio): ESP32-S3 + HX711 AVDD (con ferrita + 100nF + 10µF)",
      "Buck #2 (Potencia): Lector RFID 134,2 kHz + Luckfox Pico Ultra W",
      "Separar rails elimina el 95% del ruido eléctrico sobre las celdas de carga",
    ],
    wires: [
      { from: "Buck #1 (5.0V)", to: "ESP32 VIN + HX711 AVDD", color: "#38bdf8", awg: "18 AWG", note: "Fusible 2A + núcleo ferrita" },
      { from: "Buck #2 (5.1V)", to: "RFID + Luckfox", color: "#38bdf8", awg: "18 AWG", note: "Fusible 3A + enable por GPIO8" },
    ],
  },
  {
    id: "cells",
    title: "4 × Zemic H8C + Sumadora",
    subtitle: "4.000 kg · 0–10 mV → HX711",
    x: 24,
    y: 196,
    w: 210,
    h: 92,
    rail: "SIG",
    specs: [
      "Código de colores Zemic: Rojo E+, Negro E−, Verde S+, Blanco S−",
      "Impedancia paralela 87.5 Ω · 57.1 mA de excitación a 5V",
      "HX711 pin 15 (RATE) levantado a VCC para muestreo real 80 SPS → 20 Hz DSP",
      "Malla apantallada a GND únicamente dentro de la caja IP65",
    ],
    wires: [
      { from: "HX711 DOUT", to: "ESP32 GPIO5", color: "#22c55e", awg: "22 AWG", note: "3.3V lógico" },
      { from: "HX711 SCK", to: "ESP32 GPIO6", color: "#22c55e", awg: "22 AWG", note: "R serie 330Ω" },
    ],
  },
  {
    id: "esp32",
    title: "ESP32-S3 (Cerebro)",
    subtitle: "DSP 20 Hz · FSM · Wi-Fi · SD",
    x: 315,
    y: 186,
    w: 225,
    h: 112,
    rail: "3.3V",
    specs: [
      "Adquisición determinista 20 Hz + filtro de doble meseta (error < 1.5 kg)",
      "MicroSD SPI industrial guarda cola offline-first",
      "Wi-Fi nativo gratis; bus SPI/UART libre para LoRa SX1262 o 4G SIM7080G",
      "Despierta Luckfox/Cámara y comanda solenoide 12V por MOSFET aislado",
    ],
    wires: [
      { from: "GPIO17/18", to: "Lector RFID 134,2 kHz", color: "#a855f7", awg: "22 AWG", note: "UART1 9600 bps" },
      { from: "GPIO15/16", to: "Luckfox Pico Ultra W", color: "#a855f7", awg: "22 AWG", note: "UART2 115200 bps JSON" },
      { from: "GPIO7", to: "MOSFET IRLZ44N", color: "#f97316", awg: "22 AWG", note: "R gate 100Ω + pull-down 10kΩ" },
    ],
  },
  {
    id: "solenoid",
    title: "Driver MOSFET + Solenoide",
    subtitle: "IRLZ44N · Flyback 1N4007",
    x: 620,
    y: 196,
    w: 220,
    h: 92,
    rail: "12V",
    specs: [
      "MOSFET IRLZ44N (Rds_on 28 mΩ @ 3.3V) disipa < 35 mW (no necesita disipador)",
      "Diodo 1N4007 en antiparalelo sobre el solenoide absorbe pico inductivo",
      "Fail-safe: si se corta la energía, el solenoide libera la tranquera para no encerrar animales",
    ],
    wires: [
      { from: "Drain MOSFET", to: "Solenoide (−)", color: "#f97316", awg: "18 AWG", note: "12V · 1.05A · caída < 1.1%" },
      { from: "Bus 12V (+)", to: "Solenoide (+)", color: "#ef4444", awg: "18 AWG", note: "Con 1N4007 cátodo a +12V" },
    ],
  },
  {
    id: "rfid",
    title: "Antena RFID 134,2 kHz",
    subtitle: "ISO 11784/5 · SNIG",
    x: 24,
    y: 356,
    w: 210,
    h: 84,
    rail: "5V",
    specs: [
      "Montada en pared lateral adelantada (x = +0.52 m) para leer con 4 patas en báscula",
      "Separada ≥ 5 cm de hierro con separadores de madera/polietileno",
      "Alimentada desde Buck #2 para evitar acople EMI al HX711",
    ],
    wires: [
      { from: "RFID TX/RX", to: "ESP32 GPIO18/17", color: "#a855f7", awg: "22 AWG", note: "Cable par trenzado apantallado" },
    ],
  },
  {
    id: "luckfox",
    title: "Luckfox + Cámara IP67",
    subtitle: "NPU 1 TOPS · Opcional Pro+",
    x: 315,
    y: 356,
    w: 225,
    h: 84,
    rail: "OPT",
    specs: [
      "Módulo plug-and-play: se conecta al bus UART2 + rail 5V conmutado",
      "Ejecuta YOLO11n INT8 en < 60 ms al recibir pulso de ESP32 (> 80 kg)",
      "En versión Lean sin cámara, el sistema opera con las 2 barreras IR IP67",
    ],
    wires: [
      { from: "UART2", to: "ESP32 GPIO15/16", color: "#a855f7", awg: "22 AWG", note: "{\"count\":1,\"roi\":true}" },
    ],
  },
  {
    id: "ir_net",
    title: "Barreras IR + Radio Field",
    subtitle: "PC817 · Wi-Fi / LoRa / 4G",
    x: 620,
    y: 356,
    w: 220,
    h: 84,
    rail: "OPT",
    specs: [
      "2 barreras IR 12V aisladas hacia ESP32 GPIO9/10 vía optoacopladores PC817",
      "Wi-Fi nativo gratis en feedlots cercanos al casco",
      "Zócalo listo para LoRa SX1262 (3–8 km) o 4G SIM7080G según el potrero",
    ],
    wires: [
      { from: "IR 12V Out", to: "PC817 → GPIO9/10", color: "#22c55e", awg: "20 AWG", note: "Aislamiento galvánico 12V/3.3V" },
    ],
  },
];

export const BUILD_STEPS: BuildStep[] = [
  {
    id: "step_1_power",
    phase: "Paso 1 · Alimentación Segura",
    title: "Armar Bus 12V y Doble Buck 5V (SIN conectar el ESP32)",
    duration: "45 min",
    safetyCritical: true,
    bomIds: ["enclosure_ip65", "mppt_10a", "battery_12v", "buck_5v", "cables_din"],
    wireCode: [
      { label: "+12V Batería (12 AWG)", color: "#ef4444" },
      { label: "GND Común (12 AWG)", color: "#525252" },
      { label: "5.0V Buck #1 Limpio", color: "#38bdf8" },
      { label: "5.1V Buck #2 Potencia", color: "#0ea5e9" },
    ],
    instructions: [
      "Montá riel DIN, borneras, portafusibles (15A batería, 10A panel, 2A Buck #1, 3A Buck #2) y los 2 Bucks dentro del gabinete IP65.",
      "Conectá el fusible de 15A a menos de 10 cm del borne positivo de la batería 12V antes de energizar el regulador MPPT.",
      "Soldá el diodo TVS SMBJ15A entre +12V y GND en la bornera principal (cátodo con banda plateada al +12V).",
      "Girando el tornillo multivuelta con multímetro, fijá Buck #1 en 5.00V exactos y Buck #2 en 5.10V antes de enchufar placas.",
    ],
    verification:
      "Multímetro marca 12.6–13.2V en bus principal, 5.00V ± 0.05V en Buck #1 y 5.10V ± 0.05V en Buck #2 con polaridad correcta.",
  },
  {
    id: "step_2_protections",
    phase: "Paso 2 · Protecciones 3.3V",
    title: "Soldar Divisor ADC, Driver MOSFET IRLZ44N y Optoacopladores",
    duration: "60 min",
    safetyCritical: true,
    bomIds: ["passives_kit", "mosfet_solenoid", "ir_beams"],
    wireCode: [
      { label: "BAT Sense → GPIO4", color: "#eab308" },
      { label: "Gate Solenoide → GPIO7", color: "#a855f7" },
      { label: "IR Aislado → GPIO9/10", color: "#22c55e" },
    ],
    instructions: [
      "Armá el divisor de batería: R1 = 100 kΩ (1%) de +12V al nodo ADC, R2 = 22 kΩ (1%) del nodo ADC a GND, capacitor 100 nF y Zener 3.3V en paralelo con R2.",
      "Armá el MOSFET IRLZ44N: Gate a GPIO7 con R 100 Ω en serie y pull-down 10 kΩ a GND; Source a GND; Drain al negativo del solenoide; diodo 1N4007 en antiparalelo sobre el solenoide (banda a +12V).",
      "Conectá los 2 optoacopladores PC817 para las barreras IR (R 1 kΩ en el lado 12V; colector a GPIO9/10 con INPUT_PULLUP).",
    ],
    verification:
      "Con 12.8V en la entrada del divisor, el nodo ADC mide 2.31V (±0.05V) — NUNCA > 3.1V. Aplicando 3.3V al Gate el solenoide acciona firme sin calentar.",
  },
  {
    id: "step_3_cells",
    phase: "Paso 3 · Celdas de Carga",
    title: "Cablear las 4 Celdas Zemic H8C a la Caja Sumadora + HX711",
    duration: "50 min",
    bomIds: ["zemic_h8c", "summing_jbox", "hx711_shield"],
    wireCode: [
      { label: "Rojo = E+ (5V)", color: "#ef4444" },
      { label: "Negro = E− (GND)", color: "#262626" },
      { label: "Verde = S+ (mV)", color: "#22c55e" },
      { label: "Blanco = S− (mV)", color: "#e5e5e5" },
    ],
    instructions: [
      "Conectá las 4 celdas en los canales 1–4 de la caja sumadora respetando estrictamente Rojo E+, Negro E−, Verde S+, Blanco S−.",
      "Llevá la salida sumada con cable 22 AWG apantallado de 4 hilos al HX711; conectá la malla metálica a GND en un solo extremo (dentro del gabinete IP65).",
      "En el módulo HX711, puenteá el pin 15 (RATE) a VCC para trabajar a 80 SPS reales (por defecto viene en 10 SPS y no sirve para pesaje en movimiento).",
      "Soldá capacitor 100 nF + electrolítico 10 µF en VCC/GND del HX711 y pasá los cables por un núcleo de ferrita.",
    ],
    verification:
      "Multímetro en mV DC entre S+ y S−: ~0.00 mV vacía y +0.25 mV al pararte encima (~100 kg).",
  },
  {
    id: "step_4_firmware",
    phase: "Paso 4 · Firmware & Calibración",
    title: "Flashear ESP32-S3, Validar RFID SNIG y Calibrar Esquinas",
    duration: "45 min",
    bomIds: ["esp32_s3", "microsd_spi", "rfid_134", "luckfox_cam"],
    instructions: [
      "Conectá el ESP32-S3 al bus verificado y cargá hardware/firmware/src/main.cpp desde PlatformIO (podés simularlo primero abajo en Wokwi).",
      "Pasá una caravana oficial SNIG frente al panel 134,2 kHz y confirmá lectura inmediata de 15 dígitos en el monitor serie sin que el peso oscile más de ±0.3 kg.",
      "Apoyá un peso patrón conocido (100–200 kg) sobre cada una de las 4 esquinas y ajustá los trim-pots de la caja sumadora hasta igualarlas dentro de ±0.5 kg.",
      "Ajustá CALIBRATION_FACTOR en el firmware hasta que el peso coincida con la pesa patrón.",
    ],
    verification:
      "Al caminar sobre la plataforma con peso conocido, el ESP32 imprime status OK con error < 1.5 kg en < 2 s y guarda el registro en MicroSD.",
  },
  {
    id: "step_5_field",
    phase: "Paso 5 · Montaje en Campo",
    title: "Instalar en el Bebedero, Orientar Solar y Validar 5 Cruces",
    duration: "3 horas",
    bomIds: ["steel_platform", "solar_panel", "cam_mast"],
    instructions: [
      "Nivelá la base y atornillá el bastidor de las 4 celdas dejando ≥ 15 mm libres alrededor del deck para que nunca roce con los caños.",
      "Montá el panel RFID separado ≥ 5 cm del hierro usando separadores de madera o polietileno.",
      "Orientá el panel solar al NORTE geográfico a 35° (invierno Uruguay) e ingresá todos los cables por la cara inferior del gabinete IP65.",
      "Observá los primeros 5 animales reales cruzando al agua verificando peso, caravana SNIG, cierre de tranquera y carga solar (> 13.4V).",
    ],
    verification:
      "5/5 animales registrados en la app con peso coherente, batería cargando al sol y cero roces mecánicos.",
  },
];
