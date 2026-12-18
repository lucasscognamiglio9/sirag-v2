import * as THREE from "three";

export interface ElectricalTextureBundle {
  galvBackplate: THREE.CanvasTexture;
  workbenchGrid: THREE.CanvasTexture;
  esp32Silk: THREE.CanvasTexture;
  protectionsPcb: THREE.CanvasTexture;
  luckfoxPcb: THREE.CanvasTexture;
  buckCleanPcb: THREE.CanvasTexture;
  buckPowerPcb: THREE.CanvasTexture;
  solarCells: THREE.CanvasTexture;
  batteryFront: THREE.CanvasTexture;
  mpptLcdIdle: THREE.CanvasTexture;
  mpptLcdActive: THREE.CanvasTexture;
  res100k: THREE.CanvasTexture;
  res22k: THREE.CanvasTexture;
  res100r: THREE.CanvasTexture;
  res10k: THREE.CanvasTexture;
  dispose: () => void;
}

function makeTex(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  repeat?: [number, number],
): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  return tex;
}

function makeResistorTex(bands: [string, string, string, string]): THREE.CanvasTexture {
  return makeTex(128, 32, (ctx, w, h) => {
    // 1% precision blue metal-film resistor body
    ctx.fillStyle = "#2563eb";
    ctx.fillRect(0, 0, w, h);
    // Subtle cylindrical highlight
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "rgba(255,255,255,0.22)");
    grad.addColorStop(0.5, "rgba(255,255,255,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.32)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const xs = [20, 42, 64, 96];
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = bands[i];
      ctx.fillRect(xs[i], 0, i === 3 ? 8 : 10, h);
    }
  });
}

/**
 * Generates high-resolution industrial silkscreen, PCB copper trace, brushed metal,
 * resistor color-band, solar cell, and backlit LCD textures for the 3D cabinet teardown.
 */
export function createElectricalTextureBundle(): ElectricalTextureBundle {
  const galvBackplate = makeTex(
    512,
    512,
    (ctx, w, h) => {
      ctx.fillStyle = "#474f5c";
      ctx.fillRect(0, 0, w, h);
      // Brushed galvanized metal streaks + mounting grid holes
      for (let y = 0; y < h; y += 2) {
        const shade = 68 + ((y * 17) % 14);
        ctx.fillStyle = `rgba(${shade + 12},${shade + 16},${shade + 22},0.35)`;
        ctx.fillRect(0, y, w, 1);
      }
      ctx.fillStyle = "#2b303a";
      for (let y = 32; y < h; y += 48) {
        for (let x = 32; x < w; x += 48) {
          ctx.beginPath();
          ctx.arc(x, y, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    },
    [1, 1],
  );

  const workbenchGrid = makeTex(
    512,
    512,
    (ctx, w, h) => {
      ctx.fillStyle = "#08090c";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "rgba(255,255,255,0.045)";
      ctx.lineWidth = 1;
      for (let i = 0; i <= w; i += 64) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, h);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(w, i);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(255,255,255,0.09)";
      ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    },
    [10, 10],
  );

  const esp32Silk = makeTex(512, 256, (ctx, w, h) => {
    ctx.fillStyle = "#101318";
    ctx.fillRect(0, 0, w, h);
    // Fine PCB copper traces under solder mask
    ctx.strokeStyle = "#1d2430";
    ctx.lineWidth = 3;
    for (let i = 0; i < 16; i++) {
      const x = 60 + i * 24;
      ctx.beginPath();
      ctx.moveTo(x, 26);
      ctx.lineTo(x, 62);
      ctx.lineTo(x + 10, 74);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, h - 26);
      ctx.lineTo(x, h - 62);
      ctx.lineTo(x + 10, h - 74);
      ctx.stroke();
    }
    // Gold pad rings along headers
    ctx.fillStyle = "#eab308";
    for (let i = 0; i < 18; i++) {
      const x = 42 + i * 24;
      ctx.beginPath();
      ctx.arc(x, 20, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, h - 20, 5, 0, Math.PI * 2);
      ctx.fill();
    }
    // Crisp white silkscreen
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "700 22px ui-monospace, monospace";
    ctx.fillText("ESP32-S3-DevKitC-1", 232, 118);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 15px ui-monospace, monospace";
    ctx.fillText("N16R8 · 20Hz DSP · Wi-Fi", 232, 146);
    ctx.fillStyle = "#64748b";
    ctx.font = "600 12px ui-monospace, monospace";
    ctx.fillText("GPIO4 ADC · GPIO5/6 HX711 · GPIO7 MOS", 200, 182);
  });

  const protectionsPcb = makeTex(512, 280, (ctx, w, h) => {
    ctx.fillStyle = "#0c472b";
    ctx.fillRect(0, 0, w, h);
    // Brighter green solder-mask traces
    ctx.strokeStyle = "#156e43";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(40, 60);
    ctx.lineTo(180, 60);
    ctx.lineTo(220, 110);
    ctx.lineTo(390, 110);
    ctx.moveTo(40, 210);
    ctx.lineTo(260, 210);
    ctx.lineTo(310, 170);
    ctx.lineTo(440, 170);
    ctx.stroke();

    // Mounting corner gold pads
    ctx.fillStyle = "#facc15";
    for (const [cx, cy] of [
      [20, 20],
      [w - 20, 20],
      [20, h - 20],
      [w - 20, h - 20],
    ]) {
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 2;
    ctx.strokeRect(10, 10, w - 20, h - 20);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "700 16px ui-monospace, monospace";
    ctx.fillText("SIRAG-PROT v2.2", 26, 36);
    ctx.font = "600 13px ui-monospace, monospace";
    ctx.fillStyle = "#bbf7d0";
    ctx.fillText("R1 100k / R2 22k", 28, 250);
    ctx.fillText("U1/U2 PC817", 205, 250);
    ctx.fillText("Q1 IRLZ44N · D1 1N4007", 312, 250);
  });

  const luckfoxPcb = makeTex(512, 340, (ctx, w, h) => {
    ctx.fillStyle = "#1a1026";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#321c4d";
    ctx.lineWidth = 3;
    for (let i = 0; i < 12; i++) {
      ctx.beginPath();
      ctx.moveTo(40 + i * 36, 30);
      ctx.lineTo(40 + i * 36, h - 30);
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(216,180,254,0.45)";
    ctx.lineWidth = 2;
    ctx.strokeRect(12, 12, w - 24, h - 24);
    ctx.fillStyle = "#f3e8ff";
    ctx.font = "700 22px ui-monospace, monospace";
    ctx.fillText("LUCKFOX PICO ULTRA W", 28, 52);
    ctx.fillStyle = "#c084fc";
    ctx.font = "600 16px ui-monospace, monospace";
    ctx.fillText("RV1106G3 · NPU 1 TOPS · YOLO11n", 28, 306);
  });

  const makeBuckTex = (title: string, volt: string, accent: string) =>
    makeTex(256, 192, (ctx, w, h) => {
      ctx.fillStyle = "#0a3c5c";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "#165c87";
      ctx.lineWidth = 4;
      ctx.strokeRect(8, 8, w - 16, h - 16);
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 18px ui-monospace, monospace";
      ctx.fillText(title, 18, 34);
      ctx.fillStyle = accent;
      ctx.font = "700 22px ui-monospace, monospace";
      ctx.fillText(volt, 18, 172);
    });

  const buckCleanPcb = makeBuckTex("BUCK #1 · LIMPIO", "5.00V · ESP/HX", "#7dd3fc");
  const buckPowerPcb = makeBuckTex("BUCK #2 · POTENCIA", "5.10V · RF/NPU", "#38bdf8");

  const solarCells = makeTex(512, 320, (ctx, w, h) => {
    ctx.fillStyle = "#08142b";
    ctx.fillRect(0, 0, w, h);
    const cols = 9;
    const rows = 4;
    const cw = w / cols;
    const ch = h / rows;

    // Monocrystalline chamfered silicon cells with silver busbars
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cw + 2;
        const y = r * ch + 2;
        const ww = cw - 4;
        const hh = ch - 4;
        const g = ctx.createLinearGradient(x, y, x + ww, y + hh);
        g.addColorStop(0, "#0c2247");
        g.addColorStop(1, "#07152e");
        ctx.fillStyle = g;
        ctx.fillRect(x, y, ww, hh);

        // Micro silver fingers
        ctx.strokeStyle = "rgba(203,213,225,0.16)";
        ctx.lineWidth = 1;
        for (let fy = y + 8; fy < y + hh; fy += 8) {
          ctx.beginPath();
          ctx.moveTo(x, fy);
          ctx.lineTo(x + ww, fy);
          ctx.stroke();
        }
        // Dual vertical busbars
        ctx.fillStyle = "rgba(226,232,240,0.65)";
        ctx.fillRect(x + ww * 0.3, y, 1.8, hh);
        ctx.fillRect(x + ww * 0.7, y, 1.8, hh);
      }
    }
    // White backsheet diamonds at cell intersections
    ctx.fillStyle = "#cbd5e1";
    for (let r = 1; r < rows; r++) {
      for (let c = 1; c < cols; c++) {
        ctx.save();
        ctx.translate(c * cw, r * ch);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-3.5, -3.5, 7, 7);
        ctx.restore();
      }
    }
  });

  const batteryFront = makeTex(512, 220, (ctx, w, h) => {
    ctx.fillStyle = "#14171e";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#22c55e";
    ctx.fillRect(28, 34, 8, 152);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 40px system-ui, -apple-system, sans-serif";
    ctx.fillText("LiFePO4 12.8V", 54, 86);
    ctx.fillStyle = "#4ade80";
    ctx.font = "700 30px ui-monospace, monospace";
    ctx.fillText("45 Ah · 576 Wh", 54, 132);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 20px ui-monospace, monospace";
    ctx.fillText("CICLO PROFUNDO · FUSIBLE 15A · 4+ DÍAS", 54, 176);
  });

  const makeLcd = (vStr: string, statusStr: string, barPct: number, active: boolean) =>
    makeTex(320, 160, (ctx, w, h) => {
      ctx.fillStyle = "#062016";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = active ? "#22c55e" : "#166534";
      ctx.lineWidth = 4;
      ctx.strokeRect(5, 5, w - 10, h - 10);

      // Battery icon top right
      ctx.strokeStyle = "#4ade80";
      ctx.lineWidth = 2;
      ctx.strokeRect(244, 22, 48, 22);
      ctx.fillStyle = "#4ade80";
      ctx.fillRect(292, 28, 5, 10);
      ctx.fillRect(248, 26, Math.round(40 * barPct), 14);

      ctx.fillStyle = "#4ade80";
      ctx.font = "700 34px ui-monospace, monospace";
      ctx.fillText(vStr, 18, 54);

      ctx.fillStyle = active ? "#86efac" : "#4ade80";
      ctx.font = "600 20px ui-monospace, monospace";
      ctx.fillText(statusStr, 18, 96);

      ctx.fillStyle = "#34d399";
      ctx.font = "500 16px ui-monospace, monospace";
      ctx.fillText("MPPT 92% · PV 18.5V · LVD 11.4V", 18, 134);
    });

  const mpptLcdIdle = makeLcd("12.8V  85%", "LOAD 0.14A · ESPERA", 0.85, false);
  const mpptLcdActive = makeLcd("12.8V  85%", "LOAD 1.42A · PESANDO", 0.85, true);

  // Exact 4-band resistor color codes
  const res100k = makeResistorTex(["#78350f", "#111111", "#facc15", "#d97706"]); // Brown-Black-Yellow-Gold
  const res22k = makeResistorTex(["#dc2626", "#dc2626", "#f97316", "#d97706"]); // Red-Red-Orange-Gold
  const res100r = makeResistorTex(["#78350f", "#111111", "#78350f", "#d97706"]); // Brown-Black-Brown-Gold
  const res10k = makeResistorTex(["#78350f", "#111111", "#f97316", "#d97706"]); // Brown-Black-Orange-Gold

  const all = [
    galvBackplate,
    workbenchGrid,
    esp32Silk,
    protectionsPcb,
    luckfoxPcb,
    buckCleanPcb,
    buckPowerPcb,
    solarCells,
    batteryFront,
    mpptLcdIdle,
    mpptLcdActive,
    res100k,
    res22k,
    res100r,
    res10k,
  ];

  return {
    galvBackplate,
    workbenchGrid,
    esp32Silk,
    protectionsPcb,
    luckfoxPcb,
    buckCleanPcb,
    buckPowerPcb,
    solarCells,
    batteryFront,
    mpptLcdIdle,
    mpptLcdActive,
    res100k,
    res22k,
    res100r,
    res10k,
    dispose: () => {
      for (const tex of all) tex.dispose();
    },
  };
}
