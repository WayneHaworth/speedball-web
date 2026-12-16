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
import { createDeckTextures, DECK_COLS, DECK_ROWS, VARIANT_BOLTS, type DeckTextures } from './deckTextures.ts';

type FloatUniform = ReturnType<typeof uniform<number>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any; // TSL node types change as we chain operations; keep reassignable locals loose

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

type DecalKind = 0 | 1 | 2 | 3; // skid, scuff, scorch, oil
interface DecalSpot {
  kind: DecalKind;
  x: number;
  z: number;
  rot: number;
  sx: number;
  sz: number;
}

export class DeckFloor {
  readonly group = new THREE.Group();
  readonly tintVar = uniform(0.6);
  readonly grime = uniform(0.4);
  readonly grimeScale = uniform(1 / 9.5);
  /** How dark the grime gets where it lies (Grime controls how much area it covers). */
  readonly grimeOpacity = uniform(0.8);

  private tex: DeckTextures;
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

    const rng = makeRng(4242);
    for (let i = 0; i < DECK_COLS * DECK_ROWS; i++) {
      this.panelRand.push([rng(), rng(), rng(), rng(), rng()]);
      this.panelVecs.push(new THREE.Vector4());
    }
    for (let i = 0; i < MAX_OCCLUDERS; i++) {
      this.occluderVecs.push(new THREE.Vector4(0, 0, 1, 0));
    }
    this.applyPanelLayout();

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_HALF_W * 2, PITCH_HALF_L * 2), this.buildMaterial(u));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.group.add(floor);

    // Real bolt heads: a few hundred instances in one draw call, crisp at any zoom
    const boltGeo = new THREE.CylinderGeometry(0.052, 0.068, 0.03, 6);
    boltGeo.translate(0, 0.015, 0);
    const boltMat = new THREE.MeshStandardMaterial({ color: 0x4a5463, metalness: 0.7, roughness: 0.4 });
    this.bolts = new THREE.InstancedMesh(boltGeo, boltMat, DECK_COLS * DECK_ROWS * 8);
    this.bolts.receiveShadow = true;
    this.bolts.frustumCulled = false;
    this.group.add(this.bolts);
    this.rebuildBolts();

    this.buildDecals();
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

  // ---------- Floor material (TSL) ----------
  private buildMaterial(u: DeckUniforms): MeshStandardNodeMaterial {
    const tex = this.tex;
    const panelArr = uniformArray(this.panelVecs, 'vec4');
    const occArr = uniformArray(this.occluderVecs, 'vec4');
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

    // ---- Pitch markings as analytic distance fields (crisp at any zoom) ----
    const p = vec2(wp.x, wp.z);
    const aa = (d: ReturnType<typeof float>) => {
      const fw = max(fwidth(d), float(0.002));
      return float(1).sub(smoothstep(fw.negate(), fw, d));
    };
    const hw = 0.085;
    let whiteM: AnyNode = max(aa(abs(p.y).sub(hw)), aa(abs(length(p).sub(4.6)).sub(hw)));
    whiteM = max(whiteM, aa(length(p).sub(0.45)));
    let redM: AnyNode = float(0);
    let blueM: AnyNode = float(0);
    for (const [gz, dir] of [
      [-PITCH_HALF_L, 1],
      [PITCH_HALF_L, -1],
    ] as const) {
      const q = vec2(p.x.div(6.8), p.y.sub(gz).div(6.2));
      const crease = aa(abs(length(q).sub(1)).mul(6.2).sub(hw));
      if (dir > 0) redM = crease;
      else blueM = crease;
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
    // Paint sits on the plate tops only (it breaks at seams, bolt pockets and grooves)
    const paintOn = smoothstep(0.55, 0.8, height);
    whiteM = whiteM.mul(paintOn).mul(0.62);
    redM = redM.mul(paintOn).mul(0.86);
    blueM = blueM.mul(paintOn).mul(0.86);
    yellowM = yellowM.mul(paintOn).mul(0.82);
    const paintWear = float(1).sub(grimeDark.mul(0.45));
    albedo = mix(albedo, color(0xd2e4f8), whiteM.mul(paintWear));
    albedo = mix(albedo, color(0xff5252), redM.mul(paintWear));
    albedo = mix(albedo, color(0x48a8ff), blueM.mul(paintWear));
    albedo = mix(albedo, color(0xebc83e), yellowM.mul(paintWear));
    const paint = max(max(whiteM, yellowM), max(redM, blueM));

    // ---- Zero-cost analytic contact AO: perimeter walls, goal jambs, bounce domes, players & ball ----
    // Darkens both IBL sky reflection (mat.aoNode) and direct diffuse/specular sheen inside contact pockets.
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
    const fullContactAo: AnyNode = clamp(contactAo.mul(dynOcc), 0.16, 1.0);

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
    for (const m of this.decalMeshes) (m.material as THREE.MeshStandardMaterial).opacity = v;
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
