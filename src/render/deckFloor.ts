import type { CourtWear } from './courtWear.ts';
import * as THREE from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  abs,
  cameraViewMatrix,
  clamp,
  color,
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
  mrt,
  output,
  property,
  positionWorld,
  smoothstep,
  texture as tslTexture,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { BOUNCE_DOMES, GOAL_HALF_W, PITCH_HALF_L, PITCH_HALF_W } from '../sim/constants.ts';
import type { BallState, PlayerState } from '../sim/types.ts';
import { GROUNDING_DEFAULTS, STEEL_DEFAULTS } from './arenaDefaults.ts';

type FloatUniform = ReturnType<typeof uniform<number>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any; // TSL node types change as we chain operations; keep reassignable locals loose

export type FloorStyle = 'vinyl' | 'neo';

export const FLOOR_STYLES: readonly { id: FloorStyle; label: string }[] = [
  { id: 'neo', label: 'Neo Court' },
  { id: 'vinyl', label: 'Pro Vinyl' },
];

export interface DeckUniforms {
  bevel: FloatUniform;
  roughScale: FloatUniform;
}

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

export class DeckFloor {
  readonly group = new THREE.Group();
  readonly tintVar = uniform(0.6);
  readonly shadowBoost = uniform(GROUNDING_DEFAULTS.shadowBoost);
  /** Live toggle (0 = off, 1 = on) for zero-cost analytic floor contact AO across all floor styles. */
  readonly contactAoEnabled = uniform(1);

  private style: FloorStyle = 'neo';
  private floorMesh: THREE.Mesh;
  private materials: Record<FloorStyle, MeshPhysicalNodeMaterial>;
  private microTex: THREE.DataTexture;
  private occluderVecs: THREE.Vector4[] = [];

  constructor(u: DeckUniforms, private readonly wear: CourtWear) {
    this.microTex = createCourtMicroTexture();

    for (let i = 0; i < MAX_OCCLUDERS; i++) {
      this.occluderVecs.push(new THREE.Vector4(0, 0, 1, 0));
    }

    this.materials = {
      vinyl: this.buildVinylMaterial(u),
      neo: this.buildNeoMaterial(u),
    };

    // The key is our sole shadow caster. Reuse its visibility after lighting so
    // unshadowed stadium fill can't wash out the cast silhouette on the deck.
    for (const mat of Object.values(this.materials)) {
      const blocked = property('float');
      // Three r174 passes the visibility node even though its type omits the argument.
      mat.receivedShadowNode = (visibility: AnyNode = float(1)) => {
        blocked.assign(visibility.r.oneMinus());
        return visibility;
      };
      const shade = blocked.mul(this.shadowBoost).oneMinus();
      mat.mrtNode = mrt({ output: vec4(output.rgb.mul(shade), output.a) });
    }

    this.floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(PITCH_HALF_W * 2, PITCH_HALF_L * 2),
      this.materials[this.style],
    );
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.receiveShadow = true;
    this.group.add(this.floorMesh);
  }

  setReflection(strength: number): void {
    for (const material of Object.values(this.materials)) material.specularIntensity = strength;
  }

  getStyle(): FloorStyle {
    return this.style;
  }

  setStyle(style: FloorStyle): void {
    if (this.style === style) return;
    this.style = style;
    this.floorMesh.material = this.materials[style];
  }

  // ---------- Shared TSL helpers (contact AO & SDF pitch markings) ----------
  private aa(d: AnyNode): AnyNode {
    const fw = max(fwidth(d), float(0.002));
    return float(1).sub(smoothstep(fw.negate(), fw, d));
  }

  /**
   * Analytic contact AO for both court finishes covers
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

  // ---------- 1. PRO VINYL (Deep slate-navy satin athletic polyurethane court — DEFAULT) ----------
  private buildVinylMaterial(u: DeckUniforms): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial({ specularIntensity: STEEL_DEFAULTS.reflection });
    const wp = positionWorld;
    const p = vec2(wp.x, wp.z);
    const aa = (d: AnyNode) => this.aa(d);

    const roughFactor = u.roughScale.div(0.45);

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

    // Subtle mipmapped rubbery micro-pebble grain + broad sheen
    const micro = tslTexture(this.microTex, p.mul(0.85));
    const microN = micro.xy.mul(2).sub(1);
    const microGrain = micro.z.sub(0.5);

    const broadSheen = mx_fractal_noise_float(vec3(wp.x, float(0.0), wp.z).mul(0.16), 3, 2.0, 0.5);
    let albedo: AnyNode = baseCol.mul(float(1).add(microGrain.mul(0.028)).add(broadSheen.mul(0.025)));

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

    const wear = this.wear.floorMask(p);
    albedo = mix(albedo, color(0xb4c0d0), whiteM.mul(wear.paint));
    albedo = mix(albedo, color(0xd84c52), redM.mul(wear.paint));
    albedo = mix(albedo, color(0x4298e0), blueM.mul(wear.paint));
    albedo = mix(albedo, color(0xdab83e), yellowM.mul(wear.paint));
    const paint = max(max(whiteM, yellowM), max(redM, blueM)).mul(wear.paint);

    const fullContactAo = this.buildContactAo(p);
    const seamAo = float(1).sub(seamCore.mul(0.14));

    // Satin sheen with a slight change at the welds
    const vinylRough = float(0.38)
      .add(broadSheen.mul(0.065))
      .add(microGrain.mul(0.035))
      .sub(seamEdge.sub(seamCore).mul(0.045));

    mat.colorNode = albedo.mul(wear.colour).mul(mix(float(1), fullContactAo, 0.34));
    mat.aoNode = clamp(seamAo.mul(fullContactAo), 0.14, 1.0);
    // Painted court lines stay dead-matte (0.96) so overhead floods never make paint glare like neon!
    mat.roughnessNode = clamp(
      mix(vinylRough.mul(roughFactor).add(wear.roughness), float(0.96), paint)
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

  // ---------- 2. NEO COURT (Ultra-clean high-contrast esports / Olympic polyurethane court) ----------
  private buildNeoMaterial(u: DeckUniforms): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial({ specularIntensity: STEEL_DEFAULTS.reflection });
    const wp = positionWorld;
    const p = vec2(wp.x, wp.z);
    const aa = (d: AnyNode) => this.aa(d);

    const roughFactor = u.roughScale.div(0.45);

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
    const wear = this.wear.floorMask(p);
    let albedo: AnyNode = baseCol.mul(
      float(1).add(microGrain.mul(0.018)).add(broadSheen.mul(0.025).mul(this.tintVar)),
    );

    // Clean, minimal pro-court center graphic: single subtle inner ring framing the kickoff spot
    const rCenter = length(p);
    const centerGraphic = aa(abs(rCenter.sub(1.55)).sub(0.032)).mul(0.24);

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

    albedo = mix(albedo, color(0xa6b2c2), whiteM.mul(wear.paint));
    albedo = mix(albedo, color(0xd84650), redM.mul(wear.paint));
    albedo = mix(albedo, color(0x3a94de), blueM.mul(wear.paint));
    albedo = mix(albedo, color(0xdcb83c), yellowM.mul(wear.paint));
    const paint = max(max(whiteM, yellowM), max(redM, blueM)).mul(wear.paint);

    const fullContactAo = this.buildContactAo(p);

    // Smooth satin polyurethane with broad soft specular roll-off
    const neoRough = float(0.36)
      .add(broadSheen.mul(0.055))
      .add(subtleWave.mul(0.03))
      .add(microGrain.mul(0.025));

    mat.colorNode = albedo.mul(wear.colour).mul(mix(float(1), fullContactAo, 0.34));
    mat.aoNode = clamp(fullContactAo, 0.14, 1.0);
    // Painted court lines stay dead-matte (0.96) — flat painted stripes, zero glossy glare!
    mat.roughnessNode = clamp(
      mix(neoRough.mul(roughFactor).add(wear.roughness), float(0.96), paint)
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
}
