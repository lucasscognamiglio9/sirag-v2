import * as THREE from "three";
import {
  DEFAULT_PLATFORM_ROI,
  type NormalizedBox,
} from "@/vision/yolo-auditor";

export interface OverheadFrame {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  timestampMs: number;
  zoom: number;
  roi: NormalizedBox;
}

export const OVERHEAD_ZOOM_MIN = 0.65;
export const OVERHEAD_ZOOM_MAX = 2.4;

/**
 * Virtual IP67 Overhead Mast Camera mounted above the weighing corridor.
 * Renders the REAL 3D Three.js scene into an offscreen WebGLRenderTarget (640x480)
 * and extracts true RGBA pixel data for ONNX YOLO11n inference.
 */
export class OverheadCamera {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly width: number;
  public readonly height: number;

  private readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly rawReadBuffer: Uint8Array;
  private readonly flippedRgba: Uint8ClampedArray;
  private zoomLevel = 1.0;
  private currentRoi: NormalizedBox = { ...DEFAULT_PLATFORM_ROI };

  constructor(width = 640, height = 480) {
    this.width = width;
    this.height = height;

    // Calibrated overhead mast view (~67° pitch, 48° FOV) looking cleanly OVER the foreground
    // corridor rail (y = 1.44, z = +0.64) onto the full 2.80 m platform so cattle silhouettes
    // remain unobstructed for consistent real YOLO11n COCO detection.
    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 60);
    this.camera.position.set(0.05, 3.75, 1.32);
    this.camera.lookAt(0.0, 0.72, 0.0);
    this.camera.updateMatrixWorld();
    this.camera.updateProjectionMatrix();
    this.recomputeProjectedRoi();

    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });

    this.rawReadBuffer = new Uint8Array(width * height * 4);
    this.flippedRgba = new Uint8ClampedArray(width * height * 4);
  }

  public getZoom(): number {
    return this.zoomLevel;
  }

  public setZoom(zoom: number): number {
    const clamped = Math.max(
      OVERHEAD_ZOOM_MIN,
      Math.min(OVERHEAD_ZOOM_MAX, Math.round(zoom * 100) / 100),
    );
    this.zoomLevel = clamped;
    this.camera.zoom = clamped;
    this.camera.updateProjectionMatrix();
    this.recomputeProjectedRoi();
    return clamped;
  }

  public getRoi(): NormalizedBox {
    return this.currentRoi;
  }

  /**
   * Scales the calibrated weighing-zone ROI optically around the camera principal point
   * so the ROI stays physically locked to the 2.80 m steel platform at every zoom level.
   */
  private recomputeProjectedRoi(): void {
    const z = this.zoomLevel;
    const scaleAroundCenter = (v: number) => 0.5 + (v - 0.5) * z;
    const x1 = Math.max(0.02, Math.min(0.46, scaleAroundCenter(DEFAULT_PLATFORM_ROI.x1)));
    const y1 = Math.max(0.04, Math.min(0.46, scaleAroundCenter(DEFAULT_PLATFORM_ROI.y1)));
    const x2 = Math.max(0.54, Math.min(0.98, scaleAroundCenter(DEFAULT_PLATFORM_ROI.x2)));
    const y2 = Math.max(0.54, Math.min(0.96, scaleAroundCenter(DEFAULT_PLATFORM_ROI.y2)));
    this.currentRoi = { x1, y1, x2, y2 };
  }

  captureFrame(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    timestampMs: number,
  ): OverheadFrame {
    const prevTarget = renderer.getRenderTarget();
    const prevColorSpace = renderer.outputColorSpace;

    renderer.setRenderTarget(this.renderTarget);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.clear();
    renderer.render(scene, this.camera);
    renderer.readRenderTargetPixels(
      this.renderTarget,
      0,
      0,
      this.width,
      this.height,
      this.rawReadBuffer,
    );

    renderer.setRenderTarget(prevTarget);
    renderer.outputColorSpace = prevColorSpace;

    // Flip WebGL bottom-to-top rows into standard top-to-bottom ImageData RGBA order
    const rowBytes = this.width * 4;
    for (let y = 0; y < this.height; y++) {
      const srcOffset = (this.height - 1 - y) * rowBytes;
      const dstOffset = y * rowBytes;
      this.flippedRgba.set(
        this.rawReadBuffer.subarray(srcOffset, srcOffset + rowBytes),
        dstOffset,
      );
    }

    return {
      rgba: this.flippedRgba,
      width: this.width,
      height: this.height,
      timestampMs,
      zoom: this.zoomLevel,
      roi: this.currentRoi,
    };
  }

  dispose(): void {
    this.renderTarget.dispose();
  }
}
