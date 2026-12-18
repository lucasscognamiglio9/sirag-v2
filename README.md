# S.I.R.A.G. v2 — Simulador 3D + Visión Cenital + Core de Pesaje Ganadero

Demo técnica de pre-venta (Fase 1 y Fase 2) de **S.I.R.A.G. v2**: estación autónoma *Walk-over Weighing* con identificación bovina ISO 11784/5 (134,2 kHz), 4 celdas de carga de 1.000 kg @ 20 Hz, auditoría visual cenital real con **YOLO11n ONNX** y arquitectura **100% offline-ready** desplegable en Vercel.


https://github.com/user-attachments/assets/1e94dae0-25ec-4ae4-b3a6-6d993a08d824


AI video made with Neon and Nano Banana 3

## Arquitectura

- **Fase 1 — El Cerebro (`src/core/` + `convex/schema.ts`, TypeScript puro sin UI):**
  - `convex/schema.ts` & `src/core/db.ts`: Esquema de tablas `animals`, `weighings` y `alerts` con almacenamiento local IndexedDB (`Dexie.js`) y cola offline-first (`synced`).
  - `src/core/loadcell-filter.ts`: Simulador físico de 4 celdas de carga de 1.000 kg @ 20 Hz + filtro dinámico (despiker de impulsos de pisada + notch de frecuencia de paso bovino + media recortada) con error y σ `< 1,5 kg` en `< 2 s`.
  - `src/core/state-machine.ts`: Máquina de estados `ESPERA` (>80 kg) → `PESO_DETECTADO` → `AUDITORIA_CAMARA` → `ESTABILIZACION_Y_RFID` → `GUARDAR` (descarte `DESCARTADA_DOBLE_ANIMAL`, `DESCARTADA_INESTABLE`, `DESCARTADA_SIN_RFID` y reset al bajar de 20 kg).
  - `src/core/alerts-engine.ts` & `src/core/herd-simulator.ts`: Simulación Feedlot de 100 bovinos × 30 días (~1,2 kg/día GDP) con 3 anomalías inyectadas (`AUSENCIA_AGUA_36H`, `CAIDA_PESO_3D`, `LOTE_LISTO_FAENA`).

- **Fase 2 — Gemelo Digital 3D + Visión Cenital Real (`src/sim3d/` + `src/vision/`):**
  - `src/sim3d/CorralSimulationEngine.ts`: Motor **Three.js puro (imperativo)** sin React Three Fiber, con pasillo industrial al bebedero, tranquera unidireccional, plataforma sobre 4 celdas, caja IP65, panel solar 200W, mástil cenital y **Modo Rayos X** del hardware (ESP32, Luckfox Pico Ultra W, 4 celdas, antena RFID 134,2 kHz, kit solar/batería).
  - `src/sim3d/OverheadCamera.ts`: Cámara cenital virtual sobre `WebGLRenderTarget` (640×480) extrayendo píxeles RGBA reales.
  - `src/vision/yolo-auditor.ts`: Inferencia real en navegador con **ONNX Runtime Web** (`WebGPU` con fallback `WASM` servido localmente desde `/ort/`) sobre `public/models/yolo11n.onnx`. La máquina de estados solo recibe resultados de inferencia sobre píxeles.

## Comandos

```bash
pnpm install
pnpm sync:ort   # Copia binarios WASM/JSEP de onnxruntime-web a public/ort/
pnpm dev        # Abre el banco técnico en http://localhost:3000
```

## Verificación

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```
