import * as THREE from 'three';
import { GOAL_HALF_W, PITCH_HALF_L, PITCH_HALF_W } from '../sim/constants.ts';

export interface PitchTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
  heightAoMap: THREE.DataTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
  rebake: (seamGap: number) => void;
}

/**
 * Generates synchronized high-detail gunmetal steel deck PBR + Heightfield + Sobel Normal Map:
 * - Chamfered machined steel deck plates with tunable seam gap/padding
 * - Counterbored bolt pockets with raised bolt heads inside each recess
 * - Sunken industrial corner hatch rings & recessed ventilation grates
 * - Painted pitch markings with matte paint roughness that break cleanly at panel seams!
 */
export function createPitchTextures(initialSeamGap = 3.8): PitchTextures {
  const W = 1024;
  const H = 1536;

  const heightBuf = new Float32Array(W * H);
  const normalData = new Uint8Array(W * H * 4);
  const heightAoData = new Uint8Array(W * H * 4);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = W;
  albedoCanvas.height = H;
  const ctx = albedoCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = W;
  roughCanvas.height = H;
  const rctx = roughCanvas.getContext('2d')!;

  const metalCanvas = document.createElement('canvas');
  metalCanvas.width = W;
  metalCanvas.height = H;
  const mctx = metalCanvas.getContext('2d')!;

  const normalMap = new THREE.DataTexture(normalData, W, H, THREE.RGBAFormat);
  normalMap.flipY = true;
  normalMap.anisotropy = 8;

  const heightAoMap = new THREE.DataTexture(heightAoData, W, H, THREE.RGBAFormat);
  heightAoMap.flipY = true;
  heightAoMap.anisotropy = 8;

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = 4;

  const metalnessMap = new THREE.CanvasTexture(metalCanvas);
  metalnessMap.anisotropy = 4;

  const toX = (wx: number) => ((wx + PITCH_HALF_W) / (PITCH_HALF_W * 2)) * W;
  const toY = (wz: number) => ((wz + PITCH_HALF_L) / (PITCH_HALF_L * 2)) * H;
  const sx = W / (PITCH_HALF_W * 2);
  const sy = H / (PITCH_HALF_L * 2);

  const cols = 6;
  const rows = 9;
  const cw = W / cols;
  const ch = H / rows;

  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  // Precompute deterministic wear scratches so re-baking Tile Gap never flickers noise!
  const scratches: [number, number, number, number, boolean, number][] = [];
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 2800; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const len = 8 + rand() * 32;
    const ang = rand() * Math.PI * 2;
    scratches.push([x, y, x + Math.cos(ang) * len, y + Math.sin(ang) * len, rand() > 0.45, 0.025 + rand() * 0.04]);
  }

  const bolts: [number, number][] = [];
  for (let gx = 0; gx < cols; gx++) {
    for (let gy = 0; gy < rows; gy++) {
      const m = 15;
      bolts.push([gx * cw + m, gy * ch + m]);
      bolts.push([(gx + 1) * cw - m, gy * ch + m]);
      bolts.push([gx * cw + m, (gy + 1) * ch - m]);
      bolts.push([(gx + 1) * cw - m, (gy + 1) * ch - m]);
    }
  }
  const hatches: [number, number][] = [
    [toX(-9.2), toY(-14.2)],
    [toX(9.2), toY(-14.2)],
    [toX(-9.2), toY(14.2)],
    [toX(9.2), toY(14.2)],
  ];
  const grates: [number, number, number, number][] = [
    [toX(-11.2), toY(-3.6), 36, 92],
    [toX(11.2), toY(-3.6), 36, 92],
    [toX(-11.2), toY(3.6), 36, 92],
    [toX(11.2), toY(3.6), 36, 92],
  ];

  const rebake = (seamGap: number) => {
    heightBuf.fill(0.96);
    const gapOuter = Math.max(1.2, seamGap);
    const gapInner = gapOuter * 0.32;

    for (let y = 0; y < H; y++) {
      const gy = Math.floor(y / ch);
      const ly = y - gy * ch;
      const distEdgeY = Math.min(ly, ch - ly);

      for (let x = 0; x < W; x++) {
        const gx = Math.floor(x / cw);
        const lx = x - gx * cw;
        const distEdgeX = Math.min(lx, cw - lx);

        const plateHash = Math.sin(gx * 12.9898 + gy * 78.233) * 43758.5453;
        const plateVar = (plateHash - Math.floor(plateHash) - 0.5) * 0.04;
        const brush = Math.sin(y * 0.45 + gx * 3.1) * 0.007;
        let h = 0.96 + plateVar + brush;

        // Tunable machined 45-deg chamfered tile gap!
        const minEdge = Math.min(distEdgeX, distEdgeY);
        if (minEdge < gapOuter) {
          const bevel = smoothstep(gapInner, gapOuter, minEdge);
          const rib = minEdge < gapInner + 0.5 ? 0.08 * Math.max(0, Math.sin((distEdgeX < distEdgeY ? y : x) * 0.45)) : 0;
          h = Math.min(h, 0.08 + rib + bevel * 0.88);
        }

        // Subtle machined inset trim line inside each plate
        const insetDist = Math.max(gapOuter + 14, 22);
        const distTrim = Math.min(Math.abs(distEdgeX - insetDist), Math.abs(distEdgeY - insetDist));
        if (minEdge > insetDist - 4 && distTrim < 2.2) {
          h = Math.min(h, 0.78 + smoothstep(0.5, 2.0, distTrim) * 0.18);
        }

        heightBuf[y * W + x] = Math.max(0.02, Math.min(1.0, h));
      }
    }

    // Compact counterbored bolt pockets (tight realistic scale!)
    const boltScale = Math.max(0.65, Math.min(1.35, 0.65 + gapOuter * 0.07));
    const rOuter = 6.5 * boltScale;
    for (const [bx, by] of bolts) {
      const x0 = Math.max(0, Math.floor(bx - rOuter));
      const x1 = Math.min(W - 1, Math.ceil(bx + rOuter));
      const y0 = Math.max(0, Math.floor(by - rOuter));
      const y1 = Math.min(H - 1, Math.ceil(by + rOuter));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x - bx, y - by);
          if (d < rOuter) {
            const pocketWall = smoothstep(rOuter * 0.62, rOuter * 0.96, d);
            let bh = 0.18 + pocketWall * 0.78;
            if (d < rOuter * 0.45) {
              const headTop = 1.0 - smoothstep(rOuter * 0.28, rOuter * 0.44, d);
              bh = Math.max(bh, 0.18 + headTop * 0.60);
            }
            heightBuf[y * W + x] = Math.min(heightBuf[y * W + x], bh);
          }
        }
      }
    }

    // Sunken concentric corner hatch grooves
    const hatchW = Math.max(2.4, gapOuter * 0.75);
    for (const [hx, hy] of hatches) {
      const rMax = 84;
      const x0 = Math.max(0, Math.floor(hx - rMax));
      const x1 = Math.min(W - 1, Math.ceil(hx + rMax));
      const y0 = Math.max(0, Math.floor(hy - rMax));
      const y1 = Math.min(H - 1, Math.ceil(hy + rMax));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x - hx, y - hy);
          const minG = Math.min(Math.abs(d - 76), Math.abs(d - 46));
          if (minG < hatchW) {
            const groove = 0.12 + smoothstep(hatchW * 0.28, hatchW * 0.95, minG) * 0.84;
            heightBuf[y * W + x] = Math.min(heightBuf[y * W + x], groove);
          }
        }
      }
    }

    // Sunken sideline ventilation louver grates
    for (const [gx, gy, gw, gh] of grates) {
      const x0 = Math.max(0, Math.floor(gx - gw * 0.5));
      const x1 = Math.min(W - 1, Math.ceil(gx + gw * 0.5));
      const y0 = Math.max(0, Math.floor(gy - gh * 0.5));
      const y1 = Math.min(H - 1, Math.ceil(gy + gh * 0.5));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const edge = Math.min(x - x0, x1 - x, y - y0, y1 - y);
          if (edge < 4) {
            const rim = 0.26 + smoothstep(1.2, 3.8, edge) * 0.7;
            heightBuf[y * W + x] = Math.min(heightBuf[y * W + x], rim);
          } else {
            const slotPhase = (y - y0) % 10;
            const bar = smoothstep(2.0, 3.6, Math.abs(slotPhase - 5));
            heightBuf[y * W + x] = Math.min(heightBuf[y * W + x], 0.08 + (1.0 - bar) * 0.68);
          }
        }
      }
    }

    // Bake Tangent-Space Normal Map (3x3 Sobel) + Height/Cavity-AO DataTexture
    const normalStrength = 4.6;
    const sampleH = (x: number, y: number) =>
      heightBuf[Math.max(0, Math.min(H - 1, y)) * W + Math.max(0, Math.min(W - 1, x))];

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const tl = sampleH(x - 1, y - 1);
        const t = sampleH(x, y - 1);
        const tr = sampleH(x + 1, y - 1);
        const l = sampleH(x - 1, y);
        const c = sampleH(x, y);
        const r = sampleH(x + 1, y);
        const bl = sampleH(x - 1, y + 1);
        const b = sampleH(x, y + 1);
        const br = sampleH(x + 1, y + 1);

        const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * normalStrength;
        const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * normalStrength;
        let nx = -dX;
        let ny = dY;
        let nz = 1.0;
        const invL = 1.0 / Math.hypot(nx, ny, nz);
        nx *= invL;
        ny *= invL;
        nz *= invL;

        const idx = (y * W + x) * 4;
        normalData[idx + 0] = Math.round((nx * 0.5 + 0.5) * 255);
        normalData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        normalData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        normalData[idx + 3] = 255;

        const ao = smoothstep(0.04, 0.85, c);
        heightAoData[idx + 0] = Math.round(c * 255);
        heightAoData[idx + 1] = Math.round((0.24 + ao * 0.76) * 255);
        heightAoData[idx + 2] = Math.round(c * 255);
        heightAoData[idx + 3] = 255;
      }
    }

    // Paint Albedo, Roughness & Metalness Canvases
    ctx.fillStyle = '#2a333f';
    ctx.fillRect(0, 0, W, H);
    rctx.fillStyle = '#686868';
    rctx.fillRect(0, 0, W, H);
    mctx.fillStyle = '#a8a8a8';
    mctx.fillRect(0, 0, W, H);

    for (let gx = 0; gx < cols; gx++) {
      for (let gy = 0; gy < rows; gy++) {
        const hVal = Math.sin(gx * 12.9898 + gy * 78.233) * 43758.5453;
        const frac = hVal - Math.floor(hVal);
        const shade = Math.round(46 + frac * 12);
        ctx.fillStyle = `rgb(${shade}, ${shade + 8}, ${shade + 17})`;
        ctx.fillRect(gx * cw + 1, gy * ch + 1, cw - 2, ch - 2);

        const rv = Math.round(88 + frac * 34);
        rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
        rctx.fillRect(gx * cw + 1, gy * ch + 1, cw - 2, ch - 2);
      }
    }

    for (const [x0, y0, x1, y1, bright, a] of scratches) {
      ctx.strokeStyle = bright ? `rgba(175,205,238,${a})` : `rgba(8,12,18,${a * 1.5})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    const drawStenciled = (drawFn: (c: CanvasRenderingContext2D) => void, color: string) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      drawFn(ctx);
      ctx.restore();

      rctx.save();
      rctx.strokeStyle = '#cfcfcf';
      rctx.fillStyle = '#cfcfcf';
      drawFn(rctx);
      rctx.restore();

      mctx.save();
      mctx.strokeStyle = '#181818';
      mctx.fillStyle = '#181818';
      drawFn(mctx);
      mctx.restore();
    };

    drawStenciled((c) => {
      c.lineWidth = 6;
      c.beginPath();
      c.moveTo(0, toY(0));
      c.lineTo(W, toY(0));
      c.stroke();

      c.lineWidth = 7;
      c.beginPath();
      c.ellipse(toX(0), toY(0), 4.6 * sx, 4.6 * sy, 0, 0, Math.PI * 2);
      c.stroke();

      c.beginPath();
      c.ellipse(toX(0), toY(0), 0.45 * sx, 0.45 * sy, 0, 0, Math.PI * 2);
      c.fill();
    }, 'rgba(210, 228, 248, 0.62)');

    const drawGoalEnd = (goalZ: number, creaseColor: string, dirSign: number) => {
      const cy = toY(goalZ);
      drawStenciled((c) => {
        c.lineWidth = 7;
        c.beginPath();
        c.ellipse(
          toX(0),
          cy,
          6.8 * sx,
          6.2 * sy,
          0,
          dirSign > 0 ? 0 : Math.PI,
          dirSign > 0 ? Math.PI : Math.PI * 2,
        );
        c.stroke();
      }, creaseColor);

      drawStenciled((c) => {
        c.lineWidth = 7;
        c.beginPath();
        c.ellipse(toX(0), toY(goalZ + dirSign * 2.5), 1.45 * sx, 1.45 * sy, 0, 0, Math.PI * 2);
        c.stroke();
        c.lineWidth = 5;
        c.beginPath();
        c.moveTo(toX(-GOAL_HALF_W), cy);
        c.lineTo(toX(GOAL_HALF_W), cy);
        c.stroke();
      }, 'rgba(235, 242, 252, 0.85)');
    };
    drawGoalEnd(-PITCH_HALF_L, 'rgba(255, 82, 82, 0.86)', 1);
    drawGoalEnd(PITCH_HALF_L, 'rgba(72, 168, 255, 0.86)', -1);

    drawStenciled((c) => {
      for (const side of [-1, 1]) {
        for (const tz of [-13.5, -6.5, 6.5, 13.5]) {
          const tx = toX(side * (PITCH_HALF_W - 0.85));
          const ty = toY(tz);
          c.beginPath();
          c.moveTo(tx - side * 12, ty);
          c.lineTo(tx + side * 8, ty - 9);
          c.lineTo(tx + side * 8, ty + 9);
          c.closePath();
          c.fill();
        }
      }
    }, 'rgba(235, 200, 62, 0.82)');

    const imgData = ctx.getImageData(0, 0, W, H);
    const rData = rctx.getImageData(0, 0, W, H);
    const mData = mctx.getImageData(0, 0, W, H);
    const px = imgData.data;
    const rpx = rData.data;
    const mpx = mData.data;

    for (let i = 0; i < W * H; i++) {
      const h = heightBuf[i];
      const p = i * 4;
      if (h < 0.72) {
        const depthMask = smoothstep(0.10, 0.72, h);
        const recessShade = 8 + Math.round(depthMask * 22);
        px[p + 0] = Math.round(px[p + 0] * depthMask + recessShade * (1 - depthMask));
        px[p + 1] = Math.round(px[p + 1] * depthMask + (recessShade + 3) * (1 - depthMask));
        px[p + 2] = Math.round(px[p + 2] * depthMask + (recessShade + 8) * (1 - depthMask));
        const rVal = Math.round(235 * (1 - depthMask) + rpx[p] * depthMask);
        rpx[p] = rpx[p + 1] = rpx[p + 2] = rVal;
        mpx[p] = mpx[p + 1] = mpx[p + 2] = Math.round(mpx[p] * depthMask);
      } else if (h < 0.90) {
        const edgeHighlight = 1.0 - Math.abs(h - 0.81) / 0.09;
        const boost = Math.max(0, edgeHighlight) * 18;
        px[p + 0] = Math.min(255, px[p + 0] + boost);
        px[p + 1] = Math.min(255, px[p + 1] + boost * 1.15);
        px[p + 2] = Math.min(255, px[p + 2] + boost * 1.35);
        rpx[p] = rpx[p + 1] = rpx[p + 2] = Math.max(52, rpx[p] - Math.round(boost * 1.4));
      }
    }
    ctx.putImageData(imgData, 0, 0);
    rctx.putImageData(rData, 0, 0);
    mctx.putImageData(mData, 0, 0);

    normalMap.needsUpdate = true;
    heightAoMap.needsUpdate = true;
    map.needsUpdate = true;
    roughnessMap.needsUpdate = true;
    metalnessMap.needsUpdate = true;
  };

  rebake(initialSeamGap);
  return { map, normalMap, heightAoMap, roughnessMap, metalnessMap, rebake };
}

export function createLedRibbonTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#060a14';
  ctx.fillRect(0, 0, 512, 64);

  for (let x = 0; x < 512; x += 8) {
    const band = Math.floor(x / 64) % 2;
    for (let y = 6; y < 58; y += 8) {
      const bright = band === 0 ? 0.85 : 0.42;
      ctx.fillStyle = `rgba(${Math.round(50 * bright)}, ${Math.round(145 * bright)}, 255, 0.95)`;
      ctx.fillRect(x + 1, y + 1, 5, 5);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(8, 1);
  return tex;
}

export function createWarpPortalTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 10, 128, 128, 122);
  grad.addColorStop(0.0, 'rgba(230, 250, 255, 1.0)');
  grad.addColorStop(0.28, 'rgba(90, 200, 255, 0.92)');
  grad.addColorStop(0.65, 'rgba(22, 95, 225, 0.65)');
  grad.addColorStop(0.88, 'rgba(40, 150, 255, 0.85)');
  grad.addColorStop(1.0, 'rgba(10, 40, 120, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Swirl plasma arcs
  ctx.strokeStyle = 'rgba(200, 242, 255, 0.55)';
  ctx.lineWidth = 4;
  for (let i = 0; i < 6; i++) {
    const a0 = (i / 6) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(128, 128, 36 + i * 11, a0, a0 + 1.8);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createSoftSmokeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  // Layered soft organic cloud blobs
  const blobs = [
    [128, 128, 118, 0.34],
    [96, 116, 78, 0.28],
    [160, 134, 82, 0.26],
    [124, 152, 74, 0.24],
    [132, 98, 70, 0.22],
  ];
  for (const [bx, by, br, alpha] of blobs) {
    const g = ctx.createRadialGradient(bx, by, 4, bx, by, br);
    g.addColorStop(0.0, `rgba(215, 232, 252, ${alpha})`);
    g.addColorStop(0.55, `rgba(170, 200, 235, ${alpha * 0.45})`);
    g.addColorStop(1.0, 'rgba(150, 185, 225, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(0, 0, 0, 0.68)');
  g.addColorStop(0.55, 'rgba(0, 0, 0, 0.26)');
  g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/** Crisp glowing hexagonal honeycomb energy grid for Armored Hex-Forcefield goals */
export function createHexForcefieldTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);

  // Faint energy wash behind hexes
  const wash = ctx.createLinearGradient(0, 0, 0, H);
  wash.addColorStop(0.0, 'rgba(255, 255, 255, 0.14)');
  wash.addColorStop(0.5, 'rgba(255, 255, 255, 0.05)');
  wash.addColorStop(1.0, 'rgba(255, 255, 255, 0.16)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, H);

  const r = 18;
  const dx = r * 1.5;
  const dy = r * Math.sqrt(3);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.lineWidth = 2.0;
  ctx.shadowColor = 'rgba(255, 255, 255, 0.85)';
  ctx.shadowBlur = 6;

  for (let col = -1; col < W / dx + 2; col++) {
    for (let row = -1; row < H / dy + 2; row++) {
      const cx = col * dx;
      const cy = row * dy + (col % 2 === 0 ? 0 : dy * 0.5);
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const px = cx + Math.cos(a) * (r - 1.5);
        const py = cy + Math.sin(a) * (r - 1.5);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/** Crisp industrial welded steel diamond chain-link fence texture (zero wireframe triangles!) */
export function createChainLinkTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);

  const step = 32;
  ctx.lineCap = 'square';

  // Dark steel wire core
  ctx.strokeStyle = 'rgba(135, 152, 175, 0.88)';
  ctx.lineWidth = 4.2;
  for (let i = -S; i <= S * 2; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + S, S);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i + S, 0);
    ctx.lineTo(i, S);
    ctx.stroke();
  }

  // Subtle metallic highlight along wire top edge
  ctx.strokeStyle = 'rgba(220, 232, 248, 0.55)';
  ctx.lineWidth = 1.4;
  for (let i = -S; i <= S * 2; i += step) {
    ctx.beginPath();
    ctx.moveTo(i - 1, 0);
    ctx.lineTo(i + S - 1, S);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i + S - 1, 0);
    ctx.lineTo(i - 1, S);
    ctx.stroke();
  }

  // Welded node dots at intersections
  ctx.fillStyle = 'rgba(200, 215, 232, 0.9)';
  for (let y = 0; y <= S; y += step * 0.5) {
    for (let x = 0; x <= S; x += step * 0.5) {
      if (((x / (step * 0.5)) + (y / (step * 0.5))) % 2 === 0) {
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3.5, 1.8);
  tex.anisotropy = 4;
  return tex;
}

/** Faint holographic scanline laser curtain for Open Industrial Blast-Gate goals */
export function createLaserCurtainTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);

  // Soft vertical edge glow + horizontal emitter bars
  const vGrad = ctx.createLinearGradient(0, 0, 0, H);
  vGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.42)');
  vGrad.addColorStop(0.15, 'rgba(255, 255, 255, 0.12)');
  vGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.05)');
  vGrad.addColorStop(0.85, 'rgba(255, 255, 255, 0.14)');
  vGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.48)');
  ctx.fillStyle = vGrad;
  ctx.fillRect(0, 0, W, H);

  // Fine horizontal laser scanlines
  for (let y = 4; y < H; y += 8) {
    ctx.fillStyle = y % 32 === 4 ? 'rgba(255, 255, 255, 0.34)' : 'rgba(255, 255, 255, 0.12)';
    ctx.fillRect(0, y, W, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

const DIGIT_BITMAPS: number[][] = [
  [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e], // 0
  [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e], // 1
  [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f], // 2
  [0x0e, 0x11, 0x01, 0x06, 0x01, 0x11, 0x0e], // 3
  [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02], // 4
  [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e], // 5
  [0x0e, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x0e], // 6
  [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08], // 7
  [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e], // 8
  [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c], // 9
];

const holoDigitCache = new Map<number, THREE.CanvasTexture>();

export function getHoloDigitTexture(digit: number): THREE.CanvasTexture {
  const d = ((digit % 10) + 10) % 10;
  const cached = holoDigitCache.get(d);
  if (cached) return cached;

  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 160;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 160);

  const rows = DIGIT_BITMAPS[d];
  const cellW = 18;
  const cellH = 18;
  const ox = (128 - 5 * cellW) * 0.5;
  const oy = (160 - 7 * cellH) * 0.5;

  ctx.shadowColor = '#70d8ff';
  ctx.shadowBlur = 14;
  ctx.fillStyle = '#eef8ff';
  for (let r = 0; r < 7; r++) {
    for (let col = 0; col < 5; col++) {
      if ((rows[r] >> (4 - col)) & 1) {
        ctx.fillRect(ox + col * cellW + 2, oy + r * cellH + 2, cellW - 4, cellH - 4);
      }
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  holoDigitCache.set(d, tex);
  return tex;
}

/**
 * Recolors cobalt-blue armor pixels on Tripo character albedo maps to Revolver Crimson
 * while preserving natural bare skin tones and dark matte undersuit!
 * Also works natively in WebGPU and WebGL2 with zero custom shader dependencies.
 */
export function createTeamArmorTexture(
  sourceTex: THREE.Texture,
  isRedTeam: boolean,
): THREE.CanvasTexture {
  const img = sourceTex.image as HTMLImageElement | HTMLCanvasElement | ImageBitmap;
  const w = img.width || 1024;
  const h = img.height || 1024;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);

  if (isRedTeam) {
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i] / 255;
      const g = px[i + 1] / 255;
      const b = px[i + 2] / 255;
      // Match blue armor plates (high B over R, excluding warm bare skin where R > B)
      const blueDelta = b - Math.max(r, g * 0.92);
      if (blueDelta > 0.04 && b > 0.14) {
        const mask = Math.min(1, (blueDelta - 0.04) / 0.14);
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        const nr = Math.min(1, lum * 1.65 + 0.14);
        const ng = Math.min(1, lum * 0.24);
        const nb = Math.min(1, lum * 0.30);
        px[i] = Math.round((r + (nr - r) * mask) * 255);
        px[i + 1] = Math.round((g + (ng - g) * mask) * 255);
        px[i + 2] = Math.round((b + (nb - b) * mask) * 255);
      }
    }
    ctx.putImageData(data, 0, 0);
  }

  const out = new THREE.CanvasTexture(c);
  out.colorSpace = THREE.SRGBColorSpace;
  out.flipY = sourceTex.flipY;
  out.needsUpdate = true;
  return out;
}
