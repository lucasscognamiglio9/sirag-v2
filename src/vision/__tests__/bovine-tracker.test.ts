import { describe, expect, it } from "vitest";
import { BovineMotionTracker } from "../bovine-tracker";
import { DEFAULT_PLATFORM_ROI, type VisionAuditResult } from "../yolo-auditor";

function makeYoloResult(
  ts: number,
  boxes: Array<{ x1: number; y1: number; x2: number; y2: number; conf?: number }>,
): VisionAuditResult {
  const detections = boxes.map((b) => ({
    classId: 19,
    className: "cow",
    confidence: b.conf ?? 0.72,
    box: { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 },
    overlapsRoi: true,
    fullyInsideRoi: true,
  }));
  return {
    detections,
    allDetections: detections,
    audit: {
      animal_count: detections.length,
      confidence: detections.length > 0 ? 0.72 : 0,
      inside_roi: detections.length === 1,
      timestamp_ms: ts,
    },
    inferenceMs: 120,
    backend: "wasm",
    modelInputWidth: 640,
    modelInputHeight: 640,
    roi: DEFAULT_PLATFORM_ROI,
  };
}

describe("BovineMotionTracker (Alpha-Beta velocity tracker over real YOLO detections)", () => {
  it("maintains persistent Track ID, smooth velocity prediction, and brief coasting", () => {
    const tracker = new BovineMotionTracker();

    const s1 = tracker.updateFromYolo(
      makeYoloResult(1000, [{ x1: 0.15, y1: 0.3, x2: 0.45, y2: 0.7 }]),
    );
    expect(s1.roiTracks).toHaveLength(1);
    const id = s1.roiTracks[0].trackId;

    // 400 ms later cow shifted +0.10 right
    const s2 = tracker.updateFromYolo(
      makeYoloResult(1400, [{ x1: 0.25, y1: 0.3, x2: 0.55, y2: 0.7 }]),
    );
    expect(s2.roiTracks).toHaveLength(1);
    expect(s2.roiTracks[0].trackId).toBe(id);
    expect(s2.roiTracks[0].vx).toBeGreaterThan(0.05);

    // Mid-frame prediction 150 ms later glides smoothly rightward before next YOLO frame
    const mid = tracker.predict(1550);
    expect(mid.roiTracks).toHaveLength(1);
    expect(mid.roiTracks[0].cx).toBeGreaterThan(s2.roiTracks[0].cx);
    expect(mid.roiTracks[0].state).toBe("locked");

    // Brief single-frame YOLO miss coasts without losing lock, then clears when unloaded
    const coast = tracker.predict(2100);
    expect(coast.roiTracks).toHaveLength(1);
    expect(coast.roiTracks[0].state).toBe("coasting");

    tracker.notifyPlatformUnloaded(2100);
    const cleared = tracker.predict(2150);
    expect(cleared.roiTracks).toHaveLength(0);
    expect(cleared.audit.animal_count).toBe(0);
  });

  it("assigns distinct Track IDs and reports count = 2 for simultaneous animals", () => {
    const tracker = new BovineMotionTracker();
    const s = tracker.updateFromYolo(
      makeYoloResult(1000, [
        { x1: 0.1, y1: 0.3, x2: 0.42, y2: 0.7 },
        { x1: 0.52, y1: 0.3, x2: 0.84, y2: 0.7 },
      ]),
    );

    expect(s.audit.animal_count).toBe(2);
    expect(s.roiTracks).toHaveLength(2);
    expect(s.roiTracks[0].trackId).not.toBe(s.roiTracks[1].trackId);
  });
});
