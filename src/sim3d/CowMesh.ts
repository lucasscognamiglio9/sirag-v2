import * as THREE from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";

export type CowCoatVariant = "holstein" | "hereford" | "angus";

let cachedNormalizedGeometry: THREE.BufferGeometry | null = null;
let loadingPromise: Promise<THREE.BufferGeometry> | null = null;

/**
 * Loads the real sculpted 5,804-triangle anatomical bovine mesh (/models/cow.obj)
 * once, normalizes it to real feedlot steer dimensions (~2.18m long, ~1.34m tall, hooves on Y=0,
 * facing +X), and computes smooth interpolated vertex normals.
 */
export function preloadCowGeometry(): Promise<THREE.BufferGeometry> {
  if (cachedNormalizedGeometry) {
    return Promise.resolve(cachedNormalizedGeometry);
  }
  if (loadingPromise) return loadingPromise;

  loadingPromise = new Promise<THREE.BufferGeometry>((resolve, reject) => {
    const loader = new OBJLoader();
    loader.load(
      "/models/cow.obj",
      (obj) => {
        let foundGeo: THREE.BufferGeometry | null = null;
        obj.traverse((child) => {
          if (!foundGeo && child instanceof THREE.Mesh && child.geometry) {
            foundGeo = child.geometry.clone();
          }
        });

        if (!foundGeo) {
          reject(new Error("No mesh geometry found inside /models/cow.obj"));
          return;
        }

        const geo: THREE.BufferGeometry = foundGeo;
        geo.computeBoundingBox();
        const box = geo.boundingBox!;
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        // Normalize to authentic 450 kg feedlot steer (~2.18 m nose-to-tail)
        const scale = 2.18 / Math.max(size.x, 0.001);
        geo.translate(-center.x, -box.min.y, -center.z);
        geo.scale(scale, scale, scale);
        geo.computeVertexNormals();
        geo.computeBoundingBox();
        geo.computeBoundingSphere();

        cachedNormalizedGeometry = geo;
        resolve(geo);
      },
      undefined,
      (err) => reject(err),
    );
  });

  return loadingPromise;
}

export interface CowMeshInstance {
  group: THREE.Group;
  updateGait: (phaseRad: number, moveSpeed: number) => void;
  dispose: () => void;
}

/**
 * Creates a realistic PBR MeshStandardMaterial with custom GLSL 3D triplanar hide markings
 * (Holstein, Hereford, Angus), natural dark hooves, wet pink/charcoal muzzle, bone horns,
 * and smooth GPU vertex-shader quadruped leg locomotion on the real 5,804-triangle cow mesh.
 */
function createRealisticCowMaterial(
  variant: CowCoatVariant,
  seed: number,
): {
  material: THREE.MeshStandardMaterial;
  uniforms: {
    uPhase: { value: number };
    uSpeed: { value: number };
    uSeed: { value: number };
    uVariant: { value: number };
  };
} {
  const variantCode = variant === "holstein" ? 0 : variant === "hereford" ? 1 : 2;
  const uniforms = {
    uPhase: { value: 0 },
    uSpeed: { value: 0 },
    uSeed: { value: (seed % 97) * 0.17 },
    uVariant: { value: variantCode },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.04,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uPhase = uniforms.uPhase;
    shader.uniforms.uSpeed = uniforms.uSpeed;
    shader.uniforms.uSeed = uniforms.uSeed;
    shader.uniforms.uVariant = uniforms.uVariant;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform float uPhase;
        uniform float uSpeed;
        varying vec3 vObjPos;
        varying vec3 vObjNormal;
        `,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        vObjPos = position;
        vObjNormal = normal;

        // Smooth GPU quadruped gait animation applied strictly to lower leg vertices
        // Real cow.obj bounds: x in [-1.09, +1.09], y in [0.0, 1.34], z in [-0.36, +0.36]
        float amp = clamp(uSpeed, 0.0, 1.0);
        if (amp > 0.01) {
          float legWeight = smoothstep(0.66, 0.24, position.y);
          float isFront = smoothstep(-0.08, 0.14, position.x);
          float isRight = smoothstep(-0.04, 0.04, position.z);

          // Exclude tail hanging at far rear (x < -0.78)
          float tailMask = 1.0 - smoothstep(-0.74, -0.88, position.x);
          float w = legWeight * tailMask;

          // Diagonal quadruped gait phase (FL+RR paired vs FR+RL)
          float pFrontLeft = uPhase;
          float pFrontRight = uPhase + 3.14159;
          float pRearLeft = uPhase + 3.14159 + 0.45;
          float pRearRight = uPhase + 0.45;

          float phaseFront = mix(pFrontLeft, pFrontRight, isRight);
          float phaseRear  = mix(pRearLeft, pRearRight, isRight);
          float legPhase   = mix(phaseRear, phaseFront, isFront);

          float pivotY = 0.68;
          float dy = max(0.0, pivotY - position.y);
          float swingAngle = sin(legPhase) * 0.24 * amp;

          // Swing foot along +X/-X and slightly lift during forward stride
          transformed.x += sin(swingAngle) * dy * w;
          transformed.y += max(0.0, cos(legPhase)) * 0.045 * amp * smoothstep(0.45, 0.05, position.y) * tailMask;

          // Subtle body vertical bob + gentle head nod while walking
          transformed.y += abs(sin(uPhase)) * 0.016 * amp;
          float headMask = smoothstep(0.55, 0.95, position.x) * smoothstep(0.55, 0.85, position.y);
          transformed.y += sin(uPhase * 2.0) * 0.018 * amp * headMask;

          // Gentle tail sway
          float tailSw = smoothstep(-0.76, -0.98, position.x) * smoothstep(0.95, 0.35, position.y);
          transformed.z += sin(uPhase * 0.75) * 0.05 * tailSw;
        }
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform float uSeed;
        uniform float uVariant;
        varying vec3 vObjPos;
        varying vec3 vObjNormal;

        // Smooth 3D value noise for seamless organic bovine coat markings
        float hash3(vec3 p) {
          p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float noise3(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hash3(i + vec3(0,0,0)), hash3(i + vec3(1,0,0)), f.x),
                mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
                mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y),
            f.z
          );
        }

        float fbm3(vec3 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * noise3(p);
            p = p * 2.05 + vec3(13.1, 7.4, 5.2);
            a *= 0.5;
          }
          return v;
        }
        `,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>

        vec3 p = vObjPos;
        float fineFur = fbm3(p * 26.0 + vec3(uSeed));
        vec3 coat = vec3(0.92, 0.90, 0.86);

        if (uVariant < 0.5) {
          // Holstein-Friesian: calibrated non-clipping cream-white base with distinct charcoal patches
          float patchField = fbm3(p * vec3(2.4, 2.5, 2.4) + vec3(uSeed * 2.3, uSeed, 1.7));
          float blackMask = smoothstep(0.465, 0.51, patchField);
          blackMask *= smoothstep(0.26, 0.52, p.y);
          vec3 whiteHide = vec3(0.78, 0.76, 0.72) * (0.94 + 0.08 * fineFur);
          vec3 blackHide = vec3(0.11, 0.115, 0.13) * (0.90 + 0.16 * fineFur);
          coat = mix(whiteHide, blackHide, blackMask);
        } else if (uVariant < 1.5) {
          // Hereford: rich chestnut-mahogany coat with authentic white face, crest, belly & lower legs
          float mottle = fbm3(p * 5.0 + vec3(uSeed));
          vec3 redHide = mix(vec3(0.38, 0.14, 0.07), vec3(0.50, 0.20, 0.10), mottle) * (0.92 + 0.12 * fineFur);
          vec3 whiteHide = vec3(0.80, 0.78, 0.73) * (0.94 + 0.08 * fineFur);
          float isFace = smoothstep(0.68, 0.82, p.x) * smoothstep(0.65, 0.85, p.y);
          float isBelly = smoothstep(0.62, 0.44, p.y) * smoothstep(-0.55, -0.35, p.x) * (1.0 - smoothstep(0.45, 0.65, p.x));
          float isLowerLeg = 1.0 - smoothstep(0.22, 0.42, p.y);
          float whiteMask = clamp(max(max(isFace, isBelly * 0.85), isLowerLeg), 0.0, 1.0);
          coat = mix(redHide, whiteHide, whiteMask);
        } else {
          // Aberdeen Angus: rich glossy charcoal hide with realistic sunlit spine sheen & warm undertone
          float spineSheen = smoothstep(0.25, 0.9, vObjNormal.y) * 0.06;
          coat = mix(vec3(0.12, 0.115, 0.12), vec3(0.21, 0.185, 0.17), fineFur) + vec3(spineSheen);
        }

        // Anatomical details: dark keratin hooves at ground contact
        float hoofMask = 1.0 - smoothstep(0.075, 0.13, p.y);
        coat = mix(coat, vec3(0.10, 0.095, 0.09), hoofMask);

        // Wet pinkish-slate muzzle on snout tip
        float snoutMask = smoothstep(0.97, 1.05, p.x) * smoothstep(0.70, 0.88, p.y);
        vec3 muzzleCol = uVariant > 1.5 ? vec3(0.14, 0.13, 0.14) : vec3(0.72, 0.48, 0.46);
        coat = mix(coat, muzzleCol, snoutMask);

        // Pale ivory bone horns on upper head sides
        float hornMask = smoothstep(0.70, 0.82, p.x) * smoothstep(1.17, 1.24, p.y) * smoothstep(0.09, 0.15, abs(p.z));
        coat = mix(coat, vec3(0.82, 0.77, 0.66), hornMask);

        // Subtle anatomical AO darkening under belly & inner thighs
        float ao = mix(0.76, 1.0, smoothstep(-0.35, 0.65, vObjNormal.y));
        diffuseColor.rgb *= coat * ao;
        `,
      );
  };

  material.customProgramCacheKey = () => `sirag-cow-v1-${variantCode}`;

  return { material, uniforms };
}

/**
 * Builds an instance of the real sculpted anatomical bovine mesh with GPU gait animation
 * and yellow ISO SNIG RFID ear tag.
 */
export function createCowMesh(
  variant: CowCoatVariant,
  seed: number,
  hasRfidTag = true,
  preloadedGeo?: THREE.BufferGeometry | null,
): CowMeshInstance {
  const group = new THREE.Group();
  const { material, uniforms } = createRealisticCowMaterial(variant, seed);
  const extraGeos: THREE.BufferGeometry[] = [];
  const extraMats: THREE.Material[] = [];

  const attachMesh = (geo: THREE.BufferGeometry) => {
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  if (preloadedGeo ?? cachedNormalizedGeometry) {
    attachMesh((preloadedGeo ?? cachedNormalizedGeometry)!);
  } else {
    void preloadCowGeometry().then((geo) => {
      if (group.parent) attachMesh(geo);
    });
  }

  // Yellow ISO 11784/5 SNIG RFID ear tag on left ear
  if (hasRfidTag) {
    const tagGeo = new THREE.BoxGeometry(0.042, 0.052, 0.008);
    const tagMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.35,
      metalness: 0.05,
    });
    extraGeos.push(tagGeo);
    extraMats.push(tagMat);

    const tag = new THREE.Mesh(tagGeo, tagMat);
    tag.position.set(0.76, 1.12, -0.22);
    tag.rotation.y = 0.25;
    group.add(tag);
  }

  const updateGait = (phaseRad: number, moveSpeed: number) => {
    uniforms.uPhase.value = phaseRad;
    uniforms.uSpeed.value = moveSpeed;
  };

  const dispose = () => {
    material.dispose();
    for (const g of extraGeos) g.dispose();
    for (const m of extraMats) m.dispose();
  };

  return { group, updateGait, dispose };
}
