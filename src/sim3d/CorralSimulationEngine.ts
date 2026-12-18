import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  computeFourCellFrame,
  createSeededRng,
  SAMPLE_INTERVAL_MS,
} from "@/core/loadcell-filter";
import type { FourCellSample } from "@/core/types";
import {
  createCowMesh,
  preloadCowGeometry,
  type CowCoatVariant,
  type CowMeshInstance,
} from "./CowMesh";
import {
  buildSiragHardwareRig,
  PLATFORM_HALF_LEN,
  PLATFORM_HALF_WIDTH,
  PLATFORM_TOP_Y,
  type BuiltHardwareRig,
} from "./HardwareBuilder";
import { OverheadCamera, type OverheadFrame } from "./OverheadCamera";
import {
  buildDaylightSkyAndEnvironment,
  createConcretePBR,
  createInstancedWindGrass,
  createPastureGroundPBR,
  createWaterShaderMaterial,
  type PBRMapSet,
} from "./ShadersAndTextures";

export type CameraPreset = "perspective" | "overhead" | "hardware" | "side";
export type CrossingScenario = "single" | "double" | "unstable" | "no_rfid";

export interface HardwareHighlightInfo {
  id: string;
  label: string;
  spec: string;
  role: string;
  color: string;
}

export const HARDWARE_COMPONENTS: HardwareHighlightInfo[] = [
  {
    id: "load_cells",
    label: "4 × Celdas 1.000 kg (Zemic H8C)",
    spec: "Puente Wheatstone · HX711 @ 20 Hz",
    role: "Celdas de corte de acero inoxidable bajo plataforma única rígida.",
    color: "#f59e0b",
  },
  {
    id: "rfid_antenna",
    label: "Antena RFID 134,2 kHz",
    spec: "ISO 11784/5 (SNIG)",
    role: "Panel lector lateral con lectura automática de caravana electrónica.",
    color: "#22c55e",
  },
  {
    id: "esp32",
    label: "ESP32-S3",
    spec: "Adquisición determinista 20 Hz",
    role: "Muestrea las 4 celdas + RFID y activa la visión cenital al superar 80 kg.",
    color: "#38bdf8",
  },
  {
    id: "luckfox",
    label: "Luckfox Pico Ultra W",
    spec: "RV1106G3 · NPU 1 TOPS · Wi-Fi 6",
    role: "Ejecuta YOLO cenital con ~1,5 W para validar 1 solo animal en zona.",
    color: "#a855f7",
  },
  {
    id: "solar_power",
    label: "Solar 200W + MPPT + 12V",
    spec: "Monocristalino · 65–100 Ah",
    role: "Autonomía total en campo sin tendido eléctrico.",
    color: "#eab308",
  },
];

export interface TimelineState {
  currentIndex: number;
  maxIndex: number;
  currentTimeMs: number;
  maxTimeMs: number;
  isLive: boolean;
  activeCowCount: number;
}

export interface CorralEngineCallbacks {
  onTelemetrySample?: (payload: {
    sample: FourCellSample;
    rfidInRange: string | null;
    simTimeMs: number;
  }) => void;
  onOverheadFrame?: (frame: OverheadFrame) => void;
  onTimelineChange?: (timeline: TimelineState) => void;
  onSceneStatus?: (status: {
    activeEntities: number;
    xRayMode: boolean;
    autoMode: boolean;
    rfidPulseActive: boolean;
    gateOpenRatio: number;
  }) => void;
}

interface CowSnapshot {
  id: string;
  rfid: string | null;
  weightKg: number;
  variant: CowCoatVariant;
  seed: number;
  x: number;
  z: number;
  rotY: number;
  groundY: number;
  exitDriftZ: number;
  speedMs: number;
  gaitPhase: number;
  moveAmount: number;
  wanderTargetX: number;
  wanderTargetZ: number;
  wanderPauseSec: number;
  phase: "approach" | "crossing" | "exiting" | "grazing";
}

interface SimSnapshot {
  simTimeMs: number;
  cows: CowSnapshot[];
  entryGateOpenRatio: number;
  exitGateOpenRatio: number;
  entryInterlockLocked: boolean;
  currentLoadKg: number;
  sample: FourCellSample;
  rfidInRange: string | null;
}

interface ActiveCow {
  id: string;
  rfid: string | null;
  weightKg: number;
  variant: CowCoatVariant;
  seed: number;
  mesh: CowMeshInstance;
  x: number;
  z: number;
  exitDriftZ: number;
  speedMs: number;
  gaitPhase: number;
  moveAmount: number;
  wanderTargetX: number;
  wanderTargetZ: number;
  wanderPauseSec: number;
  phase: "approach" | "crossing" | "exiting" | "grazing";
}

export class CorralSimulationEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: CorralEngineCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly mainCamera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly overheadCamera: OverheadCamera;
  private readonly resizeObserver: ResizeObserver;
  private readonly envRT: THREE.WebGLRenderTarget;
  private readonly sunDirection: THREE.Vector3;
  private readonly hardware: BuiltHardwareRig;

  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];
  private readonly trackedPbrSets: PBRMapSet[] = [];
  private readonly customDisposables: Array<() => void> = [];

  private grassUniforms: { uTime: { value: number } } | null = null;
  private waterUniforms: { uTime: { value: number } } | null = null;
  private entryGateLeft!: THREE.Group;
  private entryGateRight!: THREE.Group;
  private exitGateLeft!: THREE.Group;
  private exitGateRight!: THREE.Group;

  private preloadedCowGeo: THREE.BufferGeometry | null = null;
  private cows: ActiveCow[] = [];
  private cowMeshPool = new Map<string, CowMeshInstance>();
  private history: SimSnapshot[] = [];
  private timelineIndex = 0;
  private readonly maxHistoryFrames = 1200; // 60 seconds @ 20 Hz
  private timelineNotifyAccumMs = 0;

  private xRayMode = false;
  private autoMode = true;
  private paused = false;
  private disposed = false;
  private rafId: number | null = null;
  private lastPerfMs = 0;
  private simTimeMs = 0;
  private telemetryAccumMs = 0;
  private visionAccumMs = 0;
  private autoSpawnCooldownSec = 0.8;
  private cowCounter = 0;
  private entryGateOpenRatio = 0;
  private exitGateOpenRatio = 0;
  private entryInterlockLocked = false;
  private interlockCooldownSec = 0;
  private rfidPulseActive = false;
  private currentLoadKg = 0;
  private readonly rng = createSeededRng(202607);

  private cameraLerpTargetPos: THREE.Vector3 | null = null;
  private cameraLerpTargetLook: THREE.Vector3 | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: CorralEngineCallbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd6e6f4);
    this.scene.fog = new THREE.Fog(0xd6e6f4, 34, 96);

    const { skyMesh, sunDirection, envRenderTarget } = buildDaylightSkyAndEnvironment(
      this.renderer,
      this.scene,
    );
    this.sunDirection = sunDirection;
    this.envRT = envRenderTarget;
    this.customDisposables.push(() => {
      skyMesh.geometry.dispose();
      (skyMesh.material as THREE.Material).dispose();
    });

    const width = Math.max(1, canvas.clientWidth || 960);
    const height = Math.max(1, canvas.clientHeight || 540);
    this.renderer.setSize(width, height, false);

    this.mainCamera = new THREE.PerspectiveCamera(40, width / height, 0.1, 220);
    this.mainCamera.position.set(-5.8, 3.65, 7.2);

    this.controls = new OrbitControls(this.mainCamera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxPolarAngle = Math.PI * 0.482;
    this.controls.minDistance = 1.6;
    this.controls.maxDistance = 32;
    this.controls.target.set(0.0, 1.35, -0.1);
    this.controls.update();

    this.controls.addEventListener("start", () => {
      this.cameraLerpTargetPos = null;
      this.cameraLerpTargetLook = null;
    });

    this.overheadCamera = new OverheadCamera(640, 480);

    this.setupLights();
    this.buildEnvironment();
    this.hardware = buildSiragHardwareRig(this.scene);
    this.buildPassThroughCorridorAndFences();

    // Preload real 5,804-triangle anatomical cow mesh
    void preloadCowGeometry()
      .then((geo) => {
        if (!this.disposed) this.preloadedCowGeo = geo;
      })
      .catch(() => {});

    this.resizeObserver = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) {
      this.resizeObserver.observe(canvas.parentElement);
    }

    this.lastPerfMs = performance.now();
    this.startLoop();
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.trackedGeometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.trackedMaterials.push(m);
    return m;
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xf4f9ff, 0x628b45, 1.35);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfffaf0, 2.25);
    sun.position.copy(this.sunDirection).multiplyScalar(22);
    sun.castShadow = true;
    const shadowSize =
      typeof window !== "undefined" && window.innerWidth < 900 ? 1024 : 1536;
    sun.shadow.mapSize.set(shadowSize, shadowSize);
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 48;
    sun.shadow.camera.left = -11;
    sun.shadow.camera.right = 11;
    sun.shadow.camera.top = 11;
    sun.shadow.camera.bottom = -11;
    sun.shadow.bias = -0.00035;
    sun.shadow.normalBias = 0.018;
    this.scene.add(sun);

    const bounce = new THREE.DirectionalLight(0xdbeafe, 0.58);
    bounce.position.set(-9, 7, -7);
    this.scene.add(bounce);
  }

  private buildEnvironment(): void {
    // Wide open Uruguayan estancia pasture (220 m × 220 m)
    const pasturePbr = createPastureGroundPBR();
    pasturePbr.map.repeat.set(28, 28);
    pasturePbr.bumpMap.repeat.set(28, 28);
    pasturePbr.roughnessMap.repeat.set(28, 28);
    this.trackedPbrSets.push(pasturePbr);

    const ground = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(220, 220)),
      this.trackMat(
        new THREE.MeshStandardMaterial({
          map: pasturePbr.map,
          bumpMap: pasturePbr.bumpMap,
          bumpScale: 0.035,
          roughnessMap: pasturePbr.roughnessMap,
          roughness: 0.96,
          metalness: 0.0,
        }),
      ),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const grass = createInstancedWindGrass(this.sunDirection);
    this.grassUniforms = grass.uniforms;
    this.scene.add(grass.mesh);
    this.customDisposables.push(grass.dispose);

    // Continuous natural cattle earth trail crossing from Pasture A (-X) through the pass into open Pasture B (+X)
    const trailMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x7b6c56,
        bumpMap: pasturePbr.bumpMap,
        bumpScale: 0.03,
        roughness: 0.96,
      }),
    );
    const trail = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(34, 1.9)),
      trailMat,
    );
    trail.rotation.x = -Math.PI / 2;
    trail.position.set(0, 0.006, 0);
    trail.receiveShadow = true;
    this.scene.add(trail);

    // Compact modular poured-concrete pad strictly under the 7.4 m weighing pass (no trough pad)
    const concretePbr = createConcretePBR();
    concretePbr.map.repeat.set(3.0, 1.0);
    concretePbr.bumpMap.repeat.set(3.0, 1.0);
    concretePbr.roughnessMap.repeat.set(3.0, 1.0);
    this.trackedPbrSets.push(concretePbr);
    const slab = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(7.4, 0.055, 2.35)),
      this.trackMat(
        new THREE.MeshStandardMaterial({
          map: concretePbr.map,
          bumpMap: concretePbr.bumpMap,
          bumpScale: 0.018,
          roughnessMap: concretePbr.roughnessMap,
          roughness: 0.9,
          metalness: 0.04,
        }),
      ),
    );
    slab.position.set(0, 0.012, 0);
    slab.receiveShadow = true;
    this.scene.add(slab);
  }

  private buildPassThroughCorridorAndFences(): void {
    const steelMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xcbd2da, roughness: 0.3, metalness: 0.86 }),
    );
    const charcoalSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x1d2229, roughness: 0.38, metalness: 0.78 }),
    );

    const postGeo = this.trackGeo(new THREE.CylinderGeometry(0.038, 0.038, 1.56, 16));
    const capGeo = this.trackGeo(new THREE.CylinderGeometry(0.042, 0.042, 0.02, 16));
    const basePlateGeo = this.trackGeo(new THREE.BoxGeometry(0.16, 0.022, 0.16));
    const boltGeo = this.trackGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.028, 8));
    const railGeo = this.trackGeo(new THREE.CylinderGeometry(0.023, 0.023, 6.8, 14));
    railGeo.rotateZ(Math.PI / 2);

    // Modular 6.8 m pass-through steel tunnel (-3.4 m to +3.4 m) framing the 2.80 m commercial platform
    const postXs = [-3.4, -2.18, -0.68, 0.68, 2.18, 3.4];
    const railYs = [0.42, 0.76, 1.1, 1.44];

    for (const side of [-1, 1]) {
      const z = side * 0.64;

      for (const px of postXs) {
        const post = new THREE.Mesh(postGeo, charcoalSteelMat);
        post.position.set(px, 0.82, z);
        post.castShadow = true;
        this.scene.add(post);

        const cap = new THREE.Mesh(capGeo, steelMat);
        cap.position.set(px, 1.61, z);
        this.scene.add(cap);

        const plate = new THREE.Mesh(basePlateGeo, charcoalSteelMat);
        plate.position.set(px, 0.05, z);
        this.scene.add(plate);

        for (const bx of [-0.055, 0.055]) {
          for (const bz of [-0.055, 0.055]) {
            const bolt = new THREE.Mesh(boltGeo, steelMat);
            bolt.position.set(px + bx, 0.062, z + bz);
            this.scene.add(bolt);
          }
        }
      }

      for (const ry of railYs) {
        const rail = new THREE.Mesh(railGeo, steelMat);
        rail.position.set(0, ry, z);
        rail.castShadow = true;
        this.scene.add(rail);
      }

      // Flared V-funnel entry wings (2.45 m angled outward on Pasture A side) guiding cattle cleanly into single file
      const wingLen = 2.45;
      const wingAngle = side * 0.46;
      const wingMidX = -3.4 - (Math.cos(wingAngle) * wingLen) / 2;
      const wingMidZ = z + side * (Math.sin(Math.abs(wingAngle)) * wingLen) / 2;
      const wingEndX = -3.4 - Math.cos(wingAngle) * wingLen;
      const wingEndZ = z + side * Math.sin(Math.abs(wingAngle)) * wingLen;

      const wingPost = new THREE.Mesh(postGeo, charcoalSteelMat);
      wingPost.position.set(wingEndX, 0.8, wingEndZ);
      wingPost.castShadow = true;
      this.scene.add(wingPost);

      const wingRailGeo = this.trackGeo(new THREE.CylinderGeometry(0.022, 0.022, wingLen, 12));
      wingRailGeo.rotateZ(Math.PI / 2);
      for (const ry of railYs) {
        const wRail = new THREE.Mesh(wingRailGeo, steelMat);
        wRail.position.set(wingMidX, ry, wingMidZ);
        wRail.rotation.y = wingAngle;
        wRail.castShadow = true;
        this.scene.add(wRail);
      }
    }

    // Authentic 7-wire Uruguayan paddock dividing fence stretching ±46 m along Z at x = 0
    // (Separates Pasture A on -X from Pasture B on +X; terminates cleanly into the S.I.R.A.G. module)
    const woodPostMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x67523e, roughness: 0.92 }),
    );
    const picketMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x7c6752, roughness: 0.9 }),
    );
    const fenceWireMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xa6b0bc, roughness: 0.4, metalness: 0.75 }),
    );

    const mainWoodPostGeo = this.trackGeo(new THREE.CylinderGeometry(0.068, 0.078, 1.48, 10));
    const picketGeo = this.trackGeo(new THREE.BoxGeometry(0.038, 1.32, 0.038));
    const wireHeights = [0.24, 0.42, 0.60, 0.78, 0.96, 1.15, 1.34]; // 7-hilo ganadero real

    const buildWireFenceRun = (
      x1: number,
      z1: number,
      x2: number,
      z2: number,
      postStep: number,
    ) => {
      const dx = x2 - x1;
      const dz = z2 - z1;
      const length = Math.hypot(dx, dz);
      const angleY = Math.atan2(dx, dz);
      const numPosts = Math.max(1, Math.round(length / postStep));

      // Heavy hardwood strainer/line posts + intermediate droppers (varillas/piques)
      for (let i = 0; i <= numPosts; i++) {
        const frac = i / numPosts;
        const px = x1 + dx * frac;
        const pz = z1 + dz * frac;
        const post = new THREE.Mesh(mainWoodPostGeo, woodPostMat);
        post.position.set(px, 0.72, pz);
        post.castShadow = true;
        this.scene.add(post);

        if (i < numPosts) {
          for (const sub of [0.33, 0.67]) {
            const sf = (i + sub) / numPosts;
            const picket = new THREE.Mesh(picketGeo, picketMat);
            picket.position.set(x1 + dx * sf, 0.66, z1 + dz * sf);
            picket.rotation.y = angleY;
            this.scene.add(picket);
          }
        }
      }

      // 7 taut galvanized wire strands
      const wireGeo = this.trackGeo(new THREE.CylinderGeometry(0.0055, 0.0055, length, 6));
      wireGeo.rotateX(Math.PI / 2);
      for (const wy of wireHeights) {
        const strand = new THREE.Mesh(wireGeo, fenceWireMat);
        strand.position.set((x1 + x2) / 2, wy, (z1 + z2) / 2);
        strand.rotation.y = angleY;
        this.scene.add(strand);
      }
    };

    // Main dividing fence between Potrero A (-X) and Potrero B (+X), starting cleanly outside concrete pad
    buildWireFenceRun(0, -1.7, 0, -48, 4.8);
    buildWireFenceRun(0, 1.28, 0, 48, 4.8);

    // Distant perimeter paddock boundary fences giving true large-scale ranch depth
    buildWireFenceRun(-48, -28, 48, -28, 6.0);
    buildWireFenceRun(-48, 28, 48, 28, 6.0);
    buildWireFenceRun(-48, -28, -48, 28, 6.0);
    buildWireFenceRun(48, -28, 48, 28, 6.0);

    // Dual one-way spring-loaded gates (tranqueras unidireccionales):
    // 1. Entry gate (x = -2.02) right before the weighing ramp -> enforces single-file entry & prevents backing out
    // 2. Exit gate (x = +2.02) right after the weighing ramp -> enforces one-way flow into open Pasture B
    const gateArmGeo = this.trackGeo(new THREE.CylinderGeometry(0.02, 0.02, 0.68, 12));
    gateArmGeo.rotateZ(Math.PI / 2);
    const gateStileGeo = this.trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.72, 10));
    const gateHingeGeo = this.trackGeo(new THREE.CylinderGeometry(0.032, 0.032, 0.96, 12));
    const gateSpringGeo = this.trackGeo(new THREE.CylinderGeometry(0.044, 0.044, 0.14, 12));

    const makeGateLeaf = (xPos: number, side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(xPos, 0, side * 0.6);

      for (const y of [0.58, 0.92, 1.24]) {
        const bar = new THREE.Mesh(gateArmGeo, steelMat);
        bar.position.set(0.26, y, side * -0.25);
        bar.rotation.y = side * 0.78;
        bar.castShadow = true;
        pivot.add(bar);
      }

      const tipStile = new THREE.Mesh(gateStileGeo, steelMat);
      tipStile.position.set(0.49, 0.91, side * -0.48);
      tipStile.castShadow = true;
      pivot.add(tipStile);

      const hinge = new THREE.Mesh(gateHingeGeo, charcoalSteelMat);
      hinge.position.set(0, 0.92, 0);
      pivot.add(hinge);

      const spring = new THREE.Mesh(gateSpringGeo, steelMat);
      spring.position.set(0, 0.56, 0);
      pivot.add(spring);

      this.scene.add(pivot);
      return pivot;
    };

    this.entryGateLeft = makeGateLeaf(-2.18, -1);
    this.entryGateRight = makeGateLeaf(-2.18, 1);
    this.exitGateLeft = makeGateLeaf(2.18, -1);
    this.exitGateRight = makeGateLeaf(2.18, 1);

    // Distant ranch water trough far out in open Pasture B (x = +17.5 m, z = -2.2 m)
    // Cattle exit the weighing station freely into the big paddock and stroll out toward it
    const troughGroup = new THREE.Group();
    troughGroup.position.set(17.5, 0, -2.2);

    const troughPad = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(2.6, 0.04, 4.6)),
      this.trackMat(new THREE.MeshStandardMaterial({ color: 0x9fa3a8, roughness: 0.9 })),
    );
    troughPad.position.set(0, 0.01, 0);
    troughPad.receiveShadow = true;
    troughGroup.add(troughPad);

    const troughOuter = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(1.4, 0.68, 3.4)),
      steelMat,
    );
    troughOuter.position.set(0, 0.36, 0);
    troughOuter.castShadow = true;
    troughOuter.receiveShadow = true;
    troughGroup.add(troughOuter);

    const troughRim = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(1.26, 0.06, 3.24)),
      charcoalSteelMat,
    );
    troughRim.position.set(0, 0.7, 0);
    troughGroup.add(troughRim);

    const waterShader = createWaterShaderMaterial(this.sunDirection);
    this.waterUniforms = waterShader.uniforms;
    const waterMesh = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(1.2, 3.16)),
      this.trackMat(waterShader.material),
    );
    waterMesh.rotation.x = -Math.PI / 2;
    waterMesh.position.set(0, 0.732, 0);
    troughGroup.add(waterMesh);

    const valveBox = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.28, 0.22, 0.38)),
      charcoalSteelMat,
    );
    valveBox.position.set(0.48, 0.8, 1.45);
    troughGroup.add(valveBox);

    this.scene.add(troughGroup);
  }

  public setOverheadZoom(zoom: number): number {
    const applied = this.overheadCamera.setZoom(zoom);
    this.captureOverheadNow();
    return applied;
  }

  public getOverheadZoom(): number {
    return this.overheadCamera.getZoom();
  }

  public setCameraLedStatus(mode: "idle" | "active" | "ok" | "reject"): void {
    const color =
      mode === "ok"
        ? 0x22c55e
        : mode === "reject"
          ? 0xef4444
          : mode === "active"
            ? 0xf59e0b
            : 0xe2e8f0;
    this.hardware.cameraLedMat.color.setHex(color);
    this.hardware.cameraLedMat.emissive.setHex(color);
  }

  public setXRayMode(enabled: boolean): void {
    this.xRayMode = enabled;
    this.applyXRayVisuals(enabled);
    this.emitSceneStatus();
  }

  private applyXRayVisuals(enabled: boolean): void {
    const h = this.hardware;
    h.platformDeckMat.transparent = enabled;
    h.platformDeckMat.opacity = enabled ? 0.16 : 1.0;
    h.platformDeckMat.depthWrite = !enabled;
    h.platformDeckMat.needsUpdate = true;

    h.cabinetShellMat.transparent = enabled;
    h.cabinetShellMat.opacity = enabled ? 0.14 : 1.0;
    h.cabinetShellMat.depthWrite = !enabled;
    h.cabinetShellMat.needsUpdate = true;

    h.cabinetDoorMat.transparent = enabled;
    h.cabinetDoorMat.opacity = enabled ? 0.08 : 1.0;
    h.cabinetDoorMat.depthWrite = !enabled;
    h.cabinetDoorMat.needsUpdate = true;

    h.cabinetPlateMesh.visible = !enabled;
    h.rfidCoilMesh.visible = enabled;
    h.xRayWireframeGroup.visible = enabled;

    for (const mat of h.loadCellMats) {
      mat.emissiveIntensity = enabled ? 0.65 : 0.06;
    }
  }

  public setAutoMode(enabled: boolean): void {
    this.autoMode = enabled;
    this.emitSceneStatus();
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    this.emitSceneStatus();
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public hasActiveCows(): boolean {
    return this.cows.length > 0;
  }

  public setCameraPreset(preset: CameraPreset): void {
    if (preset === "perspective") {
      this.cameraLerpTargetPos = new THREE.Vector3(-5.8, 3.65, 7.2);
      this.cameraLerpTargetLook = new THREE.Vector3(0.0, 1.35, -0.1);
    } else if (preset === "overhead") {
      this.cameraLerpTargetPos = new THREE.Vector3(0.1, 6.2, 3.4);
      this.cameraLerpTargetLook = new THREE.Vector3(0.0, 0.6, 0.0);
    } else if (preset === "hardware") {
      this.cameraLerpTargetPos = new THREE.Vector3(-1.85, 1.38, 2.25);
      this.cameraLerpTargetLook = new THREE.Vector3(-0.22, 0.72, -0.35);
    } else if (preset === "side") {
      this.cameraLerpTargetPos = new THREE.Vector3(0.0, 1.75, 6.8);
      this.cameraLerpTargetLook = new THREE.Vector3(0.0, 1.0, 0.0);
    }
  }

  public addCow(): number {
    // If scrubbed into the past, truncate future branch so the newly added cow lives from here forward
    if (this.history.length > 0 && this.timelineIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.timelineIndex + 1);
    }

    const variants: CowCoatVariant[] = ["holstein", "hereford", "holstein", "angus"];
    this.cowCounter += 1;
    const variant = variants[this.cowCounter % variants.length];
    const seed = 1000 + this.cowCounter * 37;
    const id = `cow_${this.cowCounter}`;
    const rfid = `858000104${String(5900 + ((this.cowCounter % 100) + 1)).padStart(4, "0")}`;

    // Place new cow cleanly in single-file queue behind the rearmost approaching cow (zero clipping)
    const queueCows = this.cows.filter(
      (c) => c.phase === "approach" || c.phase === "crossing",
    );
    const rearMostQueueX =
      queueCows.length > 0 ? Math.min(...queueCows.map((c) => c.x)) : Infinity;
    const startX = Number.isFinite(rearMostQueueX)
      ? Math.min(-5.6, rearMostQueueX - 2.68)
      : -5.6;
    const zOffset = this.cowCounter % 2 === 0 ? -0.04 : 0.04;

    const mesh = this.getOrCreateCowMesh(id, variant, seed, true);
    mesh.group.visible = true;
    mesh.group.position.set(startX, 0.04, zOffset);
    mesh.group.rotation.y = 0;

    this.cows.push({
      id,
      rfid,
      weightKg: Math.round(385 + this.rng() * 125),
      variant,
      seed,
      mesh,
      x: startX,
      z: zOffset,
      exitDriftZ: (this.rng() - 0.5) * 0.65,
      speedMs: 0.73 + this.rng() * 0.07,
      gaitPhase: this.rng() * Math.PI * 2,
      moveAmount: 1,
      wanderTargetX: 15.2 + (this.rng() - 0.5) * 3.5,
      wanderTargetZ: -2.2 + (this.rng() - 0.5) * 4.5,
      wanderPauseSec: 0,
      phase: "approach",
    });

    this.emitSceneStatus();
    this.emitTimelineState();
    return this.cows.length;
  }

  public removeCow(): number {
    if (this.cows.length === 0) return 0;
    if (this.history.length > 0 && this.timelineIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.timelineIndex + 1);
    }
    const removed = this.cows.pop();
    if (removed) {
      removed.mesh.group.visible = false;
    }
    this.emitSceneStatus();
    this.emitTimelineState();
    return this.cows.length;
  }

  public getActiveCowCount(): number {
    return this.cows.length;
  }

  /**
   * Scrubs smoothly backward into recorded history OR advances forward into the future
   * by simulating deterministic 20 Hz steps on demand.
   */
  public seekTimeline(targetIndex: number): void {
    if (this.history.length === 0) return;

    const clampedMin = Math.max(0, Math.round(targetIndex));

    if (clampedMin < this.history.length) {
      this.timelineIndex = clampedMin;
      this.applySnapshot(this.history[clampedMin]);
      this.emitTimelineState();
      return;
    }

    // Advance forward into the future cleanly (capped per drag tick for 60fps smoothness)
    const stepsAhead = Math.min(24, clampedMin - (this.history.length - 1));
    // Ensure we are synced to head before advancing
    if (this.timelineIndex < this.history.length - 1) {
      this.timelineIndex = this.history.length - 1;
      this.applySnapshot(this.history[this.timelineIndex]);
    }

    for (let s = 0; s < stepsAhead; s++) {
      this.stepSimulationFixed(SAMPLE_INTERVAL_MS / 1000);
    }

    this.timelineIndex = this.history.length - 1;
    this.captureOverheadNow();
    this.emitTimelineState();
  }

  /**
   * Steps forward a given duration in ms into the future (used when scrubbing past present).
   */
  public advanceFutureMs(ms: number): void {
    const steps = Math.max(1, Math.min(30, Math.round(ms / SAMPLE_INTERVAL_MS)));
    if (this.history.length > 0 && this.timelineIndex < this.history.length - 1) {
      this.timelineIndex = this.history.length - 1;
      this.applySnapshot(this.history[this.timelineIndex]);
    }
    for (let s = 0; s < steps; s++) {
      this.stepSimulationFixed(SAMPLE_INTERVAL_MS / 1000);
    }
    this.timelineIndex = Math.max(0, this.history.length - 1);
    this.captureOverheadNow();
    this.emitTimelineState();
  }

  private getOrCreateCowMesh(
    id: string,
    variant: CowCoatVariant,
    seed: number,
    hasRfid: boolean,
  ): CowMeshInstance {
    const existing = this.cowMeshPool.get(id);
    if (existing) return existing;

    const mesh = createCowMesh(variant, seed, hasRfid, this.preloadedCowGeo);
    this.scene.add(mesh.group);
    this.cowMeshPool.set(id, mesh);
    return mesh;
  }

  private applySnapshot(snap: SimSnapshot): void {
    this.simTimeMs = snap.simTimeMs;
    this.entryGateOpenRatio = snap.entryGateOpenRatio;
    this.exitGateOpenRatio = snap.exitGateOpenRatio;
    this.entryInterlockLocked = snap.entryInterlockLocked;
    this.currentLoadKg = snap.currentLoadKg;
    this.rfidPulseActive = snap.rfidInRange !== null;

    // Hide all pooled cow meshes first, then restore exact cows present in this snapshot
    for (const mesh of this.cowMeshPool.values()) {
      mesh.group.visible = false;
    }

    const restoredCows: ActiveCow[] = [];
    for (const cs of snap.cows) {
      const mesh = this.getOrCreateCowMesh(cs.id, cs.variant, cs.seed, cs.rfid !== null);
      mesh.group.visible = true;
      mesh.group.position.set(cs.x, cs.groundY, cs.z);
      mesh.group.rotation.y = cs.rotY;
      mesh.updateGait(cs.gaitPhase, cs.moveAmount);

      restoredCows.push({
        id: cs.id,
        rfid: cs.rfid,
        weightKg: cs.weightKg,
        variant: cs.variant,
        seed: cs.seed,
        mesh,
        x: cs.x,
        z: cs.z,
        exitDriftZ: cs.exitDriftZ,
        speedMs: cs.speedMs,
        gaitPhase: cs.gaitPhase,
        moveAmount: cs.moveAmount,
        wanderTargetX: cs.wanderTargetX,
        wanderTargetZ: cs.wanderTargetZ,
        wanderPauseSec: cs.wanderPauseSec,
        phase: cs.phase,
      });
    }
    this.cows = restoredCows;

    // Restore gates, platform deflection, LEDs, shaders & live load telemetry
    this.entryGateLeft.rotation.y = this.entryGateOpenRatio * 0.95;
    this.entryGateRight.rotation.y = -this.entryGateOpenRatio * 0.95;
    this.exitGateLeft.rotation.y = this.exitGateOpenRatio * 0.95;
    this.exitGateRight.rotation.y = -this.exitGateOpenRatio * 0.95;
    this.updateEntryInterlockVisuals(this.entryInterlockLocked, this.entryGateOpenRatio);

    const deflection = -Math.min(0.008, (this.currentLoadKg / 900) * 0.008);
    this.hardware.platformDeckGroup.position.y = deflection;

    const tSec = this.simTimeMs * 0.001;
    if (this.grassUniforms) this.grassUniforms.uTime.value = tSec;
    if (this.waterUniforms) this.waterUniforms.uTime.value = tSec;

    if (this.xRayMode) {
      for (let i = 0; i < 4; i++) {
        const loadNorm = Math.min(1, snap.sample.cells_kg[i] / 240);
        this.hardware.loadCellMats[i].emissiveIntensity = 0.45 + loadNorm * 1.1;
      }
    }

    this.callbacks.onTelemetrySample?.({
      sample: snap.sample,
      rfidInRange: snap.rfidInRange,
      simTimeMs: Math.round(snap.simTimeMs),
    });

    this.captureOverheadNow();
  }

  private captureOverheadNow(): void {
    if (!this.callbacks.onOverheadFrame || this.disposed) return;
    if (this.xRayMode) this.applyXRayVisuals(false);
    const frame = this.overheadCamera.captureFrame(
      this.renderer,
      this.scene,
      Math.round(this.simTimeMs),
    );
    if (this.xRayMode) this.applyXRayVisuals(true);
    this.callbacks.onOverheadFrame(frame);
  }

  public triggerScenario(scenario: CrossingScenario): void {
    if (scenario === "double") {
      this.addCow();
      this.addCow();
    } else {
      this.addCow();
    }
  }

  public clearAllCows(): void {
    for (const mesh of this.cowMeshPool.values()) {
      this.scene.remove(mesh.group);
      mesh.dispose();
    }
    this.cowMeshPool.clear();
    this.cows = [];
    this.emitSceneStatus();
    this.emitTimelineState();
  }

  public resize(): void {
    if (this.disposed) return;
    const parent = this.canvas.parentElement;
    const width = Math.max(1, parent ? parent.clientWidth : this.canvas.clientWidth);
    const height = Math.max(1, parent ? parent.clientHeight : this.canvas.clientHeight);
    this.mainCamera.aspect = width / height;
    this.mainCamera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private startLoop(): void {
    const step = (nowPerfMs: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(step);

      const dtSec = Math.min(0.05, Math.max(0.001, (nowPerfMs - this.lastPerfMs) / 1000));
      this.lastPerfMs = nowPerfMs;

      if (!this.paused) {
        // If playing forward through previously recorded history, replay smoothly until catching up to LIVE
        if (this.history.length > 0 && this.timelineIndex < this.history.length - 1) {
          this.telemetryAccumMs += dtSec * 1000;
          while (
            this.telemetryAccumMs >= SAMPLE_INTERVAL_MS &&
            this.timelineIndex < this.history.length - 1
          ) {
            this.telemetryAccumMs -= SAMPLE_INTERVAL_MS;
            this.timelineIndex += 1;
            this.applySnapshot(this.history[this.timelineIndex]);
          }
          this.timelineNotifyAccumMs += dtSec * 1000;
          if (this.timelineNotifyAccumMs >= 100) {
            this.timelineNotifyAccumMs = 0;
            this.emitTimelineState();
          }
        } else {
          this.simTimeMs += dtSec * 1000;
          this.updateSimulation(dtSec);
        }
      }

      this.updateCameraLerp(dtSec);
      this.controls.update();

      this.renderer.render(this.scene, this.mainCamera);

      if (!this.paused && this.timelineIndex >= Math.max(0, this.history.length - 1)) {
        this.visionAccumMs += dtSec * 1000;
        // Smooth ~18 FPS (55 ms) overhead feed while animals approach/cross so tracker motion is silky;
        // lightweight ~5.5 FPS (180 ms) when station is completely empty
        const captureIntervalMs =
          this.currentLoadKg >= 15 || this.entryInterlockLocked ? 55 : 180;
        if (this.visionAccumMs >= captureIntervalMs && this.callbacks.onOverheadFrame) {
          this.visionAccumMs = 0;
          this.captureOverheadNow();
        }
      }
    };

    this.rafId = requestAnimationFrame(step);
  }

  private updateCameraLerp(dtSec: number): void {
    if (!this.cameraLerpTargetPos || !this.cameraLerpTargetLook) return;
    const alpha = 1 - Math.exp(-5.5 * dtSec);
    this.mainCamera.position.lerp(this.cameraLerpTargetPos, alpha);
    this.controls.target.lerp(this.cameraLerpTargetLook, alpha);

    if (
      this.mainCamera.position.distanceTo(this.cameraLerpTargetPos) < 0.03 &&
      this.controls.target.distanceTo(this.cameraLerpTargetLook) < 0.03
    ) {
      this.cameraLerpTargetPos = null;
      this.cameraLerpTargetLook = null;
    }
  }

  private stepSimulationFixed(dtSec: number): void {
    this.simTimeMs += dtSec * 1000;
    this.advancePhysics(dtSec);
    const rfidInRange = this.getActiveRfidInRange();
    const sample = this.computeAndEmitLoadCellSample(rfidInRange);
    this.recordSnapshot(sample, rfidInRange);
  }

  private updateEntryInterlockVisuals(locked: boolean, gateOpenRatio: number): void {
    const color = locked ? 0xef4444 : 0x22c55e;
    this.hardware.entryLatchLedMat.color.setHex(color);
    this.hardware.entryLatchLedMat.emissive.setHex(color);
    // Drop the 12V solenoid bolt once the entry gate closes behind the crossing animal
    const boltDown = locked && gateOpenRatio < 0.2;
    this.hardware.entryLatchBolt.position.y = boltDown ? -0.155 : -0.095;
  }

  private getActiveRfidInRange(): string | null {
    for (const cow of this.cows) {
      const headX = cow.x + 0.85;
      // Forward-mounted 134.2 kHz panel (x = +0.52) reads ear tag once all 4 hooves are firmly on the 2.80 m deck
      if (cow.rfid && headX >= 0.08 && headX <= 1.85 && Math.abs(cow.z) < 0.7) {
        return cow.rfid;
      }
    }
    return null;
  }

  private updateSimulation(dtSec: number): void {
    this.advancePhysics(dtSec);

    this.telemetryAccumMs += dtSec * 1000;
    while (this.telemetryAccumMs >= SAMPLE_INTERVAL_MS) {
      this.telemetryAccumMs -= SAMPLE_INTERVAL_MS;
      const rfidInRange = this.getActiveRfidInRange();
      const sample = this.computeAndEmitLoadCellSample(rfidInRange);
      this.recordSnapshot(sample, rfidInRange);
    }

    this.timelineNotifyAccumMs += dtSec * 1000;
    if (this.timelineNotifyAccumMs >= 120) {
      this.timelineNotifyAccumMs = 0;
      this.emitTimelineState();
    }
  }

  private pickPastureWanderTarget(): { x: number; z: number } {
    for (let attempt = 0; attempt < 8; attempt++) {
      const x = 8.0 + this.rng() * 14.5;
      const z = -9.5 + this.rng() * 18.0;
      // Keep clear of the trough body itself (17.5, -2.2) so cattle stand beside it, not inside it
      if (Math.abs(x - 17.5) < 2.1 && Math.abs(z - -2.2) < 2.8) continue;
      return { x, z };
    }
    return { x: 14.5, z: -2.2 };
  }

  private advancePhysics(dtSec: number): void {
    // Spawn 1 initial cow automatically on first boot so the station starts alive;
    // after that, the herd stays persistent and user controls count with +/-
    if (this.autoMode && this.cowCounter === 0 && this.cows.length === 0) {
      this.autoSpawnCooldownSec -= dtSec;
      if (this.autoSpawnCooldownSec <= 0) {
        this.addCow();
      }
    }

    let maxEntryGatePush = 0;
    let maxExitGatePush = 0;

    // 12V Fail-Safe Entry Gate Interlock:
    // Locks entry gate whenever a cow is inside the weighing tunnel (-3.10 < x < 2.28)
    // OR the scale still bears load (>= 15 kg), plus a 0.55 s zero-reset cooldown so the
    // state machine always clears to ESPERA before admitting the next queued animal.
    const occupiedPassageCow = this.cows.find(
      (c) =>
        (c.phase === "approach" || c.phase === "crossing") &&
        c.x > -3.1 &&
        c.x < 2.28,
    );
    if (occupiedPassageCow || this.currentLoadKg >= 15) {
      this.interlockCooldownSec = 0.55;
    } else if (this.interlockCooldownSec > 0) {
      this.interlockCooldownSec = Math.max(0, this.interlockCooldownSec - dtSec);
    }
    this.entryInterlockLocked =
      occupiedPassageCow !== undefined ||
      this.currentLoadKg >= 15 ||
      this.interlockCooldownSec > 0;

    // Single-file corridor queuing: process approach/crossing cows front-to-back with strict 2.65 m spacing
    const MIN_QUEUE_GAP = 2.65;
    const GATE_WAIT_X = -3.38; // Nose sits at -2.29 m, 11 cm ahead of locked entry gate (-2.18 m) & outside camera ROI

    const corridorCows = this.cows
      .filter((c) => c.phase === "approach" || c.phase === "crossing")
      .sort((a, b) => b.x - a.x);

    let frontCowX = Number.POSITIVE_INFINITY;
    for (const cow of corridorCows) {
      const alreadyInsidePassage = cow.x > -3.1;
      const maxAllowedX = alreadyInsidePassage
        ? frontCowX - MIN_QUEUE_GAP
        : Math.min(
            frontCowX - MIN_QUEUE_GAP,
            this.entryInterlockLocked ? GATE_WAIT_X : Number.POSITIVE_INFINITY,
          );

      const desiredX = cow.x + cow.speedMs * dtSec;
      if (desiredX <= maxAllowedX) {
        cow.x = desiredX;
        cow.moveAmount = THREE.MathUtils.lerp(cow.moveAmount, 1, Math.min(1, dtSec * 6));
        cow.gaitPhase += dtSec * (cow.speedMs * 12.2);
      } else {
        // Hold calmly in queue without clipping into the gate or lead animal
        if (cow.x < maxAllowedX) {
          cow.x = maxAllowedX;
        }
        cow.moveAmount = THREE.MathUtils.lerp(cow.moveAmount, 0, Math.min(1, dtSec * 8));
      }
      frontCowX = cow.x;

      if (cow.x > -PLATFORM_HALF_LEN - 0.6 && cow.x < PLATFORM_HALF_LEN + 0.6) {
        cow.phase = "crossing";
      }
      if (cow.x >= 3.8) {
        cow.phase = "exiting";
      }
    }

    for (const cow of this.cows) {
      if (cow.phase === "exiting") {
        // Walk from exit gate out toward the distant water trough in Pasture B
        cow.moveAmount = THREE.MathUtils.lerp(cow.moveAmount, 1, Math.min(1, dtSec * 6));
        const targetX = 15.6;
        const targetZ = -2.2 + cow.exitDriftZ * 2.6;
        const dx = targetX - cow.x;
        const dz = targetZ - cow.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.9) {
          cow.phase = "grazing";
          cow.wanderPauseSec = 2.5 + this.rng() * 3.5; // Pause calmly to drink at the trough
          const next = this.pickPastureWanderTarget();
          cow.wanderTargetX = next.x;
          cow.wanderTargetZ = next.z;
        } else {
          const vx = (dx / dist) * cow.speedMs * 1.08;
          const vz = (dz / dist) * cow.speedMs * 1.08;
          cow.x += vx * dtSec;
          cow.z += vz * dtSec;
          cow.mesh.group.rotation.y = THREE.MathUtils.lerp(
            cow.mesh.group.rotation.y,
            -Math.atan2(vz, vx),
            dtSec * 2.2,
          );
          cow.gaitPhase += dtSec * (cow.speedMs * 12.2);
        }
      } else if (cow.phase === "grazing") {
        // Persistent herd calmly roaming & grazing around the distant water trough in Pasture B
        if (cow.wanderPauseSec > 0) {
          cow.wanderPauseSec -= dtSec;
          cow.moveAmount = THREE.MathUtils.lerp(cow.moveAmount, 0, dtSec * 4.0);
        } else {
          const dx = cow.wanderTargetX - cow.x;
          const dz = cow.wanderTargetZ - cow.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.7) {
            cow.wanderPauseSec = 2.0 + this.rng() * 4.5;
            const next = this.pickPastureWanderTarget();
            cow.wanderTargetX = next.x;
            cow.wanderTargetZ = next.z;
          } else {
            const roamSpeed = 0.42;
            const vx = (dx / dist) * roamSpeed;
            const vz = (dz / dist) * roamSpeed;
            cow.x += vx * dtSec;
            cow.z += vz * dtSec;
            cow.moveAmount = THREE.MathUtils.lerp(cow.moveAmount, 0.75, dtSec * 4.0);
            const targetYaw = -Math.atan2(vz, vx);
            // Shortest angular interpolation so roaming cows turn smoothly
            let diff = targetYaw - cow.mesh.group.rotation.y;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            cow.mesh.group.rotation.y += diff * Math.min(1, dtSec * 1.8);
            cow.gaitPhase += dtSec * (roamSpeed * 13.0);
          }
        }

        // Gentle personal-space separation among grazing cattle so persistent herd never overlaps
        for (const other of this.cows) {
          if (other === cow || other.phase !== "grazing") continue;
          const sepX = cow.x - other.x;
          const sepZ = cow.z - other.z;
          const d = Math.hypot(sepX, sepZ);
          if (d > 0.01 && d < 2.1) {
            const push = ((2.1 - d) / 2.1) * dtSec * 0.6;
            cow.x += (sepX / d) * push;
            cow.z += (sepZ / d) * push;
          }
        }
      }

      const deflection = Math.min(0.008, (this.currentLoadKg / 900) * 0.008);
      let groundY = 0.04;
      const distFromPlatform = Math.abs(cow.x);
      if (distFromPlatform <= PLATFORM_HALF_LEN && Math.abs(cow.z) < 0.9) {
        groundY = PLATFORM_TOP_Y - deflection;
      } else if (distFromPlatform < PLATFORM_HALF_LEN + 0.5 && Math.abs(cow.z) < 0.9) {
        const t = 1 - (distFromPlatform - PLATFORM_HALF_LEN) / 0.5;
        groundY = 0.04 + (PLATFORM_TOP_Y - deflection - 0.04) * t;
      }

      cow.mesh.group.position.set(cow.x, groundY, cow.z);
      cow.mesh.updateGait(cow.gaitPhase, cow.moveAmount);

      if (cow.x > -3.05 && cow.x < -1.05 && Math.abs(cow.z) < 0.7) {
        const push = 1 - Math.abs(cow.x - -2.02) / 1.02;
        maxEntryGatePush = Math.max(maxEntryGatePush, Math.min(1, Math.max(0, push)));
      }

      if (cow.x > 1.35 && cow.x < 3.3 && Math.abs(cow.z) < 0.7) {
        const push = 1 - Math.abs(cow.x - 2.32) / 0.98;
        maxExitGatePush = Math.max(maxExitGatePush, Math.min(1, Math.max(0, push)));
      }
    }

    const targetDeflection = -Math.min(0.008, (this.currentLoadKg / 900) * 0.008);
    this.hardware.platformDeckGroup.position.y = THREE.MathUtils.lerp(
      this.hardware.platformDeckGroup.position.y,
      targetDeflection,
      dtSec * 14,
    );

    this.entryGateOpenRatio = THREE.MathUtils.lerp(
      this.entryGateOpenRatio,
      maxEntryGatePush,
      dtSec * 7.5,
    );
    this.entryGateLeft.rotation.y = this.entryGateOpenRatio * 0.95;
    this.entryGateRight.rotation.y = -this.entryGateOpenRatio * 0.95;
    this.updateEntryInterlockVisuals(this.entryInterlockLocked, this.entryGateOpenRatio);

    this.exitGateOpenRatio = THREE.MathUtils.lerp(
      this.exitGateOpenRatio,
      maxExitGatePush,
      dtSec * 7.5,
    );
    this.exitGateLeft.rotation.y = this.exitGateOpenRatio * 0.95;
    this.exitGateRight.rotation.y = -this.exitGateOpenRatio * 0.95;

    const rfidInRange = this.getActiveRfidInRange();
    const hadPulse = this.rfidPulseActive;
    this.rfidPulseActive = rfidInRange !== null;
    this.hardware.rfidCoilMat.emissiveIntensity = this.rfidPulseActive
      ? 1.35 + Math.sin(this.simTimeMs * 0.025) * 0.35
      : this.xRayMode
        ? 0.4
        : 0.1;
    this.hardware.rfidLedMat.emissiveIntensity = this.rfidPulseActive ? 2.2 : 0.35;

    if (hadPulse !== this.rfidPulseActive) {
      this.emitSceneStatus();
    }

    const tSec = this.simTimeMs * 0.001;
    if (this.grassUniforms) this.grassUniforms.uTime.value = tSec;
    if (this.waterUniforms) this.waterUniforms.uTime.value = tSec;
  }

  private recordSnapshot(sample: FourCellSample, rfidInRange: string | null): void {
    const snap: SimSnapshot = {
      simTimeMs: this.simTimeMs,
      entryGateOpenRatio: this.entryGateOpenRatio,
      exitGateOpenRatio: this.exitGateOpenRatio,
      entryInterlockLocked: this.entryInterlockLocked,
      currentLoadKg: this.currentLoadKg,
      sample,
      rfidInRange,
      cows: this.cows.map((c) => ({
        id: c.id,
        rfid: c.rfid,
        weightKg: c.weightKg,
        variant: c.variant,
        seed: c.seed,
        x: c.x,
        z: c.z,
        rotY: c.mesh.group.rotation.y,
        groundY: c.mesh.group.position.y,
        exitDriftZ: c.exitDriftZ,
        speedMs: c.speedMs,
        gaitPhase: c.gaitPhase,
        moveAmount: c.moveAmount,
        wanderTargetX: c.wanderTargetX,
        wanderTargetZ: c.wanderTargetZ,
        wanderPauseSec: c.wanderPauseSec,
        phase: c.phase,
      })),
    };

    this.history.push(snap);
    if (this.history.length > this.maxHistoryFrames) {
      this.history.shift();
    }
    this.timelineIndex = this.history.length - 1;
  }

  private emitTimelineState(): void {
    if (!this.callbacks.onTimelineChange) return;
    const maxIndex = Math.max(0, this.history.length - 1);
    const currentSnap = this.history[this.timelineIndex];
    const maxSnap = this.history[maxIndex];

    this.callbacks.onTimelineChange({
      currentIndex: this.timelineIndex,
      maxIndex,
      currentTimeMs: currentSnap ? currentSnap.simTimeMs : this.simTimeMs,
      maxTimeMs: maxSnap ? maxSnap.simTimeMs : this.simTimeMs,
      isLive: this.timelineIndex >= maxIndex,
      activeCowCount: this.cows.length,
    });
  }

  private computeAndEmitLoadCellSample(rfidInRange: string | null): FourCellSample {
    let totalSupportedMass = 0;
    let weightedLong = 0;
    let weightedLat = 0;
    let compositeGaitPhase = 0;
    let activeWalkIntensity = 0;

    for (const cow of this.cows) {
      const frontX = cow.x + 0.44;
      const rearX = cow.x - 0.46;

      const hoofSupport = (hx: number): number => {
        const d = Math.abs(hx) - PLATFORM_HALF_LEN;
        if (d <= 0) return 1;
        if (d < 0.22) return 1 - d / 0.22;
        return 0;
      };

      const frontFrac = hoofSupport(frontX);
      const rearFrac = hoofSupport(rearX);

      const cowMassOnScale = cow.weightKg * (0.54 * frontFrac + 0.46 * rearFrac);
      if (cowMassOnScale > 1) {
        totalSupportedMass += cowMassOnScale;

        const normX = (x: number) =>
          Math.min(1, Math.max(0, (x + PLATFORM_HALF_LEN) / (PLATFORM_HALF_LEN * 2)));
        const cowU =
          (0.54 * frontFrac * normX(frontX) + 0.46 * rearFrac * normX(rearX)) /
          Math.max(0.01, 0.54 * frontFrac + 0.46 * rearFrac);
        const cowV = Math.min(
          1,
          Math.max(0, (cow.z + PLATFORM_HALF_WIDTH) / (PLATFORM_HALF_WIDTH * 2)),
        );

        weightedLong += cowMassOnScale * cowU;
        weightedLat += cowMassOnScale * cowV;
        compositeGaitPhase = cow.gaitPhase;
        activeWalkIntensity = Math.max(activeWalkIntensity, 0.95);
      }
    }

    this.currentLoadKg = totalSupportedMass;
    const comLong = totalSupportedMass > 1 ? weightedLong / totalSupportedMass : 0.5;
    const comLat = totalSupportedMass > 1 ? weightedLat / totalSupportedMass : 0.5;

    const sample = computeFourCellFrame({
      supportedMassKg: totalSupportedMass,
      comLongitudinal: comLong,
      comLateral: comLat,
      gaitPhaseRad: compositeGaitPhase,
      walkIntensity: activeWalkIntensity,
      timestampMs: Math.round(this.simTimeMs),
      rng: this.rng,
    });

    if (this.xRayMode) {
      for (let i = 0; i < 4; i++) {
        const loadNorm = Math.min(1, sample.cells_kg[i] / 240);
        this.hardware.loadCellMats[i].emissiveIntensity = 0.45 + loadNorm * 1.1;
      }
    }

    this.callbacks.onTelemetrySample?.({
      sample,
      rfidInRange,
      simTimeMs: Math.round(this.simTimeMs),
    });

    return sample;
  }

  private emitSceneStatus(): void {
    this.callbacks.onSceneStatus?.({
      activeEntities: this.cows.length,
      xRayMode: this.xRayMode,
      autoMode: this.autoMode,
      rfidPulseActive: this.rfidPulseActive,
      gateOpenRatio: Math.max(this.entryGateOpenRatio, this.exitGateOpenRatio),
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver.disconnect();
    this.clearAllCows();
    this.controls.dispose();
    this.overheadCamera.dispose();
    this.envRT.dispose();
    this.hardware.dispose();

    for (const g of this.trackedGeometries) g.dispose();
    for (const m of this.trackedMaterials) m.dispose();
    for (const set of this.trackedPbrSets) set.dispose();
    for (const fn of this.customDisposables) fn();

    this.renderer.dispose();
  }
}
