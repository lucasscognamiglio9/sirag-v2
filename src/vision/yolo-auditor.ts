import * as ort from "onnxruntime-web";
import type { CameraAuditInput } from "@/core/types";

export interface NormalizedBox {
  x1: number; // 0..1
  y1: number; // 0..1
  x2: number; // 0..1
  y2: number; // 0..1
}

export interface YoloDetection {
  classId: number;
  className: string;
  confidence: number;
  box: NormalizedBox;
  overlapsRoi: boolean;
  fullyInsideRoi: boolean;
}

export interface VisionAuditResult {
  detections: YoloDetection[];
  allDetections: YoloDetection[];
  audit: CameraAuditInput;
  inferenceMs: number;
  backend: "webgpu" | "wasm";
  modelInputWidth: number;
  modelInputHeight: number;
  roi: NormalizedBox;
}

/**
 * Default platform Region of Interest (ROI) in normalized overhead camera coordinates.
 * Matches the rigid weighing platform deck as projected onto the mast camera sensor.
 */
export const DEFAULT_PLATFORM_ROI: NormalizedBox = {
  x1: 0.08,
  y1: 0.14,
  x2: 0.92,
  y2: 0.88,
};

const COCO_CLASSES: Record<number, string> = {
  0: "person",
  14: "bird",
  15: "cat",
  16: "dog",
  17: "horse",
  18: "sheep",
  19: "cow",
  20: "elephant",
  21: "bear",
  22: "zebra",
  23: "giraffe",
};

/**
 * COCO animal supercategory classes (14..23: bird, cat, dog, horse, sheep, cow, elephant, bear, zebra, giraffe).
 * Pretrained COCO YOLO11n occasionally classifies steep top-down synthetic cattle into neighboring animal classes,
 * while returning 0 detections across inanimate corral structures (fences, concrete, steel platform, trough).
 */
const BOVINE_CANDIDATE_CLASS_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);

function computeIoU(a: NormalizedBox, b: NormalizedBox): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function computeContainment(a: NormalizedBox, b: NormalizedBox): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  if (inter <= 0) return 0;
  const areaA = Math.max(1e-6, (a.x2 - a.x1) * (a.y2 - a.y1));
  const areaB = Math.max(1e-6, (b.x2 - b.x1) * (b.y2 - b.y1));
  return inter / Math.min(areaA, areaB);
}

function overlapFractionOfBox(box: NormalizedBox, roi: NormalizedBox): number {
  const ix1 = Math.max(box.x1, roi.x1);
  const iy1 = Math.max(box.y1, roi.y1);
  const ix2 = Math.min(box.x2, roi.x2);
  const iy2 = Math.min(box.y2, roi.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  const area = Math.max(1e-6, (box.x2 - box.x1) * (box.y2 - box.y1));
  return inter / area;
}

function applyNms(detections: YoloDetection[], iouThreshold = 0.38): YoloDetection[] {
  const sorted = [...detections].sort((a, b) => b.confidence - a.confidence);
  const kept: YoloDetection[] = [];

  for (const cand of sorted) {
    let suppressed = false;
    for (const prev of kept) {
      // Suppress both classic IoU overlaps AND nested body-part sub-boxes (e.g. head/rump inside full torso)
      if (
        computeIoU(cand.box, prev.box) > iouThreshold ||
        computeContainment(cand.box, prev.box) > 0.58
      ) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) {
      kept.push(cand);
    }
  }
  return kept;
}

export interface YoloAuditorOptions {
  modelUrl?: string;
  /** Optional raw ONNX bytes (useful in Node tests / preloaded offline cache). */
  modelBytes?: Uint8Array;
  ortWasmPath?: string;
  confidenceThreshold?: number;
  iouThreshold?: number;
  roi?: NormalizedBox;
}

/**
 * Real pixel-based Sim-to-Real Vision Auditor powered by ONNX Runtime Web (WebGPU -> WASM fallback)
 * running public/models/yolo11n.onnx directly in the browser (100% offline-capable).
 */
export class YoloOverheadAuditor {
  private readonly modelUrl: string;
  private readonly modelBytes?: Uint8Array;
  private readonly ortWasmPath: string;
  private readonly confidenceThreshold: number;
  private readonly iouThreshold: number;
  private readonly roi: NormalizedBox;

  private session: ort.InferenceSession | null = null;
  private inputName = "images";
  private outputName = "output0";
  private inputWidth = 640;
  private inputHeight = 480;
  private backend: "webgpu" | "wasm" = "wasm";
  private inputBuffer: Float32Array | null = null;
  private initPromise: Promise<void> | null = null;
  private running = false;

  constructor(options: YoloAuditorOptions = {}) {
    this.modelUrl = options.modelUrl ?? "/models/yolo11n.onnx";
    this.modelBytes = options.modelBytes;
    this.ortWasmPath = options.ortWasmPath ?? "/ort/";
    this.confidenceThreshold = options.confidenceThreshold ?? 0.24;
    this.iouThreshold = options.iouThreshold ?? 0.38;
    this.roi = options.roi ?? DEFAULT_PLATFORM_ROI;
  }

  isReady(): boolean {
    return this.session !== null;
  }

  isBusy(): boolean {
    return this.running;
  }

  getInfo(): {
    ready: boolean;
    backend: "webgpu" | "wasm";
    inputWidth: number;
    inputHeight: number;
    modelUrl: string;
  } {
    return {
      ready: this.session !== null,
      backend: this.backend,
      inputWidth: this.inputWidth,
      inputHeight: this.inputHeight,
      modelUrl: this.modelUrl,
    };
  }

  async init(): Promise<void> {
    if (this.session) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const isNode =
        typeof process !== "undefined" &&
        typeof process.versions !== "undefined" &&
        Boolean(process.versions.node);
      const isBrowser = !isNode && typeof self !== "undefined";
      if (isBrowser) {
        // Serve ONNX Runtime WASM binaries locally from /ort/ for 100% offline operation
        ort.env.wasm.wasmPaths = this.ortWasmPath;
        ort.env.wasm.simd = true;
        ort.env.wasm.numThreads =
          self.crossOriginIsolated
            ? Math.min(
                4,
                Math.max(
                  1,
                  typeof navigator !== "undefined" && navigator.hardwareConcurrency
                    ? Math.floor(navigator.hardwareConcurrency / 2)
                    : 2,
                ),
              )
            : 1;
      } else {
        ort.env.wasm.numThreads = 1;
      }

      const hasWebGpu =
        isBrowser &&
        typeof navigator !== "undefined" &&
        "gpu" in navigator &&
        Boolean(navigator.gpu);

      const createWithProvider = async (provider: "webgpu" | "wasm") => {
        const opts: ort.InferenceSession.SessionOptions = {
          executionProviders: [provider],
          graphOptimizationLevel: "all",
        };
        if (this.modelBytes) {
          return ort.InferenceSession.create(this.modelBytes, opts);
        }
        return ort.InferenceSession.create(this.modelUrl, opts);
      };

      if (hasWebGpu) {
        try {
          this.session = await createWithProvider("webgpu");
          this.backend = "webgpu";
        } catch {
          this.session = null;
        }
      }

      if (!this.session) {
        this.session = await createWithProvider("wasm");
        this.backend = "wasm";
      }

      this.inputName = this.session.inputNames[0] ?? "images";
      this.outputName = this.session.outputNames[0] ?? "output0";

      const meta = this.session.inputMetadata as unknown as Array<{
        name: string;
        shape?: Array<number | string>;
      }>;
      const shape = meta?.[0]?.shape;
      if (shape && shape.length === 4) {
        const h = Number(shape[2]);
        const w = Number(shape[3]);
        if (Number.isFinite(h) && h > 0) this.inputHeight = h;
        if (Number.isFinite(w) && w > 0) this.inputWidth = w;
      }

      this.inputBuffer = new Float32Array(3 * this.inputWidth * this.inputHeight);
    })();

    return this.initPromise;
  }

  /**
   * Runs real YOLO11n inference on raw RGBA pixels captured from the 3D OverheadCamera.
   * ZERO 3D coordinates are read or passed here — counts come strictly from pixels.
   */
  async auditFrame(
    rgba: Uint8ClampedArray,
    frameWidth: number,
    frameHeight: number,
    timestampMs: number,
    roiOverride?: NormalizedBox,
  ): Promise<VisionAuditResult> {
    const activeRoi = roiOverride ?? this.roi;
    if (!this.session || !this.inputBuffer) {
      await this.init();
    }
    if (!this.session || !this.inputBuffer) {
      throw new Error("YoloOverheadAuditor session failed to initialize");
    }

    this.running = true;
    const t0 = performance.now();

    try {
      const dstW = this.inputWidth;
      const dstH = this.inputHeight;
      const planeSize = dstW * dstH;
      const buf = this.inputBuffer;

      // Ultralytics aspect-preserving letterbox with gray (114/255) padding
      const scale = Math.min(dstW / frameWidth, dstH / frameHeight);
      const resizedW = Math.round(frameWidth * scale);
      const resizedH = Math.round(frameHeight * scale);
      const padX = Math.floor((dstW - resizedW) / 2);
      const padY = Math.floor((dstH - resizedH) / 2);
      const padVal = 114 / 255;

      buf.fill(padVal);

      for (let y = 0; y < resizedH; y++) {
        const srcY = Math.min(frameHeight - 1, Math.floor(y / scale));
        const dstY = y + padY;
        const rowOffset = dstY * dstW;
        for (let x = 0; x < resizedW; x++) {
          const srcX = Math.min(frameWidth - 1, Math.floor(x / scale));
          const srcIdx = (srcY * frameWidth + srcX) * 4;
          const dstIdx = rowOffset + x + padX;
          buf[dstIdx] = rgba[srcIdx] / 255;
          buf[planeSize + dstIdx] = rgba[srcIdx + 1] / 255;
          buf[planeSize * 2 + dstIdx] = rgba[srcIdx + 2] / 255;
        }
      }

      const inputTensor = new ort.Tensor("float32", buf, [1, 3, dstH, dstW]);
      const outputs = await this.session.run({ [this.inputName]: inputTensor });
      const output = outputs[this.outputName];
      const data = output.data as Float32Array;
      const dims = output.dims; // [1, 84, 8400] for standard Ultralytics YOLO11n 640x640

      const rawCandidates: YoloDetection[] = [];

      if (dims.length === 3) {
        const channels = dims[1];
        const numProposals = dims[2];
        const numClasses = channels - 4;

        for (let i = 0; i < numProposals; i++) {
          let bestClass = -1;
          let bestScore = 0;

          for (let c = 0; c < numClasses; c++) {
            const score = data[(4 + c) * numProposals + i];
            if (score > bestScore) {
              bestScore = score;
              bestClass = c;
            }
          }

          if (bestScore < this.confidenceThreshold) continue;

          const rawCx = data[0 * numProposals + i];
          const rawCy = data[1 * numProposals + i];
          const rawBw = data[2 * numProposals + i];
          const rawBh = data[3 * numProposals + i];

          // Convert to letterbox pixel coords then invert letterbox into normalized [0, 1] original frame coords
          const pxCx = rawCx <= 2 && rawBw <= 2 ? rawCx * dstW : rawCx;
          const pxCy = rawCy <= 2 && rawBh <= 2 ? rawCy * dstH : rawCy;
          const pxBw = rawCx <= 2 && rawBw <= 2 ? rawBw * dstW : rawBw;
          const pxBh = rawCy <= 2 && rawBh <= 2 ? rawBh * dstH : rawBh;

          const x1 = Math.max(0, Math.min(1, (pxCx - pxBw / 2 - padX) / resizedW));
          const y1 = Math.max(0, Math.min(1, (pxCy - pxBh / 2 - padY) / resizedH));
          const x2 = Math.max(0, Math.min(1, (pxCx + pxBw / 2 - padX) / resizedW));
          const y2 = Math.max(0, Math.min(1, (pxCy + pxBh / 2 - padY) / resizedH));

          if (x2 - x1 < 0.04 || y2 - y1 < 0.04) continue;

          const box: NormalizedBox = { x1, y1, x2, y2 };
          const overlap = overlapFractionOfBox(box, activeRoi);
          const overlapsRoi = overlap >= 0.22;
          const fullyInsideRoi = overlap >= 0.48;

          rawCandidates.push({
            classId: bestClass,
            className: COCO_CLASSES[bestClass] ?? `cls_${bestClass}`,
            confidence: bestScore,
            box,
            overlapsRoi,
            fullyInsideRoi,
          });
        }
      }

      const allDetections = applyNms(rawCandidates, this.iouThreshold);
      const livestockDetections = allDetections.filter((d) => {
        if (!BOVINE_CANDIDATE_CLASS_IDS.has(d.classId) || !d.overlapsRoi) return false;
        const bw = d.box.x2 - d.box.x1;
        const bh = d.box.y2 - d.box.y1;
        // Filter out tiny isolated head/ear sub-blobs; a real bovine in the 2.8 m corridor spans >= 14% width & >= 10% height
        return bw >= 0.14 && bh >= 0.1;
      });

      const animalCount = livestockDetections.length;
      const avgConfidence =
        animalCount > 0
          ? livestockDetections.reduce((acc, d) => acc + d.confidence, 0) / animalCount
          : 0;
      const insideRoi =
        animalCount === 1 && livestockDetections[0].fullyInsideRoi;

      const inferenceMs = Math.round((performance.now() - t0) * 10) / 10;

      return {
        detections: livestockDetections,
        allDetections,
        audit: {
          animal_count: animalCount,
          confidence: Math.round(avgConfidence * 1000) / 1000,
          inside_roi: insideRoi,
          timestamp_ms: timestampMs,
        },
        inferenceMs,
        backend: this.backend,
        modelInputWidth: dstW,
        modelInputHeight: dstH,
        roi: activeRoi,
      };
    } finally {
      this.running = false;
    }
  }

  async dispose(): Promise<void> {
    if (this.session) {
      await this.session.release();
      this.session = null;
    }
    this.initPromise = null;
    this.inputBuffer = null;
  }
}

import type { TrackerFrameState } from "./bovine-tracker";

/**
 * Renders the overhead camera frame pixels + minimalist hairline ROI guide + smooth
 * tracked corner-bracket focus HUD (with motion trail, center reticle & persistent Track ID).
 */
export function renderVisionPreview(
  canvas: HTMLCanvasElement,
  rgba: Uint8ClampedArray,
  frameWidth: number,
  frameHeight: number,
  tracked: TrackerFrameState | null,
  roi: NormalizedBox = DEFAULT_PLATFORM_ROI,
): void {
  if (canvas.width !== frameWidth || canvas.height !== frameHeight) {
    canvas.width = frameWidth;
    canvas.height = frameHeight;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const copy = new Uint8ClampedArray(rgba.length);
  copy.set(rgba);
  const imgData = new ImageData(copy, frameWidth, frameHeight);
  ctx.putImageData(imgData, 0, 0);

  // Subtle hairline ROI platform guide
  const rx = roi.x1 * frameWidth;
  const ry = roi.y1 * frameHeight;
  const rw = (roi.x2 - roi.x1) * frameWidth;
  const rh = (roi.y2 - roi.y1) * frameHeight;

  const roiTracks = tracked?.roiTracks ?? [];
  const count = roiTracks.length;
  const roiColor =
    count >= 2
      ? "#ef4444"
      : count === 1 && tracked?.audit.inside_roi
        ? "#22c55e"
        : "rgba(255, 255, 255, 0.5)";

  ctx.save();
  ctx.strokeStyle = roiColor;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 5]);
  ctx.strokeRect(rx, ry, rw, rh);
  ctx.setLineDash([]);

  // Minimalist ROI corner tag
  ctx.fillStyle = "rgba(0, 0, 0, 0.76)";
  ctx.fillRect(rx, ry - 20, 118, 18);
  ctx.fillStyle = count >= 2 ? "#fca5a5" : count === 1 ? "#86efac" : "#e5e5e5";
  ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText("ZONA DE PESAJE", rx + 7, ry - 7);

  // Smooth tracked animal focus HUD (corner brackets + motion trail + center reticle + Track ID)
  for (const tr of roiTracks) {
    const bx = tr.box.x1 * frameWidth;
    const by = tr.box.y1 * frameHeight;
    const bw = (tr.box.x2 - tr.box.x1) * frameWidth;
    const bh = (tr.box.y2 - tr.box.y1) * frameHeight;
    const cxPx = tr.cx * frameWidth;
    const cyPx = tr.cy * frameHeight;
    const corner = Math.min(22, bw * 0.22, bh * 0.22);

    const boxColor =
      count >= 2 ? "#ef4444" : tr.fullyInsideRoi ? "#22c55e" : "#f59e0b";

    // Smooth centroid motion trail showing animal path across the weighing zone
    if (tr.trail.length >= 2) {
      for (let i = 1; i < tr.trail.length; i++) {
        const p0 = tr.trail[i - 1];
        const p1 = tr.trail[i];
        const frac = i / tr.trail.length;
        ctx.strokeStyle = boxColor;
        ctx.globalAlpha = frac * 0.65;
        ctx.lineWidth = 1.5 + frac * 1.5;
        ctx.beginPath();
        ctx.moveTo(p0.x * frameWidth, p0.y * frameHeight);
        ctx.lineTo(p1.x * frameWidth, p1.y * frameHeight);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Subtle translucent fill + outline to accentuate active target focus
    ctx.fillStyle = boxColor;
    ctx.globalAlpha = tr.state === "locked" ? 0.08 : 0.04;
    ctx.fillRect(bx, by, bw, bh);

    ctx.strokeStyle = boxColor;
    ctx.globalAlpha = tr.state === "locked" ? 0.42 : 0.28;
    ctx.lineWidth = 1;
    if (tr.state === "coasting") ctx.setLineDash([4, 4]);
    ctx.strokeRect(bx, by, bw, bh);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // Crisp precision focus brackets
    ctx.strokeStyle = boxColor;
    ctx.lineWidth = 2.75;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(bx, by + corner);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + corner, by);
    // Top-right
    ctx.moveTo(bx + bw - corner, by);
    ctx.lineTo(bx + bw, by);
    ctx.lineTo(bx + bw, by + corner);
    // Bottom-left
    ctx.moveTo(bx, by + bh - corner);
    ctx.lineTo(bx, by + bh);
    ctx.lineTo(bx + corner, by + bh);
    // Bottom-right
    ctx.moveTo(bx + bw - corner, by + bh);
    ctx.lineTo(bx + bw, by + bh);
    ctx.lineTo(bx + bw, by + bh - corner);
    ctx.stroke();

    // Precision center lock reticle (+)
    ctx.strokeStyle = boxColor;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cxPx - 7, cyPx);
    ctx.lineTo(cxPx + 7, cyPx);
    ctx.moveTo(cxPx, cyPx - 7);
    ctx.lineTo(cxPx, cyPx + 7);
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Compact dark monochrome telemetry tag with persistent Track ID
    const label = `#${tr.trackId} · Bovino · ${(tr.confidence * 100).toFixed(0)}%`;
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    const textWidth = ctx.measureText(label).width + 14;
    const labelX = Math.max(4, Math.min(frameWidth - textWidth - 4, bx));
    const labelY = Math.max(22, by - 4);

    ctx.fillStyle = "rgba(0, 0, 0, 0.86)";
    ctx.fillRect(labelX, labelY - 18, textWidth, 18);
    ctx.fillStyle = boxColor;
    ctx.fillRect(labelX, labelY - 18, 3, 18);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, labelX + 8, labelY - 5);
  }

  // Subtle focus status pill in bottom-right corner (offset cleanly left of vertical zoom rail)
  const statusText =
    count >= 2
      ? `MULTI · ${count}`
      : count === 1
        ? `AF LOCK · #${roiTracks[0].trackId}`
        : "SCAN";
  ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
  const sw = ctx.measureText(statusText).width + 14;
  const sx = frameWidth - sw - 42;
  const sy = frameHeight - 24;
  ctx.fillStyle = "rgba(0, 0, 0, 0.78)";
  ctx.fillRect(sx, sy, sw, 18);
  ctx.fillStyle =
    count >= 2 ? "#f87171" : count === 1 ? "#4ade80" : "#a1a1aa";
  ctx.fillText(statusText, sx + 7, sy + 12);

  ctx.restore();
}
