import {
  YoloOverheadAuditor,
  type NormalizedBox,
  type YoloAuditorOptions,
} from "./yolo-auditor";

type WorkerRequest =
  | { id: number; type: "init"; options: YoloAuditorOptions }
  | {
      id: number;
      type: "audit";
      buffer: ArrayBuffer;
      width: number;
      height: number;
      timestampMs: number;
      roi?: NormalizedBox;
    }
  | { id: number; type: "dispose" };

let auditor: YoloOverheadAuditor | null = null;

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      auditor = new YoloOverheadAuditor(msg.options);
      await auditor.init();
      self.postMessage({ id: msg.id, ok: true, info: auditor.getInfo() });
    } else if (msg.type === "audit") {
      if (!auditor) {
        throw new Error("YOLO worker not initialized");
      }
      const rgba = new Uint8ClampedArray(msg.buffer);
      const result = await auditor.auditFrame(
        rgba,
        msg.width,
        msg.height,
        msg.timestampMs,
        msg.roi,
      );
      self.postMessage({ id: msg.id, ok: true, result });
    } else if (msg.type === "dispose") {
      if (auditor) {
        await auditor.dispose();
        auditor = null;
      }
      self.postMessage({ id: msg.id, ok: true });
    }
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
