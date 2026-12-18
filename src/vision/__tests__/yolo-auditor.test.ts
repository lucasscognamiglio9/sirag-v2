import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { YoloOverheadAuditor } from "../yolo-auditor";

describe("YoloOverheadAuditor (real ONNX Runtime Web + yolo11n.onnx)", () => {
  it("loads public/models/yolo11n.onnx and runs pixel-level inference returning valid empty audit on blank pasture", async () => {
    const modelPath = path.resolve(process.cwd(), "public/models/yolo11n.onnx");
    const bytes = new Uint8Array(readFileSync(modelPath));

    const auditor = new YoloOverheadAuditor({
      modelBytes: bytes,
      confidenceThreshold: 0.25,
    });

    await auditor.init();
    const info = auditor.getInfo();
    expect(info.ready).toBe(true);
    expect(info.inputWidth).toBe(640);
    expect(info.inputHeight).toBe(640);

    // Create a uniform flat green pasture RGBA frame (640x480) with zero animals
    const rgba = new Uint8ClampedArray(640 * 480 * 4);
    for (let i = 0; i < 640 * 480; i++) {
      rgba[i * 4] = 92;
      rgba[i * 4 + 1] = 136;
      rgba[i * 4 + 2] = 68;
      rgba[i * 4 + 3] = 255;
    }

    const result = await auditor.auditFrame(rgba, 640, 480, 12345);
    expect(result.audit.animal_count).toBe(0);
    expect(result.audit.inside_roi).toBe(false);
    expect(result.audit.timestamp_ms).toBe(12345);
    expect(result.inferenceMs).toBeGreaterThan(0);

    await auditor.dispose();
  });
});
