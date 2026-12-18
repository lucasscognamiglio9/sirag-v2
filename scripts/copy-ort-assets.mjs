import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const distDir = path.resolve(process.cwd(), "node_modules/onnxruntime-web/dist");
const outDir = path.resolve(process.cwd(), "public/ort");

const REQUIRED_FILES = [
  "ort-wasm-simd-threaded.wasm",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
  "ort-wasm-simd-threaded.jsep.mjs",
];

if (!existsSync(distDir)) {
  console.warn("[sync:ort] onnxruntime-web/dist not found, skipping");
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });

for (const file of REQUIRED_FILES) {
  const src = path.join(distDir, file);
  if (existsSync(src)) {
    cpSync(src, path.join(outDir, file));
  }
}

console.log(`[sync:ort] Synced ${REQUIRED_FILES.length} ORT runtime assets to ${outDir}`);
