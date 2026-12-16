import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  color,
  dFdx,
  dFdy,
  exp,
  float,
  floor,
  fract,
  fwidth,
  int,
  length,
  max,
  min,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  positionWorld,
  smoothstep,
  texture as tslTexture,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { BOUNCE_DOMES, GOAL_HALF_W, PITCH_HALF_L, PITCH_HALF_W } from '../sim/constants.ts';
import type { BallState, PlayerState } from '../sim/types.ts';
import { STEEL_DEFAULTS } from './arenaDefaults.ts';
import { createDeckTextures, DECK_COLS, DECK_ROWS, VARIANT_BOLTS, type DeckTextures } from './deckTextures.ts';

type FloatUniform = ReturnType<typeof uniform<number>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any; // TSL node types change as we chain operations; keep reassignable locals loose

export type FloorStyle = 'steel' | 'vinyl' | 'composite' | 'neo';

export const FLOOR_STYLES: readonly { id: FloorStyle; label: string }[] = [
  { id: 'steel', label: 'Steel Deck' },
  { id: 'vinyl', label: 'Pro Vinyl' },
  { id: 'composite', label: 'Aero Composite' },
  { id: 'neo', label: 'Neo Court' },
];

export interface DeckUniforms {
  pomDepth: FloatUniform;
  bevel: FloatUniform;
  cavityAo: FloatUniform;
  roughScale: FloatUniform;
}

const CELL_W = (PITCH_HALF_W * 2) / DECK_COLS;
const CELL_H = (PITCH_HALF_L * 2) / DECK_ROWS;
const MAX_OCCLUDERS = 10; // 8 players + ball + spare

function makeRng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/**
 * Tileable 256x256 seamless athletic micro-pebble & micro-grip texture for modern sports courts.
 * Hardware mipmaps + 8x anisotropy keep grazing broadcast highlights silky smooth with zero shimmer.
 * Channels: R/G = pebble normal XY, B = micro-pebble grain height, A = fine synthetic grip pattern.
 */
function createCourtMicroTexture(): THREE.DataTexture {
  const S = 256;
  const rng = makeRng(7331);
  const makePeriodicGrid = (n: number) => {
    const g = new Float32Array(n * n);
    for (let i = 0; i < g.length; i++) g[i] = rng();
    return (u: number, v: number) => {
      const x = u * n;
      const y = v * n;
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const xf = x - xi;
      const yf = y - yi;
      const sx = xf * xf * (3 - 2 * xf);
      const sy = yf * yf * (3 - 2 * yf);
      const at = (a: number, b: number) => g[(((b % n) + n) % n) * n + (((a % n) + n) % n)];
      const top = at(xi, yi) * (1 - sx) + at(xi + 1, yi) * sx;
      const bot = at(xi, yi + 1) * (1 - sx) + at(xi + 1, yi + 1) * sx;
      return top * (1 - sy) + bot * sy;
    };
  };

  const n16 = makePeriodicGrid(16);
  const n32 = makePeriodicGrid(32);
  const n64 = makePeriodicGrid(64);
  const n128 = makePeriodicGrid(128);

  const pebble = new Float32Array(S * S);
  const grip = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // Soft rubbery orange-peel / polyurethane micro-pebble
      const h = n16(u, v) * 0.22 + n32(u, v) * 0.30 + n64(u, v) * 0.30 + n128(u, v) * 0.18;
      pebble[y * S + x] = h;
      // Subtle geometric micro-grip for synthetic composite tiles
      const diagA = 0.5 + 0.5 * Math.sin((u + v) * Math.PI * 64);
      const diagB = 0.5 + 0.5 * Math.sin((u - v) * Math.PI * 64);
      grip[y * S + x] = h * 0.55 + diagA * diagB * 0.45;
    }
  }

  const data = new Uint8Array(S * S * 4);
  const atP = (x: number, y: number) => pebble[(((y % S) + S) % S) * S + (((x % S) + S) % S)];
  const slopeScale = 3.2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (atP(x + 1, y) - atP(x - 1, y)) * slopeScale;
      const dy = (atP(x, y + 1) - atP(x, y - 1)) * slopeScale;
      const nx = Math.max(-1, Math.min(1, -dx));
      const ny = Math.max(-1, Math.min(1, -dy));
      const p = (y * S + x) * 4;
      data[p] = Math.round((nx * 0.5 + 0.5) * 255);
      data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[p + 2] = Math.round(Math.max(0, Math.min(1, pebble[y * S + x])) * 255);
      data[p + 3] = Math.round(Math.max(0, Math.min(1, grip[y * S + x])) * 255);
    }
  }

  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.flipY = false;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

type DecalKind = 0 | 1 | 2 | 3; // skid, scuff, scorch, oil
interface DecalSpot {
  kind: DecalKind;
  x: number;
  z: number;
  rot: number;
  sx: number;
  sz: number;
}

const DECAL_STYLE_CONFIG: Record<FloorStyle, { opacityScale: number; allowedKinds: [boolean, boolean, boolean, boolean] }> = {
  steel: { opacityScale: 1.0, allowedKinds: [true, true, true, true] },
  vinyl: { opacityScale: 0.55, allowedKinds: [true, true, false, false] },
  composite: { opacityScale: 0.36, allowedKinds: [true, true, false, false] },
  neo: { opacityScale: 0.24, allowedKinds: [true, true, false, false] },
};

export class DeckFloor {
  readonly group = new THREE.Group();
  readonly tintVar = uniform(0.6);
  readonly grime = uniform(0.4);
  readonly grimeScale = uniform(1 / 9.5);
  /** How dark the grime gets where it lies (Grime controls how much area it covers). */
  readonly grimeOpacity = uniform(0.8);
  /** Live toggle (0 = off, 1 = on) for zero-cost analytic floor contact AO across all 4 floor styles. */
  readonly contactAoEnabled = uniform(1);

  private style: FloorStyle = 'steel';
  private floorMesh: THREE.Mesh;
  private materials: Record<FloorStyle, MeshStandardNodeMaterial>;
  private tex: DeckTextures;
  private microTex: THREE.DataTexture;
  private panelVecs: THREE.Vector4[] = [];
  private panelRand: number[][] = [];
  private occluderVecs: THREE.Vector4[] = [];
  private variety = 0.65;
  private bolts: THREE.InstancedMesh;
  private boltScale = 0.5;
  private decalMeshes: THREE.InstancedMesh[] = [];
  private decalSpots: DecalSpot[] = [];
  private decalCount = 12;
  private decalOpacity = 0.3;

  constructor(u: DeckUniforms) {
    this.tex = createDeckTextures();
    this.microTex = createCourtMicroTexture();

    const rng = makeRng(4242);
    for (let i = 0; i < DECK_COLS * DECK_ROWS; i++) {
      this.panelRand.push([rng(), rng(), rng(), rng(), rng()]);
      this.panelVecs.push(new THREE.Vector4());
    }
    for (let i = 0; i < MAX_OCCLUDERS; i++) {
      this.occluderVecs.push(new THREE.Vector4(0, 0, 1, 0));
    }
    this.applyPanelLayout();

    this.materials = {
      steel: this.buildSteelMaterial(u),
      vinyl: this.buildVinylMaterial(u),
      composite: this.buildCompositeMaterial(u),
      neo: this.buildNeoMaterial(u),
    };

    this.floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(PITCH_HALF_W * 2, PITCH_HALF_L * 2),
      this.materials[this.style],
    );
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.receiveShadow = true;
    this.group.add(this.floorMesh);

    // Real bolt heads: a few hundred instances in one draw call, crisp at any zoom (steel deck only)
    const boltGeo = new THREE.CylinderGeometry(0.052, 0.068, 0.03, 6);
    boltGeo.translate(0, 0.015, 0);
    const boltMat = new THREE.MeshStandardMaterial({ color: 0x4a5463, metalness: 0.7, roughness: 0.4 });
    this.bolts = new THREE.InstancedMesh(boltGeo, boltMat, DECK_COLS * DECK_ROWS * 8);
    this.bolts.receiveShadow = true;
    this.bolts.frustumCulled = false;
    this.group.add(this.bolts);
    this.rebuildBolts();

    this.buildDecals();
    this.applyStyleVisibility();
  }

  getStyle(): FloorStyle {
    return this.style;
  }

  setStyle(style: FloorStyle): void {
    if (this.style === style) return;
    this.style = style;
    this.floorMesh.material = this.materials[style];
    this.applyStyleVisibility();
  }

  private applyStyleVisibility(): void {
    this.bolts.visible = this.style === 'steel';
    const cfg = DECAL_STYLE_CONFIG[this.style];
    for (let k = 0; k < this.decalMeshes.length; k++) {
      this.decalMeshes[k].visible = cfg.allowedKinds[k];
      (this.decalMeshes[k].material as THREE.MeshStandardMaterial).opacity = this.decalOpacity * cfg.opacityScale;
    }
  }

  // ---------- Panel layout (variant / mirroring / tint per panel) ----------
  private applyPanelLayout(): void {
    const v = this.variety;
    for (let gy = 0; gy < DECK_ROWS; gy++) {
      for (let gx = 0; gx < DECK_COLS; gx++) {
        const i = gy * DECK_COLS + gx;
        const [r1, r2, r3, r4, r5] = this.panelRand[i];
        let variant = 0;
        // The halfway row carries the centre line and circle: keep it to plain plates so paint isn't cut by seams
        const centreRow = gy === Math.floor(DECK_ROWS / 2);
        if (centreRow) {
          variant = 0;
        } else if (r1 < v * 0.3) {
          const edgeCol = gx === 0 || gx === DECK_COLS - 1;
          variant = edgeCol ? (r2 < 0.75 ? 2 : 3) : r2 < 0.3 ? 2 : 3;
        } else if (r2 < v * 0.5) {
          variant = 1;
        }
        const flips = v > 0.05;
        this.panelVecs[i].set(variant, flips && r3 < 0.5 ? 1 : 0, flips && r4 < 0.5 ? 1 : 0, r5);
      }
    }
  }

  private rebuildBolts(): void {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(this.boltScale, this.boltScale, this.boltScale);
    const p = new THREE.Vector3();
    let n = 0;
    if (this.boltScale > 0.01) {
      for (let gy = 0; gy < DECK_ROWS; gy++) {
        for (let gx = 0; gx < DECK_COLS; gx++) {
          const variant = this.panelVecs[gy * DECK_COLS + gx].x;
          for (const [bu, bv] of VARIANT_BOLTS[variant]) {
            p.set(-PITCH_HALF_W + (gx + bu) * CELL_W, 0, -PITCH_HALF_L + (gy + bv) * CELL_H);
            q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ((gx * 7 + gy * 13 + n) % 6) * 0.52);
            m.compose(p, q, s);
            this.bolts.setMatrixAt(n++, m);
          }
        }
      }
    }
    this.bolts.count = n;
    this.bolts.instanceMatrix.needsUpdate = true;
  }

  // ---------- Shared TSL helpers (contact AO & SDF pitch markings) ----------
  private aa(d: AnyNode): AnyNode {
    const fw = max(fwidth(d), float(0.002));
    return float(1).sub(smoothstep(fw.negate(), fw, d));
  }

  /**
   * Zero-cost analytic contact AO shared identically across all 4 floor materials:
   * perimeter walls, goal jambs, 4 bounce domes, and the 10 dynamic player + ball occluders.
   */
  private buildContactAo(p: AnyNode): AnyNode {
    const occArr = uniformArray(this.occluderVecs, 'vec4');

    const distSideWall = max(float(0), float(PITCH_HALF_W).sub(abs(p.x)));
    const distEndWall = max(float(0), float(PITCH_HALF_L).sub(abs(p.y)));
    const outsideGoalMouth = smoothstep(GOAL_HALF_W - 0.15, GOAL_HALF_W + 0.55, abs(p.x));
    const sideWallAo = float(1).sub(exp(distSideWall.mul(-2.4)).mul(0.46));
    const endWallAo = float(1).sub(exp(distEndWall.mul(-2.4)).mul(0.46).mul(outsideGoalMouth));
    let contactAo: AnyNode = sideWallAo.mul(endWallAo);

    // Goal arch jamb contact pockets (both ends, left/right cheeks)
    for (const gz of [-PITCH_HALF_L, PITCH_HALF_L]) {
      for (const sx of [-1, 1]) {
        const jambD = length(p.sub(vec2(sx * (GOAL_HALF_W + 0.45), gz)));
        contactAo = contactAo.mul(float(1).sub(exp(jambD.mul(-2.6)).mul(0.38)));
      }
    }

    // 4 Bounce Dome base contact AO (kills bright sky sheen peeking under rubber gear lugs)
    for (const d of BOUNCE_DOMES) {
      const domeDist = max(float(0), length(p.sub(vec2(d.x, d.z))).sub(d.radius * 0.94));
      contactAo = contactAo.mul(float(1).sub(exp(domeDist.mul(-3.2)).mul(0.62)));
    }

    // Dynamic soft sky-occlusion pool under each player and the steel ball (updated via uniformArray)
    let dynOcc: AnyNode = float(1);
    for (let i = 0; i < MAX_OCCLUDERS; i++) {
      const o = occArr.element(int(i));
      const d = length(p.sub(o.xy)).div(max(o.z, float(0.05)));
      const falloff = exp(d.mul(d).mul(-1.65)).mul(o.w);
      dynOcc = dynOcc.mul(float(1).sub(falloff));
    }
    return mix(float(1), clamp(contactAo.mul(dynOcc), 0.16, 1.0), this.contactAoEnabled);
  }

  /**
   * Core gameplay-accurate Speedball 2 SDF markings (crisp at any zoom).
   */
  private buildCorePitchMarkings(p: AnyNode, hw: number): {
    whiteM: AnyNode;
    redM: AnyNode;
    blueM: AnyNode;
    yellowM: AnyNode;
    northCreaseFill: AnyNode;
    southCreaseFill: AnyNode;
    centerCircleFill: AnyNode;
  } {
    const aa = (d: AnyNode) => this.aa(d);

    let whiteM: AnyNode = max(aa(abs(p.y).sub(hw)), aa(abs(length(p).sub(4.6)).sub(hw)));
    whiteM = max(whiteM, aa(length(p).sub(0.45)));
    const centerCircleFill: AnyNode = aa(length(p).sub(4.6));

    let redM: AnyNode = float(0);
    let blueM: AnyNode = float(0);
    let northCreaseFill: AnyNode = float(0);
    let southCreaseFill: AnyNode = float(0);

    for (const [gz, dir] of [
      [-PITCH_HALF_L, 1],
      [PITCH_HALF_L, -1],
    ] as const) {
      const q = vec2(p.x.div(6.8), p.y.sub(gz).div(6.2));
      const qLen = length(q);
      const crease = aa(abs(qLen.sub(1)).mul(6.2).sub(hw));
      const fill = aa(qLen.sub(1).mul(6.2));
      if (dir > 0) {
        redM = crease;
        northCreaseFill = fill;
      } else {
        blueM = crease;
        southCreaseFill = fill;
      }
      const spot = vec2(0, gz + dir * 2.5);
      whiteM = max(whiteM, aa(abs(length(p.sub(spot)).sub(1.45)).sub(hw)));
      whiteM = max(whiteM, aa(max(abs(p.x).sub(GOAL_HALF_W), abs(p.y.sub(gz)).sub(0.07))));
    }

    let yellowM: AnyNode = float(0);
    const tipX = -0.32;
    const baseX = 0.21;
    const halfH = 0.24;
    const el = Math.hypot(baseX - tipX, halfH);
    const nTopX = -halfH / el;
    const nTopY = (baseX - tipX) / el;
    for (const side of [-1, 1]) {
      for (const tz of [-13.5, -6.5, 6.5, 13.5]) {
        const tx = side * (PITCH_HALF_W - 0.85);
        const lq = vec2(p.x.sub(tx).mul(side), p.y.sub(tz));
        const rel = lq.sub(vec2(tipX, 0));
        const dTop = rel.x.mul(nTopX).add(rel.y.mul(nTopY));
        const dBot = rel.x.mul(nTopX).sub(rel.y.mul(nTopY));
        yellowM = max(yellowM, aa(max(lq.x.sub(baseX), max(dTop, dBot))));
      }
    }

    return { whiteM, redM, blueM, yellowM, northCreaseFill, southCreaseFill, centerCircleFill };
  }

  // ---------- 1. STEEL DECK (Original POM riveted industrial deck — 100% preserved) ----------
  private buildSteelMaterial(u: DeckUniforms): MeshStandardNodeMaterial {
    const tex = this.tex;
    const panelArr = uniformArray(this.panelVecs, 'vec4');
    const tintVar = this.tintVar;
    const grimeAmt = this.grime;
    const grimeScale = this.grimeScale;
    const grimeOpacity = this.grimeOpacity;

    const mat = new MeshStandardNodeMaterial();

    // Panel grid coordinates: x across, y toward +Z (matches the atlas "canvas-local" convention)
    const grid = vec2(uv().x.mul(DECK_COLS), float(1).sub(uv().y).mul(DECK_ROWS));
    const pid = floor(grid);
    const idx = int(clamp(pid.y, 0, DECK_ROWS - 1).mul(DECK_COLS).add(clamp(pid.x, 0, DECK_COLS - 1)));
    const pd = panelArr.element(idx);
    const variant = pd.x;
    const flip = vec2(pd.y, pd.z);
    const sgn = vec2(1, 1).sub(flip.mul(2));
    const cell = vec2(variant.sub(floor(variant.mul(0.5)).mul(2)), floor(variant.mul(0.5)));

    // Continuous gradients so mip selection doesn't spike at panel boundaries (fract seams)
    const gdx = dFdx(grid).mul(vec2(0.5, -0.5));
    const gdy = dFdy(grid).mul(vec2(0.5, -0.5));
    const atlasUV = (l: ReturnType<typeof vec2>) => {
      const c = cell.add(fract(l)).mul(0.5);
      return vec2(c.x, float(1).sub(c.y));
    };
    const sample = (t: THREE.Texture, l: ReturnType<typeof vec2>) => tslTexture(t, atlasUV(l)).grad(gdx, gdy);

    const local0 = fract(grid);
    const localF = mix(local0, vec2(1, 1).sub(local0), flip);

    // Steep parallax occlusion mapping in panel-local space
    const pomLocal = Fn(() => {
      const viewInto = positionWorld.sub(cameraPosition).normalize();
      const denom = max(viewInto.y.negate(), float(0.26));
      const maxDelta = vec2(viewInto.x.div(denom.mul(CELL_W)), viewInto.z.div(denom.mul(CELL_H)))
        .mul(u.pomDepth)
        .mul(sgn);
      const layers = 12;
      const step = float(1 / layers);
      const delta = maxDelta.div(layers);
      const cur = localF.toVar();
      const curDepth = float(0).toVar();
      const mapDepth = float(1).sub(sample(tex.surface, cur).r).toVar();
      Loop(layers, () => {
        If(curDepth.greaterThanEqual(mapDepth), () => {
          Break();
        });
        cur.addAssign(delta);
        curDepth.addAssign(step);
        mapDepth.assign(float(1).sub(sample(tex.surface, cur).r));
      });
      const prev = cur.sub(delta);
      const after = mapDepth.sub(curDepth);
      const before = float(1).sub(sample(tex.surface, prev).r).sub(curDepth.sub(step));
      const w = clamp(after.div(after.sub(before).add(0.0001)), 0, 1);
      return prev.mul(w).add(cur.mul(float(1).sub(w)));
    })();

    const surf = sample(tex.surface, pomLocal);
    const height = surf.r;
    const nrm = sample(tex.normal, pomLocal).xyz.mul(2).sub(1);

    // Per-panel tint & roughness shift
    const tintF = pd.w.sub(0.5).mul(2).mul(tintVar);
    let albedo: AnyNode = sample(tex.albedo, pomLocal).rgb.mul(float(1).add(tintF.mul(0.22)));
    albedo = albedo.mul(vec3(float(1).sub(tintF.mul(0.03)), 1, float(1).add(tintF.mul(0.05))));

    // Large-scale grime / wear (world space, much bigger than a panel so nothing repeats)
    const wp = positionWorld;
    const n1 = mx_fractal_noise_float(vec3(wp.x, 0.0, wp.z).mul(grimeScale), 4, 2.0, 0.5);
    const n2 = mx_noise_float(vec3(wp.x, 3.7, wp.z).mul(grimeScale.mul(5.0)));
    const patch = clamp(n1.mul(1.1).add(0.1), 0, 1).mul(n2.mul(0.35).add(0.75));
    const seamGrime = float(1).sub(surf.g).mul(0.6);
    const grimeMask = clamp(patch.add(seamGrime).mul(grimeAmt), 0, 1);
    const grimeDark = clamp(grimeMask.mul(grimeOpacity), 0, 1);
    albedo = mix(albedo, albedo.mul(vec3(0.42, 0.4, 0.37)), grimeDark);

    const ao = mix(float(1), surf.g, u.cavityAo);
    albedo = albedo.mul(ao);

    // Pitch markings as analytic distance fields (paint sits on plate tops only)
    const p = vec2(wp.x, wp.z);
    const m = this.buildCorePitchMarkings(p, 0.085);
    const paintOn = smoothstep(0.55, 0.8, height);
    const whiteM = m.whiteM.mul(paintOn).mul(0.62);
    const redM = m.redM.mul(paintOn).mul(0.86);
    const blueM = m.blueM.mul(paintOn).mul(0.86);
    const yellowM = m.yellowM.mul(paintOn).mul(0.82);
    const paintWear = float(1).sub(grimeDark.mul(0.45));
    albedo = mix(albedo, color(0xd2e4f8), whiteM.mul(paintWear));
    albedo = mix(albedo, color(0xff5252), redM.mul(paintWear));
    albedo = mix(albedo, color(0x48a8ff), blueM.mul(paintWear));
    albedo = mix(albedo, color(0xebc83e), yellowM.mul(paintWear));
    const paint = max(max(whiteM, yellowM), max(redM, blueM));

    const fullContactAo = this.buildContactAo(p);

    mat.colorNode = albedo.mul(mix(float(1), fullContactAo, 0.34));
    mat.aoNode = clamp(ao.mul(fullContactAo), 0.14, 1.0);
    mat.roughnessNode = clamp(
      mix(surf.b.mul(u.roughScale).add(tintF.mul(0.06)).add(grimeDark.mul(0.18)), float(0.85), paint)
        .add(float(1).sub(fullContactAo).mul(0.28)),
      0.12,
      0.98,
    );
    mat.metalnessNode = mix(surf.a, float(0), paint);

    // Tangent-space normal -> world -> view. Plane: tangent = +X, bitangent (texture +v) = -Z.
    const nTS = vec3(nrm.x.mul(u.bevel).mul(sgn.x), nrm.y.mul(u.bevel).mul(sgn.y), nrm.z);
    const nWorld = vec3(nTS.x, nTS.z, nTS.y.negate()).normalize();
    mat.normalNode = cameraViewMatrix.mul(vec4(nWorld, 0)).xyz.normalize();

    return mat;
  }

  // ---------- 2. PRO VINYL (Deep slate-navy satin athletic polyurethane court) ----------
  private buildVinylMaterial(u: DeckUniforms): MeshStandardNodeMaterial {
    const mat = new MeshStandardNodeMaterial();
    const wp = positionWorld;
    const p = vec2(wp.x, wp.z);
    const aa = (d: AnyNode) => this.aa(d);

    // Normalize live HUD roughScale slider so default (0.45) sits right at ideal satin polyurethane sheen
    const roughFactor = u.roughScale.div(float(STEEL_DEFAULTS.roughScale));

    // Inner court vs slightly deeper outer apron border
    const courtHalfW = PITCH_HALF_W - 1.35;
    const courtHalfL = PITCH_HALF_L - 1.35;
    const borderD = max(abs(p.x).sub(courtHalfW), abs(p.y).sub(courtHalfL));
    const insideCourt = aa(borderD);
    const borderLine = aa(abs(borderD).sub(0.08));

    const m = this.buildCorePitchMarkings(p, 0.082);

    // Deep marine/slate-blue court (#223854) & deeper outer apron (#19293e), plus subtle tinted pro court zones
    let baseCol: AnyNode = mix(color(0x19293e), color(0x223854), insideCourt);
    baseCol = mix(baseCol, color(0x264163), m.centerCircleFill.mul(0.65));
    baseCol = mix(baseCol, color(0x2b2d47), m.northCreaseFill.mul(insideCourt).mul(0.52));
    baseCol = mix(baseCol, color(0x1e3c5c), m.southCreaseFill.mul(insideCourt).mul(0.52));

    // Ultra-fine longitudinal heat-welded roll seams every 2.25m along X (including center seam x = 0)
    const rollW = 2.25;
    const rollCoord = p.x.div(float(rollW));
    const rollIdx = floor(rollCoord.add(0.5));
    const rollTint = mx_noise_float(vec3(rollIdx.mul(2.17), float(0.4), float(1.3))).mul(0.045).mul(this.tintVar);
    baseCol = baseCol.mul(float(1).add(rollTint));

    const seamSigned = fract(rollCoord.add(0.5)).sub(0.5).mul(float(rollW));
    const seamDist = abs(seamSigned);
    const fwX = max(fwidth(p.x), float(0.002));
    const seamCore = float(1).sub(smoothstep(fwX.mul(0.4), max(float(0.008), fwX.mul(1.7)), seamDist));
    const seamEdge = float(1).sub(smoothstep(float(0.006), max(float(0.022), fwX.mul(2.4)), seamDist));
    // Hairline specular catch & subtle weld crease
    baseCol = baseCol.mul(float(1).sub(seamCore.mul(0.09)).add(seamEdge.sub(seamCore).mul(0.055)));

    // Subtle mipmapped rubbery micro-pebble grain + broad multi-scale wear / scuff roughness sheen
    const micro = tslTexture(this.microTex, p.mul(0.85));
    const microN = micro.xy.mul(2).sub(1);
    const microGrain = micro.z.sub(0.5);

    const broadSheen = mx_fractal_noise_float(vec3(wp.x, float(0.0), wp.z).mul(0.16), 3, 2.0, 0.5);
    const medWear = mx_fractal_noise_float(vec3(wp.x, float(4.3), wp.z).mul(0.52), 3, 2.0, 0.5);
    // Faint shoe scuff / directional drag streaks
    const scuffA = smoothstep(0.42, 0.78, mx_noise_float(vec3(wp.x.mul(1.8), float(1.1), wp.z.mul(0.32))));
    const scuffB = smoothstep(0.46, 0.80, mx_noise_float(vec3(wp.x.mul(0.38), float(7.2), wp.z.mul(1.65))));
    const scuffMask = clamp(scuffA.mul(0.55).add(scuffB.mul(0.45)), 0, 1).mul(0.38);

    // Subtle grime/wear response if user dials grime slider
    const grimeNoise = clamp(
      mx_fractal_noise_float(vec3(wp.x, float(2.1), wp.z).mul(this.grimeScale), 3, 2.0, 0.5).mul(0.9).add(0.2),
      0,
      1,
    );
    const wearPatina = clamp(grimeNoise.mul(this.grime).mul(this.grimeOpacity).mul(0.24), 0, 0.45);

    let albedo: AnyNode = baseCol.mul(float(1).add(microGrain.mul(0.028)).add(broadSheen.mul(0.025)));
    albedo = mix(albedo, albedo.mul(vec3(1.06, 1.07, 1.09)), scuffMask.mul(0.22));
    albedo = mix(albedo, albedo.mul(vec3(0.76, 0.78, 0.82)), wearPatina);

    // Short white court hash ticks along the inner sidelines (inspired by the reference photo!)
    let ticksM: AnyNode = float(0);
    for (const tz of [-14.0, -9.5, -5.0, 5.0, 9.5, 14.0]) {
      for (const sx of [-1, 1]) {
        const tx = sx * (courtHalfW + 0.34);
        ticksM = max(ticksM, aa(max(abs(p.x.sub(tx)).sub(0.32), abs(p.y.sub(tz)).sub(0.075))));
      }
    }

    // Ultra-crisp matte-white / coral-red / sky-blue painted court lines
    const whiteM = clamp(max(max(m.whiteM, borderLine), ticksM), 0, 1).mul(0.94);
    const redM = m.redM.mul(0.94);
    const blueM = m.blueM.mul(0.94);
    const yellowM = m.yellowM.mul(0.90);

    const paintWear = float(1).sub(wearPatina.mul(0.3));
    albedo = mix(albedo, color(0xf0f5fc), whiteM.mul(paintWear));
    albedo = mix(albedo, color(0xff5a5a), redM.mul(paintWear));
    albedo = mix(albedo, color(0x4cb4ff), blueM.mul(paintWear));
    albedo = mix(albedo, color(0xf2cf46), yellowM.mul(paintWear));
    const paint = max(max(whiteM, yellowM), max(redM, blueM));

    const fullContactAo = this.buildContactAo(p);
    const seamAo = float(1).sub(seamCore.mul(0.14));

    // Broad soft satin sheen (0.35..0.47 range at default slider) with subtle scuff/weld roughness variation
    const vinylRough = float(0.38)
      .add(broadSheen.mul(0.065))
      .add(medWear.mul(0.04))
      .add(microGrain.mul(0.035))
      .add(scuffMask.mul(0.09))
      .add(wearPatina.mul(0.14))
      .sub(seamEdge.sub(seamCore).mul(0.045));

    mat.colorNode = albedo.mul(mix(float(1), fullContactAo, 0.34));
    mat.aoNode = clamp(seamAo.mul(fullContactAo), 0.14, 1.0);
    mat.roughnessNode = clamp(
      mix(vinylRough.mul(roughFactor), float(0.68).mul(clamp(roughFactor, 0.65, 1.35)), paint)
        .add(float(1).sub(fullContactAo).mul(0.28)),
      0.12,
      0.98,
    );
    mat.metalnessNode = mix(float(0.03), float(0.0), paint);

    // Tactile micro-pebble normal + hairline analytic weld-seam normal ridge
    const seamDir = smoothstep(float(-0.002), float(0.002), seamSigned).mul(2).sub(1);
    const seamSlope = smoothstep(float(0.002), float(0.009), seamDist)
      .mul(float(1).sub(smoothstep(float(0.009), float(0.026), seamDist)))
      .mul(seamDir)
      .mul(0.085);
    const reliefScale = clamp(u.bevel.div(float(STEEL_DEFAULTS.bevel)), 0.25, 2.5);
    const nx = microN.x.mul(0.055).add(seamSlope).mul(reliefScale);
    const nz = microN.y.mul(0.055).mul(reliefScale);
    const nWorld = vec3(nx, float(1.0), nz).normalize();
    mat.normalNode = cameraViewMatrix.mul(vec4(nWorld, 0)).xyz.normalize();

    return mat;
  }

  // ---------- 3. AERO COMPOSITE (Sleek architectural modular synthetic sports tiles) ----------
  private buildCompositeMaterial(u: DeckUniforms): MeshStandardNodeMaterial {
    const mat = new MeshStandardNodeMaterial();
    const wp = positionWorld;
    const p = vec2(wp.x, wp.z);
    const aa = (d: AnyNode) => this.aa(d);

    const roughFactor = u.roughScale.div(float(STEEL_DEFAULTS.roughScale));

    // Clean 3.0m x 3.0m architectural modular synthetic sports tiles (9 x 14 exact symmetry!)
    const tileSize = 3.0;
    const tileCoord = p.div(float(tileSize));
    const tileId = floor(tileCoord);
    const tileLocal = fract(tileCoord);

    const edgeX = min(tileLocal.x, float(1).sub(tileLocal.x)).mul(float(tileSize));
    const edgeZ = min(tileLocal.y, float(1).sub(tileLocal.y)).mul(float(tileSize));
    const seamDist = min(edgeX, edgeZ);
    const fwP = max(max(fwidth(p.x), fwidth(p.y)), float(0.002));

    // Crisp architectural beveled tile joint (zero industrial rivets/grates)
    const grooveMask = float(1).sub(smoothstep(float(0.006), max(float(0.016), fwP.mul(1.6)), seamDist));
    const bevelX = float(1).sub(smoothstep(float(0.012), float(0.062), edgeX));
    const bevelZ = float(1).sub(smoothstep(float(0.012), float(0.062), edgeZ));
    const bevelRim = max(bevelX, bevelZ).mul(float(1).sub(grooveMask));

    // Subtle per-tile architectural tonal variety (matches pearl-white & marine-blue Blender walls)
    const tileRandA = mx_noise_float(vec3(tileId.x.mul(1.93), float(0.7), tileId.y.mul(2.41)));
    const tileRandB = mx_noise_float(vec3(tileId.x.mul(3.11), float(5.2), tileId.y.mul(1.37)));
    const tileTint = tileRandA.mul(0.08).mul(this.tintVar);

    // Court zones: sleek matte architectural slate-blue court + cool pearl-slate outer track + navy crease zones
    const trackHalfW = PITCH_HALF_W - 1.5;
    const trackHalfL = PITCH_HALF_L - 1.5;
    const trackD = max(abs(p.x).sub(trackHalfW), abs(p.y).sub(trackHalfL));
    const insideTrack = aa(trackD);
    const outerRail = aa(abs(trackD).sub(0.075));
    const innerRail = aa(abs(trackD.add(0.28)).sub(0.032));

    const m = this.buildCorePitchMarkings(p, 0.088);

    let baseCol: AnyNode = mix(color(0x31465e), color(0x283a50), insideTrack);
    baseCol = mix(baseCol, color(0x2d435c), m.centerCircleFill.mul(0.65));
    baseCol = mix(baseCol, color(0x1f2e42), max(m.northCreaseFill, m.southCreaseFill).mul(insideTrack).mul(0.65));

    // Subtle per-tile cool/warm luminance shift
    baseCol = baseCol.mul(
      vec3(float(1).add(tileTint.mul(0.85)), float(1).add(tileTint), float(1).add(tileTint.mul(1.15))),
    );

    // Tactile micro-grip texture from mipmapped microTex
    const micro = tslTexture(this.microTex, p.mul(1.15));
    const microN = micro.xy.mul(2).sub(1);
    const gripGrain = micro.w.sub(0.5);

    const broadTone = mx_fractal_noise_float(vec3(wp.x, float(0.0), wp.z).mul(0.18), 3, 2.0, 0.5);
    const wearPatina = clamp(
      mx_fractal_noise_float(vec3(wp.x, float(3.4), wp.z).mul(this.grimeScale), 3, 2.0, 0.5)
        .mul(0.8)
        .add(0.2)
        .mul(this.grime)
        .mul(this.grimeOpacity)
        .mul(0.2),
      0,
      0.38,
    );

    let albedo: AnyNode = baseCol.mul(float(1).add(gripGrain.mul(0.035)).add(broadTone.mul(0.02)));
    // Subtle light catch on beveled tile shoulders + dark architectural seam groove
    const seamAo = mix(float(1), float(0.56), grooveMask.mul(u.cavityAo));
    albedo = albedo.mul(seamAo).mul(float(1).add(bevelRim.mul(0.035)));
    albedo = mix(albedo, albedo.mul(vec3(0.75, 0.78, 0.82)), wearPatina);

    // Bold futuristic court markings: double-rail border, inner technical center ring, clean lane accents
    const innerRing = aa(abs(length(p).sub(2.3)).sub(0.042));
    // Subtle wing corridor hash marks aligned with dome lanes (x = +-6.4)
    const wingLine = aa(abs(abs(p.x).sub(6.4)).sub(0.032))
      .mul(aa(abs(p.y).sub(trackHalfL - 0.6)))
      .mul(float(1).sub(m.centerCircleFill))
      .mul(0.28);

    const paintOnTile = float(1).sub(grooveMask.mul(0.85));
    const whiteM = clamp(max(max(m.whiteM, outerRail), max(innerRail.mul(0.55), max(innerRing.mul(0.5), wingLine))), 0, 1)
      .mul(paintOnTile)
      .mul(0.92);
    const redM = m.redM.mul(paintOnTile).mul(0.94);
    const blueM = m.blueM.mul(paintOnTile).mul(0.94);
    const yellowM = m.yellowM.mul(paintOnTile).mul(0.92);

    albedo = mix(albedo, color(0xeef5ff), whiteM);
    albedo = mix(albedo, color(0xff5258), redM);
    albedo = mix(albedo, color(0x46b0ff), blueM);
    albedo = mix(albedo, color(0xf5cf45), yellowM);
    const paint = max(max(whiteM, yellowM), max(redM, blueM));

    const fullContactAo = this.buildContactAo(p);

    const compRough = float(0.49)
      .add(tileRandB.mul(0.04).mul(this.tintVar))
      .add(broadTone.mul(0.045))
      .add(gripGrain.mul(0.04))
      .add(grooveMask.mul(0.26))
      .add(wearPatina.mul(0.14));

    mat.colorNode = albedo.mul(mix(float(1), fullContactAo, 0.34));
    mat.aoNode = clamp(seamAo.mul(fullContactAo), 0.14, 1.0);
    mat.roughnessNode = clamp(
      mix(compRough.mul(roughFactor), float(0.72).mul(clamp(roughFactor, 0.65, 1.35)), paint)
        .add(float(1).sub(fullContactAo).mul(0.28)),
      0.14,
      0.98,
    );
    mat.metalnessNode = mix(float(0.08).mul(float(1).sub(grooveMask)), float(0.0), paint);

    // Analytic beveled tile edge normals + fine micro-grip relief
    const sideX = smoothstep(float(0.49), float(0.51), tileLocal.x).mul(2).sub(1);
    const sideZ = smoothstep(float(0.49), float(0.51), tileLocal.y).mul(2).sub(1);
    const bevelAmt = clamp(u.bevel.div(float(STEEL_DEFAULTS.bevel)), 0.15, 2.8);
    const nx = sideX.mul(bevelX).mul(float(1).sub(grooveMask)).mul(0.19).add(microN.x.mul(0.05)).mul(bevelAmt);
    const nz = sideZ.mul(bevelZ).mul(float(1).sub(grooveMask)).mul(0.19).add(microN.y.mul(0.05)).mul(bevelAmt);
    const nWorld = vec3(nx, float(1.0), nz).normalize();
    mat.normalNode = cameraViewMatrix.mul(vec4(nWorld, 0)).xyz.normalize();

    return mat;
  }

  // ---------- 4. NEO COURT (Ultra-clean high-contrast esports / Olympic polyurethane court) ----------
  private buildNeoMaterial(u: DeckUniforms): MeshStandardNodeMaterial {
    const mat = new MeshStandardNodeMaterial();
    const wp = positionWorld;
    const p = vec2(wp.x, wp.z);
    const aa = (d: AnyNode) => this.aa(d);

    const roughFactor = u.roughScale.div(float(STEEL_DEFAULTS.roughScale));

    // Sleek high-contrast dark graphite-indigo court (#1b2130) + darker outer apron (#141925)
    const courtHalfW = PITCH_HALF_W - 1.2;
    const courtHalfL = PITCH_HALF_L - 1.2;
    const borderD = max(abs(p.x).sub(courtHalfW), abs(p.y).sub(courtHalfL));
    const insideCourt = aa(borderD);
    const borderLine = aa(abs(borderD).sub(0.09));

    const m = this.buildCorePitchMarkings(p, 0.09);

    let baseCol: AnyNode = mix(color(0x141925), color(0x1b2130), insideCourt);
    // Subtle translucent team-color painted penalty/crease zones (crimson North / electric blue South)
    baseCol = mix(baseCol, color(0x521c29), m.northCreaseFill.mul(insideCourt).mul(0.42));
    baseCol = mix(baseCol, color(0x143866), m.southCreaseFill.mul(insideCourt).mul(0.44));
    // Subtle center circle tonal medallion
    baseCol = mix(baseCol, color(0x20283b), m.centerCircleFill.mul(0.55));

    // Smooth poured Olympic polyurethane micro-grain + broad soft specular roll-off
    const micro = tslTexture(this.microTex, p.mul(0.95));
    const microN = micro.xy.mul(2).sub(1);
    const microGrain = micro.z.sub(0.5);

    const broadSheen = mx_fractal_noise_float(vec3(wp.x, float(0.0), wp.z).mul(0.14), 3, 2.0, 0.5);
    const subtleWave = mx_noise_float(vec3(wp.x, float(6.1), wp.z).mul(0.42));
    const wearPatina = clamp(
      mx_fractal_noise_float(vec3(wp.x, float(1.7), wp.z).mul(this.grimeScale), 3, 2.0, 0.5)
        .mul(0.75)
        .add(0.2)
        .mul(this.grime)
        .mul(this.grimeOpacity)
        .mul(0.16),
      0,
      0.32,
    );

    let albedo: AnyNode = baseCol.mul(
      float(1).add(microGrain.mul(0.018)).add(broadSheen.mul(0.025).mul(this.tintVar)),
    );
    albedo = mix(albedo, albedo.mul(vec3(0.8, 0.82, 0.86)), wearPatina);

    // Subtle hairline geometric court graphic in center circle (concentric ring + crisp diamond + cardinal ticks)
    const rCenter = length(p);
    const innerRing = aa(abs(rCenter.sub(3.05)).sub(0.03));
    const diamondD = abs(p.x).add(abs(p.y)).mul(0.70710678); // L1 diamond rotated 45 deg
    const centerDiamond = aa(abs(diamondD.sub(2.15)).sub(0.028)).mul(m.centerCircleFill);
    const crossTickX = aa(max(abs(p.y).sub(0.026), abs(abs(p.x).sub(3.82)).sub(0.65)));
    const crossTickZ = aa(max(abs(p.x).sub(0.026), abs(abs(p.y).sub(3.82)).sub(0.65)));
    const centerGraphic = max(max(innerRing, centerDiamond), max(crossTickX, crossTickZ)).mul(0.28);

    // Subtle hairline longitudinal lane guides at |x| = 6.8 (aligned with crease widths)
    const laneGuide = aa(abs(abs(p.x).sub(6.8)).sub(0.025))
      .mul(insideCourt)
      .mul(float(1).sub(max(m.northCreaseFill, m.southCreaseFill)))
      .mul(0.14);

    // Crisp bright-white Olympic markings + punchy team crease arcs
    const whiteM = clamp(max(max(m.whiteM, borderLine), max(centerGraphic, laneGuide)), 0, 1).mul(0.96);
    const redM = m.redM.mul(0.96);
    const blueM = m.blueM.mul(0.96);
    const yellowM = m.yellowM.mul(0.94);

    albedo = mix(albedo, color(0xf5f9ff), whiteM);
    albedo = mix(albedo, color(0xff4a58), redM);
    albedo = mix(albedo, color(0x3cb4ff), blueM);
    albedo = mix(albedo, color(0xffd242), yellowM);
    const paint = max(max(whiteM, yellowM), max(redM, blueM));

    const fullContactAo = this.buildContactAo(p);

    // Smooth satin polyurethane (0.33..0.44 at default slider) with broad soft specular roll-off
    const neoRough = float(0.36)
      .add(broadSheen.mul(0.055))
      .add(subtleWave.mul(0.03))
      .add(microGrain.mul(0.025))
      .add(wearPatina.mul(0.14));

    mat.colorNode = albedo.mul(mix(float(1), fullContactAo, 0.34));
    mat.aoNode = clamp(fullContactAo, 0.14, 1.0);
    mat.roughnessNode = clamp(
      mix(neoRough.mul(roughFactor), float(0.64).mul(clamp(roughFactor, 0.65, 1.35)), paint)
        .add(float(1).sub(fullContactAo).mul(0.28)),
      0.12,
      0.98,
    );
    mat.metalnessNode = mix(float(0.04), float(0.0), paint);

    const reliefScale = clamp(u.bevel.div(float(STEEL_DEFAULTS.bevel)), 0.2, 2.2);
    const nx = microN.x.mul(0.032).mul(reliefScale);
    const nz = microN.y.mul(0.032).mul(reliefScale);
    const nWorld = vec3(nx, float(1.0), nz).normalize();
    mat.normalNode = cameraViewMatrix.mul(vec4(nWorld, 0)).xyz.normalize();

    return mat;
  }

  // ---------- Decals (skids, scuffs, scorch, oil) ----------
  private buildDecals(): void {
    const S = 512;
    const c = document.createElement('canvas');
    c.width = S * 2;
    c.height = S * 2;
    const g = c.getContext('2d')!;
    const rng = makeRng(9001);

    // 0: skid marks (two tapered rubber streaks)
    g.save();
    g.translate(0, 0);
    for (const lane of [0.36, 0.64]) {
      for (let i = 0; i < 70; i++) {
        const y = S * lane + (rng() - 0.5) * 26;
        const x0 = S * (0.05 + rng() * 0.1);
        const x1 = S * (0.85 + rng() * 0.1);
        g.strokeStyle = `rgba(8,8,10,${0.04 + rng() * 0.06})`;
        g.lineWidth = 2 + rng() * 4;
        g.beginPath();
        g.moveTo(x0, y);
        g.quadraticCurveTo(S * 0.5, y + (rng() - 0.5) * 14, x1, y + (rng() - 0.5) * 10);
        g.stroke();
      }
    }
    g.restore();

    // 1: scrape (a bundle of near-parallel light gouges, like studs or a body dragged across the deck)
    g.save();
    g.translate(S, 0);
    const baseAng = -0.25;
    for (let i = 0; i < 90; i++) {
      const ang = baseAng + (rng() - 0.5) * 0.18;
      const cx = S * 0.5 + (rng() - 0.5) * S * 0.25;
      const cy = S * 0.5 + (rng() - 0.5) * S * 0.25;
      const len = S * (0.15 + rng() * 0.35);
      // Mostly faint dark gouges; light (bare-metal) strokes kept very weak so they don't flare under floodlights
      g.strokeStyle = rng() < 0.25 ? `rgba(170,190,214,${0.008 + rng() * 0.014})` : `rgba(6,8,12,${0.025 + rng() * 0.035})`;
      g.lineWidth = 0.8 + rng() * 1.6;
      g.beginPath();
      g.moveTo(cx - Math.cos(ang) * len * 0.5, cy - Math.sin(ang) * len * 0.5);
      g.lineTo(cx + Math.cos(ang) * len * 0.5, cy + Math.sin(ang) * len * 0.5);
      g.stroke();
    }
    g.restore();

    // 2: scorch blast
    g.save();
    g.translate(0, S);
    for (let i = 0; i < 40; i++) {
      const x = S * 0.5 + (rng() - 0.5) * S * 0.35;
      const y = S * 0.5 + (rng() - 0.5) * S * 0.35;
      const r = S * (0.08 + rng() * 0.2);
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, `rgba(12,9,6,${0.12 + rng() * 0.1})`);
      grd.addColorStop(1, 'rgba(12,9,6,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, S, S);
    }
    g.restore();

    // 3: oil / fluid stain
    g.save();
    g.translate(S, S);
    for (let i = 0; i < 26; i++) {
      const x = S * 0.5 + (rng() - 0.5) * S * 0.4;
      const y = S * 0.5 + (rng() - 0.5) * S * 0.4;
      const r = S * (0.06 + rng() * 0.14);
      const grd = g.createRadialGradient(x, y, r * 0.5, x, y, r);
      grd.addColorStop(0, 'rgba(5,6,8,0.16)');
      grd.addColorStop(1, 'rgba(5,6,8,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, S, S);
    }
    g.restore();

    // Bake at double strength so the opacity slider (default 0.5) can go up to 2x heavier than the original look
    const img = g.getImageData(0, 0, c.width, c.height);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = Math.min(255, img.data[i] * 2);
    g.putImageData(img, 0, 0);

    const decalTex = new THREE.CanvasTexture(c);
    decalTex.colorSpace = THREE.SRGBColorSpace;
    decalTex.anisotropy = 8;

    const sizes: [number, number][] = [
      [3.2, 0.9],
      [1.6, 1.6],
      [2.2, 2.2],
      [1.5, 1.5],
    ];
    for (let k = 0; k < 4; k++) {
      const geo = new THREE.PlaneGeometry(1, 1);
      geo.rotateX(-Math.PI / 2);
      const uvs = geo.getAttribute('uv') as THREE.BufferAttribute;
      const cx = k % 2;
      const cy = Math.floor(k / 2);
      for (let i = 0; i < uvs.count; i++) {
        // canvas row 0 is the top; flipY puts canvas top at v=1
        uvs.setXY(i, (cx + uvs.getX(i)) * 0.5, 1 - (cy + (1 - uvs.getY(i))) * 0.5);
      }
      const mat = new THREE.MeshStandardMaterial({
        map: decalTex,
        transparent: true,
        depthWrite: false,
        roughness: k === 3 ? 0.35 : 0.9,
        metalness: 0,
        opacity: this.decalOpacity,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      });
      const mesh = new THREE.InstancedMesh(geo, mat, 80);
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.renderOrder = 1;
      this.decalMeshes.push(mesh);
      this.group.add(mesh);
    }

    const order: DecalKind[] = [0, 1, 0, 2, 1, 0, 3, 1, 0, 2];
    for (let i = 0; i < 80; i++) {
      const kind = order[i % order.length];
      const [w, h] = sizes[kind];
      const s = 0.75 + rng() * 0.6;
      this.decalSpots.push({
        kind,
        x: (rng() * 2 - 1) * (PITCH_HALF_W - 1.2),
        z: (rng() * 2 - 1) * (PITCH_HALF_L - 1.5),
        rot: rng() * Math.PI * 2,
        sx: w * s,
        sz: h * s,
      });
    }
    this.setDecalCount(this.decalCount);
  }

  setDecalCount(n: number): void {
    this.decalCount = Math.round(n);
    const counts = [0, 0, 0, 0];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < Math.min(this.decalCount, this.decalSpots.length); i++) {
      const d = this.decalSpots[i];
      q.setFromAxisAngle(up, d.rot);
      m.compose(new THREE.Vector3(d.x, 0.004, d.z), q, new THREE.Vector3(d.sx, 1, d.sz));
      this.decalMeshes[d.kind].setMatrixAt(counts[d.kind]++, m);
    }
    for (let k = 0; k < 4; k++) {
      this.decalMeshes[k].count = counts[k];
      this.decalMeshes[k].instanceMatrix.needsUpdate = true;
    }
  }

  setDecalOpacity(v: number): void {
    this.decalOpacity = v;
    const scale = DECAL_STYLE_CONFIG[this.style].opacityScale;
    for (const m of this.decalMeshes) (m.material as THREE.MeshStandardMaterial).opacity = v * scale;
  }

  setVariety(v: number): void {
    this.variety = v;
    this.applyPanelLayout();
    this.rebuildBolts();
  }

  setBoltScale(s: number): void {
    this.boltScale = s;
    this.rebuildBolts();
  }

  setOccluders(players: PlayerState[], ball: BallState): void {
    let idx = 0;
    for (let i = 0; i < players.length && idx < MAX_OCCLUDERS - 1; i++) {
      const p = players[i];
      const isBrawler = p.archetype === 'brawler';
      const isLow = p.tackleTimer > 0 || p.stunTimer > 0;
      const radius = (isBrawler ? 0.96 : 0.78) * (isLow ? 1.18 : 1.0);
      const strength = isLow ? 0.62 : 0.54;
      this.occluderVecs[idx++].set(p.x, p.z, radius, strength);
    }
    // Steel ball soft floor occlusion (tightens when rolling, softens & expands when lobbed!)
    const ballH = Math.max(0, ball.y - 0.22);
    const ballRadius = 0.34 + ballH * 0.28;
    const ballStrength = 0.72 / (1 + ballH * 1.6);
    this.occluderVecs[idx++].set(ball.x, ball.z, ballRadius, ballStrength);

    while (idx < MAX_OCCLUDERS) {
      this.occluderVecs[idx++].set(0, 0, 1, 0);
    }
  }

  rebake(seamGap: number): void {
    this.tex.rebake(seamGap);
  }
}
