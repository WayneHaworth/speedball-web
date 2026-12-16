import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { mrt, output, vec4 } from 'three/tsl';
import type { PlayerArchetype } from '../sim/constants.ts';
import type { PlayerState } from '../sim/types.ts';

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

let cachedRingAuraTexture: THREE.CanvasTexture | null = null;

/**
 * Lazily generates a shared radial ring-glow CanvasTexture (100% WebGPU + WebGL2 compatible).
 * Transparent in the center so boot contact shadows remain crisp, peaking in a soft neon halo
 * around ~58% radius and fading smoothly to zero at the outer edge.
 */
function getRingAuraTexture(): THREE.CanvasTexture {
  if (cachedRingAuraTexture) return cachedRingAuraTexture;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
  grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.0)');
  grad.addColorStop(0.54, 'rgba(255, 255, 255, 0.50)');
  grad.addColorStop(0.60, 'rgba(255, 255, 255, 0.90)');
  grad.addColorStop(0.70, 'rgba(255, 255, 255, 0.38)');
  grad.addColorStop(0.86, 'rgba(255, 255, 255, 0.08)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');

  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedRingAuraTexture = tex;
  return tex;
}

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

/**
 * Self-contained floor + overhead player selection indicator with 4 selectable high-contrast styles,
 * team rings for unselected players, P2 color override support, and Volley Stance pulse integration.
 * Uses only standard Three.js geometries & MeshBasicMaterial for full WebGPURenderer compatibility.
 */
export class PlayerIndicator {
  private readonly team: 0 | 1;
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

  // Shared materials tinted dynamically each frame (write into MRT `emissive` for true selective bloom!)
  private readonly primaryMat: MeshBasicNodeMaterial;
  private readonly coreMat: MeshBasicNodeMaterial;
  private readonly auraMat: MeshBasicNodeMaterial;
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

    const makeGlowMat = (params: ConstructorParameters<typeof MeshBasicNodeMaterial>[0], bloomGain: number) => {
      const m = new MeshBasicNodeMaterial(params);
      m.mrtNode = mrt({ emissive: vec4(output.rgb.mul(bloomGain), output.a) });
      return this.trackMat(m);
    };

    // --- 1. Unselected thin team ring (writes cleanly into MRT emissive for crisp neon bloom!) ---
    this.unselectedMat = makeGlowMat(
      {
        color: unselectedHex,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      },
      1.15,
    );
    const thinGeo = this.trackGeo(new THREE.RingGeometry(rInner, rInner + 0.07, 48));
    this.unselectedRing = new THREE.Mesh(thinGeo, this.unselectedMat);
    this.unselectedRing.rotation.x = -Math.PI / 2;
    this.unselectedRing.position.y = 0.022;
    this.unselectedRing.renderOrder = 2;
    this.root.add(this.unselectedRing);

    // --- 2. Selected indicator materials ---
    this.primaryMat = makeGlowMat(
      {
        color: selectedHex,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      },
      1.45,
    );
    this.coreMat = makeGlowMat(
      {
        color: 0xffffff,
        transparent: true,
        opacity: 0.98,
        side: THREE.DoubleSide,
        depthWrite: false,
      },
      1.75,
    );
    this.auraMat = makeGlowMat(
      {
        map: getRingAuraTexture(),
        color: selectedHex,
        transparent: true,
        opacity: 0.52,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      },
      0.85,
    );
    this.pulseMat = makeGlowMat(
      {
        color: selectedHex,
        transparent: true,
        opacity: 0.75,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      },
      1.2,
    );

    this.selectedGroup = new THREE.Group();
    this.selectedGroup.visible = false;
    this.root.add(this.selectedGroup);

    // Floor subgroup allows pulsing scale on the ground ring independently of overhead height
    this.floorGroup = new THREE.Group();
    this.selectedGroup.add(this.floorGroup);

    // Soft outer radial aura plane shared across all 4 selected styles
    const auraRadius = (rInner + 0.1) / 0.58;
    const auraGeo = this.trackGeo(new THREE.PlaneGeometry(auraRadius * 2, auraRadius * 2));
    const auraMesh = new THREE.Mesh(auraGeo, this.auraMat);
    auraMesh.rotation.x = -Math.PI / 2;
    auraMesh.position.y = 0.024;
    auraMesh.renderOrder = 2;
    this.floorGroup.add(auraMesh);

    // --- Style base: Bold Fat Ring (used by 'fat', 'chevron', 'beacon') ---
    // Total band width ~0.27m (rInner - 0.04 to rInner + 0.23) + crisp white-hot inner rim
    this.fatBaseGroup = new THREE.Group();
    this.floorGroup.add(this.fatBaseGroup);

    const fatBandGeo = this.trackGeo(new THREE.RingGeometry(rInner - 0.04, rInner + 0.23, 64));
    const fatBandMesh = new THREE.Mesh(fatBandGeo, this.primaryMat);
    fatBandMesh.rotation.x = -Math.PI / 2;
    fatBandMesh.position.y = 0.026;
    fatBandMesh.renderOrder = 3;
    this.fatBaseGroup.add(fatBandMesh);

    const fatCoreGeo = this.trackGeo(new THREE.RingGeometry(rInner - 0.02, rInner + 0.055, 64));
    const fatCoreMesh = new THREE.Mesh(fatCoreGeo, this.coreMat);
    fatCoreMesh.rotation.x = -Math.PI / 2;
    fatCoreMesh.position.y = 0.029;
    fatCoreMesh.renderOrder = 4;
    this.fatBaseGroup.add(fatCoreMesh);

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
      const segMesh = new THREE.Mesh(segGeo, this.primaryMat);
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
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  update(
    dt: number,
    state: PlayerState,
    isLocalHuman: boolean,
    style: IndicatorStyle,
    colorOverrideHex?: number,
  ): void {
    this.elapsed += dt;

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
    // or electric cyan-white (LT stance ready), with an energetic scale & glow pulse.
    let floorScale = 1.0 + 0.018 * Math.sin(this.elapsed * 4.0);
    let auraOpacity = 0.50;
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
      auraOpacity = (isVolleyHot ? 0.72 : 0.60) + 0.24 * wave;
      spinSpeed = isVolleyHot ? 4.4 : 3.0;
      coreMix = 0.78 + 0.18 * wave;
    }

    this.tmpCore.copy(this.tmpPrimary).lerp(WHITE_COLOR, coreMix);

    this.primaryMat.color.copy(this.tmpPrimary);
    this.coreMat.color.copy(this.tmpCore);
    this.auraMat.color.copy(this.tmpPrimary);
    this.auraMat.opacity = auraOpacity;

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
