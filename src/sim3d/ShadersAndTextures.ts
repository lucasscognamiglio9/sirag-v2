import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { createSeededRng } from "@/core/loadcell-filter";

export interface PBRMapSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * FP16-safe daylight Sky Dome GLSL shader (strictly bounded [0, 1] radiance so iOS/Metal
 * never overflows HalfFloat textures) paired with bounded RoomEnvironment PMREM reflections.
 */
export function buildDaylightSkyAndEnvironment(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
): {
  skyMesh: THREE.Mesh;
  sunDirection: THREE.Vector3;
  envRenderTarget: THREE.WebGLRenderTarget;
} {
  const elevationDeg = 42;
  const azimuthDeg = 138;
  const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
  const theta = THREE.MathUtils.degToRad(azimuthDeg);
  const sunDirection = new THREE.Vector3().setFromSphericalCoords(1, phi, theta).normalize();

  const skyGeo = new THREE.SphereGeometry(110, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDirection },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      varying vec3 vWorldDir;

      void main() {
        vec3 dir = normalize(vWorldDir);
        float h = clamp(dir.y, 0.0, 1.0);

        // Natural Pampa daylight sky gradient (clean azure zenith -> soft pale horizon)
        vec3 horizon = vec3(0.84, 0.90, 0.96);
        vec3 midSky  = vec3(0.54, 0.74, 0.92);
        vec3 zenith  = vec3(0.32, 0.56, 0.84);

        vec3 sky = mix(horizon, midSky, smoothstep(0.0, 0.28, h));
        sky = mix(sky, zenith, smoothstep(0.22, 0.85, h));

        // Soft warm sun halo (strictly clamped <= 1.0)
        float sunAmt = max(dot(dir, uSunDir), 0.0);
        sky += vec3(0.24, 0.21, 0.14) * pow(sunAmt, 14.0);
        sky += vec3(0.18, 0.17, 0.12) * pow(sunAmt, 128.0);

        // Below horizon blends softly into sunlit green pasture haze
        vec3 groundBounce = vec3(0.45, 0.56, 0.36);
        vec3 col = dir.y < 0.0
          ? mix(horizon, groundBounce, clamp(-dir.y * 4.0, 0.0, 1.0))
          : sky;

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  scene.add(skyMesh);

  // Bounded RoomEnvironment PMREM — 100% FP16-safe on iPhone Safari, Android & Desktop
  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
  scene.environment = envRenderTarget.texture;
  scene.environmentIntensity = 0.45;
  roomEnv.dispose();
  pmrem.dispose();

  return { skyMesh, sunDirection, envRenderTarget };
}

/**
 * Diamond-plate steel weighing deck PBR texture set (albedo + bump + roughness).
 */
export function createDiamondPlatePBR(): PBRMapSet {
  const size = 512;
  const albedoCanvas = document.createElement("canvas");
  const bumpCanvas = document.createElement("canvas");
  const roughCanvas = document.createElement("canvas");
  albedoCanvas.width = bumpCanvas.width = roughCanvas.width = size;
  albedoCanvas.height = bumpCanvas.height = roughCanvas.height = size;

  const aCtx = albedoCanvas.getContext("2d")!;
  const bCtx = bumpCanvas.getContext("2d")!;
  const rCtx = roughCanvas.getContext("2d")!;

  aCtx.fillStyle = "#3c434d";
  aCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = "#484848";
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = "#a0a0a0";
  rCtx.fillRect(0, 0, size, size);

  const rng = createSeededRng(314);
  for (let i = 0; i < 3500; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = Math.floor(52 + rng() * 24);
    aCtx.fillStyle = `rgba(${v},${v + 3},${v + 6},0.3)`;
    aCtx.fillRect(x, y, 2, 2);
  }

  const drawDiamond = (ctx: CanvasRenderingContext2D, color: string, lineW: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineW;
    ctx.lineCap = "round";
    for (let y = 16; y < size; y += 32) {
      for (let x = 16; x < size; x += 32) {
        const alt = ((x + y) / 32) % 2 === 0;
        ctx.beginPath();
        if (alt) {
          ctx.moveTo(x - 7, y - 5);
          ctx.lineTo(x + 7, y + 5);
        } else {
          ctx.moveTo(x - 7, y + 5);
          ctx.lineTo(x + 7, y - 5);
        }
        ctx.stroke();
      }
    }
  };

  drawDiamond(aCtx, "#626b78", 4);
  drawDiamond(bCtx, "#f0f0f0", 5);
  drawDiamond(rCtx, "#404040", 4);

  const wrap = (c: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(c);
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(5, 2);
    t.anisotropy = 4;
    return t;
  };

  const map = wrap(albedoCanvas, true);
  const bumpMap = wrap(bumpCanvas, false);
  const roughnessMap = wrap(roughCanvas, false);

  return {
    map,
    bumpMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
    },
  };
}

/**
 * Poured concrete apron PBR texture set (albedo + bump + roughness).
 */
export function createConcretePBR(): PBRMapSet {
  const size = 512;
  const albedoCanvas = document.createElement("canvas");
  const bumpCanvas = document.createElement("canvas");
  const roughCanvas = document.createElement("canvas");
  albedoCanvas.width = bumpCanvas.width = roughCanvas.width = size;
  albedoCanvas.height = bumpCanvas.height = roughCanvas.height = size;

  const aCtx = albedoCanvas.getContext("2d")!;
  const bCtx = bumpCanvas.getContext("2d")!;
  const rCtx = roughCanvas.getContext("2d")!;

  aCtx.fillStyle = "#b4b7bb";
  aCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = "#808080";
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = "#d8d8d8";
  rCtx.fillRect(0, 0, size, size);

  const rng = createSeededRng(909);

  for (let i = 0; i < 60; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 20 + rng() * 60;
    const dark = rng() > 0.5;
    aCtx.fillStyle = dark ? "rgba(130,134,138,0.14)" : "rgba(210,213,217,0.14)";
    aCtx.beginPath();
    aCtx.arc(x, y, r, 0, Math.PI * 2);
    aCtx.fill();
  }

  for (let i = 0; i < 9000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const g = Math.floor(150 + rng() * 55);
    aCtx.fillStyle = `rgba(${g},${g},${g - 2},0.22)`;
    aCtx.fillRect(x, y, 2, 2);

    const b = Math.floor(95 + rng() * 80);
    bCtx.fillStyle = `rgba(${b},${b},${b},0.3)`;
    bCtx.fillRect(x, y, 2, 2);
  }

  for (let x = 128; x < size; x += 128) {
    aCtx.fillStyle = "rgba(80,84,90,0.4)";
    aCtx.fillRect(x, 0, 2, size);
    bCtx.fillStyle = "#303030";
    bCtx.fillRect(x, 0, 3, size);
  }

  const wrap = (c: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(c);
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(4, 1.2);
    t.anisotropy = 4;
    return t;
  };

  const map = wrap(albedoCanvas, true);
  const bumpMap = wrap(bumpCanvas, false);
  const roughnessMap = wrap(roughCanvas, false);

  return {
    map,
    bumpMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
    },
  };
}

/**
 * Bright, natural sunlit green Pampa pasture ground PBR maps.
 */
export function createPastureGroundPBR(): PBRMapSet {
  const size = 1024;
  const albedoCanvas = document.createElement("canvas");
  const bumpCanvas = document.createElement("canvas");
  const roughCanvas = document.createElement("canvas");
  albedoCanvas.width = bumpCanvas.width = roughCanvas.width = size;
  albedoCanvas.height = bumpCanvas.height = roughCanvas.height = size;

  const aCtx = albedoCanvas.getContext("2d")!;
  const bCtx = bumpCanvas.getContext("2d")!;
  const rCtx = roughCanvas.getContext("2d")!;

  aCtx.fillStyle = "#527839";
  aCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = "#808080";
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = "#eeeeee";
  rCtx.fillRect(0, 0, size, size);

  const rng = createSeededRng(404);
  for (let i = 0; i < 160; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 32 + rng() * 98;
    const pick = rng();
    aCtx.fillStyle =
      pick < 0.45
        ? "rgba(66, 102, 44, 0.26)"
        : pick < 0.82
          ? "rgba(104, 138, 64, 0.24)"
          : "rgba(128, 138, 78, 0.16)";
    aCtx.beginPath();
    aCtx.arc(x, y, r, 0, Math.PI * 2);
    aCtx.fill();
  }

  for (let i = 0; i < 14000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const w = 1.5 + rng() * 2.5;
    const h = 3 + rng() * 4.5;
    const pick = rng();
    aCtx.fillStyle =
      pick < 0.35
        ? "rgba(74, 112, 48, 0.35)"
        : pick < 0.75
          ? "rgba(116, 154, 72, 0.32)"
          : "rgba(156, 178, 102, 0.24)";
    aCtx.fillRect(x, y, w, h);

    const bv = Math.floor(95 + rng() * 90);
    bCtx.fillStyle = `rgba(${bv},${bv},${bv},0.3)`;
    bCtx.fillRect(x, y, w, h);
  }

  const wrap = (c: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(c);
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(18, 18);
    t.anisotropy = 4;
    return t;
  };

  const map = wrap(albedoCanvas, true);
  const bumpMap = wrap(bumpCanvas, false);
  const roughnessMap = wrap(roughCanvas, false);

  return {
    map,
    bumpMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
    },
  };
}

export function createCabinetNameplateTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#111317";
  ctx.fillRect(0, 0, 512, 192);
  ctx.strokeStyle = "#3f4652";
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, 496, 176);

  ctx.fillStyle = "#f4f6f9";
  ctx.font = "700 40px ui-sans-serif, system-ui, sans-serif";
  ctx.fillText("S.I.R.A.G. v2", 30, 72);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "500 20px ui-monospace, SFMono-Regular, monospace";
  ctx.fillText("WALK-OVER WEIGHING · ISO 11784/5", 30, 114);
  ctx.fillStyle = "#64748b";
  ctx.font = "500 18px ui-monospace, SFMono-Regular, monospace";
  ctx.fillText("IP65 · ESP32 + LUCKFOX · 12V SOLAR", 30, 152);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Clean, short, sunlit 3D wind-swaying pasture grass tufts (single draw call)
 * blending naturally into the sunlit green pasture ground.
 */
export function createInstancedWindGrass(sunDirection: THREE.Vector3): {
  mesh: THREE.InstancedMesh;
  uniforms: { uTime: { value: number } };
  dispose: () => void;
} {
  const bladeGeo = new THREE.PlaneGeometry(0.042, 0.13, 1, 2);
  bladeGeo.translate(0, 0.065, 0);

  const posAttr = bladeGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i);
    const t = y / 0.13;
    const x = posAttr.getX(i);
    posAttr.setX(i, x * (1.0 - t * 0.85));
    posAttr.setZ(i, t * t * 0.025);
  }
  bladeGeo.computeVertexNormals();

  const uniforms = {
    uTime: { value: 0 },
    uSunDir: { value: sunDirection.clone().normalize() },
  };

  const bladeMat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying float vHeight;
      varying float vShade;
      varying vec3 vWorldPos;

      void main() {
        vHeight = clamp(position.y / 0.13, 0.0, 1.0);
        vec4 worldBase = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec3 localPos = position;

        float gust = sin(uTime * 1.4 + worldBase.x * 0.45 + worldBase.z * 0.35) * 0.032
                   + sin(uTime * 2.5 + worldBase.x * 1.1 - worldBase.z * 0.8) * 0.011;
        float bend = vHeight * vHeight;
        localPos.x += gust * bend;
        localPos.z += gust * 0.4 * bend;

        vec4 worldPos = instanceMatrix * vec4(localPos, 1.0);
        vWorldPos = worldPos.xyz;
        vShade = fract(sin(dot(worldBase.xz, vec2(12.9898, 78.233))) * 43758.5453);

        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vHeight;
      varying float vShade;
      varying vec3 vWorldPos;

      void main() {
        // Calibrated to match the sunlit PBR pasture ground albedo under 2.25 sun + 1.35 hemi light
        vec3 rootCol = vec3(0.45, 0.62, 0.32);
        vec3 midCol  = mix(vec3(0.50, 0.67, 0.35), vec3(0.56, 0.71, 0.38), vShade);
        vec3 tipCol  = mix(vec3(0.59, 0.74, 0.40), vec3(0.67, 0.79, 0.44), vShade);

        vec3 col = mix(rootCol, midCol, smoothstep(0.0, 0.5, vHeight));
        col = mix(col, tipCol, smoothstep(0.45, 1.0, vHeight));

        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = smoothstep(18.0, 48.0, dist);
        vec3 fogColor = vec3(0.84, 0.90, 0.96);
        col = mix(col, fogColor, fogFactor);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const count = 14000;
  const mesh = new THREE.InstancedMesh(bladeGeo, bladeMat, count);
  mesh.frustumCulled = false;

  const rng = createSeededRng(202612);
  const dummy = new THREE.Object3D();
  let placed = 0;
  let attempts = 0;

  while (placed < count && attempts < count * 4) {
    attempts += 1;
    const radius = Math.pow(rng(), 0.72) * 20;
    const angle = rng() * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;

    // Exclude compact concrete pass pad (-3.85..+3.85, z -1.38..+1.38) & continuous dirt trail across both pastures
    if (x > -3.85 && x < 3.85 && Math.abs(z) < 1.38) continue;
    if (Math.abs(x) < 17.0 && Math.abs(z) < 1.02) continue;

    dummy.position.set(x, 0.0, z);
    dummy.rotation.set(
      (rng() - 0.5) * 0.2,
      rng() * Math.PI * 2,
      (rng() - 0.5) * 0.2,
    );
    dummy.scale.set(0.8 + rng() * 0.5, 0.7 + rng() * 0.65, 1);
    dummy.updateMatrix();
    mesh.setMatrixAt(placed, dummy.matrix);
    placed += 1;
  }

  mesh.count = placed;
  mesh.instanceMatrix.needsUpdate = true;

  return {
    mesh,
    uniforms,
    dispose: () => {
      bladeGeo.dispose();
      bladeMat.dispose();
    },
  };
}

/**
 * Custom GLSL Fresnel ripple water shader for the industrial cattle water trough.
 */
export function createWaterShaderMaterial(sunDirection: THREE.Vector3): {
  material: THREE.ShaderMaterial;
  uniforms: { uTime: { value: number } };
} {
  const uniforms = {
    uTime: { value: 0 },
    uSunDir: { value: sunDirection.clone().normalize() },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      void main() {
        vec2 p = vUv * 10.0;
        float w1 = sin(p.x * 2.1 + uTime * 1.9) * cos(p.y * 1.8 - uTime * 1.4);
        float w2 = sin((p.x + p.y) * 3.4 - uTime * 2.6) * 0.5;
        float w3 = cos(p.x * 5.2 - p.y * 4.1 + uTime * 3.1) * 0.25;

        vec3 normal = normalize(vec3((w1 + w2) * 0.08, 1.0, (w2 + w3) * 0.08));
        vec3 viewDir = normalize(cameraPosition - vWorldPos);

        float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.0);
        vec3 deepWater = vec3(0.11, 0.34, 0.45);
        vec3 shallowTint = vec3(0.20, 0.50, 0.60);
        vec3 skyReflect = vec3(0.76, 0.86, 0.95);

        float edgeDist = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
        vec3 baseWater = mix(shallowTint, deepWater, smoothstep(0.0, 0.22, edgeDist));
        vec3 col = mix(baseWater, skyReflect, clamp(0.22 + fresnel * 0.65, 0.0, 0.88));

        vec3 halfVec = normalize(uSunDir + viewDir);
        float spec = pow(max(dot(normal, halfVec), 0.0), 72.0);
        col += vec3(1.0, 0.98, 0.9) * spec * 0.9;

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 0.96);
      }
    `,
    transparent: true,
  });

  return { material, uniforms };
}
