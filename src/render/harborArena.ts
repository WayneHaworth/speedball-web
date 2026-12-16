import type { CourtWear } from './courtWear.ts';
import * as THREE from 'three';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs, cameraPosition, clamp, color, dot, float, fract, fwidth, int, length, max, min, mix,
  mx_noise_float, normalView, positionViewDirection, positionWorld, screenCoordinate,
  smoothstep, uniformArray, uv, vec2, vec3,
} from 'three/tsl';
import { SHOW_GRANDSTAND } from './arenaDefaults.ts';
import { Grandstand } from './grandstand.ts';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  GOAL_HALF_W,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from '../sim/constants.ts';
import type { BallState, PlayerState } from '../sim/types.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any;

const ASSET_BASE = import.meta.env.BASE_URL;
const MAX_CUT_TARGETS = 4; // ball, active player, blue keeper, red keeper

/**
 * Builds the shared WebGPU TSL foreground camera cutaway mask + Interleaved Gradient Noise dither.
 * Any wall/goal/glass fragment strictly between the camera and a tracked target (ball, active player,
 * or either keeper) smoothly dithers open above the 18cm floor curb so keepers & creases stay 100% visible.
 */
function buildCutawayNodes(cutTargets: THREE.Vector4[]): {
  keepAlpha: AnyNode;
  ditherThreshold: AnyNode;
  rimGlow: AnyNode;
} {
  const cutArr = uniformArray(cutTargets, 'vec4');
  const p = positionWorld;
  let keepAlpha: AnyNode = float(1.0);

  for (let i = 0; i < MAX_CUT_TARGETS; i++) {
    const tgt = cutArr.element(int(i));
    const seg = tgt.xyz.sub(cameraPosition);
    const segLen2 = max(dot(seg, seg), float(0.001));
    const toFrag = p.sub(cameraPosition);
    const t = dot(toFrag, seg).div(segLen2);
    // Cut ONLY fragments strictly in front of the target along the camera sightline
    const inFront = smoothstep(0.02, 0.09, t).mul(smoothstep(0.99, 0.91, t));
    const active = smoothstep(0.05, 0.25, tgt.w);
    const closest = cameraPosition.add(seg.mul(clamp(t, 0.0, 1.0)));
    const dPerp = length(p.sub(closest));
    const hole = smoothstep(tgt.w.sub(1.35), tgt.w.add(0.55), dPerp);
    keepAlpha = min(keepAlpha, mix(float(1.0), hole, inFront.mul(active)));
  }

  // Keep the bottom 18cm floor curb / goal-line threshold solid for spatial grounding!
  const aboveCurb = smoothstep(0.14, 0.30, p.y);
  keepAlpha = mix(float(1.0), keepAlpha, aboveCurb);

  // Jimenez 2014 Interleaved Gradient Noise (ultra-fine AAA screen-space dither)
  const ign = fract(
    float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))),
  );
  const ditherThreshold = ign.mul(0.98).add(0.01);

  // Subtle futuristic cyan holo scan-rim right along the cutaway feather border
  const rimBand = smoothstep(0.04, 0.30, keepAlpha).mul(smoothstep(0.86, 0.44, keepAlpha));
  const rimGlow = color(0x4be6ff).mul(rimBand.mul(0.65));

  return { keepAlpha, ditherThreshold, rimGlow };
}

// The anchors match the shoe centres in scripts/build_harbor_wall_kit.py.
// Distances are measured from the inside corner, not from the back of the boards.
const CORNER_RETURN = 1.2;
const END_CLAMP = 5.37;
const CHANNEL_OFFSET = 0.74;
const CHANNEL_Y = 1.90;
const SIDE_RUN = PITCH_HALF_L - CORNER_RETURN;

function buildGlass(parent: THREE.Group, cutTargets: THREE.Vector4[]): void {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Each pair is [foot in the channel, outer tip]. Give each pane its own
  // normal and UVs, but share the exact edge positions so there are no cracks.
  type Edge = [THREE.Vector3, THREE.Vector3];
  const w = PITCH_HALF_W;
  const l = PITCH_HALF_L;
  const sideStep = (2 * SIDE_RUN) / 3;
  for (const side of [-1, 1]) {
    const edge = (x: number, z: number, dx: number, dz: number, h: number): Edge => [
      new THREE.Vector3(side * x, CHANNEL_Y, z),
      new THREE.Vector3(side * (x + dx), CHANNEL_Y + h, z + dz),
    ];
    const end = (sign: number) => {
      const z = sign * (l + CHANNEL_OFFSET);
      return [
        edge(GOAL_HALF_W + 1.1, z, 0, sign * 0.46, 1.78),
        edge(w - END_CLAMP, z, -0.94, sign * 0.46, 1.78),
        edge(w - CORNER_RETURN, z, 0.48, sign * 0.46, 1.78),
      ];
    };
    const edges = end(-1);
    for (let i = 0; i <= 3; i++) {
      const z = (i - 1.5) * sideStep;
      const height = i === 0 || i === 3 ? 2.75 : 3.77;
      edges.push(edge(w + CHANNEL_OFFSET, z, 0.85, (i - 1.5) * 0.2, height));
    }
    edges.push(...end(1).reverse());

    for (let i = 1; i < edges.length; i++) {
      const [a, b] = edges[i - 1];
      const [c, d] = edges[i];
      const k = positions.length / 3;
      positions.push(...a, ...b, ...c, ...d);
      uvs.push(0, 0, 0, 1, 1, 0, 1, 1);
      indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  // Fresnel tint and a fine polished light line. Filter the edge in screen
  // space so it remains readable at broadcast distance without thick tubes.
  const glass = new MeshPhysicalNodeMaterial({
    color: 0x5086b8, roughness: 0.39, ior: 1.47, specularIntensity: 0.23,
    transparent: true, side: THREE.DoubleSide, depthWrite: false,
  });
  glass.forceSinglePass = true;
  const st = uv();
  const pixel = fwidth(st).max(0.00001);
  const boundary = min(st, st.oneMinus()).div(pixel);
  const dist = min(boundary.x, boundary.y.mul(0.7));
  const line = smoothstep(0.04, 1.32, dist).oneMinus();
  const glow = dist.mul(-0.44).exp();
  const grazing = abs(normalView.dot(positionViewDirection)).oneMinus().pow(3);
  const tint = float(0.085).add(st.y.mul(0.015)).add(grazing.mul(0.058));
  const { keepAlpha } = buildCutawayNodes(cutTargets);
  glass.opacityNode = mix(tint.add(glow.mul(0.23)), float(0.96), line).mul(keepAlpha);
  glass.emissiveNode = color(0x71afff).mul(0.42).add(color(0x52e3ff).mul(glow.mul(0.44)))
    .add(color(0xcafaff).mul(line.mul(1.65))).mul(keepAlpha);

  const screen = new THREE.Mesh(geometry, glass);
  screen.name = 'Harbor glass';
  screen.renderOrder = 4;
  parent.add(screen);
}

// Keep the existing stadium lights and reflections. Add only the small-scale
// contact shading and LED spill that the pitch-wide shadow maps cannot resolve.
function finishBoards(model: THREE.Object3D, cutTargets: THREE.Vector4[], wear: CourtWear): void {
  const { keepAlpha, ditherThreshold, rimGlow } = buildCutawayNodes(cutTargets);
  const p = positionWorld;
  const side = abs(p.x);
  const end = abs(p.z);
  // Symmetry reduces the distance to the nearest shoe to two candidates per run.
  const alongSide = min(abs(end.sub(SIDE_RUN)), abs(end.sub(SIDE_RUN / 3)));
  const alongEnd = min(abs(side.sub(PITCH_HALF_W - CORNER_RETURN)), abs(side.sub(PITCH_HALF_W - END_CLAMP)));
  const along = mix(alongSide, alongEnd, smoothstep(PITCH_HALF_L - 0.7, PITCH_HALF_L - 0.4, end));
  const halfWidth = mix(float(0.30), float(0.25), smoothstep(PITCH_HALF_L - 2, PITCH_HALF_L - 1.2, end));
  const gap = along.sub(halfWidth).max(0);
  const contact = gap.mul(-14).exp().mul(0.38).oneMinus();
  const lightDistance = abs(p.y.sub(0.14));
  const spill = lightDistance.mul(-21).exp();
  const grain = mx_noise_float(p.mul(42));
  const impact = wear.boardMask(p);

  model.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    const src = obj.material as THREE.MeshStandardMaterial;
    const paint = src.name === 'Pearl enamel';
    const base = src.name === 'Indigo elastomer';
    const rail = src.name === 'Anodised rail';
    const led = src.name === 'Coral diffuser';
    const clamp = src.name === 'Marine blue lacquer';
    const intake = src.name === 'Recess';
    // Thin coplanar layers would otherwise self-shadow under the floodlights.
    obj.castShadow = src.name === 'Satin steel';
    obj.receiveShadow = !led;

    const mat = paint || clamp
      ? new MeshPhysicalNodeMaterial({ clearcoat: 0.14, clearcoatRoughness: 0.38 })
      : new MeshStandardNodeMaterial();
    mat.name = src.name;
    mat.color.copy(src.color);
    mat.metalness = src.metalness;
    mat.roughness = src.roughness;
    mat.opacityNode = keepAlpha;
    mat.alphaTestNode = ditherThreshold;
    if (paint || base) {
      const edge = abs(p.y.sub(0.786)).mul(-24).exp().mul(0.28).oneMinus();
      const shade = contact.mul(edge);
      mat.aoNode = shade;
      const rise = smoothstep(0.78, 1.8, p.y);
      const value = paint
        ? rise.mul(0.12).add(0.85).mul(smoothstep(PITCH_HALF_L - 1, PITCH_HALF_L, end).mul(-0.16).add(1.04))
        : smoothstep(0.23, 0.8, p.y).mul(0.17).add(0.86);
      let albedo = color(src.color).mul(shade.mul(value).add(grain.mul(0.012)));
      let roughness = grain.mul(0.11).add(src.roughness);
      if (paint && obj.geometry.hasAttribute('uv')) {
        // U measures offset from the joint pair's centre, V its half-spacing in metres.
        // Integrate each band over one pixel so seams stay clean at grazing angles.
        const st = uv();
        const pixel = fwidth(st.x).max(0.0001);
        const distance = abs(abs(st.x).sub(st.y));
        const coverage = (width: number) => pixel.add(width).mul(0.5).sub(distance)
          .clamp(0, width).min(pixel).div(pixel);
        const groove = coverage(0.016);
        const core = coverage(0.009);
        const rim = coverage(0.028).sub(groove);
        albedo = albedo.mul(groove.mul(-0.42).sub(core.mul(0.40)).add(rim.mul(0.14)).add(1));
        roughness = roughness.add(groove.mul(0.24));
      }
      mat.colorNode = albedo.mul(impact.mul(paint ? -0.74 : -0.5).add(1));
      mat.roughnessNode = roughness.add(impact.mul(0.26)).min(1);
    }
    if (base || rail) {
      const visible = smoothstep(0.0, 0.085, gap);
      mat.emissiveNode = vec3(0.136, 0.004, 0.008).mul(spill).mul(visible).add(rimGlow);
    } else if (led) {
      const core = smoothstep(0.0, 0.04, lightDistance).oneMinus();
      mat.emissiveNode = vec3(1.6, 0.025, 0.038).add(vec3(2.4, 0.20, 0.14).mul(core)).add(rimGlow);
    } else if (intake) {
      const bounce = smoothstep(0.96, 1.23, p.y).oneMinus();
      mat.emissiveNode = vec3(0.026, 0.024, 0.033).mul(bounce).add(rimGlow);
    } else if (clamp) {
      const boltDist = min(abs(p.y.sub(0.666)), abs(p.y.sub(1.626)));
      const collar = boltDist.pow(2).add(along.pow(2)).sqrt();
      mat.colorNode = color(src.color).mul(smoothstep(0.05, 0.175, collar).mul(0.45).add(0.55));
      mat.emissiveNode = rimGlow;
    } else {
      mat.emissiveNode = rimGlow;
    }
    obj.material = mat;
  });
}

function finishGoal(model: THREE.Object3D, isSouthBlue: boolean, cutTargets: THREE.Vector4[]): void {
  const { keepAlpha, ditherThreshold, rimGlow } = buildCutawayNodes(cutTargets);
  model.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const m = obj as THREE.Mesh;
    m.castShadow = true;
    m.receiveShadow = true;
    const orig = m.material as THREE.MeshStandardMaterial;
    if (!orig) return;

    const mat = new MeshStandardNodeMaterial();
    mat.name = orig.name;
    mat.color.copy(orig.color);
    mat.metalness = orig.metalness;
    mat.roughness = orig.roughness;
    mat.map = orig.map;
    mat.normalMap = orig.normalMap;
    mat.opacityNode = keepAlpha;
    mat.alphaTestNode = ditherThreshold;

    let baseEmissive: AnyNode | null = null;
    if (orig.name === 'HarborBanner' && isSouthBlue) {
      mat.color.setHex(0x2878e8);
    } else if (orig.name === 'HarborGoalBack' && isSouthBlue) {
      mat.color.setHex(0x13284a);
    } else if (orig.name === 'HarborRedLED') {
      if (isSouthBlue) {
        mat.color.setHex(0x4cc4ff);
        baseEmissive = color(0x38b6ff).mul(4.2);
      } else {
        mat.color.setHex(0xff3844);
        baseEmissive = color(0xff2a38).mul(4.2);
      }
    }

    mat.emissiveNode = baseEmissive ? baseEmissive.add(rimGlow) : rimGlow;
    m.material = mat;
  });
}

export class HarborArena {
  readonly group = new THREE.Group();

  readonly grandstand = SHOW_GRANDSTAND ? new Grandstand() : null;
  private readonly cutTargets: THREE.Vector4[] = Array.from(
    { length: MAX_CUT_TARGETS },
    () => new THREE.Vector4(0, 1, 0, 0),
  );

  constructor(parent: THREE.Group, private readonly wear: CourtWear) {
    parent.add(this.group);
    this.group.visible = false;

    if (this.grandstand) this.group.add(this.grandstand);
    void this.loadBlenderWallKit();
  }

  /** Updates the 4 world-space cutaway sightline targets (ball, active human, Blue GK, Red GK). */
  setCutawayTargets(ball: BallState, players: PlayerState[], activePlayerId = -1): void {
    // 0: Ball (never lost behind near walls/goals)
    this.cutTargets[0].set(ball.x, Math.max(0.5, ball.y + 0.35), ball.z, 3.8);

    // 1: Controlled human player
    const activeP = players.find((p) => p.id === activePlayerId) ?? players[0];
    if (activeP) {
      this.cutTargets[1].set(activeP.x, 1.0, activeP.z, 3.6);
    } else {
      this.cutTargets[1].set(0, 1, 0, 0);
    }

    // 2: Blue Keeper (South Goal) & 3: Red Keeper (North Goal) — generous cutaway window for keeper & crease!
    const blueGK = players.find((p) => p.team === 0 && p.role === 'keeper');
    if (blueGK) {
      this.cutTargets[2].set(blueGK.x, 1.0, blueGK.z, 5.6);
    } else {
      this.cutTargets[2].set(0, 1.0, PITCH_HALF_L - 2.0, 5.6);
    }

    const redGK = players.find((p) => p.team === 1 && p.role === 'keeper');
    if (redGK) {
      this.cutTargets[3].set(redGK.x, 1.0, redGK.z, 5.6);
    } else {
      this.cutTargets[3].set(0, 1.0, -(PITCH_HALF_L - 2.0), 5.6);
    }
  }

  // Retained for clean ArenaScene API compatibility (no boxy scoreboard blocking the goal arch!)
  updateScore(_scoreBlue: number, _scoreRed: number): void {
    // Score is cleanly displayed on the sleek HUD scoreboard while keeping the sculpted Goal Arch pure!
  }

  private async loadBlenderWallKit(): Promise<void> {
    const loader = new GLTFLoader();
    try {
      const [straightGltf, cornerGltf, goalGltf] = await Promise.all([
        loader.loadAsync(`${ASSET_BASE}assets/models/wall_harbor_straight.glb`),
        loader.loadAsync(`${ASSET_BASE}assets/models/wall_harbor_corner.glb`),
        loader.loadAsync(`${ASSET_BASE}assets/models/goal_harbor.glb`),
      ]);

      finishBoards(straightGltf.scene, this.cutTargets, this.wear);
      finishBoards(cornerGltf.scene, this.cutTargets, this.wear);
      buildGlass(this.group, this.cutTargets);

      // Build the perimeter with rotations only. Each end model contains
      // the two chamfers and the boards either side of the goal opening.
      for (const side of [-1, 1]) {
        const run = straightGltf.scene.clone();
        run.position.x = side * PITCH_HALF_W;
        run.rotation.y = side * Math.PI / 2;
        this.group.add(run);

        const end = cornerGltf.scene.clone();
        end.position.set(-side * PITCH_HALF_W, 0, side * PITCH_HALF_L);
        end.rotation.y = side > 0 ? 0 : Math.PI;
        this.group.add(end);
      }

      const northGoal = goalGltf.scene.clone(true);
      northGoal.position.set(0, 0, -PITCH_HALF_L);
      northGoal.rotation.y = Math.PI;
      finishGoal(northGoal, false, this.cutTargets);
      this.group.add(northGoal);

      const southGoal = goalGltf.scene.clone(true);
      southGoal.position.set(0, 0, PITCH_HALF_L);
      southGoal.rotation.y = 0;
      finishGoal(southGoal, true, this.cutTargets);
      this.group.add(southGoal);
    } catch (err) {
      console.error('[ProArena] Failed to load Blender wall kit GLBs:', err);
    }
  }
}
