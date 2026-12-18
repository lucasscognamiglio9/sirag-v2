import * as THREE from "three";
import {
  createCabinetNameplateTexture,
  createDiamondPlatePBR,
  type PBRMapSet,
} from "./ShadersAndTextures";

export const PLATFORM_HALF_LEN = 1.4; // 2.80 m commercial walk-over steel deck
export const PLATFORM_HALF_WIDTH = 0.48; // 0.96 m deck width
export const PLATFORM_TOP_Y = 0.19; // Elevated cleanly on real Zemic-style shear-beam cells

export interface BuiltHardwareRig {
  platformDeckGroup: THREE.Group;
  platformDeckMat: THREE.MeshStandardMaterial;
  cabinetShellMat: THREE.MeshStandardMaterial;
  cabinetDoorMat: THREE.MeshStandardMaterial;
  cabinetPlateMesh: THREE.Mesh;
  xRayWireframeGroup: THREE.Group;
  hardwareInteriorGroup: THREE.Group;
  rfidCoilMesh: THREE.Mesh;
  rfidCoilMat: THREE.MeshStandardMaterial;
  rfidLedMat: THREE.MeshStandardMaterial;
  cameraLedMat: THREE.MeshStandardMaterial;
  entryLatchLedMat: THREE.MeshStandardMaterial;
  entryLatchBolt: THREE.Mesh;
  loadCellMats: THREE.MeshStandardMaterial[];
  dispose: () => void;
}

function createSolarPanelTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#0b1a34";
  ctx.fillRect(0, 0, 512, 256);

  const cols = 12;
  const rows = 6;
  const cw = 512 / cols;
  const ch = 256 / rows;

  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 2;
  for (let c = 0; c <= cols; c++) {
    ctx.beginPath();
    ctx.moveTo(c * cw, 0);
    ctx.lineTo(c * cw, 256);
    ctx.stroke();
  }
  for (let r = 0; r <= rows; r++) {
    ctx.beginPath();
    ctx.moveTo(0, r * ch);
    ctx.lineTo(512, r * ch);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(226, 232, 240, 0.35)";
  ctx.lineWidth = 1;
  for (let r = 0; r < rows; r++) {
    const y = r * ch + ch * 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createMpptScreenTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#0c2b1e";
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = "#166534";
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 120);
  ctx.fillStyle = "#4ade80";
  ctx.font = "700 28px ui-monospace, monospace";
  ctx.fillText("13.4V  98%", 18, 52);
  ctx.font = "500 18px ui-monospace, monospace";
  ctx.fillText("PV 18.9V · 6.2A", 18, 96);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Constructs CAD-accurate industrial hardware for the S.I.R.A.G. v2 autonomous weighing station:
 *  - Rigid galvanized steel C-channel weighing platform + diamond-plate deck + cross-braces + rubber mud skirts
 *  - 4 × Zemic H8C-style 1,000 kg shear-beam load cells with leveling rocker feet, bolts & brass glands
 *  - Stainless IP67 4-channel summing junction box + corrugated conduit
 *  - Allflex/Tru-Test style 134.2 kHz ISO RFID panel antenna with coax feed & read LED
 *  - NEMA IP65 cabinet with DIN rail, ESP32-S3, Luckfox Pico Ultra W + external Wi-Fi 6 antenna,
 *    finned MPPT controller with live LCD, and 12V deep-cycle battery
 *  - 200W monocrystalline solar panel on tilt struts + IP67 hooded overhead camera
 */
export function buildSiragHardwareRig(scene: THREE.Scene): BuiltHardwareRig {
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const texs: THREE.Texture[] = [];
  const pbrs: PBRMapSet[] = [];

  const g = <T extends THREE.BufferGeometry>(geo: T): T => {
    geos.push(geo);
    return geo;
  };
  const m = <T extends THREE.Material>(mat: T): T => {
    mats.push(mat);
    return mat;
  };
  const t = <T extends THREE.Texture>(tex: T): T => {
    texs.push(tex);
    return tex;
  };

  const platformDeckGroup = new THREE.Group();
  const xRayWireframeGroup = new THREE.Group();
  const hardwareInteriorGroup = new THREE.Group();
  const loadCellMats: THREE.MeshStandardMaterial[] = [];

  const darkSteelMat = m(
    new THREE.MeshStandardMaterial({
      color: 0x22272f,
      roughness: 0.42,
      metalness: 0.8,
    }),
  );
  const galvSteelMat = m(
    new THREE.MeshStandardMaterial({
      color: 0xcbd3dc,
      roughness: 0.3,
      metalness: 0.88,
    }),
  );
  const stainlessMat = m(
    new THREE.MeshStandardMaterial({
      color: 0xdbe2ea,
      roughness: 0.22,
      metalness: 0.92,
    }),
  );
  const brassMat = m(
    new THREE.MeshStandardMaterial({
      color: 0xd4a437,
      roughness: 0.28,
      metalness: 0.9,
    }),
  );
  const rubberMat = m(
    new THREE.MeshStandardMaterial({
      color: 0x16181c,
      roughness: 0.92,
      metalness: 0.05,
    }),
  );
  const orangeCableMat = m(
    new THREE.MeshStandardMaterial({
      color: 0xea580c,
      roughness: 0.42,
      metalness: 0.1,
    }),
  );
  const conduitMat = m(
    new THREE.MeshStandardMaterial({
      color: 0x1e2229,
      roughness: 0.65,
      metalness: 0.2,
    }),
  );

  // 1. Anchored steel base perimeter bedplate bolted to the concrete slab
  const baseBed = new THREE.Mesh(
    g(new THREE.BoxGeometry(2.9, 0.028, 1.04)),
    darkSteelMat,
  );
  baseBed.position.set(0, 0.054, 0);
  baseBed.receiveShadow = true;
  scene.add(baseBed);

  // 2. 4 × Zemic H8C / Keli SQB 1,000 kg Stainless Shear-Beam Load Cells
  const cellCorners: Array<[number, number]> = [
    [1.24, -0.39], // C1 FL
    [1.24, 0.39], // C2 FR
    [-1.24, -0.39], // C3 RL
    [-1.24, 0.39], // C4 RR
  ];

  // IP67 Stainless 4-channel summing junction box under platform center-left
  const jbox = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.2, 0.06, 0.15)),
    stainlessMat,
  );
  jbox.position.set(-0.22, 0.095, -0.38);
  jbox.castShadow = true;
  hardwareInteriorGroup.add(jbox);

  for (const [cx, cz] of cellCorners) {
    const cellGroup = new THREE.Group();
    cellGroup.position.set(cx, 0.068, cz);

    // Rubber anti-shock leveling pad + steel rocker foot
    const footPad = new THREE.Mesh(
      g(new THREE.CylinderGeometry(0.044, 0.048, 0.018, 16)),
      rubberMat,
    );
    footPad.position.set(0.055, 0.009, 0);
    cellGroup.add(footPad);

    const rockerStud = new THREE.Mesh(
      g(new THREE.CylinderGeometry(0.016, 0.022, 0.036, 12)),
      stainlessMat,
    );
    rockerStud.position.set(0.055, 0.034, 0);
    cellGroup.add(rockerStud);

    // Main machined shear-beam body (glows subtly proportional to real corner kg in X-Ray)
    const beamMat = m(
      new THREE.MeshStandardMaterial({
        color: 0xd97706,
        roughness: 0.26,
        metalness: 0.84,
        emissive: 0xf59e0b,
        emissiveIntensity: 0.06,
      }),
    );
    loadCellMats.push(beamMat);

    const beamBody = new THREE.Mesh(
      g(new THREE.BoxGeometry(0.22, 0.044, 0.054)),
      beamMat,
    );
    beamBody.position.set(0, 0.062, 0);
    beamBody.castShadow = true;
    cellGroup.add(beamBody);

    // Dual M12 hex mounting bolts on fixed end
    for (const bx of [-0.075, -0.035]) {
      const boltHead = new THREE.Mesh(
        g(new THREE.CylinderGeometry(0.011, 0.011, 0.016, 6)),
        stainlessMat,
      );
      boltHead.position.set(bx, 0.09, 0);
      cellGroup.add(boltHead);
    }

    // Recessed circular strain-gauge sealing bellows
    const gaugeCap = new THREE.Mesh(
      g(new THREE.CylinderGeometry(0.017, 0.017, 0.058, 14)),
      stainlessMat,
    );
    gaugeCap.rotation.x = Math.PI / 2;
    gaugeCap.position.set(0.01, 0.062, 0);
    cellGroup.add(gaugeCap);

    // Brass PG7 cable gland exiting fixed end
    const gland = new THREE.Mesh(
      g(new THREE.CylinderGeometry(0.01, 0.01, 0.028, 10)),
      brassMat,
    );
    gland.rotation.z = Math.PI / 2;
    gland.position.set(-0.12, 0.062, 0);
    cellGroup.add(gland);

    hardwareInteriorGroup.add(cellGroup);

    // Shielded orange HX711 cable from load cell gland to summing junction box
    const cable = new THREE.Mesh(
      g(
        new THREE.TubeGeometry(
          new THREE.CatmullRomCurve3([
            new THREE.Vector3(cx - 0.13, 0.13, cz),
            new THREE.Vector3(cx * 0.4, 0.09, cz * 0.45 - 0.16),
            new THREE.Vector3(-0.22, 0.095, -0.38),
          ]),
          16,
          0.008,
          8,
          false,
        ),
      ),
      orangeCableMat,
    );
    hardwareInteriorGroup.add(cable);
  }

  // Armored flexible conduit routing from junction box up into the IP65 NEMA cabinet
  const mainConduit = new THREE.Mesh(
    g(
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(-0.22, 0.095, -0.38),
          new THREE.Vector3(-0.35, 0.095, -0.88),
          new THREE.Vector3(-0.35, 1.12, -0.88),
        ]),
        18,
        0.018,
        10,
        false,
      ),
    ),
    conduitMat,
  );
  scene.add(mainConduit);

  // 3. Modular Galvanized C-Channel Steel Weighing Platform + Diamond-Plate Deck
  const deckPbr = createDiamondPlatePBR();
  pbrs.push(deckPbr);
  const platformDeckMat = m(
    new THREE.MeshStandardMaterial({
      map: deckPbr.map,
      bumpMap: deckPbr.bumpMap,
      bumpScale: 0.016,
      roughnessMap: deckPbr.roughnessMap,
      roughness: 0.68,
      metalness: 0.78,
      transparent: false,
      opacity: 1.0,
    }),
  );

  const deckGeo = g(
    new THREE.BoxGeometry(PLATFORM_HALF_LEN * 2, 0.032, PLATFORM_HALF_WIDTH * 2),
  );
  const deck = new THREE.Mesh(deckGeo, platformDeckMat);
  deck.position.set(0, PLATFORM_TOP_Y - 0.016, 0);
  deck.castShadow = true;
  deck.receiveShadow = true;
  platformDeckGroup.add(deck);

  // Structural C-channel steel side rails + 5 transverse underside cross-beams
  const sideBeamGeo = g(new THREE.BoxGeometry(PLATFORM_HALF_LEN * 2, 0.056, 0.036));
  for (const side of [-1, 1]) {
    const beam = new THREE.Mesh(sideBeamGeo, galvSteelMat);
    beam.position.set(0, PLATFORM_TOP_Y - 0.032, side * (PLATFORM_HALF_WIDTH - 0.018));
    beam.castShadow = true;
    platformDeckGroup.add(beam);

    // Heavy-duty black rubber mud-guard skirt along platform sides
    const skirt = new THREE.Mesh(
      g(new THREE.BoxGeometry(PLATFORM_HALF_LEN * 2 - 0.08, 0.065, 0.012)),
      rubberMat,
    );
    skirt.position.set(0, PLATFORM_TOP_Y - 0.085, side * (PLATFORM_HALF_WIDTH - 0.01));
    platformDeckGroup.add(skirt);
  }

  const crossBeamGeo = g(new THREE.BoxGeometry(0.05, 0.044, PLATFORM_HALF_WIDTH * 2 - 0.06));
  for (const bx of [-1.24, -0.62, 0, 0.62, 1.24]) {
    const cb = new THREE.Mesh(crossBeamGeo, darkSteelMat);
    cb.position.set(bx, PLATFORM_TOP_Y - 0.046, 0);
    hardwareInteriorGroup.add(cb);
  }

  // 4 corner stainless load-cell inspection hatch plates flush on the deck
  const hatchGeo = g(new THREE.BoxGeometry(0.16, 0.008, 0.12));
  for (const [cx, cz] of cellCorners) {
    const hatch = new THREE.Mesh(hatchGeo, stainlessMat);
    hatch.position.set(cx, PLATFORM_TOP_Y + 0.003, cz);
    platformDeckGroup.add(hatch);
  }

  scene.add(platformDeckGroup);

  // Sloped diamond-plate galvanized entry & exit ramps bolted to concrete slab
  const rampMat = m(
    new THREE.MeshStandardMaterial({
      color: 0x56606b,
      roughness: 0.48,
      metalness: 0.74,
    }),
  );
  const rampGeo = g(new THREE.BoxGeometry(0.52, 0.032, PLATFORM_HALF_WIDTH * 2));
  for (const dir of [-1, 1]) {
    const ramp = new THREE.Mesh(rampGeo, rampMat);
    ramp.position.set(dir * (PLATFORM_HALF_LEN + 0.24), 0.115, 0);
    ramp.rotation.z = dir * -0.27;
    ramp.receiveShadow = true;
    scene.add(ramp);
  }

  const deckWire = new THREE.LineSegments(
    g(new THREE.EdgesGeometry(deckGeo)),
    m(new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.5 })),
  );
  deckWire.position.copy(deck.position);
  xRayWireframeGroup.add(deckWire);

  // 4. Allflex/Tru-Test style 134.2 kHz ISO RFID Panel Antenna on forward left corridor wall
  // Mounted forward of deck center so the ear tag passes the coil right when all 4 hooves are on the scale
  const rfidGroup = new THREE.Group();
  rfidGroup.position.set(0.52, 1.06, -0.585);

  const rfidPanel = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.98, 0.54, 0.048)),
    m(new THREE.MeshStandardMaterial({ color: 0x22262e, roughness: 0.45, metalness: 0.22 })),
  );
  rfidPanel.castShadow = true;
  rfidGroup.add(rfidPanel);

  // Subtle molded industrial ribs on RFID panel face
  const ribMat = m(
    new THREE.MeshStandardMaterial({ color: 0x2c323c, roughness: 0.5, metalness: 0.25 }),
  );
  for (const ry of [-0.11, 0, 0.11]) {
    const rib = new THREE.Mesh(g(new THREE.BoxGeometry(0.86, 0.02, 0.012)), ribMat);
    rib.position.set(0, ry, 0.024);
    rfidGroup.add(rib);
  }

  // Beveled aluminum mounting rails clamping RFID panel to stanchion rails
  for (const ry of [-0.21, 0.21]) {
    const bracket = new THREE.Mesh(
      g(new THREE.BoxGeometry(1.02, 0.032, 0.062)),
      galvSteelMat,
    );
    bracket.position.set(0, ry, -0.01);
    rfidGroup.add(bracket);
  }

  // Real rectangular hollow copper/emerald induction coil loop ONLY revealed in X-Ray mode
  const rfidCoilMat = m(
    new THREE.MeshStandardMaterial({
      color: 0x34d399,
      roughness: 0.28,
      metalness: 0.78,
      emissive: 0x10b981,
      emissiveIntensity: 0.85,
    }),
  );
  const coilLoop = new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(-0.42, -0.19, 0.028),
      new THREE.Vector3(0.42, -0.19, 0.028),
      new THREE.Vector3(0.42, 0.19, 0.028),
      new THREE.Vector3(-0.42, 0.19, 0.028),
    ],
    true,
    "catmullrom",
    0.08,
  );
  const rfidCoilMesh = new THREE.Mesh(
    g(new THREE.TubeGeometry(coilLoop, 40, 0.014, 8, true)),
    rfidCoilMat,
  );
  rfidCoilMesh.position.copy(rfidGroup.position);
  rfidCoilMesh.visible = false;
  hardwareInteriorGroup.add(rfidCoilMesh);

  // Corner green status LED on real RFID reader panel
  const rfidLedMat = m(
    new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x22c55e,
      emissiveIntensity: 0.4,
    }),
  );
  const rfidLed = new THREE.Mesh(g(new THREE.SphereGeometry(0.012, 10, 10)), rfidLedMat);
  rfidLed.position.set(0.42, 0.21, 0.028);
  rfidGroup.add(rfidLed);
  scene.add(rfidGroup);

  // 5. Industrial Square Steel Mast + 200W Solar Panel + IP67 Overhead Camera + NEMA IP65 Cabinet
  const mastX = -0.35;
  const mastZ = -1.14;

  const mast = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.115, 3.92, 0.115)),
    darkSteelMat,
  );
  mast.position.set(mastX, 2.0, mastZ);
  mast.castShadow = true;
  scene.add(mast);

  // Bolted gusseted mast base plate
  const mastBase = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.36, 0.028, 0.36)),
    darkSteelMat,
  );
  mastBase.position.set(mastX, 0.056, mastZ);
  scene.add(mastBase);

  for (const bx of [-0.13, 0.13]) {
    for (const bz of [-0.13, 0.13]) {
      const bolt = new THREE.Mesh(
        g(new THREE.CylinderGeometry(0.012, 0.012, 0.032, 6)),
        stainlessMat,
      );
      bolt.position.set(mastX + bx, 0.072, mastZ + bz);
      scene.add(bolt);
    }
  }

  // Cantilevered camera arm with diagonal brace gusset
  const arm = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.068, 0.068, 1.54)),
    darkSteelMat,
  );
  arm.position.set(mastX, 3.68, mastZ + 0.74);
  arm.castShadow = true;
  scene.add(arm);

  const armBrace = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.045, 0.045, 0.75)),
    darkSteelMat,
  );
  armBrace.position.set(mastX, 3.44, mastZ + 0.28);
  armBrace.rotation.x = -0.78;
  scene.add(armBrace);

  // IP67 Overhead Bullet Camera with sunshield hood & live status LED ring
  const camGroup = new THREE.Group();
  camGroup.position.set(mastX, 3.56, 0.26);
  camGroup.rotation.x = 0.25;

  const camHousing = new THREE.Mesh(
    g(new THREE.CylinderGeometry(0.068, 0.076, 0.22, 20)),
    m(new THREE.MeshStandardMaterial({ color: 0xf4f6f9, roughness: 0.24, metalness: 0.15 })),
  );
  camHousing.castShadow = true;
  camGroup.add(camHousing);

  const camHood = new THREE.Mesh(
    g(new THREE.CylinderGeometry(0.082, 0.082, 0.12, 20, 1, true, 0, Math.PI * 1.25)),
    darkSteelMat,
  );
  camHood.position.set(0, -0.06, 0);
  camGroup.add(camHood);

  const lens = new THREE.Mesh(
    g(new THREE.CylinderGeometry(0.046, 0.046, 0.025, 20)),
    m(new THREE.MeshStandardMaterial({ color: 0x0a0d12, roughness: 0.06, metalness: 0.92 })),
  );
  lens.position.set(0, -0.11, 0);
  camGroup.add(lens);

  const cameraLedMat = m(
    new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: 0xe2e8f0,
      emissiveIntensity: 0.65,
    }),
  );
  const ledRing = new THREE.Mesh(
    g(new THREE.TorusGeometry(0.056, 0.006, 10, 24)),
    cameraLedMat,
  );
  ledRing.rotation.x = Math.PI / 2;
  ledRing.position.set(0, -0.112, 0);
  camGroup.add(ledRing);
  scene.add(camGroup);

  // 200W Monocrystalline Solar Panel on galvanized tilt-mount strut brackets
  const solarTex = t(createSolarPanelTexture());
  const panelGroup = new THREE.Group();
  panelGroup.position.set(mastX, 3.98, mastZ - 0.04);
  panelGroup.rotation.x = 0.42;

  const frame = new THREE.Mesh(
    g(new THREE.BoxGeometry(1.56, 0.046, 0.98)),
    galvSteelMat,
  );
  frame.castShadow = true;
  panelGroup.add(frame);

  const cellsMesh = new THREE.Mesh(
    g(new THREE.PlaneGeometry(1.48, 0.9)),
    m(new THREE.MeshStandardMaterial({ map: solarTex, roughness: 0.12, metalness: 0.45 })),
  );
  cellsMesh.rotation.x = -Math.PI / 2;
  cellsMesh.position.y = 0.025;
  panelGroup.add(cellsMesh);

  // Rear photovoltaic junction box
  const pvJbox = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.16, 0.035, 0.14)),
    darkSteelMat,
  );
  pvJbox.position.set(0, -0.035, 0.15);
  panelGroup.add(pvJbox);
  scene.add(panelGroup);

  // 6. IP65 NEMA Hinged Cabinet + Complete Internal Electronics Bay (DIN Rail, ESP32, Luckfox, MPPT, 12V Battery)
  const cabX = mastX;
  const cabY = 1.44;
  const cabZ = mastZ + 0.24;

  const cabinetShellMat = m(
    new THREE.MeshStandardMaterial({
      color: 0xe6ebf0,
      roughness: 0.28,
      metalness: 0.28,
      transparent: false,
      opacity: 1.0,
    }),
  );
  const cabinetDoorMat = m(
    new THREE.MeshStandardMaterial({
      color: 0xf4f6f9,
      roughness: 0.24,
      metalness: 0.22,
      transparent: false,
      opacity: 1.0,
    }),
  );

  const cabBodyGeo = g(new THREE.BoxGeometry(0.48, 0.66, 0.3));
  const cabBody = new THREE.Mesh(cabBodyGeo, cabinetShellMat);
  cabBody.position.set(cabX, cabY, cabZ);
  cabBody.castShadow = true;
  scene.add(cabBody);

  const cabDoor = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.46, 0.63, 0.022)),
    cabinetDoorMat,
  );
  cabDoor.position.set(cabX, cabY, cabZ + 0.155);
  scene.add(cabDoor);

  // External SMA Wi-Fi 6 / LTE-IoT antenna mounted on top of IP65 cabinet
  const smaBase = new THREE.Mesh(
    g(new THREE.CylinderGeometry(0.014, 0.016, 0.028, 12)),
    brassMat,
  );
  smaBase.position.set(cabX + 0.16, cabY + 0.34, cabZ);
  scene.add(smaBase);

  const wifiWhip = new THREE.Mesh(
    g(new THREE.CylinderGeometry(0.007, 0.009, 0.22, 10)),
    rubberMat,
  );
  wifiWhip.position.set(cabX + 0.16, cabY + 0.45, cabZ);
  scene.add(wifiWhip);

  const plateTex = t(createCabinetNameplateTexture());
  const cabinetPlateMesh = new THREE.Mesh(
    g(new THREE.PlaneGeometry(0.32, 0.12)),
    m(new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.35, metalness: 0.4 })),
  );
  cabinetPlateMesh.position.set(cabX, cabY + 0.15, cabZ + 0.168);
  scene.add(cabinetPlateMesh);

  for (const ly of [-0.16, 0.16]) {
    const latch = new THREE.Mesh(
      g(new THREE.BoxGeometry(0.024, 0.056, 0.03)),
      stainlessMat,
    );
    latch.position.set(cabX + 0.225, cabY + ly, cabZ + 0.155);
    scene.add(latch);
  }

  const cabWire = new THREE.LineSegments(
    g(new THREE.EdgesGeometry(cabBodyGeo)),
    m(new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.5 })),
  );
  cabWire.position.copy(cabBody.position);
  xRayWireframeGroup.add(cabWire);

  // Internal Aluminum DIN Rail mounting bar
  const dinRail = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.4, 0.036, 0.014)),
    galvSteelMat,
  );
  dinRail.position.set(cabX, cabY + 0.16, cabZ - 0.08);
  hardwareInteriorGroup.add(dinRail);

  // ESP32-S3 + HX711 Acquisition Board
  const esp32 = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.115, 0.155, 0.018)),
    m(
      new THREE.MeshStandardMaterial({
        color: 0x0284c7,
        roughness: 0.3,
        metalness: 0.4,
        emissive: 0x0284c7,
        emissiveIntensity: 0.3,
      }),
    ),
  );
  esp32.position.set(cabX - 0.11, cabY + 0.16, cabZ + 0.01);
  hardwareInteriorGroup.add(esp32);

  const rfShield = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.056, 0.062, 0.012)),
    stainlessMat,
  );
  rfShield.position.set(cabX - 0.11, cabY + 0.185, cabZ + 0.024);
  hardwareInteriorGroup.add(rfShield);

  // Luckfox Pico Ultra W (RV1106G3 NPU 1 TOPS INT8 + 8GB eMMC + Wi-Fi 6)
  const luckfox = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.14, 0.155, 0.018)),
    m(
      new THREE.MeshStandardMaterial({
        color: 0x7e22ce,
        roughness: 0.28,
        metalness: 0.45,
        emissive: 0x9333ea,
        emissiveIntensity: 0.35,
      }),
    ),
  );
  luckfox.position.set(cabX + 0.095, cabY + 0.16, cabZ + 0.01);
  hardwareInteriorGroup.add(luckfox);

  const npuChip = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.052, 0.052, 0.012)),
    darkSteelMat,
  );
  npuChip.position.set(cabX + 0.095, cabY + 0.16, cabZ + 0.024);
  hardwareInteriorGroup.add(npuChip);

  // MPPT Solar Charge Controller with backlit green status LCD
  const mppt = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.28, 0.1, 0.055)),
    m(
      new THREE.MeshStandardMaterial({
        color: 0xca8a04,
        roughness: 0.34,
        metalness: 0.55,
      }),
    ),
  );
  mppt.position.set(cabX, cabY - 0.01, cabZ + 0.01);
  hardwareInteriorGroup.add(mppt);

  const mpptTex = t(createMpptScreenTexture());
  const mpptLcd = new THREE.Mesh(
    g(new THREE.PlaneGeometry(0.13, 0.055)),
    m(
      new THREE.MeshBasicMaterial({
        map: mpptTex,
      }),
    ),
  );
  mpptLcd.position.set(cabX, cabY - 0.005, cabZ + 0.04);
  hardwareInteriorGroup.add(mpptLcd);

  // 12V 65Ah Deep-Cycle AGM/LiFePO4 Battery + brass terminals + red/black leads
  const battery = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.34, 0.19, 0.17)),
    m(new THREE.MeshStandardMaterial({ color: 0x161a21, roughness: 0.42, metalness: 0.3 })),
  );
  battery.position.set(cabX, cabY - 0.2, cabZ - 0.01);
  hardwareInteriorGroup.add(battery);

  const redCap = new THREE.Mesh(
    g(new THREE.CylinderGeometry(0.018, 0.018, 0.028, 12)),
    m(new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4 })),
  );
  redCap.position.set(cabX - 0.11, cabY - 0.095, cabZ + 0.03);
  hardwareInteriorGroup.add(redCap);

  const blackCap = new THREE.Mesh(
    g(new THREE.CylinderGeometry(0.018, 0.018, 0.028, 12)),
    brassMat,
  );
  blackCap.position.set(cabX + 0.11, cabY - 0.095, cabZ + 0.03);
  hardwareInteriorGroup.add(blackCap);

  // 4b. 12V Fail-Safe Entry Gate Solenoid Interlock Latch (mounted at x = -2.18 above entry spear gate)
  // Physically locks the entry gate while the weighing deck is occupied so two animals never overlap
  const interlockGroup = new THREE.Group();
  interlockGroup.position.set(-2.18, 1.6, 0);

  const archCrossbar = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.064, 0.052, 1.36)),
    darkSteelMat,
  );
  archCrossbar.castShadow = true;
  interlockGroup.add(archCrossbar);

  const solenoidHousing = new THREE.Mesh(
    g(new THREE.BoxGeometry(0.14, 0.095, 0.16)),
    stainlessMat,
  );
  solenoidHousing.position.set(0.04, -0.045, 0);
  solenoidHousing.castShadow = true;
  interlockGroup.add(solenoidHousing);

  const entryLatchBolt = new THREE.Mesh(
    g(new THREE.CylinderGeometry(0.016, 0.016, 0.14, 12)),
    brassMat,
  );
  entryLatchBolt.position.set(0.05, -0.11, 0);
  interlockGroup.add(entryLatchBolt);

  const entryLatchLedMat = m(
    new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x22c55e,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    }),
  );
  const latchLedGeo = g(new THREE.SphereGeometry(0.022, 12, 12));
  for (const lz of [-0.082, 0.082]) {
    const led = new THREE.Mesh(latchLedGeo, entryLatchLedMat);
    led.position.set(0.04, -0.035, lz);
    interlockGroup.add(led);
  }
  scene.add(interlockGroup);

  xRayWireframeGroup.visible = false;
  scene.add(xRayWireframeGroup);
  scene.add(hardwareInteriorGroup);

  return {
    platformDeckGroup,
    platformDeckMat,
    cabinetShellMat,
    cabinetDoorMat,
    cabinetPlateMesh,
    xRayWireframeGroup,
    hardwareInteriorGroup,
    rfidCoilMesh,
    rfidCoilMat,
    rfidLedMat,
    cameraLedMat,
    entryLatchLedMat,
    entryLatchBolt,
    loadCellMats,
    dispose: () => {
      for (const geo of geos) geo.dispose();
      for (const mat of mats) mat.dispose();
      for (const tex of texs) tex.dispose();
      for (const p of pbrs) p.dispose();
    },
  };
}
