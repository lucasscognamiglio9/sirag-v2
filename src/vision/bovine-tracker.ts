import type { CameraAuditInput } from "@/core/types";
import {
  DEFAULT_PLATFORM_ROI,
  type NormalizedBox,
  type VisionAuditResult,
  type YoloDetection,
} from "./yolo-auditor";

export interface TrackedBovine {
  trackId: number;
  box: NormalizedBox;
  cx: number;
  cy: number;
  vx: number; // normalized units / sec
  vy: number;
  confidence: number;
  className: string;
  state: "locked" | "coasting";
  overlapsRoi: boolean;
  fullyInsideRoi: boolean;
  hits: number;
  trail: Array<{ x: number; y: number }>;
  lastSeenMs: number;
}

export interface TrackerFrameState {
  tracks: TrackedBovine[];
  roiTracks: TrackedBovine[];
  audit: CameraAuditInput;
  backend: "webgpu" | "wasm";
  inferenceMs: number;
  roi: NormalizedBox;
}

interface InternalTrack {
  trackId: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  confidence: number;
  className: string;
  lastSeenMs: number;
  lastPredictMs: number;
  hits: number;
  trail: Array<{ x: number; y: number }>;
}

function boxToCenter(b: NormalizedBox): { cx: number; cy: number; w: number; h: number } {
  const w = Math.max(0.02, b.x2 - b.x1);
  const h = Math.max(0.02, b.y2 - b.y1);
  return { cx: b.x1 + w * 0.5, cy: b.y1 + h * 0.5, w, h };
}

function centerToBox(cx: number, cy: number, w: number, h: number): NormalizedBox {
  return {
    x1: Math.max(0, Math.min(1, cx - w * 0.5)),
    y1: Math.max(0, Math.min(1, cy - h * 0.5)),
    x2: Math.max(0, Math.min(1, cx + w * 0.5)),
    y2: Math.max(0, Math.min(1, cy + h * 0.5)),
  };
}

function computeIoU(a: NormalizedBox, b: NormalizedBox): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  if (inter <= 0) return 0;
  const areaA = Math.max(1e-6, (a.x2 - a.x1) * (a.y2 - a.y1));
  const areaB = Math.max(1e-6, (b.x2 - b.x1) * (b.y2 - b.y1));
  return inter / (areaA + areaB - inter);
}

function overlapFraction(box: NormalizedBox, roi: NormalizedBox): number {
  const ix1 = Math.max(box.x1, roi.x1);
  const iy1 = Math.max(box.y1, roi.y1);
  const ix2 = Math.min(box.x2, roi.x2);
  const iy2 = Math.min(box.y2, roi.y2);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  const area = Math.max(1e-6, (box.x2 - box.x1) * (box.y2 - box.y1));
  return inter / area;
}

/**
 * Pure vision-only Alpha-Beta / ByteTrack-style bovine motion tracker.
 * Consumes ONLY real YOLO11n pixel detections (zero 3D ground truth):
 *  - Assigns persistent Track IDs (#1, #2, ...) across frames
 *  - Smooths bounding-box position & scale (eliminates frame-to-frame YOLO jitter)
 *  - Estimates normalized horizontal/vertical velocity and predicts smooth box motion
 *    at 18+ FPS between asynchronous YOLO Worker inference updates
 *  - Gracefully coasts across brief single-frame post occlusions (<= 1.05 s) without
 *    flickering focus, while immediately terminating tracks when animals exit frame
 */
export class BovineMotionTracker {
  private roi: NormalizedBox;
  private readonly maxCoastMs: number;
  private readonly maxEdgeCoastMs: number;

  private tracks: InternalTrack[] = [];
  private nextTrackId = 1;
  private lastBackend: "webgpu" | "wasm" = "wasm";
  private lastInferenceMs = 0;

  constructor(options: { roi?: NormalizedBox; maxCoastMs?: number } = {}) {
    this.roi = options.roi ?? DEFAULT_PLATFORM_ROI;
    this.maxCoastMs = options.maxCoastMs ?? 1050;
    this.maxEdgeCoastMs = 420;
  }

  setRoi(roi: NormalizedBox): void {
    this.roi = roi;
  }

  reset(): void {
    this.tracks = [];
  }

  /**
   * Prunes any coasting tracks if the physical load cell bridge reports an empty deck
   * AND no fresh YOLO detection saw an animal recently.
   */
  notifyPlatformUnloaded(nowMs: number): void {
    this.tracks = this.tracks.filter((t) => nowMs - t.lastSeenMs < 260);
  }

  /**
   * Incorporates a fresh real YOLO11n inference result into the active tracks.
   */
  updateFromYolo(result: VisionAuditResult): TrackerFrameState {
    const nowMs = result.audit.timestamp_ms;
    this.lastBackend = result.backend;
    this.lastInferenceMs = result.inferenceMs;

    // 1. Predict all existing tracks forward to the YOLO frame timestamp
    const predictedBoxes = this.tracks.map((tr) => {
      const dtSec = Math.max(0, Math.min(1.2, (nowMs - tr.lastSeenMs) / 1000));
      const damp = Math.exp(-0.9 * dtSec);
      const pcx = Math.max(0.02, Math.min(0.98, tr.cx + tr.vx * dtSec * damp));
      const pcy = Math.max(0.02, Math.min(0.98, tr.cy + tr.vy * dtSec * damp));
      return { tr, pcx, pcy, box: centerToBox(pcx, pcy, tr.w, tr.h) };
    });

    // 2. Greedy best-match association (IoU + centroid proximity) between YOLO detections and active tracks
    const dets: YoloDetection[] = result.detections;
    const candidates: Array<{ trackIdx: number; detIdx: number; score: number }> = [];

    for (let ti = 0; ti < predictedBoxes.length; ti++) {
      const pred = predictedBoxes[ti];
      for (let di = 0; di < dets.length; di++) {
        const det = dets[di];
        const dc = boxToCenter(det.box);
        const iou = computeIoU(pred.box, det.box);
        const dist = Math.hypot(dc.cx - pred.pcx, dc.cy - pred.pcy);
        if (iou >= 0.1 || dist <= 0.28) {
          const score = iou * 2.0 + Math.max(0, 1 - dist / 0.35);
          candidates.push({ trackIdx: ti, detIdx: di, score });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const matchedTracks = new Set<number>();
    const matchedDets = new Set<number>();

    for (const pair of candidates) {
      if (matchedTracks.has(pair.trackIdx) || matchedDets.has(pair.detIdx)) continue;
      matchedTracks.add(pair.trackIdx);
      matchedDets.add(pair.detIdx);

      const pred = predictedBoxes[pair.trackIdx];
      const tr = pred.tr;
      const det = dets[pair.detIdx];
      const dc = boxToCenter(det.box);
      const dtSec = Math.max(0.05, Math.min(1.5, (nowMs - tr.lastSeenMs) / 1000));

      // Measured displacement relative to predicted position (Alpha-Beta filter)
      const residX = dc.cx - pred.pcx;
      const residY = dc.cy - pred.pcy;
      const alpha = 0.58; // responsive lock without box jitter
      const beta = 0.34;
      const sizeAlpha = 0.34;

      tr.cx = Math.max(0.02, Math.min(0.98, pred.pcx + alpha * residX));
      tr.cy = Math.max(0.02, Math.min(0.98, pred.pcy + alpha * residY));
      tr.w = tr.w * (1 - sizeAlpha) + dc.w * sizeAlpha;
      tr.h = tr.h * (1 - sizeAlpha) + dc.h * sizeAlpha;

      const rawVx = tr.vx + (beta * residX) / dtSec;
      const rawVy = tr.vy + (beta * residY) / dtSec;
      tr.vx = Math.max(-0.42, Math.min(0.42, rawVx));
      tr.vy = Math.max(-0.22, Math.min(0.22, rawVy));

      tr.confidence = tr.confidence * 0.45 + det.confidence * 0.55;
      tr.className = det.className;
      tr.lastSeenMs = nowMs;
      tr.lastPredictMs = nowMs;
      tr.hits += 1;
      this.pushTrailPoint(tr, tr.cx, tr.cy);
    }

    // 3. Spawn new persistent tracks for unmatched real YOLO detections
    for (let di = 0; di < dets.length; di++) {
      if (matchedDets.has(di)) continue;
      const det = dets[di];
      const dc = boxToCenter(det.box);
      const tr: InternalTrack = {
        trackId: this.nextTrackId++,
        cx: dc.cx,
        cy: dc.cy,
        w: dc.w,
        h: dc.h,
        // Gentle initial prior velocity aligned with corridor direction (refined on 2nd frame)
        vx: 0.08,
        vy: 0,
        confidence: det.confidence,
        className: det.className,
        lastSeenMs: nowMs,
        lastPredictMs: nowMs,
        hits: 1,
        trail: [{ x: dc.cx, y: dc.cy }],
      };
      this.tracks.push(tr);
    }

    this.pruneExpired(nowMs);
    return this.predict(nowMs);
  }

  /**
   * Predicts smooth tracked bounding boxes at any high-frequency preview timestamp
   * (e.g., 18 FPS) between asynchronous YOLO inference updates.
   */
  predict(nowMs: number): TrackerFrameState {
    this.pruneExpired(nowMs);

    const outTracks: TrackedBovine[] = [];

    for (const tr of this.tracks) {
      const ageMs = Math.max(0, nowMs - tr.lastSeenMs);
      const dtSec = Math.min(1.1, ageMs / 1000);
      // Gentle velocity damping during brief coasting so box glides smoothly without overshooting
      const damp = Math.exp(-1.15 * dtSec);
      const pcx = Math.max(0.02, Math.min(0.98, tr.cx + tr.vx * dtSec * damp));
      const pcy = Math.max(0.02, Math.min(0.98, tr.cy + tr.vy * dtSec * damp));
      const box = centerToBox(pcx, pcy, tr.w, tr.h);
      const ov = overlapFraction(box, this.roi);
      const overlapsRoi = ov >= 0.22;
      const fullyInsideRoi = ov >= 0.46;

      // Append smooth intermediate trail points for silk-smooth trajectory rendering
      if (nowMs - tr.lastPredictMs >= 75) {
        tr.lastPredictMs = nowMs;
        this.pushTrailPoint(tr, pcx, pcy);
      }

      outTracks.push({
        trackId: tr.trackId,
        box,
        cx: pcx,
        cy: pcy,
        vx: tr.vx,
        vy: tr.vy,
        confidence: tr.confidence,
        className: tr.className,
        state: ageMs <= 520 ? "locked" : "coasting",
        overlapsRoi,
        fullyInsideRoi,
        hits: tr.hits,
        trail: tr.trail,
        lastSeenMs: tr.lastSeenMs,
      });
    }

    const roiTracks = outTracks.filter((t) => t.overlapsRoi);
    const count = roiTracks.length;
    const avgConf =
      count > 0
        ? roiTracks.reduce((acc, t) => acc + t.confidence, 0) / count
        : 0;
    const insideRoi = count === 1 && roiTracks[0].fullyInsideRoi;

    return {
      tracks: outTracks,
      roiTracks,
      audit: {
        animal_count: count,
        confidence: Math.round(avgConf * 1000) / 1000,
        inside_roi: insideRoi,
        timestamp_ms: nowMs,
      },
      backend: this.lastBackend,
      inferenceMs: this.lastInferenceMs,
      roi: this.roi,
    };
  }

  private pushTrailPoint(tr: InternalTrack, x: number, y: number): void {
    const last = tr.trail[tr.trail.length - 1];
    if (last && Math.hypot(last.x - x, last.y - y) < 0.008) return;
    tr.trail.push({ x, y });
    if (tr.trail.length > 22) {
      tr.trail.shift();
    }
  }

  private pruneExpired(nowMs: number): void {
    this.tracks = this.tracks.filter((tr) => {
      const ageMs = nowMs - tr.lastSeenMs;
      if (ageMs < 0) return true; // timeline scrubbed backward
      const dtSec = Math.min(1.2, ageMs / 1000);
      const pcx = tr.cx + tr.vx * dtSec;
      const nearExitEdge = pcx < 0.06 || pcx > 0.94;
      const limit = nearExitEdge ? this.maxEdgeCoastMs : this.maxCoastMs;
      return ageMs <= limit;
    });
  }
}
