import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import {
  createElectricalTextureBundle,
  type ElectricalTextureBundle,
} from "./ElectricalMaterials";

export type ElectricalPartId =
  | "esp32"
  | "cells_hx711"
  | "protections"
  | "bucks"
  | "mppt"
  | "battery"
  | "luckfox"
  | "rfid_panel";

export interface Electrical3DCallbacks {
  onSelectPart?: (id: ElectricalPartId) => void;
  onHoverPart?: (id: ElectricalPartId | null) => void;
}

interface PartEntry {
  id: ElectricalPartId;
  group: THREE.Group;
  basePos: THREE.Vector3;
  explodedOffset: THREE.Vector3;
  focusPos: THREE.Vector3;
  focusLook: THREE.Vector3;
  highlightMats: THREE.MeshStandardMaterial[];
}

interface SignalPulse {
  curve: THREE.CatmullRomCurve3;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  phase: number;
  speed: number;
  activeOnly: boolean;
  cameraLink: boolean;
}

const DEFAULT_CAM_POS = new THREE.Vector3(0.38, 0.18, 1.38);
const DEFAULT_CAM_LOOK = new THREE.Vector3(0.0, 0.05, 0.02);

/**
 * High-detail pure imperative Three.js 3D Hardware Teardown & Studio Inspector for the real
 * S.I.R.A.G. v2 IP65 Electrical System:
 * - IP65 steel cabinet with galvanized sub-plate, DIN rails, slotted cable duct, 8-way color DIN
 *   terminal strip, DIN fuse holders, hinges, latches, EPDM gasket, and bottom PG glands
 * - Silkscreen PBR PCBs: ESP32-S3 + MicroSD SPI, Protections PCB (exact 4-band color resistors,
 *   PC817 optos, IRLZ44N MOSFET, 1N4007 flyback, 3.3V Zener, SMBJ15A TVS) + animated 12V Solenoid,
 *   Dual XL4015 5V Bucks + Ferrite Choke, Luckfox Pico Ultra W + CSI IP67 Bullet Camera
 * - External field hardware: 100W Monocrystalline Solar Panel + MC4, 12V 45Ah LiFePO4 Battery +
 *   15A blade fuse, Open-face IP67 4-channel Summing Box + HX711 + Zemic H8C 1,000 kg shear beam
 *   with 4-color pigtail, Allflex 134.2 kHz RFID Panel with HDPE 5 cm standoffs
 * - Live animated 3D current pulses along routed AWG cables & interactive Exploded View
 *
 * Uses bounded RoomEnvironment PMREM so iOS Safari / Metal FP16 renders clean studio lighting.
 */
export class ElectricalCabinet3DEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: Electrical3DCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly envRT: THREE.WebGLRenderTarget;
  private readonly resizeObserver: ResizeObserver;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly texBundle: ElectricalTextureBundle;

  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly cableMats: THREE.MeshStandardMaterial[] = [];
  private readonly pulses: SignalPulse[] = [];

  private readonly parts = new Map<ElectricalPartId, PartEntry>();
  private readonly interactiveMeshes: Array<{ mesh: THREE.Object3D; partId: ElectricalPartId }> = [];

  private cabinetDoorGroup!: THREE.Group;
  private mpptLcdMat!: THREE.MeshBasicMaterial;
  private espLedMat!: THREE.MeshStandardMaterial;
  private solenoidLedMat!: THREE.MeshStandardMaterial;
  private luckfoxLedMat!: THREE.MeshStandardMaterial;
  private rfidLedMat!: THREE.MeshStandardMaterial;
  private rfidCoilMat!: THREE.MeshStandardMaterial;

  // Animated 12V Fail-Safe Solenoid mechanical plunger & return spring
  private solenoidPlungerGroup!: THREE.Group;
  private solenoidSpringMesh!: THREE.Mesh;
  private solenoidCurrent = 1;

  private selectedPart: ElectricalPartId = "esp32";
  private hoveredPart: ElectricalPartId | null = null;
  private explodedTarget = 0;
  private explodedCurrent = 0;
  private crossingActive = true;
  private cameraAiVisible = true;
  private disposed = false;
  private rafId: number | null = null;
  private lastPerfMs = 0;
  private elapsedSec = 0;

  private lerpCamPos: THREE.Vector3 | null = null;
  private lerpCamLook: THREE.Vector3 | null = null;
  private pointerDownXY: { x: number; y: number } | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: Electrical3DCallbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
      alpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x08090c);

    // Bounded RoomEnvironment PMREM — 100% FP16-safe on iOS Metal & Desktop
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRT = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.78;
    roomEnv.dispose();
    pmrem.dispose();

    this.texBundle = createElectricalTextureBundle();

    const width = Math.max(1, canvas.clientWidth || 900);
    const height = Math.max(1, canvas.clientHeight || 560);
    this.renderer.setSize(width, height, false);

    this.camera = new THREE.PerspectiveCamera(36, width / height, 0.04, 40);
    this.camera.position.copy(DEFAULT_CAM_POS);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 0.34;
    this.controls.maxDistance = 2.9;
    this.controls.target.copy(DEFAULT_CAM_LOOK);
    this.controls.update();

    this.controls.addEventListener("start", () => {
      this.lerpCamPos = null;
      this.lerpCamLook = null;
    });

    this.setupStudioLights(width);
    this.buildCabinetAndInternals();
    this.bindPointerEvents();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) {
      this.resizeObserver.observe(canvas.parentElement);
    }

    this.lastPerfMs = performance.now();
    this.startLoop();
  }

  private g<T extends THREE.BufferGeometry>(geo: T): T {
    this.geos.push(geo);
    return geo;
  }

  private m<T extends THREE.Material>(mat: T): T {
    this.mats.push(mat);
    return mat;
  }

  private setupStudioLights(viewportW: number): void {
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x161922, 1.0);
    this.scene.add(hemi);

    const shadowRes = viewportW >= 768 ? 1536 : 1024;
    const key = new THREE.DirectionalLight(0xfffaf0, 2.35);
    key.position.set(1.7, 2.5, 2.2);
    key.castShadow = true;
    key.shadow.mapSize.set(shadowRes, shadowRes);
    key.shadow.camera.near = 0.3;
    key.shadow.camera.far = 8;
    key.shadow.camera.left = -0.95;
    key.shadow.camera.right = 0.95;
    key.shadow.camera.top = 0.95;
    key.shadow.camera.bottom = -0.95;
    key.shadow.bias = -0.0004;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x93c5fd, 0.95);
    rim.position.set(-1.9, 1.1, -1.3);
    this.scene.add(rim);

    // Subtle warm fill from below so PG glands, Zemic beam, and DIN screws read crisply
    const underFill = new THREE.DirectionalLight(0xfef3c7, 0.35);
    underFill.position.set(0.4, -1.4, 1.2);
    this.scene.add(underFill);

    // Industrial dark workbench mat with precision CAD grid
    const floor = new THREE.Mesh(
      this.g(new THREE.PlaneGeometry(5.5, 5.5)),
      this.m(
        new THREE.MeshStandardMaterial({
          map: this.texBundle.workbenchGrid,
          roughness: 0.85,
          metalness: 0.14,
        }),
      ),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.35;
    floor.receiveShadow = true;
    this.scene.add(floor);
  }

  private registerPart(entry: PartEntry): void {
    this.parts.set(entry.id, entry);
    entry.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        this.interactiveMeshes.push({ mesh: obj, partId: entry.id });
      }
    });
    this.scene.add(entry.group);
  }

  private addCornerStandoffs(
    parent: THREE.Group,
    w: number,
    h: number,
    zBack: number,
    brassMat: THREE.Material,
    steelMat: THREE.Material,
  ): void {
    const dx = w / 2 - 0.006;
    const dy = h / 2 - 0.006;
    for (const sx of [-dx, dx]) {
      for (const sy of [-dy, dy]) {
        const post = new THREE.Mesh(
          this.g(new THREE.CylinderGeometry(0.0024, 0.0024, 0.008, 6)),
          brassMat,
        );
        post.rotation.x = Math.PI / 2;
        post.position.set(sx, sy, zBack - 0.004);
        parent.add(post);

        const head = new THREE.Mesh(
          this.g(new THREE.CylinderGeometry(0.0028, 0.0028, 0.0022, 8)),
          steelMat,
        );
        head.rotation.x = Math.PI / 2;
        head.position.set(sx, sy, zBack + 0.0045);
        parent.add(head);
      }
    }
  }

  private buildCabinetAndInternals(): void {
    const tex = this.texBundle;

    const steelMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xd4dae3, roughness: 0.26, metalness: 0.9 }),
    );
    const brushedAluMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.32, metalness: 0.86 }),
    );
    const darkMetalMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x1b2028, roughness: 0.42, metalness: 0.78 }),
    );
    const cabinetMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x262b35, roughness: 0.38, metalness: 0.46 }),
    );
    const backplateMat = this.m(
      new THREE.MeshStandardMaterial({
        map: tex.galvBackplate,
        roughness: 0.38,
        metalness: 0.78,
      }),
    );
    const pcbGreenEdgeMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x0d4a2b, roughness: 0.36, metalness: 0.16 }),
    );
    const pcbBlackEdgeMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x11151c, roughness: 0.34, metalness: 0.2 }),
    );
    const pcbBlueEdgeMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x0a3c5c, roughness: 0.35, metalness: 0.2 }),
    );
    const pcbPurpleEdgeMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x2a1444, roughness: 0.35, metalness: 0.2 }),
    );
    const goldMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.22, metalness: 0.94 }),
    );
    const brassMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xd4a017, roughness: 0.26, metalness: 0.9 }),
    );
    const copperMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.26, metalness: 0.92 }),
    );
    const plasticDarkMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x14171d, roughness: 0.72, metalness: 0.08 }),
    );
    const rubberMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x101216, roughness: 0.9, metalness: 0.04 }),
    );
    const whiteHdpeMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.55, metalness: 0.06 }),
    );
    const whiteHousingMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xe5e7eb, roughness: 0.32, metalness: 0.18 }),
    );
    const redMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.42, metalness: 0.12 }),
    );
    const blueTrimMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.42, metalness: 0.12 }),
    );
    const greenTermMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.48, metalness: 0.1 }),
    );
    const yellowCapMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.36, metalness: 0.12 }),
    );
    const orangeGlassMat = this.m(
      new THREE.MeshStandardMaterial({
        color: 0xf97316,
        emissive: 0x7c2d12,
        emissiveIntensity: 0.3,
        roughness: 0.2,
        metalness: 0.1,
      }),
    );
    const flexOrangeMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.4, metalness: 0.3 }),
    );
    const lensGlassMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x05080f, roughness: 0.06, metalness: 0.92 }),
    );

    // ===== 0. INDUSTRIAL NEMA IP65 ENCLOSURE SHELL (400 x 300 x 180 mm) =====
    const shell = new THREE.Group();
    const cabW = 0.5;
    const cabH = 0.58;
    const cabD = 0.2;
    const wallT = 0.012;

    const backWall = new THREE.Mesh(this.g(new THREE.BoxGeometry(cabW, cabH, wallT)), cabinetMat);
    backWall.position.set(0, 0, -cabD / 2);
    backWall.receiveShadow = true;
    shell.add(backWall);

    // Galvanized perforated mounting sub-plate + 4 corner brass mounting bolts
    const subPlate = new THREE.Mesh(
      this.g(new THREE.BoxGeometry(cabW - 0.04, cabH - 0.04, 0.006)),
      backplateMat,
    );
    subPlate.position.set(0, 0, -cabD / 2 + 0.012);
    subPlate.receiveShadow = true;
    shell.add(subPlate);

    for (const sx of [-cabW / 2 + 0.036, cabW / 2 - 0.036]) {
      for (const sy of [-cabH / 2 + 0.036, cabH / 2 - 0.036]) {
        const bolt = new THREE.Mesh(
          this.g(new THREE.CylinderGeometry(0.005, 0.005, 0.006, 6)),
          brassMat,
        );
        bolt.rotation.x = Math.PI / 2;
        bolt.position.set(sx, sy, -cabD / 2 + 0.017);
        shell.add(bolt);
      }
    }

    // Perimeter enclosure walls
    const leftWall = new THREE.Mesh(this.g(new THREE.BoxGeometry(wallT, cabH, cabD)), cabinetMat);
    leftWall.position.set(-cabW / 2 + wallT / 2, 0, 0);
    leftWall.castShadow = true;
    shell.add(leftWall);

    const rightWall = new THREE.Mesh(this.g(new THREE.BoxGeometry(wallT, cabH, cabD)), cabinetMat);
    rightWall.position.set(cabW / 2 - wallT / 2, 0, 0);
    rightWall.castShadow = true;
    shell.add(rightWall);

    const topWall = new THREE.Mesh(this.g(new THREE.BoxGeometry(cabW, wallT, cabD)), cabinetMat);
    topWall.position.set(0, cabH / 2 - wallT / 2, 0);
    topWall.castShadow = true;
    shell.add(topWall);

    const botWall = new THREE.Mesh(this.g(new THREE.BoxGeometry(cabW, wallT, cabD)), cabinetMat);
    botWall.position.set(0, -cabH / 2 + wallT / 2, 0);
    botWall.receiveShadow = true;
    shell.add(botWall);

    // Full 4-sided black EPDM IP65 waterproof perimeter gasket
    const gTop = new THREE.Mesh(this.g(new THREE.BoxGeometry(cabW - 0.012, 0.008, 0.009)), rubberMat);
    gTop.position.set(0, cabH / 2 - 0.01, cabD / 2);
    shell.add(gTop);
    const gBot = gTop.clone();
    gBot.position.y = -cabH / 2 + 0.01;
    shell.add(gBot);
    const gLeft = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.008, cabH - 0.024, 0.009)), rubberMat);
    gLeft.position.set(-cabW / 2 + 0.01, 0, cabD / 2);
    shell.add(gLeft);
    const gRight = gLeft.clone();
    gRight.position.x = cabW / 2 - 0.01;
    shell.add(gRight);

    // 2 Left articulated stainless hinges + 2 Right draw-latch clasps
    for (const hy of [-0.16, 0.16]) {
      const hingePin = new THREE.Mesh(
        this.g(new THREE.CylinderGeometry(0.006, 0.006, 0.044, 12)),
        steelMat,
      );
      hingePin.position.set(-cabW / 2 - 0.004, hy, cabD / 2);
      shell.add(hingePin);

      const latchBody = new THREE.Mesh(
        this.g(new THREE.BoxGeometry(0.012, 0.036, 0.018)),
        steelMat,
      );
      latchBody.position.set(cabW / 2 + 0.006, hy, cabD / 2 - 0.018);
      shell.add(latchBody);
    }

    // 2 Profiled Aluminum Top-Hat DIN Rails (upper logic rail + mid power rail)
    for (const ry of [0.175, 0.022]) {
      const dinBack = new THREE.Mesh(
        this.g(new THREE.BoxGeometry(cabW - 0.068, 0.034, 0.004)),
        brushedAluMat,
      );
      dinBack.position.set(0, ry, -cabD / 2 + 0.017);
      shell.add(dinBack);
      const dinCrown = new THREE.Mesh(
        this.g(new THREE.BoxGeometry(cabW - 0.068, 0.022, 0.009)),
        steelMat,
      );
      dinCrown.position.set(0, ry, -cabD / 2 + 0.022);
      shell.add(dinCrown);
    }

    // Slotted PVC Cable Trunking Duct with 18 real vertical fingers/teeth
    const ductBase = new THREE.Mesh(
      this.g(new THREE.BoxGeometry(cabW - 0.08, 0.022, 0.004)),
      darkMetalMat,
    );
    ductBase.position.set(0, 0.098, -cabD / 2 + 0.017);
    shell.add(ductBase);
    for (let i = 0; i < 18; i++) {
      const fx = -0.195 + i * 0.023;
      const toothTop = new THREE.Mesh(
        this.g(new THREE.BoxGeometry(0.012, 0.004, 0.022)),
        darkMetalMat,
      );
      toothTop.position.set(fx, 0.109, -cabD / 2 + 0.027);
      shell.add(toothTop);
      const toothBot = toothTop.clone();
      toothBot.position.y = 0.087;
      shell.add(toothBot);
    }

    // 8-Block Color-Coded DIN Terminal Strip (Red +12V, Black GND, Sky +5V, Yellow ADC) + 3 DIN Fuse Holders
    const dinBlockColors = [
      0xdc2626,
      0xdc2626,
      0x171717,
      0x171717,
      0x0284c7,
      0x0284c7,
      0xeab308,
      0xeab308,
    ];
    for (let i = 0; i < dinBlockColors.length; i++) {
      const bx = -0.04 + i * 0.0105;
      const blk = new THREE.Mesh(
        this.g(new THREE.BoxGeometry(0.0095, 0.044, 0.03)),
        this.m(
          new THREE.MeshStandardMaterial({
            color: dinBlockColors[i],
            roughness: 0.48,
            metalness: 0.1,
          }),
        ),
      );
      blk.position.set(bx, -0.056, -cabD / 2 + 0.032);
      shell.add(blk);

      // Upper & lower brass clamping screws
      for (const sy of [-0.012, 0.012]) {
        const scr = new THREE.Mesh(
          this.g(new THREE.CylinderGeometry(0.0024, 0.0024, 0.004, 8)),
          brassMat,
        );
        scr.rotation.x = Math.PI / 2;
        scr.position.set(bx, -0.056 + sy, -cabD / 2 + 0.048);
        shell.add(scr);
      }
    }

    // 3 DIN Fuse Holders with translucent color-coded blade fuses (15A blue, 10A red, 3A purple)
    const fuseColors = [0x3b82f6, 0xef4444, 0xa855f7];
    for (let i = 0; i < 3; i++) {
      const fx = -0.155 + i * 0.022;
      const holder = new THREE.Mesh(
        this.g(new THREE.BoxGeometry(0.018, 0.042, 0.028)),
        plasticDarkMat,
      );
      holder.position.set(fx, -0.056, -cabD / 2 + 0.031);
      shell.add(holder);

      const blade = new THREE.Mesh(
        this.g(new THREE.BoxGeometry(0.011, 0.016, 0.009)),
        this.m(
          new THREE.MeshStandardMaterial({
            color: fuseColors[i],
            emissive: fuseColors[i],
            emissiveIntensity: 0.35,
            roughness: 0.2,
            transparent: true,
            opacity: 0.85,
          }),
        ),
      );
      blade.position.set(fx, -0.056, -cabD / 2 + 0.048);
      shell.add(blade);
    }

    // 6 Waterproof PG9/PG11 bottom cable glands (hex locknut + body + domed cap)
    for (const gx of [-0.18, -0.108, -0.036, 0.036, 0.108, 0.18]) {
      const nut = new THREE.Mesh(
        this.g(new THREE.CylinderGeometry(0.013, 0.013, 0.009, 6)),
        plasticDarkMat,
      );
      nut.position.set(gx, -cabH / 2 - 0.005, 0.01);
      shell.add(nut);

      const body = new THREE.Mesh(
        this.g(new THREE.CylinderGeometry(0.01, 0.0115, 0.022, 12)),
        plasticDarkMat,
      );
      body.position.set(gx, -cabH / 2 - 0.02, 0.01);
      shell.add(body);

      const cap = new THREE.Mesh(
        this.g(new THREE.CylinderGeometry(0.007, 0.0105, 0.01, 12)),
        rubberMat,
      );
      cap.position.set(gx, -cabH / 2 - 0.035, 0.01);
      shell.add(cap);
    }

    // Hinged acrylic-window front door (opens smoothly in Exploded View)
    this.cabinetDoorGroup = new THREE.Group();
    this.cabinetDoorGroup.position.set(-cabW / 2, 0, cabD / 2 + 0.008);
    const doorMat = this.m(
      new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.12,
        metalness: 0.25,
        transparent: true,
        opacity: 0.11,
        depthWrite: false,
      }),
    );
    const doorPane = new THREE.Mesh(this.g(new THREE.BoxGeometry(cabW, cabH, 0.006)), doorMat);
    doorPane.position.set(cabW / 2, 0, 0);
    this.cabinetDoorGroup.add(doorPane);

    const doorFrame = new THREE.LineSegments(
      this.g(new THREE.EdgesGeometry(new THREE.BoxGeometry(cabW, cabH, 0.008))),
      this.m(new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.55 })),
    );
    doorFrame.position.set(cabW / 2, 0, 0);
    this.cabinetDoorGroup.add(doorFrame);
    this.cabinetDoorGroup.rotation.y = -1.85;
    shell.add(this.cabinetDoorGroup);

    this.scene.add(shell);

    const zMount = -cabD / 2 + 0.036;

    // ===== 1. ESP32-S3 DEVKITC-1 + MICROSD SPI MODULE (Upper Left) =====
    const espGroup = new THREE.Group();
    const espBasePos = new THREE.Vector3(-0.138, 0.175, zMount);
    espGroup.position.copy(espBasePos);

    const espFrontMat = this.m(
      new THREE.MeshStandardMaterial({
        map: tex.esp32Silk,
        roughness: 0.34,
        metalness: 0.24,
      }),
    );
    const espMats = [
      pcbBlackEdgeMat,
      pcbBlackEdgeMat,
      pcbBlackEdgeMat,
      pcbBlackEdgeMat,
      espFrontMat,
      pcbBlackEdgeMat,
    ];
    const espPcb = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.106, 0.056, 0.005)), espMats);
    espPcb.castShadow = true;
    espGroup.add(espPcb);
    this.addCornerStandoffs(espGroup, 0.106, 0.056, 0, brassMat, steelMat);

    // Metallic ESP32-S3-WROOM-1 RF shield can + gold PCB meander antenna
    const rfCan = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.034, 0.032, 0.007)), steelMat);
    rfCan.position.set(-0.022, 0, 0.006);
    rfCan.castShadow = true;
    espGroup.add(rfCan);

    const antPatch = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.011, 0.026, 0.0018)), goldMat);
    antPatch.position.set(-0.044, 0, 0.0034);
    espGroup.add(antPatch);

    // CP2102N UART bridge IC + tactile BOOT & RST micro-buttons
    const cp2102 = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.009, 0.009, 0.003)), plasticDarkMat);
    cp2102.position.set(0.026, 0, 0.004);
    espGroup.add(cp2102);

    for (const by of [-0.012, 0.012]) {
      const btnBase = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.006, 0.005, 0.003)), steelMat);
      btnBase.position.set(0.036, by, 0.004);
      espGroup.add(btnBase);
      const btnCap = new THREE.Mesh(
        this.g(new THREE.CylinderGeometry(0.0016, 0.0016, 0.0025, 8)),
        plasticDarkMat,
      );
      btnCap.rotation.x = Math.PI / 2;
      btnCap.position.set(0.036, by, 0.006);
      espGroup.add(btnCap);
    }

    // Dual USB-C metallic ports on right edge
    for (const uy of [-0.012, 0.012]) {
      const usb = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.013, 0.011, 0.0065)), steelMat);
      usb.position.set(0.051, uy, 0.005);
      espGroup.add(usb);
    }

    // Black 22-pin header rails + 18 individual gold pins top & bottom
    for (const py of [-0.023, 0.023]) {
      const rail = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.088, 0.0045, 0.006)), plasticDarkMat);
      rail.position.set(0.002, py, 0.005);
      espGroup.add(rail);
      for (let i = 0; i < 18; i++) {
        const pin = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.0018, 0.0018, 0.012)), goldMat);
        pin.position.set(-0.038 + i * 0.0047, py, 0.006);
        espGroup.add(pin);
      }
    }

    // Live RGB heartbeat status LED
    this.espLedMat = this.m(
      new THREE.MeshStandardMaterial({
        color: 0x22c55e,
        emissive: 0x22c55e,
        emissiveIntensity: 1.8,
      }),
    );
    const espLed = new THREE.Mesh(this.g(new THREE.SphereGeometry(0.0036, 10, 10)), this.espLedMat);
    espLed.position.set(0.012, 0.012, 0.0055);
    espGroup.add(espLed);

    // Companion MicroSD SPI module right below ESP32-S3 with protruding red/black MicroSD card
    const sdBoard = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.044, 0.026, 0.004)), pcbBlueEdgeMat);
    sdBoard.position.set(-0.024, -0.048, 0.001);
    espGroup.add(sdBoard);
    const sdSlot = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.024, 0.018, 0.005)), steelMat);
    sdSlot.position.set(-0.028, -0.048, 0.005);
    espGroup.add(sdSlot);
    const sdCardRed = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.012, 0.013, 0.002)), redMat);
    sdCardRed.position.set(-0.044, -0.048, 0.005);
    espGroup.add(sdCardRed);

    this.registerPart({
      id: "esp32",
      group: espGroup,
      basePos: espBasePos,
      explodedOffset: new THREE.Vector3(-0.07, 0.06, 0.16),
      focusPos: new THREE.Vector3(-0.15, 0.21, 0.44),
      focusLook: new THREE.Vector3(-0.135, 0.16, 0.01),
      highlightMats: [espFrontMat],
    });

    // ===== 2. PROTECTIONS PCB + ANIMATED 12V FAIL-SAFE SOLENOID ACTUATOR =====
    const protGroup = new THREE.Group();
    const protBasePos = new THREE.Vector3(0.012, 0.175, zMount);
    protGroup.position.copy(protBasePos);

    const protFrontMat = this.m(
      new THREE.MeshStandardMaterial({
        map: tex.protectionsPcb,
        roughness: 0.34,
        metalness: 0.18,
      }),
    );
    const protMats = [
      pcbGreenEdgeMat,
      pcbGreenEdgeMat,
      pcbGreenEdgeMat,
      pcbGreenEdgeMat,
      protFrontMat,
      pcbGreenEdgeMat,
    ];
    const protPcb = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.122, 0.066, 0.005)), protMats);
    protPcb.castShadow = true;
    protGroup.add(protPcb);
    this.addCornerStandoffs(protGroup, 0.122, 0.066, 0, brassMat, steelMat);

    // 4 Exact 1% Color-Coded Axial Resistors (100k, 22k, 100R, 10k) with silver bent leads
    const resistorTextures = [tex.res100k, tex.res22k, tex.res100r, tex.res10k];
    for (let i = 0; i < 4; i++) {
      const ry = 0.019 - i * 0.011;
      const rMat = this.m(
        new THREE.MeshStandardMaterial({ map: resistorTextures[i], roughness: 0.36, metalness: 0.1 }),
      );
      const rBody = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.0028, 0.0028, 0.018, 12)), rMat);
      rBody.rotation.z = Math.PI / 2;
      rBody.position.set(-0.036, ry, 0.007);
      protGroup.add(rBody);

      const lead = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.0007, 0.0007, 0.028, 6)), steelMat);
      lead.rotation.z = Math.PI / 2;
      lead.position.set(-0.036, ry, 0.007);
      protGroup.add(lead);
    }

    // Yellow 100nF ceramic cap + Orange glass 3.3V Zener + Black 10uF electrolytic + SMBJ15A TVS
    const cap100n = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.007, 0.006, 0.005)), yellowCapMat);
    cap100n.position.set(-0.016, 0.017, 0.006);
    protGroup.add(cap100n);

    const zener = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0018, 0.0018, 0.011, 10)),
      orangeGlassMat,
    );
    zener.rotation.z = Math.PI / 2;
    zener.position.set(-0.016, 0.005, 0.006);
    protGroup.add(zener);

    const cap10u = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0042, 0.0042, 0.011, 12)),
      plasticDarkMat,
    );
    cap10u.rotation.x = Math.PI / 2;
    cap10u.position.set(-0.016, -0.011, 0.008);
    protGroup.add(cap10u);
    const cap10uTop = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0038, 0.0038, 0.001, 12)),
      steelMat,
    );
    cap10uTop.rotation.x = Math.PI / 2;
    cap10uTop.position.set(-0.016, -0.011, 0.0138);
    protGroup.add(cap10uTop);

    // 2 x PC817 DIP-4 Optocouplers with silver gull-wing pins
    for (const oy of [-0.01, 0.01]) {
      const opto = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.012, 0.009, 0.006)), plasticDarkMat);
      opto.position.set(0.004, oy, 0.006);
      protGroup.add(opto);
      for (const px of [-0.0035, 0.0035]) {
        for (const py of [-0.0055, 0.0055]) {
          const pin = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.0014, 0.0022, 0.004)), steelMat);
          pin.position.set(0.004 + px, oy + py, 0.004);
          protGroup.add(pin);
        }
      }
    }

    // Upright IRLZ44N TO-220 MOSFET with aluminum heatsink tab & 3 G/D/S legs
    const mosBody = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.018, 0.016, 0.008)), plasticDarkMat);
    mosBody.position.set(0.032, 0.008, 0.019);
    mosBody.castShadow = true;
    protGroup.add(mosBody);
    const mosTab = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.018, 0.012, 0.003)), steelMat);
    mosTab.position.set(0.032, 0.02, 0.017);
    protGroup.add(mosTab);
    const mosHole = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0028, 0.0028, 0.004, 10)),
      darkMetalMat,
    );
    mosHole.rotation.x = Math.PI / 2;
    mosHole.position.set(0.032, 0.021, 0.017);
    protGroup.add(mosHole);
    for (const lx of [-0.005, 0, 0.005]) {
      const leg = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.0009, 0.0009, 0.014, 6)), steelMat);
      leg.rotation.x = Math.PI / 2;
      leg.position.set(0.032 + lx, -0.002, 0.011);
      protGroup.add(leg);
    }

    // 1N4007 Flyback diode (black cylinder with crisp silver cathode ring)
    const diodeBody = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0032, 0.0032, 0.016, 12)),
      plasticDarkMat,
    );
    diodeBody.rotation.z = Math.PI / 2;
    diodeBody.position.set(0.032, -0.015, 0.008);
    protGroup.add(diodeBody);
    const diodeBand = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0034, 0.0034, 0.0032, 12)),
      steelMat,
    );
    diodeBand.rotation.z = Math.PI / 2;
    diodeBand.position.set(0.037, -0.015, 0.008);
    protGroup.add(diodeBand);

    // Green 4-pin screw terminal block on right edge
    const protTerm = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.011, 0.038, 0.012)), greenTermMat);
    protTerm.position.set(0.054, -0.004, 0.008);
    protGroup.add(protTerm);

    this.solenoidLedMat = this.m(
      new THREE.MeshStandardMaterial({
        color: 0xef4444,
        emissive: 0xef4444,
        emissiveIntensity: 2.0,
      }),
    );
    const solLed = new THREE.Mesh(this.g(new THREE.SphereGeometry(0.0036, 10, 10)), this.solenoidLedMat);
    solLed.position.set(0.05, 0.023, 0.006);
    protGroup.add(solLed);

    // === ANIMATED 12V FAIL-SAFE SOLENOID GATE ACTUATOR (Mounted Upper-Right Exterior) ===
    const solUnit = new THREE.Group();
    solUnit.position.set(0.365, -0.005, 0.075);
    const solBodyMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x222731, roughness: 0.34, metalness: 0.82 }),
    );
    // Open-frame machined steel yoke + visible copper coil inside
    const solYoke = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.068, 0.044, 0.044)), solBodyMat);
    solYoke.castShadow = true;
    solUnit.add(solYoke);
    const solCoil = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.017, 0.017, 0.052, 16)),
      copperMat,
    );
    solCoil.rotation.z = Math.PI / 2;
    solCoil.position.set(0, 0, 0.004);
    solUnit.add(solCoil);

    // Mounting flange with 4 bolts
    const solFlange = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.008, 0.062, 0.056)), steelMat);
    solFlange.position.set(-0.034, 0, 0);
    solUnit.add(solFlange);

    // Real 3D helical steel return spring around plunger shaft
    const helixPts: THREE.Vector3[] = [];
    const springTurns = 5;
    const springSteps = 48;
    const springLen = 0.024;
    for (let i = 0; i <= springSteps; i++) {
      const t = i / springSteps;
      const angle = t * springTurns * Math.PI * 2;
      helixPts.push(
        new THREE.Vector3(t * springLen, Math.cos(angle) * 0.0098, Math.sin(angle) * 0.0098),
      );
    }
    const springCurve = new THREE.CatmullRomCurve3(helixPts);
    this.solenoidSpringMesh = new THREE.Mesh(
      this.g(new THREE.TubeGeometry(springCurve, 56, 0.0013, 6, false)),
      steelMat,
    );
    this.solenoidSpringMesh.position.set(0.034, 0, 0);
    solUnit.add(this.solenoidSpringMesh);

    // Moving solid brass plunger bolt (slides OUT when locked, IN when fail-safe open)
    this.solenoidPlungerGroup = new THREE.Group();
    const plungerRod = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0075, 0.0075, 0.056, 14)),
      brassMat,
    );
    plungerRod.rotation.z = Math.PI / 2;
    plungerRod.position.set(0.056, 0, 0);
    this.solenoidPlungerGroup.add(plungerRod);

    const plungerTip = new THREE.Mesh(
      this.g(new THREE.ConeGeometry(0.0075, 0.01, 14)),
      brassMat,
    );
    plungerTip.rotation.z = -Math.PI / 2;
    plungerTip.position.set(0.089, 0, 0);
    this.solenoidPlungerGroup.add(plungerTip);

    solUnit.add(this.solenoidPlungerGroup);
    protGroup.add(solUnit);

    this.registerPart({
      id: "protections",
      group: protGroup,
      basePos: protBasePos,
      explodedOffset: new THREE.Vector3(0.0, 0.075, 0.18),
      focusPos: new THREE.Vector3(0.06, 0.21, 0.48),
      focusLook: new THREE.Vector3(0.05, 0.17, 0.02),
      highlightMats: [protFrontMat, solBodyMat],
    });

    // ===== 3. LUCKFOX PICO ULTRA W + IP67 OVERHEAD BULLET CAMERA (Upper Right) =====
    const luckGroup = new THREE.Group();
    const luckBasePos = new THREE.Vector3(0.155, 0.175, zMount);
    luckGroup.position.copy(luckBasePos);

    const luckFrontMat = this.m(
      new THREE.MeshStandardMaterial({
        map: tex.luckfoxPcb,
        roughness: 0.34,
        metalness: 0.22,
      }),
    );
    const luckMats = [
      pcbPurpleEdgeMat,
      pcbPurpleEdgeMat,
      pcbPurpleEdgeMat,
      pcbPurpleEdgeMat,
      luckFrontMat,
      pcbPurpleEdgeMat,
    ];
    const luckPcb = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.092, 0.064, 0.005)), luckMats);
    luckPcb.castShadow = true;
    luckGroup.add(luckPcb);
    this.addCornerStandoffs(luckGroup, 0.092, 0.064, 0, brassMat, steelMat);

    // RV1106G3 NPU SoC + NAND flash
    const soc = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.024, 0.024, 0.0045)), plasticDarkMat);
    soc.position.set(-0.006, 0.002, 0.0048);
    luckGroup.add(soc);

    // Gold SMA connector + articulated black Wi-Fi 6 rubber-duck antenna
    const sma = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.0042, 0.0042, 0.015, 12)), goldMat);
    sma.position.set(0.028, 0.036, 0.003);
    luckGroup.add(sma);
    const wifiAnt = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0034, 0.0048, 0.078, 12)),
      plasticDarkMat,
    );
    wifiAnt.position.set(0.028, 0.08, 0.003);
    luckGroup.add(wifiAnt);

    this.luckfoxLedMat = this.m(
      new THREE.MeshStandardMaterial({
        color: 0xa855f7,
        emissive: 0xa855f7,
        emissiveIntensity: 1.8,
      }),
    );
    const lLed = new THREE.Mesh(this.g(new THREE.SphereGeometry(0.0036, 10, 10)), this.luckfoxLedMat);
    lLed.position.set(-0.032, 0.02, 0.0055);
    luckGroup.add(lLed);

    // MIPI-CSI Orange Ribbon Flex arching out to SC3336 IP67 Bullet Camera
    const csiCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.036, 0.005, 0.005),
      new THREE.Vector3(0.11, 0.045, 0.055),
      new THREE.Vector3(0.19, 0.125, 0.08),
    ]);
    const csiFlex = new THREE.Mesh(
      this.g(new THREE.TubeGeometry(csiCurve, 18, 0.0028, 6, false)),
      flexOrangeMat,
    );
    luckGroup.add(csiFlex);

    // Compact IP67 Overhead Bullet Camera (SC3336) mounted upper-right
    const camUnit = new THREE.Group();
    camUnit.position.set(0.22, 0.145, 0.085);
    camUnit.rotation.set(0.24, -0.35, -0.18);

    const camCyl = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.024, 0.024, 0.072, 18)),
      whiteHousingMat,
    );
    camCyl.rotation.x = Math.PI / 2;
    camCyl.castShadow = true;
    camUnit.add(camCyl);

    const camHood = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0265, 0.0265, 0.022, 18, 1, true, -Math.PI * 0.35, Math.PI * 1.15)),
      whiteHousingMat,
    );
    camHood.rotation.x = Math.PI / 2;
    camHood.position.set(0, 0.004, 0.04);
    camUnit.add(camHood);

    const camBezel = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.021, 0.021, 0.006, 18)),
      plasticDarkMat,
    );
    camBezel.rotation.x = Math.PI / 2;
    camBezel.position.set(0, 0, 0.036);
    camUnit.add(camBezel);

    const camLens = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.012, 0.012, 0.007, 16)),
      lensGlassMat,
    );
    camLens.rotation.x = Math.PI / 2;
    camLens.position.set(0, 0, 0.038);
    camUnit.add(camLens);

    const camIrRing = new THREE.Mesh(
      this.g(new THREE.TorusGeometry(0.0165, 0.0014, 8, 20)),
      this.luckfoxLedMat,
    );
    camIrRing.position.set(0, 0, 0.0395);
    camUnit.add(camIrRing);

    luckGroup.add(camUnit);

    this.registerPart({
      id: "luckfox",
      group: luckGroup,
      basePos: luckBasePos,
      explodedOffset: new THREE.Vector3(0.08, 0.06, 0.15),
      focusPos: new THREE.Vector3(0.24, 0.25, 0.52),
      focusLook: new THREE.Vector3(0.22, 0.21, 0.03),
      highlightMats: [luckFrontMat],
    });

    // ===== 4. DUAL XL4015 BUCK DC-DC 12V -> 5V + FERRITE CHOKE (Mid Left) =====
    const buckGroup = new THREE.Group();
    const buckBasePos = new THREE.Vector3(-0.132, 0.022, zMount);
    buckGroup.position.copy(buckBasePos);

    const buckCleanMat = this.m(
      new THREE.MeshStandardMaterial({ map: tex.buckCleanPcb, roughness: 0.34, metalness: 0.2 }),
    );
    const buckPowerMat = this.m(
      new THREE.MeshStandardMaterial({ map: tex.buckPowerPcb, roughness: 0.34, metalness: 0.2 }),
    );

    const buckConfigs: Array<{ x: number; mat: THREE.MeshStandardMaterial; isClean: boolean }> = [
      { x: -0.04, mat: buckCleanMat, isClean: true },
      { x: 0.04, mat: buckPowerMat, isClean: false },
    ];

    for (const cfg of buckConfigs) {
      const bMats = [
        pcbBlueEdgeMat,
        pcbBlueEdgeMat,
        pcbBlueEdgeMat,
        pcbBlueEdgeMat,
        cfg.mat,
        pcbBlueEdgeMat,
      ];
      const bBoard = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.072, 0.052, 0.005)), bMats);
      bBoard.position.set(cfg.x, 0, 0);
      bBoard.castShadow = true;
      buckGroup.add(bBoard);

      // Wound toroidal inductor (ferrite core + copper coil glow)
      const toroid = new THREE.Mesh(this.g(new THREE.TorusGeometry(0.0105, 0.0046, 12, 20)), copperMat);
      toroid.position.set(cfg.x - 0.013, 0.005, 0.011);
      buckGroup.add(toroid);

      // XL4015 TO-263 IC + SS54 Schottky diode
      const xlIc = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.011, 0.01, 0.005)), plasticDarkMat);
      xlIc.position.set(cfg.x + 0.004, 0.004, 0.0055);
      buckGroup.add(xlIc);

      // 2 Aluminum SMD electrolytic caps with dark polarity bar
      for (const cy of [-0.014, 0.014]) {
        const cap = new THREE.Mesh(
          this.g(new THREE.CylinderGeometry(0.0062, 0.0062, 0.016, 14)),
          steelMat,
        );
        cap.rotation.x = Math.PI / 2;
        cap.position.set(cfg.x + 0.02, cy, 0.011);
        buckGroup.add(cap);
      }

      // Blue precision 3296W multiturn trimpot with brass screw
      const trim = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.012, 0.009, 0.011)), blueTrimMat);
      trim.position.set(cfg.x - 0.013, -0.015, 0.008);
      buckGroup.add(trim);
      const screw = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.0023, 0.0023, 0.003, 8)), brassMat);
      screw.rotation.x = Math.PI / 2;
      screw.position.set(cfg.x - 0.013, -0.015, 0.0145);
      buckGroup.add(screw);

      // Cyan power indicator LED
      const buckLed = new THREE.Mesh(
        this.g(new THREE.SphereGeometry(0.0026, 8, 8)),
        this.m(
          new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            emissive: 0x38bdf8,
            emissiveIntensity: 1.5,
          }),
        ),
      );
      buckLed.position.set(cfg.x + 0.028, 0, 0.005);
      buckGroup.add(buckLed);

      // Clip-on dark ferrite EMI choke core on Buck #1 clean output
      if (cfg.isClean) {
        const ferrite = new THREE.Mesh(
          this.g(new THREE.CylinderGeometry(0.0075, 0.0075, 0.02, 14)),
          plasticDarkMat,
        );
        ferrite.position.set(cfg.x, 0.036, 0.01);
        buckGroup.add(ferrite);
      }
    }

    this.registerPart({
      id: "bucks",
      group: buckGroup,
      basePos: buckBasePos,
      explodedOffset: new THREE.Vector3(-0.08, 0.0, 0.16),
      focusPos: new THREE.Vector3(-0.15, 0.04, 0.44),
      focusLook: new THREE.Vector3(-0.132, 0.022, 0.02),
      highlightMats: [buckCleanMat, buckPowerMat],
    });

    // ===== 5. MPPT SOLAR CHARGE CONTROLLER + 100W MONOCRYSTALLINE SOLAR PANEL =====
    const mpptGroup = new THREE.Group();
    const mpptBasePos = new THREE.Vector3(0.105, 0.022, zMount + 0.016);
    mpptGroup.position.copy(mpptBasePos);

    const mpptBodyMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.34, metalness: 0.62 }),
    );
    const mpptBody = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.168, 0.096, 0.044)), mpptBodyMat);
    mpptBody.castShadow = true;
    mpptGroup.add(mpptBody);

    // Extruded rear aluminum heatsink fins
    for (let i = 0; i < 8; i++) {
      const fin = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.0055, 0.092, 0.048)), brushedAluMat);
      fin.position.set(-0.072 + i * 0.0205, 0, -0.005);
      mpptGroup.add(fin);
    }

    // High-res backlit MPPT LCD (switches between Active & Idle)
    this.mpptLcdMat = this.m(new THREE.MeshBasicMaterial({ map: tex.mpptLcdActive }));
    const lcd = new THREE.Mesh(this.g(new THREE.PlaneGeometry(0.104, 0.05)), this.mpptLcdMat);
    lcd.position.set(0, 0.014, 0.023);
    mpptGroup.add(lcd);

    // 3 Tactile menu buttons below LCD
    for (const bx of [-0.026, 0, 0.026]) {
      const btn = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.0045, 0.0045, 0.004, 12)), steelMat);
      btn.rotation.x = Math.PI / 2;
      btn.position.set(bx, -0.022, 0.023);
      mpptGroup.add(btn);
    }

    // 6-way Green screw terminal strip with 6 brass screws (PV+/-, BAT+/-, LOAD+/-)
    const termStrip = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.142, 0.018, 0.022)), greenTermMat);
    termStrip.position.set(0, -0.046, 0.005);
    mpptGroup.add(termStrip);
    for (let i = 0; i < 6; i++) {
      const s = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.0026, 0.0026, 0.004, 8)), brassMat);
      s.rotation.x = Math.PI / 2;
      s.position.set(-0.055 + i * 0.022, -0.046, 0.017);
      mpptGroup.add(s);
    }

    // === 100W MONOCRYSTALLINE SOLAR PANEL (Angled hero presentation above cabinet) ===
    const solarUnit = new THREE.Group();
    solarUnit.position.set(-0.105, 0.42, -0.04);
    solarUnit.rotation.x = 0.44; // Angled toward camera so monocrystalline cells catch studio light

    const solarGlassMat = this.m(
      new THREE.MeshStandardMaterial({
        map: tex.solarCells,
        roughness: 0.14,
        metalness: 0.28,
      }),
    );
    const solarFrame = new THREE.Mesh(
      this.g(new THREE.BoxGeometry(0.56, 0.31, 0.018)),
      brushedAluMat,
    );
    solarFrame.castShadow = true;
    solarUnit.add(solarFrame);

    const solarFace = new THREE.Mesh(this.g(new THREE.PlaneGeometry(0.532, 0.282)), solarGlassMat);
    solarFace.position.set(0, 0, 0.0095);
    solarUnit.add(solarFace);

    // Rear IP67 PV Junction Box + MC4 connectors
    const pvJbox = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.068, 0.054, 0.018)), plasticDarkMat);
    pvJbox.position.set(0.09, -0.08, -0.016);
    solarUnit.add(pvJbox);

    for (const [mx, mcCol] of [
      [0.06, redMat],
      [0.12, plasticDarkMat],
    ] as const) {
      const mc4 = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.0065, 0.0065, 0.036, 10)), mcCol);
      mc4.position.set(mx, -0.13, -0.018);
      solarUnit.add(mc4);
    }

    // Dual rear mounting struts connecting solar frame cleanly toward cabinet top
    for (const sx of [-0.14, 0.14]) {
      const strut = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.016, 0.12, 0.016)), darkMetalMat);
      strut.position.set(sx, -0.15, -0.04);
      strut.rotation.x = -0.44;
      solarUnit.add(strut);
    }

    mpptGroup.add(solarUnit);

    this.registerPart({
      id: "mppt",
      group: mpptGroup,
      basePos: mpptBasePos,
      explodedOffset: new THREE.Vector3(0.07, 0.03, 0.16),
      focusPos: new THREE.Vector3(0.14, 0.22, 0.78),
      focusLook: new THREE.Vector3(0.06, 0.18, 0.02),
      highlightMats: [mpptBodyMat, solarGlassMat],
    });

    // ===== 6. 12V 45Ah LiFePO4 DEEP-CYCLE BATTERY + 15A INLINE BLADE FUSE (Lower Bay) =====
    const batGroup = new THREE.Group();
    const batBasePos = new THREE.Vector3(0.0, -0.185, zMount + 0.038);
    batGroup.position.copy(batBasePos);

    const batFrontMat = this.m(
      new THREE.MeshStandardMaterial({
        map: tex.batteryFront,
        roughness: 0.42,
        metalness: 0.22,
      }),
    );
    const batSideMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x151820, roughness: 0.45, metalness: 0.25 }),
    );
    const batBody = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.34, 0.148, 0.11)), [
      batSideMat,
      batSideMat,
      batSideMat,
      batSideMat,
      batFrontMat,
      batSideMat,
    ]);
    batBody.castShadow = true;
    batGroup.add(batBody);

    const batTop = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.346, 0.022, 0.114)), darkMetalMat);
    batTop.position.set(0, 0.074, 0);
    batGroup.add(batTop);

    // Molded red positive protective rubber boot + brass M6 terminal + hex bolt
    const posBoot = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.028, 0.024, 0.028)), redMat);
    posBoot.position.set(-0.12, 0.094, 0.022);
    batGroup.add(posBoot);

    const negPost = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.011, 0.011, 0.024, 14)), brassMat);
    negPost.position.set(0.12, 0.094, 0.022);
    batGroup.add(negPost);
    const negBolt = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.007, 0.007, 0.008, 6)), steelMat);
    negBolt.position.set(0.12, 0.109, 0.022);
    batGroup.add(negBolt);

    // Inline 15A blade fuse holder (< 10 cm from +) with translucent blue 15A blade
    const fuseHolder = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.038, 0.018, 0.018)), redMat);
    fuseHolder.position.set(-0.07, 0.096, 0.022);
    batGroup.add(fuseHolder);
    const fuse15Blade = new THREE.Mesh(
      this.g(new THREE.BoxGeometry(0.018, 0.01, 0.012)),
      this.m(
        new THREE.MeshStandardMaterial({
          color: 0x3b82f6,
          emissive: 0x1d4ed8,
          emissiveIntensity: 0.45,
          roughness: 0.2,
          transparent: true,
          opacity: 0.88,
        }),
      ),
    );
    fuse15Blade.position.set(-0.07, 0.108, 0.022);
    batGroup.add(fuse15Blade);

    this.registerPart({
      id: "battery",
      group: batGroup,
      basePos: batBasePos,
      explodedOffset: new THREE.Vector3(0.0, -0.07, 0.18),
      focusPos: new THREE.Vector3(0.02, -0.14, 0.58),
      focusLook: new THREE.Vector3(0.0, -0.18, 0.04),
      highlightMats: [batFrontMat, batSideMat],
    });

    // ===== 7. 4x ZEMIC H8C + OPEN-FACE SUMMING JUNCTION BOX + SHIELDED HX711 (Left Exterior) =====
    const cellGroup = new THREE.Group();
    const cellBasePos = new THREE.Vector3(-0.4, -0.02, 0.025);
    cellGroup.position.copy(cellBasePos);

    // Stainless IP67 4-channel summing box with open inspection face showing internal PCB & trimpots
    const jboxMat = brushedAluMat.clone();
    this.mats.push(jboxMat);
    const jboxBack = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.16, 0.115, 0.036)), jboxMat);
    jboxBack.castShadow = true;
    cellGroup.add(jboxBack);

    const jboxPcb = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.142, 0.095, 0.004)), pcbGreenEdgeMat);
    jboxPcb.position.set(0, 0, 0.02);
    cellGroup.add(jboxPcb);

    // 4 Blue multiturn corner trimpots with brass adjustment screws + 4 green input terminal blocks
    for (let i = 0; i < 4; i++) {
      const tx = -0.048 + i * 0.032;
      const tp = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.015, 0.015, 0.01)), blueTrimMat);
      tp.position.set(tx, 0.024, 0.026);
      cellGroup.add(tp);
      const tScrew = new THREE.Mesh(
        this.g(new THREE.CylinderGeometry(0.0024, 0.0024, 0.003, 8)),
        brassMat,
      );
      tScrew.rotation.x = Math.PI / 2;
      tScrew.position.set(tx, 0.024, 0.032);
      cellGroup.add(tScrew);

      const tBlock = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.022, 0.014, 0.011)), greenTermMat);
      tBlock.position.set(tx, -0.028, 0.026);
      cellGroup.add(tBlock);

      // 4 Brass PG7 cable glands along bottom of summing box
      const pg7 = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.006, 0.007, 0.018, 10)), brassMat);
      pg7.position.set(tx, -0.064, 0.004);
      cellGroup.add(pg7);
    }

    // Shielded HX711 24-bit ADC module mounted neatly above summing box
    const hxBoard = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.068, 0.036, 0.005)), pcbGreenEdgeMat);
    hxBoard.position.set(0, 0.092, 0.008);
    hxBoard.castShadow = true;
    cellGroup.add(hxBoard);
    const hxCan = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.036, 0.024, 0.008)), steelMat);
    hxCan.position.set(-0.006, 0.092, 0.014);
    cellGroup.add(hxCan);
    const hxCap = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.004, 0.004, 0.01, 10)),
      plasticDarkMat,
    );
    hxCap.rotation.x = Math.PI / 2;
    hxCap.position.set(0.022, 0.092, 0.014);
    cellGroup.add(hxCap);

    // Real Zemic H8C 1,000 kg Alloy-Steel Shear-Beam Load Cell below summing box
    const beamMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0xc99a3b, roughness: 0.26, metalness: 0.88 }),
    );
    const beam = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.17, 0.036, 0.038)), beamMat);
    beam.position.set(0, -0.155, 0);
    beam.castShadow = true;
    cellGroup.add(beam);

    // Silicone-sealed central strain-gauge bellows pocket
    const strainPocket = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.013, 0.013, 0.042, 16)),
      rubberMat,
    );
    strainPocket.rotation.x = Math.PI / 2;
    strainPocket.position.set(0.008, -0.155, 0);
    cellGroup.add(strainPocket);

    // 2x M12 Hex Mounting Bolts (fixed end) + Stainless Rocker Stud & Rubber Leveling Foot (live end)
    for (const mx of [-0.066, -0.036]) {
      const bolt = new THREE.Mesh(this.g(new THREE.CylinderGeometry(0.007, 0.007, 0.012, 6)), steelMat);
      bolt.position.set(mx, -0.132, 0);
      cellGroup.add(bolt);
    }
    const rockerStud = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.008, 0.008, 0.028, 12)),
      steelMat,
    );
    rockerStud.position.set(0.062, -0.184, 0);
    cellGroup.add(rockerStud);
    const rubberFoot = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.024, 0.026, 0.014, 18)),
      rubberMat,
    );
    rubberFoot.position.set(0.062, -0.2, 0);
    cellGroup.add(rubberFoot);

    // Exact 4-Color Zemic Wheatstone Pigtail (Red E+, Black E-, Green S+, White S-) + Shield Braid
    const zemicColors = [0xef4444, 0x171717, 0x22c55e, 0xf8fafc, 0x94a3b8];
    for (let i = 0; i < 5; i++) {
      const wCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.078, -0.155, 0.002),
        new THREE.Vector3(-0.088 + i * 0.009, -0.11, 0.01),
        new THREE.Vector3(-0.048 + Math.min(i, 3) * 0.032, -0.072, 0.004),
      ]);
      const wire = new THREE.Mesh(
        this.g(new THREE.TubeGeometry(wCurve, 14, i === 4 ? 0.0018 : 0.0024, 8, false)),
        this.m(
          new THREE.MeshStandardMaterial({
            color: zemicColors[i],
            roughness: i === 4 ? 0.3 : 0.5,
            metalness: i === 4 ? 0.85 : 0.1,
          }),
        ),
      );
      cellGroup.add(wire);
    }

    this.registerPart({
      id: "cells_hx711",
      group: cellGroup,
      basePos: cellBasePos,
      explodedOffset: new THREE.Vector3(-0.09, -0.02, 0.08),
      focusPos: new THREE.Vector3(-0.39, -0.03, 0.52),
      focusLook: new THREE.Vector3(-0.4, -0.07, 0.02),
      highlightMats: [jboxMat, beamMat],
    });

    // ===== 8. EXTERNAL 134.2 kHz ALLFLEX RFID PANEL ANTENNA + HDPE 5cm STANDOFFS (Lower Right) =====
    const rfidGroup = new THREE.Group();
    const rfidBasePos = new THREE.Vector3(0.4, -0.11, 0.025);
    rfidGroup.position.copy(rfidBasePos);

    const rfidMat = this.m(
      new THREE.MeshStandardMaterial({ color: 0x1c212b, roughness: 0.44, metalness: 0.22 }),
    );
    const rfidBody = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.16, 0.22, 0.026)), rfidMat);
    rfidBody.castShadow = true;
    rfidGroup.add(rfidBody);

    // Molded horizontal structural ribs
    for (let i = 0; i < 4; i++) {
      const rib = new THREE.Mesh(this.g(new THREE.BoxGeometry(0.146, 0.006, 0.004)), darkMetalMat);
      rib.position.set(0, -0.06 + i * 0.04, 0.014);
      rfidGroup.add(rib);
    }

    // 4 White HDPE 5cm Isolation Standoffs behind panel (keeps RFID insulated from corridor steel)
    for (const sx of [-0.056, 0.056]) {
      for (const sy of [-0.082, 0.082]) {
        const spacer = new THREE.Mesh(
          this.g(new THREE.CylinderGeometry(0.009, 0.009, 0.042, 12)),
          whiteHdpeMat,
        );
        spacer.rotation.x = Math.PI / 2;
        spacer.position.set(sx, sy, -0.032);
        rfidGroup.add(spacer);
      }
    }

    // Glowing copper 134.2 kHz induction coil relief loop
    this.rfidCoilMat = this.m(
      new THREE.MeshStandardMaterial({
        color: 0xd97706,
        emissive: 0xf59e0b,
        emissiveIntensity: 0.5,
        roughness: 0.25,
        metalness: 0.9,
      }),
    );
    const coilLoop = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-0.06, -0.088, 0.016),
        new THREE.Vector3(0.06, -0.088, 0.016),
        new THREE.Vector3(0.06, 0.088, 0.016),
        new THREE.Vector3(-0.06, 0.088, 0.016),
      ],
      true,
      "catmullrom",
      0.08,
    );
    const coil = new THREE.Mesh(
      this.g(new THREE.TubeGeometry(coilLoop, 40, 0.0032, 8, true)),
      this.rfidCoilMat,
    );
    rfidGroup.add(coil);

    // Bottom coaxial PG7 strain-relief gland
    const rfidGland = new THREE.Mesh(
      this.g(new THREE.CylinderGeometry(0.0065, 0.008, 0.022, 10)),
      plasticDarkMat,
    );
    rfidGland.position.set(-0.045, -0.12, 0);
    rfidGroup.add(rfidGland);

    this.rfidLedMat = this.m(
      new THREE.MeshStandardMaterial({
        color: 0x22c55e,
        emissive: 0x22c55e,
        emissiveIntensity: 1.8,
      }),
    );
    const rLed = new THREE.Mesh(this.g(new THREE.SphereGeometry(0.0052, 10, 10)), this.rfidLedMat);
    rLed.position.set(0.056, 0.088, 0.017);
    rfidGroup.add(rLed);

    this.registerPart({
      id: "rfid_panel",
      group: rfidGroup,
      basePos: rfidBasePos,
      explodedOffset: new THREE.Vector3(0.09, -0.03, 0.08),
      focusPos: new THREE.Vector3(0.4, -0.08, 0.5),
      focusLook: new THREE.Vector3(0.4, -0.11, 0.02),
      highlightMats: [rfidMat],
    });

    // ===== 9. ROUTED 3D AWG WIRING HARNESS + LIVE ANIMATED CURRENT PULSES =====
    const pulseGeo = this.g(new THREE.SphereGeometry(0.0044, 8, 8));

    const addRoutedCable = (
      pts: Array<[number, number, number]>,
      color: number,
      radius: number,
      opts: { pulseColor?: number; activeOnly?: boolean; speed?: number; cameraLink?: boolean } = {},
    ) => {
      const curve = new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
      const mat = this.m(
        new THREE.MeshStandardMaterial({
          color,
          roughness: 0.44,
          metalness: 0.16,
          transparent: true,
          opacity: 1,
        }),
      );
      this.cableMats.push(mat);
      const tube = new THREE.Mesh(this.g(new THREE.TubeGeometry(curve, 24, radius, 8, false)), mat);
      this.scene.add(tube);

      if (opts.pulseColor !== undefined) {
        const count = 2;
        for (let i = 0; i < count; i++) {
          const pMat = this.m(
            new THREE.MeshBasicMaterial({
              color: opts.pulseColor,
              transparent: true,
              opacity: 0.95,
            }),
          );
          const pMesh = new THREE.Mesh(pulseGeo, pMat);
          this.scene.add(pMesh);
          this.pulses.push({
            curve,
            mesh: pMesh,
            mat: pMat,
            phase: i / count,
            speed: opts.speed ?? 0.36,
            activeOnly: Boolean(opts.activeOnly),
            cameraLink: Boolean(opts.cameraLink),
          });
        }
      }
    };

    // 12 AWG Solar Panel 100W -> MPPT PV+/- (Amber continuous pulse)
    addRoutedCable(
      [
        [0.06, 0.325, -0.14],
        [0.05, 0.25, -0.11],
        [0.05, 0.09, zMount + 0.005],
        [0.05, -0.024, zMount + 0.022],
      ],
      0xf59e0b,
      0.0046,
      { pulseColor: 0xfde047, speed: 0.34, activeOnly: false },
    );
    addRoutedCable(
      [
        [0.12, 0.325, -0.14],
        [0.11, 0.25, -0.11],
        [0.072, 0.09, zMount + 0.005],
        [0.072, -0.024, zMount + 0.022],
      ],
      0x171717,
      0.0044,
    );

    // 12 AWG Battery 15A Fuse <-> MPPT BAT+/- (Red continuous pulse)
    addRoutedCable(
      [
        [-0.07, -0.088, zMount + 0.06],
        [-0.015, -0.056, zMount + 0.042],
        [0.105, -0.028, zMount + 0.022],
      ],
      0xdc2626,
      0.0048,
      { pulseColor: 0xfca5a5, speed: 0.28, activeOnly: false },
    );
    addRoutedCable(
      [
        [0.12, -0.088, zMount + 0.06],
        [0.135, -0.055, zMount + 0.042],
        [0.13, -0.028, zMount + 0.022],
      ],
      0x171717,
      0.0046,
    );

    // 18 AWG Buck #1 (5.00V Clean + Ferrite) -> ESP32-S3 (Sky continuous pulse)
    addRoutedCable(
      [
        [-0.172, 0.058, zMount + 0.014],
        [-0.172, 0.098, zMount + 0.022],
        [-0.15, 0.148, zMount + 0.014],
      ],
      0x38bdf8,
      0.0032,
      { pulseColor: 0xbae6fd, speed: 0.42, activeOnly: false },
    );

    // 18 AWG Buck #2 (5.10V Power) -> Luckfox Pico Ultra W (Active pulse when crossing)
    addRoutedCable(
      [
        [-0.092, 0.048, zMount + 0.014],
        [0.01, 0.098, zMount + 0.022],
        [0.145, 0.145, zMount + 0.014],
      ],
      0x0ea5e9,
      0.0032,
      { pulseColor: 0x7dd3fc, speed: 0.46, activeOnly: true, cameraLink: true },
    );

    // 22 AWG Yellow ADC Sense (Battery -> Protections 100k/22k -> ESP32 GPIO4)
    addRoutedCable(
      [
        [-0.07, -0.085, zMount + 0.05],
        [-0.024, 0.098, zMount + 0.018],
        [-0.024, 0.162, zMount + 0.014],
      ],
      0xeab308,
      0.0024,
      { pulseColor: 0xfef08a, speed: 0.25, activeOnly: false },
    );

    // 18 AWG Orange/Red MOSFET Solenoid Drive (Protections PCB -> External 12V Solenoid)
    addRoutedCable(
      [
        [0.068, 0.175, zMount + 0.012],
        [0.24, 0.17, 0.002],
        [0.343, 0.17, 0.011],
      ],
      0xf97316,
      0.0034,
      { pulseColor: 0xfdba74, speed: 0.58, activeOnly: true },
    );

    // 22 AWG Green Shielded HX711 -> ESP32-S3 GPIO 5/6 (Active emerald pulse during weighing)
    addRoutedCable(
      [
        [-0.365, 0.072, 0.032],
        [-0.275, 0.098, 0.016],
        [-0.225, 0.168, zMount + 0.018],
        [-0.188, 0.175, zMount + 0.012],
      ],
      0x22c55e,
      0.0034,
      { pulseColor: 0x86efac, speed: 0.56, activeOnly: true },
    );

    // 22 AWG Purple RFID Panel -> ESP32-S3 UART1 (Active purple pulse during crossing)
    addRoutedCable(
      [
        [0.32, -0.11, 0.025],
        [0.265, -0.075, 0.012],
        [0.22, 0.098, zMount + 0.018],
        [-0.088, 0.155, zMount + 0.012],
      ],
      0xa855f7,
      0.0032,
      { pulseColor: 0xe9d5ff, speed: 0.52, activeOnly: true },
    );

    this.applyHighlight();
    this.applyLiveLedState();
  }

  private bindPointerEvents(): void {
    const onPointerDown = (e: PointerEvent) => {
      this.pointerDownXY = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!this.pointerDownXY) return;
      const dist = Math.hypot(
        e.clientX - this.pointerDownXY.x,
        e.clientY - this.pointerDownXY.y,
      );
      this.pointerDownXY = null;
      if (dist > 6) return;

      const hit = this.pickPartAt(e.clientX, e.clientY);
      if (hit) {
        this.selectPart(hit, true);
        this.callbacks.onSelectPart?.(hit);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const hit = this.pickPartAt(e.clientX, e.clientY);
      if (hit !== this.hoveredPart) {
        this.hoveredPart = hit;
        this.canvas.style.cursor = hit ? "pointer" : "grab";
        this.applyHighlight();
        this.callbacks.onHoverPart?.(hit);
      }
    };

    this.canvas.addEventListener("pointerdown", onPointerDown);
    this.canvas.addEventListener("pointerup", onPointerUp);
    this.canvas.addEventListener("pointermove", onPointerMove);

    const origDispose = this.dispose.bind(this);
    this.dispose = () => {
      this.canvas.removeEventListener("pointerdown", onPointerDown);
      this.canvas.removeEventListener("pointerup", onPointerUp);
      this.canvas.removeEventListener("pointermove", onPointerMove);
      origDispose();
    };
  }

  private pickPartAt(clientX: number, clientY: number): ElectricalPartId | null {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    const targets = this.interactiveMeshes
      .filter((entry) => {
        let cur: THREE.Object3D | null = entry.mesh;
        while (cur) {
          if (!cur.visible) return false;
          cur = cur.parent;
        }
        return true;
      })
      .map((entry) => entry.mesh);

    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;

    const first = hits[0].object;
    const found = this.interactiveMeshes.find((entry) => entry.mesh === first);
    return found ? found.partId : null;
  }

  public selectPart(id: ElectricalPartId, focusCamera = true): void {
    this.selectedPart = id;
    this.applyHighlight();
    if (focusCamera) {
      const entry = this.parts.get(id);
      if (entry) {
        const exp = this.explodedTarget;
        this.lerpCamPos = entry.focusPos
          .clone()
          .addScaledVector(entry.explodedOffset, exp * 0.5);
        this.lerpCamLook = entry.focusLook
          .clone()
          .addScaledVector(entry.explodedOffset, exp);
      }
    }
  }

  public resetView(): void {
    this.lerpCamPos = DEFAULT_CAM_POS.clone();
    this.lerpCamLook = DEFAULT_CAM_LOOK.clone();
  }

  public setExploded(exploded: boolean): void {
    this.explodedTarget = exploded ? 1 : 0;
  }

  public setCrossingActive(active: boolean): void {
    this.crossingActive = active;
    this.applyLiveLedState();
  }

  public setCameraAiVisible(visible: boolean): void {
    this.cameraAiVisible = visible;
    const lf = this.parts.get("luckfox");
    if (lf) lf.group.visible = visible;
    this.applyLiveLedState();
  }

  private applyHighlight(): void {
    for (const [id, entry] of this.parts.entries()) {
      const isSelected = id === this.selectedPart;
      const isHovered = id === this.hoveredPart && !isSelected;
      for (const mat of entry.highlightMats) {
        if (isSelected) {
          mat.emissive.setHex(0x3b82f6);
          mat.emissiveIntensity = 0.24;
        } else if (isHovered) {
          mat.emissive.setHex(0x94a3b8);
          mat.emissiveIntensity = 0.14;
        } else {
          mat.emissive.setHex(0x000000);
          mat.emissiveIntensity = 0.0;
        }
      }
    }
  }

  private applyLiveLedState(): void {
    this.mpptLcdMat.map = this.crossingActive
      ? this.texBundle.mpptLcdActive
      : this.texBundle.mpptLcdIdle;
    this.mpptLcdMat.needsUpdate = true;

    this.solenoidLedMat.emissiveIntensity = this.crossingActive ? 2.2 : 0.14;
    this.luckfoxLedMat.emissiveIntensity =
      this.crossingActive && this.cameraAiVisible ? 2.1 : 0.16;
    this.rfidLedMat.emissiveIntensity = this.crossingActive ? 2.2 : 0.28;
  }

  public resize(): void {
    if (this.disposed) return;
    const parent = this.canvas.parentElement;
    const w = Math.max(1, parent ? parent.clientWidth : this.canvas.clientWidth);
    const h = Math.max(1, parent ? parent.clientHeight : this.canvas.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  private startLoop(): void {
    const tick = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);

      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastPerfMs) / 1000));
      this.lastPerfMs = now;
      this.elapsedSec += dt;

      // 1. Smooth Exploded-View interpolation + clean harness fade
      this.explodedCurrent = THREE.MathUtils.lerp(
        this.explodedCurrent,
        this.explodedTarget,
        Math.min(1, dt * 6.5),
      );
      for (const entry of this.parts.values()) {
        entry.group.position
          .copy(entry.basePos)
          .addScaledVector(entry.explodedOffset, this.explodedCurrent);
      }
      this.cabinetDoorGroup.rotation.y = THREE.MathUtils.lerp(
        -1.85,
        -2.32,
        this.explodedCurrent,
      );
      const cableOpacity = THREE.MathUtils.lerp(1.0, 0.22, this.explodedCurrent);
      for (const cm of this.cableMats) {
        cm.opacity = cableOpacity;
      }

      // 2. Animated 12V Fail-Safe Solenoid brass plunger + helical spring compression
      const solTarget = this.crossingActive ? 1 : 0;
      this.solenoidCurrent = THREE.MathUtils.lerp(
        this.solenoidCurrent,
        solTarget,
        Math.min(1, dt * 11),
      );
      this.solenoidPlungerGroup.position.x = this.solenoidCurrent * 0.032;
      this.solenoidSpringMesh.scale.x = 1.0 - this.solenoidCurrent * 0.42;

      // 3. Live heartbeat on ESP32-S3 LED & RFID 134.2 kHz induction coil glow
      this.espLedMat.emissiveIntensity = this.crossingActive
        ? 1.5 + Math.sin(this.elapsedSec * 9.0) * 0.65
        : 0.65 + Math.sin(this.elapsedSec * 2.2) * 0.3;

      this.rfidCoilMat.emissiveIntensity = this.crossingActive
        ? 0.65 + Math.sin(this.elapsedSec * 6.5) * 0.4
        : 0.08;

      // 4. Live animated 3D current-flow pulses along routed AWG cables
      const hidePulsesForExploded = this.explodedCurrent > 0.35;
      for (const p of this.pulses) {
        const shouldShow =
          !hidePulsesForExploded &&
          (!p.activeOnly || this.crossingActive) &&
          (!p.cameraLink || this.cameraAiVisible);
        p.mesh.visible = shouldShow;
        if (shouldShow) {
          p.phase = (p.phase + dt * p.speed) % 1;
          p.curve.getPointAt(p.phase, p.mesh.position);
        }
      }

      // 5. Smooth focus camera glide
      if (this.lerpCamPos && this.lerpCamLook) {
        const a = 1 - Math.exp(-6.2 * dt);
        this.camera.position.lerp(this.lerpCamPos, a);
        this.controls.target.lerp(this.lerpCamLook, a);
        if (
          this.camera.position.distanceTo(this.lerpCamPos) < 0.008 &&
          this.controls.target.distanceTo(this.lerpCamLook) < 0.008
        ) {
          this.lerpCamPos = null;
          this.lerpCamLook = null;
        }
      }

      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.envRT.dispose();
    this.texBundle.dispose();
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.renderer.dispose();
  }
}
