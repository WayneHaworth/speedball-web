import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  acos, cameraWorldMatrix, clamp, dot, materialColor, mix, modelPosition,
  mrt, positionWorld, smoothstep, uniform, vec3,
} from 'three/tsl';
import { padHeight } from './staminaPads.ts';
import type { PlayerArchetype } from '../sim/constants.ts';
import type { PlayerState } from '../sim/types.ts';

export type RingDisplay = 'all' | 'active' | 'off';
export type IndicatorStyle = 'fat' | 'chevron' | 'pulse' | 'reticle';

export const INDICATOR_STYLES: { id: IndicatorStyle; label: string }[] = [
  { id: 'fat', label: 'Fat Ring' },
  { id: 'chevron', label: 'Chevron' },
  { id: 'pulse', label: 'Pulse Halo' },
  { id: 'reticle', label: 'Reticle' },
];

const TEAM_COLOR_UNSELECTED_BLUE = 0x3b9eff;
const TEAM_COLOR_UNSELECTED_RED = 0xff4a4a;
const TEAM_COLOR_SELECTED_BLUE = 0x3bc4ff;
const TEAM_COLOR_SELECTED_RED = 0xff4d4d;
const VOLLEY_READY_HEX = 0x5cf8ff;
const VOLLEY_ACTIVE_HEX = 0xffe040;
const WHITE_COLOR = new THREE.Color(0xffffff);

function createChevronShape(
  frontStart: number,
  tipLen: number,
  halfWidth: number,
  notchOffset: number,
  backOffset: number,
): THREE.Shape {
  // Drawn in XY plane; rotated -PI/2 around X so +Y maps to local -Z (player forward).
  const s = new THREE.Shape();
  s.moveTo(0, frontStart + tipLen);
  s.lineTo(halfWidth, frontStart + backOffset);
  s.lineTo(0, frontStart + notchOffset);
  s.lineTo(-halfWidth, frontStart + backOffset);
  s.closePath();
  return s;
}

/** Selection and stamina share one ground ring. The inner rim always identifies the player. */
export class PlayerIndicator {
  private display: RingDisplay = 'all';
  private readonly team: 0 | 1;
  private readonly bandMesh: THREE.Mesh;
  private readonly coreMesh: THREE.Mesh;
  private readonly teamShapes: [THREE.RingGeometry, THREE.RingGeometry];
  private readonly bandShapes: [THREE.RingGeometry, THREE.RingGeometry];
  private readonly coreShapes: [THREE.RingGeometry, THREE.RingGeometry];
  private readonly root: THREE.Group;

  // Unselected thin team ring
  private readonly unselectedRing: THREE.Mesh;
  private readonly unselectedMat: MeshBasicNodeMaterial;

  // Selected indicator containers (100% ground-level — clean player silhouettes!)
  private readonly selectedGroup: THREE.Group;
  private readonly floorGroup: THREE.Group;
  private readonly fatBaseGroup: THREE.Group;
  private readonly chevronGroup: THREE.Group;
  private readonly pulseRingMesh: THREE.Mesh;
  private readonly reticleGroup: THREE.Group;
  private readonly reticleSpinGroup: THREE.Group;
  private readonly stamina = uniform(1);
  private readonly spentColor = uniform(new THREE.Color());

  private readonly bandMat: MeshBasicNodeMaterial;
  private readonly primaryMat: MeshBasicNodeMaterial;
  private readonly coreMat: MeshBasicNodeMaterial;
  private readonly pulseMat: MeshBasicNodeMaterial;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  // Animation state & pre-allocated scratch colors (zero per-frame allocations)
  private elapsed = 0;
  private readonly tmpPrimary = new THREE.Color();
  private readonly tmpCore = new THREE.Color();
  private readonly tmpVolleyTarget = new THREE.Color();

  constructor(parentRoot: THREE.Group, team: 0 | 1, archetype: PlayerArchetype) {
    this.team = team;
    this.root = new THREE.Group();
    parentRoot.add(this.root);

    // Match characterRig.ts model proportions cleanly (Brawler r=0.76, Striker r=0.64)
    const rInner = archetype === 'brawler' ? 0.76 : 0.64;

    const unselectedHex = team === 0 ? TEAM_COLOR_UNSELECTED_BLUE : TEAM_COLOR_UNSELECTED_RED;
    const selectedHex = team === 0 ? TEAM_COLOR_SELECTED_BLUE : TEAM_COLOR_SELECTED_RED;

    // All player markings stay in the colour pass, even at a zero bloom threshold.
    const makeIndicatorMat = (color: number, opacity: number) => {
      const mat = new MeshBasicNodeMaterial({
        color, opacity, transparent: true, side: THREE.DoubleSide, depthWrite: false,
      });
      mat.mrtNode = mrt({ emissive: vec3(0) });
      return this.trackMat(mat);
    };

    this.unselectedMat = makeIndicatorMat(unselectedHex, 0.85);
    const thinGeo = this.trackGeo(new THREE.RingGeometry(rInner, rInner + 0.07, 48));
    this.teamShapes = [thinGeo, this.trackGeo(new THREE.RingGeometry(rInner, rInner + 0.06, 48))];
    this.unselectedRing = new THREE.Mesh(thinGeo, this.unselectedMat);
    this.unselectedRing.rotation.x = -Math.PI / 2;
    this.unselectedRing.position.y = 0.022;
    this.unselectedRing.renderOrder = 2;
    this.root.add(this.unselectedRing);

    this.primaryMat = makeIndicatorMat(selectedHex, 0.95);
    this.coreMat = makeIndicatorMat(0xffffff, 0.98);
    this.pulseMat = makeIndicatorMat(selectedHex, 0.75);
    this.bandMat = makeIndicatorMat(selectedHex, 0.95);

    // Measure around the band from its camera-facing edge. The gap opens at
    // the far edge and stays put as the player turns or the reticle spins.
    const radial = positionWorld.sub(modelPosition).xz.normalize();
    const towardCamera = cameraWorldMatrix.element(2).xz.normalize();
    const fraction = acos(clamp(dot(radial, towardCamera), -1, 1)).div(Math.PI);
    // Extend the endpoints by the feather width so full and empty have no seam.
    const edge = this.stamina.mul(1.012).sub(0.006);
    const filled = smoothstep(-0.006, 0.006, edge.sub(fraction));
    this.bandMat.colorNode = mix(this.spentColor, materialColor.rgb, filled);

    this.selectedGroup = new THREE.Group();
    this.selectedGroup.visible = false;
    this.root.add(this.selectedGroup);

    // Floor subgroup allows pulsing scale on the ground ring independently of overhead height
    this.floorGroup = new THREE.Group();
    this.selectedGroup.add(this.floorGroup);

    // Base band shared by the fat, chevron and pulse styles.
    // Total band width ~0.27m (rInner - 0.04 to rInner + 0.23) + crisp white-hot inner rim
    this.fatBaseGroup = new THREE.Group();
    this.floorGroup.add(this.fatBaseGroup);

    const fatBandGeo = this.trackGeo(new THREE.RingGeometry(rInner - 0.04, rInner + 0.23, 64));
    this.bandShapes = [fatBandGeo, this.trackGeo(new THREE.RingGeometry(rInner, rInner + 0.18, 64))];
    this.bandMesh = new THREE.Mesh(fatBandGeo, this.bandMat);
    this.bandMesh.rotation.x = -Math.PI / 2;
    this.bandMesh.position.y = 0.026;
    this.bandMesh.renderOrder = 3;
    this.fatBaseGroup.add(this.bandMesh);

    const fatCoreGeo = this.trackGeo(new THREE.RingGeometry(rInner - 0.02, rInner + 0.055, 64));
    this.coreShapes = [fatCoreGeo, this.trackGeo(new THREE.RingGeometry(rInner, rInner + 0.04, 64))];
    this.coreMesh = new THREE.Mesh(fatCoreGeo, this.coreMat);
    this.coreMesh.rotation.x = -Math.PI / 2;
    this.coreMesh.position.y = 0.029;
    this.coreMesh.renderOrder = 4;
    this.fatBaseGroup.add(this.coreMesh);

    // --- Style 'chevron': Directional forward arrow right in front of feet (-Z) ---
    this.chevronGroup = new THREE.Group();
    this.floorGroup.add(this.chevronGroup);

    const frontStart = rInner + 0.24;
    const outerChevronGeo = this.trackGeo(
      new THREE.ShapeGeometry(createChevronShape(frontStart, 0.44, 0.38, 0.13, -0.02)),
    );
    const outerChevronMesh = new THREE.Mesh(outerChevronGeo, this.primaryMat);
    outerChevronMesh.rotation.x = -Math.PI / 2;
    outerChevronMesh.position.y = 0.028;
    outerChevronMesh.renderOrder = 3;
    this.chevronGroup.add(outerChevronMesh);

    const innerChevronGeo = this.trackGeo(
      new THREE.ShapeGeometry(createChevronShape(frontStart, 0.35, 0.23, 0.15, 0.05)),
    );
    const innerChevronMesh = new THREE.Mesh(innerChevronGeo, this.coreMat);
    innerChevronMesh.rotation.x = -Math.PI / 2;
    innerChevronMesh.position.y = 0.031;
    innerChevronMesh.renderOrder = 4;
    this.chevronGroup.add(innerChevronMesh);

    // --- Style 'pulse': Ground-only expanding sonar halo around the fat ring ---
    const pulseGeo = this.trackGeo(new THREE.RingGeometry(rInner + 0.16, rInner + 0.28, 64));
    this.pulseRingMesh = new THREE.Mesh(pulseGeo, this.pulseMat);
    this.pulseRingMesh.rotation.x = -Math.PI / 2;
    this.pulseRingMesh.position.y = 0.025;
    this.pulseRingMesh.renderOrder = 2;
    this.floorGroup.add(this.pulseRingMesh);

    // --- Style 'reticle': Rotating 4-segment tactical cyber-sport ground ring ---
    this.reticleGroup = new THREE.Group();
    this.floorGroup.add(this.reticleGroup);

    // Crisp non-rotating white-hot inner core anchor ring
    const reticleCoreGeo = this.trackGeo(new THREE.RingGeometry(rInner - 0.035, rInner + 0.03, 64));
    const reticleCoreMesh = new THREE.Mesh(reticleCoreGeo, this.coreMat);
    reticleCoreMesh.rotation.x = -Math.PI / 2;
    reticleCoreMesh.position.y = 0.029;
    reticleCoreMesh.renderOrder = 4;
    this.reticleGroup.add(reticleCoreMesh);

    // Rotating 4 curved tactical arc segments + 4 crisp outer bracket notches
    this.reticleSpinGroup = new THREE.Group();
    this.reticleGroup.add(this.reticleSpinGroup);

    const quarter = Math.PI * 0.5;
    const arcGap = 0.15;
    const arcSpan = quarter - arcGap * 2;
    for (let i = 0; i < 4; i++) {
      const start = i * quarter + arcGap;
      const segGeo = this.trackGeo(
        new THREE.RingGeometry(rInner + 0.06, rInner + 0.27, 18, 1, start, arcSpan),
      );
      const segMesh = new THREE.Mesh(segGeo, this.bandMat);
      segMesh.rotation.x = -Math.PI / 2;
      segMesh.position.y = 0.026;
      segMesh.renderOrder = 3;
      this.reticleSpinGroup.add(segMesh);

      const notchMid = i * quarter + quarter * 0.5;
      const notchGeo = this.trackGeo(
        new THREE.RingGeometry(rInner + 0.27, rInner + 0.35, 6, 1, notchMid - 0.075, 0.15),
      );
      const notchMesh = new THREE.Mesh(notchGeo, this.coreMat);
      notchMesh.rotation.x = -Math.PI / 2;
      notchMesh.position.y = 0.030;
      notchMesh.renderOrder = 4;
      this.reticleSpinGroup.add(notchMesh);
    }
    this.setDisplay('all');
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  setDisplay(display: RingDisplay, slim = true): void {
    this.display = display;
    this.unselectedRing.geometry = this.teamShapes[slim ? 1 : 0];
    this.bandMesh.geometry = this.bandShapes[slim ? 1 : 0];
    this.coreMesh.geometry = this.coreShapes[slim ? 1 : 0];
    this.bandMat.opacity = slim ? 0.83 : 0.95;
  }

  update(
    dt: number,
    state: PlayerState,
    isLocalHuman: boolean,
    style: IndicatorStyle,
    colorOverrideHex?: number,
  ): void {
    this.elapsed += dt;

    // Keep the whole ring readable as the leading edge crosses a raised rim.
    this.root.position.y = padHeight(state.x, state.z, 1.15) - padHeight(state.x, state.z);
    this.root.visible = this.display === 'all' || (this.display === 'active' && isLocalHuman);
    this.unselectedRing.visible = !isLocalHuman;
    this.selectedGroup.visible = isLocalHuman;

    if (!isLocalHuman) {
      // Remote human players read slightly stronger than AI teammates
      this.unselectedMat.opacity = state.controlledBy !== null ? 0.9 : 0.72;
      return;
    }

    // Activate only the sub-meshes for the chosen ground indicator style
    const usesFatBase = style === 'fat' || style === 'chevron' || style === 'pulse';
    this.fatBaseGroup.visible = usesFatBase;
    this.chevronGroup.visible = style === 'chevron';
    this.pulseRingMesh.visible = style === 'pulse';
    this.reticleGroup.visible = style === 'reticle';

    // Base selected color (respects P2 Co-op override)
    const baseHex =
      colorOverrideHex ?? (this.team === 0 ? TEAM_COLOR_SELECTED_BLUE : TEAM_COLOR_SELECTED_RED);
    this.tmpPrimary.setHex(baseHex);

    // Volley Stance visual integration: pulse brightly toward electric gold (charging/buffered)
    // or electric cyan-white (LT stance ready), with a gentle scale pulse.
    let floorScale = 1.0 + 0.018 * Math.sin(this.elapsed * 4.0);
    let spinSpeed = 1.5;
    let coreMix = 0.72;

    if (state.volleyStance) {
      const isVolleyHot = state.isCharging || state.volleyBufferTimer > 0;
      this.tmpVolleyTarget.setHex(isVolleyHot ? VOLLEY_ACTIVE_HEX : VOLLEY_READY_HEX);

      const pulseFreq = isVolleyHot ? 16.0 : 10.5;
      const wave = 0.5 + 0.5 * Math.sin(this.elapsed * pulseFreq);
      const colorMix = isVolleyHot ? 0.58 + 0.42 * wave : 0.48 + 0.42 * wave;

      this.tmpPrimary.lerp(this.tmpVolleyTarget, colorMix);
      floorScale = 1.03 + (isVolleyHot ? 0.085 : 0.055) * wave;
      spinSpeed = isVolleyHot ? 4.4 : 3.0;
      coreMix = 0.78 + 0.18 * wave;
    }

    this.tmpCore.copy(this.tmpPrimary).lerp(WHITE_COLOR, coreMix);

    this.primaryMat.color.copy(this.tmpPrimary);
    this.coreMat.color.copy(this.tmpCore);
    this.stamina.value = THREE.MathUtils.clamp(state.stamina, 0, 1);
    this.bandMat.color.copy(this.tmpPrimary);
    this.spentColor.value.copy(this.tmpPrimary).multiplyScalar(0.06);
    if (state.exhaustTimer > 0) {
      // Pulse only the depleted area. The refilling band still shows the actual reserve.
      this.spentColor.value.setHex(0xff3547).multiplyScalar(0.44 + 0.26 * Math.sin(this.elapsed * 13));
    } else if (state.stamina < 0.3) {
      this.bandMat.color.setHex(0xffb632);
    }

    this.floorGroup.scale.setScalar(floorScale);

    // Per-style subtle ground motion
    if (style === 'chevron') {
      const glide = 0.5 + 0.5 * Math.sin(this.elapsed * (state.volleyStance ? 11.0 : 5.2));
      this.chevronGroup.position.z = -0.035 * glide;
    } else if (style === 'pulse') {
      const rate = state.volleyStance ? 2.2 : 1.05;
      const phase = (this.elapsed * rate) % 1;
      this.pulseRingMesh.scale.setScalar(1.0 + phase * 0.58);
      this.pulseMat.color.copy(this.tmpPrimary);
      this.pulseMat.opacity = (1 - phase) * (1 - phase) * (state.volleyStance ? 0.95 : 0.75);
    } else if (style === 'reticle') {
      this.reticleSpinGroup.rotation.y += dt * spinSpeed;
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }
}
