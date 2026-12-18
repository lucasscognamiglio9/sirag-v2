export const WOKWI_PLATFORMIO_INI = `[env:esp32-s3-devkitc-1]
platform = espressif32
board = esp32-s3-devkitc-1
framework = arduino
monitor_speed = 115200
build_flags =
  -DARDUINO_USB_CDC_ON_BOOT=1
  -DCORE_DEBUG_LEVEL=1
lib_deps =
  bogde/HX711 @ ^0.7.5
  bblanchon/ArduinoJson @ ^7.1.0`;

export const WOKWI_DIAGRAM_JSON = `{
  "version": 1,
  "author": "S.I.R.A.G. v2 Hardware Team",
  "editor": "wokwi",
  "parts": [
    { "type": "board-esp32-s3-devkitc-1", "id": "esp32", "top": 40, "left": 220, "attrs": {} },
    { "type": "wokwi-hx711", "id": "hx711", "top": 70, "left": -120, "attrs": { "type": "50kg" } },
    { "type": "wokwi-potentiometer", "id": "bat_sim", "top": -90, "left": 240, "attrs": { "label": "BAT 12V DIV" } },
    { "type": "wokwi-relay-module", "id": "solenoid_drv", "top": 240, "left": 480, "attrs": {} },
    { "type": "wokwi-led", "id": "led_ok", "top": 60, "left": 500, "attrs": { "color": "green", "label": "PESADA OK" } },
    { "type": "wokwi-resistor", "id": "r_led_ok", "top": 120, "left": 460, "attrs": { "value": "220" } },
    { "type": "wokwi-led", "id": "led_lock", "top": 150, "left": 500, "attrs": { "color": "red", "label": "TRABA 12V" } },
    { "type": "wokwi-resistor", "id": "r_led_lock", "top": 205, "left": 460, "attrs": { "value": "220" } },
    { "type": "wokwi-pushbutton", "id": "ir_entry", "top": 270, "left": -60, "attrs": { "color": "blue", "label": "IR ENTRADA" } },
    { "type": "wokwi-pushbutton", "id": "ir_exit", "top": 270, "left": 60, "attrs": { "color": "yellow", "label": "IR SALIDA" } }
  ],
  "connections": [
    [ "hx711:VCC", "esp32:3V3.1", "red", [ "v0" ] ],
    [ "hx711:GND", "esp32:GND.1", "black", [ "v0" ] ],
    [ "hx711:DT", "esp32:5", "green", [ "h40" ] ],
    [ "hx711:SCK", "esp32:6", "blue", [ "h30" ] ],
    [ "bat_sim:VCC", "esp32:3V3.1", "red", [ "v0" ] ],
    [ "bat_sim:GND", "esp32:GND.1", "black", [ "v0" ] ],
    [ "bat_sim:SIG", "esp32:4", "gold", [ "v30" ] ],
    [ "esp32:7", "solenoid_drv:IN", "purple", [ "h40" ] ],
    [ "solenoid_drv:VCC", "esp32:5V", "red", [ "v0" ] ],
    [ "solenoid_drv:GND", "esp32:GND.2", "black", [ "v0" ] ],
    [ "esp32:2", "r_led_ok:1", "green", [ "h20" ] ],
    [ "r_led_ok:2", "led_ok:A", "green", [ "h10" ] ],
    [ "led_ok:C", "esp32:GND.2", "black", [ "v0" ] ],
    [ "esp32:3", "r_led_lock:1", "red", [ "h20" ] ],
    [ "r_led_lock:2", "led_lock:A", "red", [ "h10" ] ],
    [ "led_lock:C", "esp32:GND.2", "black", [ "v0" ] ],
    [ "ir_entry:1.l", "esp32:9", "cyan", [ "v-40" ] ],
    [ "ir_entry:2.r", "esp32:GND.1", "black", [ "v0" ] ],
    [ "ir_exit:1.l", "esp32:10", "orange", [ "v-40" ] ],
    [ "ir_exit:2.r", "esp32:GND.1", "black", [ "v0" ] ]
  ]
}`;

export const ESP32_FIRMWARE_CPP = `/**
 * S.I.R.A.G. v2 — Firmware Real ESP32-S3 (Adquisición 20 Hz + DSP + FSM + RFID + Luckfox)
 * Compatible con hardware real en tablero IP65 y simulación directa en Wokwi.
 */
#include <Arduino.h>
#include <HX711.h>
#include <math.h>

// ===== PINOUT OFICIAL ESP32-S3 (S.I.R.A.G. v2.2) =====
static constexpr int PIN_BAT_ADC      = 4;   // ADC1_CH3 via divisor 100k / 22k + Zener 3.3V
static constexpr int PIN_HX711_DOUT   = 5;   // HX711 DOUT (3.3V lógico)
static constexpr int PIN_HX711_SCK    = 6;   // HX711 PD_SCK (R serie 330 Ohm)
static constexpr int PIN_SOLENOID     = 7;   // Gate MOSFET IRLZ44N (R 100 Ohm + 10k pull-down + 1N4007)
static constexpr int PIN_NPU_WAKE     = 8;   // Enable Buck #2 / Wake Luckfox + Cámara IP67
static constexpr int PIN_IR_ENTRY     = 9;   // Barrera IR Entrada (aislada por opto PC817, activo LOW)
static constexpr int PIN_IR_EXIT      = 10;  // Barrera IR Salida  (aislada por opto PC817, activo LOW)
static constexpr int PIN_LED_OK       = 2;   // LED estado verde (220 Ohm)
static constexpr int PIN_LED_LOCK     = 3;   // LED traba solenoide rojo (220 Ohm)
static constexpr int PIN_RFID_TX      = 17;  // UART1 TX -> Lector RFID 134.2 kHz
static constexpr int PIN_RFID_RX      = 18;  // UART1 RX <- Lector RFID 134.2 kHz
static constexpr int PIN_LUCKFOX_TX   = 15;  // UART2 TX -> Luckfox Pico Ultra W
static constexpr int PIN_LUCKFOX_RX   = 16;  // UART2 RX <- Luckfox Pico Ultra W

// ===== CONSTANTES DE INGENIERÍA =====
static constexpr float CALIBRATION_FACTOR    = 420.0f;  // Ajustar con pesa patrón (cuentas/kg)
static constexpr float TRIGGER_KG            = 80.0f;
static constexpr float RESET_KG              = 20.0f;
static constexpr float MAX_STDDEV_KG         = 1.5f;
static constexpr uint32_t SAMPLE_PERIOD_MS   = 50;      // 20 Hz determinista
static constexpr uint32_t STAB_WINDOW_MS     = 1400;
static constexpr uint32_t MAX_CROSSING_MS    = 6000;
static constexpr float ADC_DIVIDER_RATIO     = 22.0f / (100.0f + 22.0f); // 0.18033

enum class StationState {
  ESPERA,
  PESO_DETECTADO,
  AUDITORIA_CAMARA,
  ESTABILIZACION_Y_RFID,
  GUARDAR
};

HX711 scale;
HardwareSerial RfidSerial(1);
HardwareSerial LuckfoxSerial(2);

// ===== FILTRO DINÁMICO 20 Hz (Despiker 3-pt + Notch 12 muestras 1.67Hz + Estabilidad) =====
static constexpr int NOTCH_WIN = 12;
static constexpr int STAB_WIN  = 6;

float rawRing[3] = {0, 0, 0};
int rawCount = 0;
float notchBuf[NOTCH_WIN];
int notchIdx = 0;
int notchFill = 0;
float stabBuf[STAB_WIN];
int stabIdx = 0;
int stabFill = 0;

StationState state = StationState::ESPERA;
bool awaitingClear = false;
uint32_t crossingStartMs = 0;
uint32_t lastTickMs = 0;
uint32_t lastBatLogMs = 0;
float peakFilteredKg = 0.0f;
float lockedWeightKg = -1.0f;
float lockedStdDevKg = 99.0f;
String detectedRfid = "";
int lastCamCount = 0;
bool lastCamInsideRoi = false;

void resetCrossing() {
  rawCount = 0;
  notchIdx = 0;
  notchFill = 0;
  stabIdx = 0;
  stabFill = 0;
  peakFilteredKg = 0.0f;
  lockedWeightKg = -1.0f;
  lockedStdDevKg = 99.0f;
  detectedRfid = "";
  lastCamCount = 0;
  lastCamInsideRoi = false;
}

float readBatteryVolts() {
  uint32_t mv = analogReadMilliVolts(PIN_BAT_ADC);
  return (mv / 1000.0f) / ADC_DIVIDER_RATIO;
}

float pushDynamicFilter(float totalKg, float &outStdDev, bool &outStable) {
  rawRing[0] = rawRing[1];
  rawRing[1] = rawRing[2];
  rawRing[2] = totalKg;
  rawCount++;

  // Etapa 1: Despiker de impulso aislado (rechaza golpes de pezuña > 12 kg)
  float despiked = totalKg;
  if (rawCount >= 3) {
    float dL = rawRing[1] - rawRing[0];
    float dR = rawRing[1] - rawRing[2];
    bool isSpike = (dL * dR > 0.0f) && (fabsf(dL) > 12.0f) && (fabsf(dR) > 12.0f);
    despiked = isSpike ? (rawRing[0] + rawRing[2]) * 0.5f : rawRing[1];
  }

  // Etapa 2: Media móvil de 12 muestras @ 20 Hz (rechazo exacto en 1.67 Hz de paso bovino)
  notchBuf[notchIdx] = despiked;
  notchIdx = (notchIdx + 1) % NOTCH_WIN;
  if (notchFill < NOTCH_WIN) notchFill++;

  float sum = 0.0f;
  for (int i = 0; i < notchFill; i++) sum += notchBuf[i];
  float filtered = sum / notchFill;

  if (filtered > peakFilteredKg) peakFilteredKg = filtered;

  // Desbloquear meseta delantera (54%) cuando suben las patas traseras (+25 kg)
  if (lockedWeightKg > 0.0f && filtered > lockedWeightKg + 25.0f) {
    lockedWeightKg = -1.0f;
    lockedStdDevKg = 99.0f;
  }

  // Etapa 3: Ventana de estabilidad
  outStdDev = 99.0f;
  outStable = false;
  if (rawCount >= 20 && filtered >= TRIGGER_KG && totalKg >= TRIGGER_KG) {
    stabBuf[stabIdx] = filtered;
    stabIdx = (stabIdx + 1) % STAB_WIN;
    if (stabFill < STAB_WIN) stabFill++;

    if (stabFill >= STAB_WIN) {
      float mean = 0.0f;
      for (int i = 0; i < STAB_WIN; i++) mean += stabBuf[i];
      mean /= STAB_WIN;

      float sq = 0.0f;
      for (int i = 0; i < STAB_WIN; i++) {
        float d = stabBuf[i] - mean;
        sq += d * d;
      }
      outStdDev = sqrtf(sq / STAB_WIN);

      bool onPeak = filtered >= peakFilteredKg * 0.94f;
      if (onPeak && outStdDev < MAX_STDDEV_KG) {
        outStable = true;
        if (lockedWeightKg < 0.0f || filtered > lockedWeightKg + 1.0f) {
          lockedWeightKg = filtered;
          lockedStdDevKg = outStdDev;
        }
      }
    }
  }
  return filtered;
}

void pollRfidUart() {
  static String line = "";
  while (RfidSerial.available()) {
    char c = (char)RfidSerial.read();
    if (c == '\\n' || c == '\\r') {
      line.trim();
      if (line.length() >= 10) detectedRfid = line;
      line = "";
    } else if (line.length() < 32) {
      line += c;
    }
  }
}

void pollLuckfoxUart() {
  static String line = "";
  while (LuckfoxSerial.available()) {
    char c = (char)LuckfoxSerial.read();
    if (c == '\\n') {
      // Protocolo compacto desde Luckfox: "CAM,1,1" (count=1, inside_roi=1)
      if (line.startsWith("CAM,")) {
        int c1 = line.indexOf(',');
        int c2 = line.indexOf(',', c1 + 1);
        if (c1 > 0 && c2 > c1) {
          lastCamCount = line.substring(c1 + 1, c2).toInt();
          lastCamInsideRoi = line.substring(c2 + 1).toInt() == 1;
        }
      }
      line = "";
    } else if (line.length() < 64) {
      line += c;
    }
  }
}

void emitRecord(const char *status, float weightKg) {
  float vBat = readBatteryVolts();
  Serial.printf(
    "{\\"event\\":\\"weighing\\",\\"status\\":\\"%s\\",\\"rfid\\":\\"%s\\",\\"weight_kg\\":%.1f,\\"std_dev\\":%.2f,\\"cam_count\\":%d,\\"v_bat\\":%.2f}\\n",
    status,
    detectedRfid.length() ? detectedRfid.c_str() : "NONE",
    weightKg > 0 ? weightKg : 0.0f,
    lockedStdDevKg < 50 ? lockedStdDevKg : 0.0f,
    lastCamCount,
    vBat
  );
  digitalWrite(PIN_LED_OK, strcmp(status, "OK") == 0 ? HIGH : LOW);
  state = StationState::GUARDAR;
  awaitingClear = true;
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_BAT_ADC, ADC_11db);

  pinMode(PIN_SOLENOID, OUTPUT);
  pinMode(PIN_NPU_WAKE, OUTPUT);
  pinMode(PIN_LED_OK, OUTPUT);
  pinMode(PIN_LED_LOCK, OUTPUT);
  pinMode(PIN_IR_ENTRY, INPUT_PULLUP);
  pinMode(PIN_IR_EXIT, INPUT_PULLUP);

  digitalWrite(PIN_SOLENOID, LOW);  // Fail-safe abierta
  digitalWrite(PIN_NPU_WAKE, LOW);  // Luckfox dormida hasta >80 kg

  scale.begin(PIN_HX711_DOUT, PIN_HX711_SCK);
  scale.set_scale(CALIBRATION_FACTOR);
  scale.tare(10);

  RfidSerial.begin(9600, SERIAL_8N1, PIN_RFID_RX, PIN_RFID_TX);
  LuckfoxSerial.begin(115200, SERIAL_8N1, PIN_LUCKFOX_RX, PIN_LUCKFOX_TX);

  Serial.println("{\\"boot\\":\\"SIRAG_V2_ESP32S3\\",\\"rate_hz\\":20,\\"status\\":\\"READY\\"}");
}

void loop() {
  pollRfidUart();
  pollLuckfoxUart();

  uint32_t now = millis();
  if (now - lastBatLogMs >= 10000) {
    lastBatLogMs = now;
    Serial.printf("{\\"telemetry\\":\\"power\\",\\"v_bat\\":%.2f,\\"state\\":%d}\\n",
                  readBatteryVolts(), (int)state);
  }

  if (now - lastTickMs < SAMPLE_PERIOD_MS) return;
  lastTickMs = now;

  float rawKg = scale.is_ready() ? max(0.0f, scale.get_units(1)) : 0.0f;

  // Bloqueo físico fail-safe 12V: traba tranquera de entrada mientras haya carga >= 20 kg
  bool lockGate = (rawKg >= RESET_KG) || awaitingClear;
  digitalWrite(PIN_SOLENOID, lockGate ? HIGH : LOW);
  digitalWrite(PIN_LED_LOCK, lockGate ? HIGH : LOW);

  if (awaitingClear) {
    if (rawKg < RESET_KG) {
      awaitingClear = false;
      state = StationState::ESPERA;
      digitalWrite(PIN_NPU_WAKE, LOW);
      digitalWrite(PIN_LED_OK, LOW);
      resetCrossing();
    }
    return;
  }

  // Redundancia nocturna/Lean por barreras IR (ambas cortadas simultáneamente = doble animal)
  bool irDouble = (digitalRead(PIN_IR_ENTRY) == LOW) && (digitalRead(PIN_IR_EXIT) == LOW) && (rawKg > 680.0f);

  float stdDev = 99.0f;
  bool isStable = false;

  if (state == StationState::ESPERA) {
    if (rawKg > TRIGGER_KG) {
      resetCrossing();
      crossingStartMs = now;
      pushDynamicFilter(rawKg, stdDev, isStable);
      digitalWrite(PIN_NPU_WAKE, HIGH); // Despierta Luckfox + Cámara por MOSFET
      LuckfoxSerial.println("WAKE_AUDIT");
      state = StationState::AUDITORIA_CAMARA;
    }
  } else if (state == StationState::AUDITORIA_CAMARA) {
    pushDynamicFilter(rawKg, stdDev, isStable);
    if (rawKg < RESET_KG) {
      emitRecord("DESCARTADA_INESTABLE", 0);
    } else if (lastCamCount >= 2 || irDouble) {
      emitRecord("DESCARTADA_DOBLE_ANIMAL", 0);
    } else if ((lastCamCount == 1 && lastCamInsideRoi) || (now - crossingStartMs > 700 && !irDouble)) {
      state = StationState::ESTABILIZACION_Y_RFID;
    }
  } else if (state == StationState::ESTABILIZACION_Y_RFID) {
    pushDynamicFilter(rawKg, stdDev, isStable);
    uint32_t elapsed = now - crossingStartMs;

    if (lastCamCount >= 2 || irDouble) {
      emitRecord("DESCARTADA_DOBLE_ANIMAL", 0);
    } else if (rawKg < RESET_KG) {
      if (lockedWeightKg > 0.0f) {
        emitRecord(detectedRfid.length() ? "OK" : "DESCARTADA_SIN_RFID", lockedWeightKg);
      } else {
        emitRecord("DESCARTADA_INESTABLE", 0);
      }
    } else if (lockedWeightKg > 0.0f && elapsed >= STAB_WINDOW_MS &&
               (detectedRfid.length() > 0 || elapsed >= STAB_WINDOW_MS + 600)) {
      emitRecord(detectedRfid.length() ? "OK" : "DESCARTADA_SIN_RFID", lockedWeightKg);
    } else if (elapsed >= MAX_CROSSING_MS) {
      emitRecord("DESCARTADA_INESTABLE", 0);
    }
  }
}`;
