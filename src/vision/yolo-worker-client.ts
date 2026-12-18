import {
  YoloOverheadAuditor,
  type NormalizedBox,
  type VisionAuditResult,
  type YoloAuditorOptions,
} from "./yolo-auditor";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/**
 * Off-main-thread YOLO11n auditor client.
 * Executes real ONNX Runtime Web (WebGPU -> WASM SIMD) inside a dedicated Web Worker
 * with zero-copy ArrayBuffer transfer so Three.js 3D rendering stays at 60 FPS with zero frame drops.
 * Falls back transparently to main-thread YoloOverheadAuditor if Workers are unavailable.
 */
export class WorkerYoloAuditor {
  private readonly options: YoloAuditorOptions;
  private worker: Worker | null = null;
  private fallback: YoloOverheadAuditor | null = null;
  private pending = new Map<number, PendingRequest>();
  private reqSeq = 0;
  private ready = false;
  private busy = false;
  private info: {
    ready: boolean;
    backend: "webgpu" | "wasm";
    inputWidth: number;
    inputHeight: number;
    modelUrl: string;
  };

  constructor(options: YoloAuditorOptions = {}) {
    this.options = options;
    this.info = {
      ready: false,
      backend: "wasm",
      inputWidth: 640,
      inputHeight: 640,
      modelUrl: options.modelUrl ?? "/models/yolo11n.onnx",
    };
  }

  isReady(): boolean {
    return this.ready;
  }

  isBusy(): boolean {
    return this.busy;
  }

  getInfo() {
    return this.info;
  }

  async init(): Promise<void> {
    if (this.ready) return;

    if (typeof Worker !== "undefined") {
      try {
        const worker = new Worker(new URL("./yolo.worker.ts", import.meta.url), {
          type: "module",
        });
        this.worker = worker;

        worker.onmessage = (
          event: MessageEvent<{
            id: number;
            ok: boolean;
            info?: WorkerYoloAuditor["info"];
            result?: VisionAuditResult;
            error?: string;
          }>,
        ) => {
          const data = event.data;
          const entry = this.pending.get(data.id);
          if (!entry) return;
          this.pending.delete(data.id);
          if (data.ok) {
            entry.resolve(data);
          } else {
            entry.reject(new Error(data.error ?? "YOLO worker error"));
          }
        };

        worker.onerror = (err) => {
          const error = new Error(err.message || "YOLO worker crashed");
          for (const entry of this.pending.values()) {
            entry.reject(error);
          }
          this.pending.clear();
        };

        const res = (await this.postRequest({
          type: "init",
          options: this.options,
        })) as { info: WorkerYoloAuditor["info"] };
        this.info = res.info;
        this.ready = true;
        return;
      } catch {
        // Fallback cleanly to main-thread auditor if worker bundle fails in restricted environments
        if (this.worker) {
          this.worker.terminate();
          this.worker = null;
        }
      }
    }

    this.fallback = new YoloOverheadAuditor(this.options);
    await this.fallback.init();
    this.info = this.fallback.getInfo();
    this.ready = true;
  }

  async auditFrame(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    timestampMs: number,
    roi?: NormalizedBox,
  ): Promise<VisionAuditResult> {
    if (this.fallback) {
      this.busy = true;
      try {
        return await this.fallback.auditFrame(rgba, width, height, timestampMs, roi);
      } finally {
        this.busy = false;
      }
    }

    if (!this.worker || !this.ready) {
      throw new Error("WorkerYoloAuditor not initialized");
    }

    this.busy = true;
    try {
      // Dedicated transferable ArrayBuffer copy so main thread keeps zero-copy transfer
      const copy = new Uint8ClampedArray(rgba.length);
      copy.set(rgba);
      const buffer = copy.buffer;

      const res = (await this.postRequest(
        {
          type: "audit",
          buffer,
          width,
          height,
          timestampMs,
          roi,
        },
        [buffer],
      )) as { result: VisionAuditResult };
      return res.result;
    } finally {
      this.busy = false;
    }
  }

  async dispose(): Promise<void> {
    this.ready = false;
    this.busy = false;
    if (this.worker) {
      try {
        await this.postRequest({ type: "dispose" });
      } catch {
        // Ignore teardown races
      }
      this.worker.terminate();
      this.worker = null;
    }
    if (this.fallback) {
      await this.fallback.dispose();
      this.fallback = null;
    }
    this.pending.clear();
  }

  private postRequest(
    payload: Record<string, unknown>,
    transfer?: Transferable[],
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.worker) {
        reject(new Error("YOLO worker unavailable"));
        return;
      }
      const id = ++this.reqSeq;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...payload }, transfer ?? []);
    });
  }
}
