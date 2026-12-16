import * as THREE from 'three';
import { STEEL_DEFAULTS } from './arenaDefaults.ts';

/**
 * Tiling deck panel atlas.
 *
 * Instead of one unique texture stretched over the whole pitch (~38 px per metre), we bake ONE deck panel
 * at high resolution in four layout variants (2x2 atlas) and tile it once per panel in the shader.
 * Unique things (pitch lines, markings) are drawn analytically in the shader, so they stay sharp too.
 *
 * Layout per atlas cell is "canvas-local": u = 0..1 left to right (+X), v = 0..1 toward +Z.
 * Every variant's bolt layout is symmetric under X/Y mirroring, so per-panel flips never move bolts.
 */

export const DECK_COLS = 6;
export const DECK_ROWS = 9;
export const DECK_CELL = 1024; // pixels per panel variant (one panel ~4.5 m, so ~227 px/m)
export const DECK_ATLAS = DECK_CELL * 2;

/** Panel-local bolt positions (u, v) for each variant. */
const M = 0.088;
const CORNERS: [number, number][] = [
  [M, M],
  [1 - M, M],
  [M, 1 - M],
  [1 - M, 1 - M],
];
export const VARIANT_BOLTS: [number, number][][] = [
  CORNERS,
  [...CORNERS, [0.5, M], [0.5, 1 - M], [M, 0.5], [1 - M, 0.5]],
  CORNERS,
  [...CORNERS, [0.33, 0.33], [0.67, 0.33], [0.33, 0.67], [0.67, 0.67]],
];
export const BOLT_POCKET_R = 0.03; // fraction of a panel

export interface DeckTextures {
  albedo: THREE.CanvasTexture;
  normal: THREE.DataTexture;
  /** R = height, G = cavity AO, B = roughness, A = metalness */
  surface: THREE.DataTexture;
  rebake: (seamGap: number) => void;
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

function makeRng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

// Cheap 2D value noise for subtle plate unevenness / roughness breakup
function makeValueNoise(seed: number, size: number) {
  const rng = makeRng(seed);
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();
  return (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const g = (a: number, b: number) => grid[(((b % size) + size) % size) * size + (((a % size) + size) % size)];
    const sx = xf * xf * (3 - 2 * xf);
    const sy = yf * yf * (3 - 2 * yf);
    const top = g(xi, yi) * (1 - sx) + g(xi + 1, yi) * sx;
    const bot = g(xi, yi + 1) * (1 - sx) + g(xi + 1, yi + 1) * sx;
    return top * (1 - sy) + bot * sy;
  };
}

export function createDeckTextures(initialSeamGap = STEEL_DEFAULTS.tileGap): DeckTextures {
  const S = DECK_CELL;
  const A = DECK_ATLAS;
  const pxScale = S / (1024 / DECK_COLS); // old whole-pitch texture had ~170 px per panel

  const heightBuf = new Float32Array(A * A);
  const normalData = new Uint8Array(A * A * 4);
  const surfaceData = new Uint8Array(A * A * 4);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = A;
  albedoCanvas.height = A;
  const ctx = albedoCanvas.getContext('2d')!;

  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.anisotropy = 8;

  const setupData = (t: THREE.DataTexture) => {
    t.flipY = false; // rows are written bottom-up ourselves so all textures share the canvas convention
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    return t;
  };
  const normal = setupData(new THREE.DataTexture(normalData, A, A, THREE.RGBAFormat));
  const surface = setupData(new THREE.DataTexture(surfaceData, A, A, THREE.RGBAFormat));

  const noise = makeValueNoise(77, 64);
  const roughNoise = makeValueNoise(91, 64);

  // Per-variant scratches (deterministic so slider rebakes don't flicker)
  const scratches: [number, number, number, number, number, boolean, number][] = [];
  const srng = makeRng(1337);
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < 900; i++) {
      const x = srng() * S;
      const y = srng() * S;
      const len = 30 + srng() * 160;
      const ang = srng() * Math.PI * 2;
      scratches.push([k, x, y, Math.cos(ang) * len, Math.sin(ang) * len, srng() > 0.45, 0.02 + srng() * 0.05]);
    }
  }

  const rebake = (seamGap: number) => {
    const gapOuter = Math.max(0.8, seamGap) * pxScale; // seam half-width on each panel edge
    const gapInner = gapOuter * 0.32;
    const insetDist = Math.max(gapOuter + 14 * pxScale, 22 * pxScale);
    const pocketR = BOLT_POCKET_R * S;

    for (let k = 0; k < 4; k++) {
      const ox = (k % 2) * S;
      const oy = Math.floor(k / 2) * S;
      for (let ly = 0; ly < S; ly++) {
        const dy = Math.min(ly, S - 1 - ly);
        for (let lx = 0; lx < S; lx++) {
          const dx = Math.min(lx, S - 1 - lx);
          const minEdge = Math.min(dx, dy);

          // Flat plate top. (No noise in the height: value-noise slopes turn into a blocky grid once the
          // normal map amplifies them. Surface variation lives in colour/roughness and the shader grime instead.)
          let h = 0.95;

          // Chamfered panel seam
          if (minEdge < gapOuter) {
            const bevel = smoothstep(gapInner, gapOuter, minEdge);
            h = Math.min(h, 0.08 + bevel * 0.87);
          }

          if (k === 1) {
            // Cross seam: four sub-plates
            const cx = Math.abs(lx - S / 2);
            const cy = Math.abs(ly - S / 2);
            const cMin = Math.min(cx, cy);
            const g2 = gapOuter * 0.8;
            if (cMin < g2) h = Math.min(h, 0.14 + smoothstep(g2 * 0.3, g2, cMin) * 0.81);
          } else {
            // Machined inset trim groove
            const distTrim = Math.min(Math.abs(dx - insetDist), Math.abs(dy - insetDist));
            if (minEdge > insetDist - 6 && distTrim < 5) {
              h = Math.min(h, 0.74 + smoothstep(1, 5, distTrim) * 0.21);
            }
          }

          if (k === 2) {
            // Ventilation louvre grate in the middle
            const gx0 = S * 0.34, gx1 = S * 0.66, gy0 = S * 0.2, gy1 = S * 0.8;
            if (lx >= gx0 && lx <= gx1 && ly >= gy0 && ly <= gy1) {
              const edge = Math.min(lx - gx0, gx1 - lx, ly - gy0, gy1 - ly);
              if (edge < 14) {
                h = Math.min(h, 0.3 + smoothstep(3, 13, edge) * 0.62);
              } else {
                const phase = (ly - gy0) % 34;
                const bar = smoothstep(7, 12, Math.abs(phase - 17));
                h = Math.min(h, 0.06 + (1 - bar) * 0.62);
              }
            }
          }

          if (k === 3) {
            // Inspection hatch: concentric grooves
            const d = Math.hypot(lx - S / 2, ly - S / 2);
            const g = Math.min(Math.abs(d - S * 0.3), Math.abs(d - S * 0.19));
            const gw = 9;
            if (g < gw) h = Math.min(h, 0.12 + smoothstep(gw * 0.25, gw, g) * 0.83);
          }

          heightBuf[(oy + ly) * A + ox + lx] = h;
        }
      }

      // Counterbored bolt pockets with a domed head (instanced 3D bolts sit on top of these)
      for (const [bu, bv] of VARIANT_BOLTS[k]) {
        const bx = ox + bu * S;
        const by = oy + bv * S;
        const r = pocketR;
        for (let y = Math.floor(by - r); y <= Math.ceil(by + r); y++) {
          for (let x = Math.floor(bx - r); x <= Math.ceil(bx + r); x++) {
            const d = Math.hypot(x - bx, y - by);
            if (d >= r) continue;
            const wall = smoothstep(r * 0.72, r * 0.98, d);
            let bh = 0.22 + wall * 0.74;
            if (d < r * 0.55) bh = Math.max(bh, 0.22 + (1 - smoothstep(r * 0.3, r * 0.55, d)) * 0.62);
            const i = y * A + x;
            heightBuf[i] = Math.min(heightBuf[i], bh);
          }
        }
      }
    }

    // Normals (Sobel, wrapping inside each atlas cell so tiles are seamless) + surface data
    const normalStrength = 4.6 * pxScale;
    const hAt = (k: number, x: number, y: number) => {
      const ox = (k % 2) * S;
      const oy = Math.floor(k / 2) * S;
      x = ((x % S) + S) % S;
      y = ((y % S) + S) % S;
      return heightBuf[(oy + y) * A + ox + x];
    };
    for (let k = 0; k < 4; k++) {
      const ox = (k % 2) * S;
      const oy = Math.floor(k / 2) * S;
      for (let ly = 0; ly < S; ly++) {
        for (let lx = 0; lx < S; lx++) {
          const tl = hAt(k, lx - 1, ly - 1), t = hAt(k, lx, ly - 1), tr = hAt(k, lx + 1, ly - 1);
          const l = hAt(k, lx - 1, ly), c = hAt(k, lx, ly), r = hAt(k, lx + 1, ly);
          const bl = hAt(k, lx - 1, ly + 1), b = hAt(k, lx, ly + 1), br = hAt(k, lx + 1, ly + 1);
          const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * normalStrength;
          const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * normalStrength;
          let nx = -dX, ny = dY, nz = 1;
          const inv = 1 / Math.hypot(nx, ny, nz);
          nx *= inv; ny *= inv; nz *= inv;

          // Data rows are stored bottom-up (row 0 = last canvas row) to match the canvas texture's flipY
          const row = A - 1 - (oy + ly);
          const p = (row * A + ox + lx) * 4;
          normalData[p] = Math.round((nx * 0.5 + 0.5) * 255);
          normalData[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
          normalData[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
          normalData[p + 3] = 255;

          const ao = 0.24 + smoothstep(0.04, 0.85, c) * 0.76;
          const recess = 1 - smoothstep(0.1, 0.72, c);
          const rough = 0.42 + (roughNoise(lx / 220 + k * 5, ly / 220) - 0.5) * 0.06 + recess * 0.45;
          const metal = 0.18 * (1 - recess);
          surfaceData[p] = Math.round(c * 255);
          surfaceData[p + 1] = Math.round(ao * 255);
          surfaceData[p + 2] = Math.round(Math.max(0, Math.min(1, rough)) * 255);
          surfaceData[p + 3] = Math.round(metal * 255);
        }
      }
    }

    // Albedo: slate paint, scratches, darkened recesses, light catch on machined edges
    ctx.fillStyle = '#222a35';
    ctx.fillRect(0, 0, A, A);
    for (const [k, x, y, ddx, ddy, bright, a] of scratches) {
      const ox = (k % 2) * S;
      const oy = Math.floor(k / 2) * S;
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, S, S);
      ctx.clip();
      ctx.strokeStyle = bright ? `rgba(170,198,230,${a})` : `rgba(6,9,14,${a * 1.4})`;
      ctx.lineWidth = bright ? 1.2 : 1.6;
      ctx.beginPath();
      ctx.moveTo(ox + x, oy + y);
      ctx.lineTo(ox + x + ddx, oy + y + ddy);
      ctx.stroke();
      ctx.restore();
    }
    const img = ctx.getImageData(0, 0, A, A);
    const px = img.data;
    for (let i = 0; i < A * A; i++) {
      const h = heightBuf[i];
      const p = i * 4;
      const n = noise((i % A) / 300, Math.floor(i / A) / 300);
      const shade = 0.96 + n * 0.08;
      px[p] = Math.min(255, px[p] * shade);
      px[p + 1] = Math.min(255, px[p + 1] * shade);
      px[p + 2] = Math.min(255, px[p + 2] * shade);
      if (h < 0.72) {
        const m = smoothstep(0.1, 0.72, h);
        const rs = 9 + Math.round(m * 18);
        px[p] = Math.round(px[p] * m + rs * (1 - m));
        px[p + 1] = Math.round(px[p + 1] * m + (rs + 3) * (1 - m));
        px[p + 2] = Math.round(px[p + 2] * m + (rs + 8) * (1 - m));
      } else if (h < 0.9) {
        const boost = Math.max(0, 1 - Math.abs(h - 0.81) / 0.09) * 16;
        px[p] = Math.min(255, px[p] + boost);
        px[p + 1] = Math.min(255, px[p + 1] + boost * 1.15);
        px[p + 2] = Math.min(255, px[p + 2] + boost * 1.35);
      }
    }
    ctx.putImageData(img, 0, 0);

    albedo.needsUpdate = true;
    normal.needsUpdate = true;
    surface.needsUpdate = true;
  };

  rebake(initialSeamGap);
  return { albedo, normal, surface, rebake };
}
