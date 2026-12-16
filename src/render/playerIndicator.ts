import * as THREE from 'three';
import type { PlayerArchetype } from '../sim/constants.ts';
import type { PlayerState } from '../sim/types.ts';

export type IndicatorStyle = 'fat' | 'chevron' | 'beacon' | 'reticle';

export const INDICATOR_STYLES: { id: IndicatorStyle; label: string }[] = [
  { id: 'fat', label: 'Fat Ring' },
  { id: 'chevron', label: 'Chevron' },
  { id: 'beacon', label: 'Overhead' },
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
  grad.addColorStop(0.36, 'rgba(255, 255, 255, 0.0)');
  grad.addColorStop(0.50, 'rgba(255, 255, 255, 0.55)');
  grad.addColorStop(0.58, 'rgba(255, 255, 255, 0.95)');
  grad.addColorStop(0.68, 'rgba(255, 255, 255, 0.42)');
  grad.addColorStop(0.84, 'rgba(255, 255, 255, 0.10)');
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
  private readonly unselectedMat: THREE.MeshBasicMaterial;

  // Selected indicator containers
  private readonly selectedGroup: THREE.Group;
  private readonly floorGroup: THREE.Group;
  private readonly fatBaseGroup: THREE.Group;
  private readonly chevronGroup: THREE.Group;
  private readonly beaconGroup: THREE.Group;
  private readonly beaconSpinGroup: THREE.Group;
  private readonly reticleGroup: THREE.Group;
  private readonly reticleSpinGroup: THREE.Group;
  private readonly reticlePipGroup: THREE.Group;

  // Shared materials tinted dynamically each frame
  private readonly primaryMat: THREE.MeshBasicMaterial;
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly auraMat: THREE.MeshBasicMaterial;
  private readonly beaconGlowMat: THREE.MeshBasicMaterial;

  private readonly beaconBaseY: number;
  private readonly reticlePipBaseY: number;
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

    // Match characterRig.ts model proportions cleanly (Brawler 2.04m tall / r=0.76, Striker r=0.64)
    const rInner = archetype === 'brawler' ? 0.76 : 0.64;
    this.beaconBaseY = archetype === 'brawler' ? 2.68 : 2.58;
    this.reticlePipBaseY = archetype === 'brawler' ? 2.60 : 2.50;

    const unselectedHex = team === 0 ? TEAM_COLOR_UNSELECTED_BLUE : TEAM_COLOR_UNSELECTED_RED;
    const selectedHex = team === 0 ? TEAM_COLOR_SELECTED_BLUE : TEAM_COLOR_SELECTED_RED;

    // --- 1. Unselected thin team ring ---
    this.unselectedMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: unselectedHex,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const thinGeo = this.trackGeo(new THREE.RingGeometry(rInner, rInner + 0.07, 48));
    this.unselectedRing = new THREE.Mesh(thinGeo, this.unselectedMat);
    this.unselectedRing.rotation.x = -Math.PI / 2;
    this.unselectedRing.position.y = 0.022;
    this.unselectedRing.renderOrder = 2;
    this.root.add(this.unselectedRing);

    // --- 2. Selected indicator materials ---
    this.primaryMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: selectedHex,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.coreMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.98,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.auraMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: getRingAuraTexture(),
        color: selectedHex,
        transparent: true,
        opacity: 0.52,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.beaconGlowMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: selectedHex,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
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

    // --- Style 'beacon': Floating bobbing 3D diamond pointer above the player's head ---
    this.beaconGroup = new THREE.Group();
    this.beaconGroup.position.y = this.beaconBaseY;
    this.selectedGroup.add(this.beaconGroup);

    this.beaconSpinGroup = new THREE.Group();
    this.beaconGroup.add(this.beaconSpinGroup);

    // Inverted downward-pointing pyramid (tip points straight down at the controlled player)
    const lowerConeGeo = this.trackGeo(new THREE.ConeGeometry(0.24, 0.46, 4));
    const lowerCone = new THREE.Mesh(lowerConeGeo, this.primaryMat);
    lowerCone.rotation.x = Math.PI;
    lowerCone.position.y = -0.23;
    lowerCone.renderOrder = 5;
    this.beaconSpinGroup.add(lowerCone);

    // Brighter upper cap pyramid creating crisp 3D facet contrast under MeshBasicMaterial
    const upperConeGeo = this.trackGeo(new THREE.ConeGeometry(0.24, 0.17, 4));
    const upperCone = new THREE.Mesh(upperConeGeo, this.coreMat);
    upperCone.position.y = 0.085;
    upperCone.renderOrder = 6;
    this.beaconSpinGroup.add(upperCone);

    // Crisp white-hot diamond collar + outer additive halo around the crystal's equator
    const collarGeo = this.trackGeo(new THREE.RingGeometry(0.24, 0.30, 4));
    const collarMesh = new THREE.Mesh(collarGeo, this.coreMat);
    collarMesh.rotation.x = -Math.PI / 2;
    collarMesh.renderOrder = 6;
    this.beaconSpinGroup.add(collarMesh);

    const haloGeo = this.trackGeo(new THREE.RingGeometry(0.28, 0.46, 4));
    const haloMesh = new THREE.Mesh(haloGeo, this.beaconGlowMat);
    haloMesh.rotation.x = -Math.PI / 2;
    haloMesh.renderOrder = 4;
    this.beaconSpinGroup.add(haloMesh);

    // --- Style 'reticle': Rotating 4-segment tactical cyber-sport ring + subtle overhead pip ---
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

    // Subtle overhead floating pip for the reticle style
    this.reticlePipGroup = new THREE.Group();
    this.reticlePipGroup.position.y = this.reticlePipBaseY;
    this.selectedGroup.add(this.reticlePipGroup);

    const pipOctaGeo = this.trackGeo(new THREE.OctahedronGeometry(0.115, 0));
    const pipOctaMesh = new THREE.Mesh(pipOctaGeo, this.primaryMat);
    pipOctaMesh.renderOrder = 5;
    this.reticlePipGroup.add(pipOctaMesh);

    const pipRingGeo = this.trackGeo(new THREE.RingGeometry(0.155, 0.205, 24));
    const pipRingMesh = new THREE.Mesh(pipRingGeo, this.coreMat);
    pipRingMesh.rotation.x = -Math.PI / 2;
    pipRingMesh.renderOrder = 6;
    this.reticlePipGroup.add(pipRingMesh);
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

    // Activate only the sub-meshes for the chosen indicator style
    const usesFatBase = style === 'fat' || style === 'chevron' || style === 'beacon';
    this.fatBaseGroup.visible = usesFatBase;
    this.chevronGroup.visible = style === 'chevron';
    this.beaconGroup.visible = style === 'beacon';
    this.reticleGroup.visible = style === 'reticle';
    this.reticlePipGroup.visible = style === 'reticle';

    // Base selected color (respects P2 Co-op override)
    const baseHex =
      colorOverrideHex ?? (this.team === 0 ? TEAM_COLOR_SELECTED_BLUE : TEAM_COLOR_SELECTED_RED);
    this.tmpPrimary.setHex(baseHex);

    // Volley Stance visual integration: pulse brightly toward electric gold (charging/buffered)
    // or electric cyan-white (LT stance ready), with an energetic scale & glow pulse.
    let floorScale = 1.0 + 0.018 * Math.sin(this.elapsed * 4.0);
    let auraOpacity = 0.50;
    let spinSpeed = 1.5;
    let bobFreq = 4.2;
    let bobAmp = 0.085;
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
      bobFreq = isVolleyHot ? 9.0 : 6.4;
      bobAmp = isVolleyHot ? 0.12 : 0.10;
      coreMix = 0.78 + 0.18 * wave;
    }

    this.tmpCore.copy(this.tmpPrimary).lerp(WHITE_COLOR, coreMix);

    this.primaryMat.color.copy(this.tmpPrimary);
    this.coreMat.color.copy(this.tmpCore);
    this.auraMat.color.copy(this.tmpPrimary);
    this.auraMat.opacity = auraOpacity;
    this.beaconGlowMat.color.copy(this.tmpPrimary);
    this.beaconGlowMat.opacity = auraOpacity * 0.78;

    this.floorGroup.scale.setScalar(floorScale);

    // Per-style subtle motion
    if (style === 'chevron') {
      const glide = 0.5 + 0.5 * Math.sin(this.elapsed * (state.volleyStance ? 11.0 : 5.2));
      this.chevronGroup.position.z = -0.035 * glide;
    } else if (style === 'beacon') {
      this.beaconGroup.position.y = this.beaconBaseY + Math.sin(this.elapsed * bobFreq) * bobAmp;
      this.beaconSpinGroup.rotation.y += dt * (spinSpeed * 1.35);
      const beaconScale = state.volleyStance ? 1.0 + (floorScale - 1.0) * 1.15 : 1.0;
      this.beaconSpinGroup.scale.setScalar(beaconScale);
    } else if (style === 'reticle') {
      this.reticleSpinGroup.rotation.y += dt * spinSpeed;
      this.reticlePipGroup.position.y =
        this.reticlePipBaseY + Math.sin(this.elapsed * bobFreq) * (bobAmp * 0.75);
      this.reticlePipGroup.rotation.y -= dt * (spinSpeed * 1.4);
      const pipScale = state.volleyStance ? 1.0 + (floorScale - 1.0) * 1.2 : 1.0;
      this.reticlePipGroup.scale.setScalar(pipScale);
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
