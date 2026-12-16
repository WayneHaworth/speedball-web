import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { mrt, output, uv, vec4 } from 'three/tsl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PITCH_HALF_L, PITCH_HALF_W } from '../sim/constants.ts';

// scripts/build_grandstand.py cuts back the last 2.85 m on each side.
const CUT = 2.85;
const HALF_PI = Math.PI / 2;
const SECTION_OFFSET = CUT / 2;

interface Section {
  base: THREE.Object3D;
  roof: THREE.Object3D;
  normal: THREE.Vector3;
  boundary: number;
}

// Additive falloff only around the cased lights, with no full-screen pass
// or extra lights competing with the gameplay lighting.
function makeGlow(): THREE.Material {
  const glow = new MeshBasicNodeMaterial({
    vertexColors: true, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, fog: false,
  });
  const p = uv().sub(0.5).mul(2);
  glow.opacityNode = p.dot(p).mul(-4.2).exp().mul(0.81);
  glow.name = 'Light falloff';
  return glow;
}

// Recolour the baked lamps once, before cloning the sections. The lower row
// and tunnel sit below the gallery. Leave the cool roof floodlights untouched.
const LOWER_LAMP = new THREE.Color(0xbde4ff);
const GALLERY_LAMP = new THREE.Color(0xffefdc);
function tintLamps(geometry: THREE.BufferGeometry, falloff: boolean): void {
  const colors = geometry.getAttribute('color');
  const positions = geometry.getAttribute('position');
  for (let i = 0; i < colors.count; i++) {
    const power = colors.getX(i);
    if (power <= colors.getZ(i)) continue; // Only the amber lamps have red above blue.
    const lower = positions.getY(i) < 5.6;
    const tint = lower ? LOWER_LAMP : GALLERY_LAMP;
    // Closely spaced stair lights need less spill than the isolated gallery fixtures.
    const gain = lower ? (falloff ? 0.32 : 0.50) : (falloff ? 0.60 : 0.72);
    const level = power * gain;
    colors.setXYZ(i, tint.r * level, tint.g * level, tint.b * level);
  }
  colors.needsUpdate = true;
}

function prepareKit(kit: THREE.Object3D): void {
  const glow = makeGlow();
  const lens = new MeshBasicNodeMaterial({ vertexColors: true, fog: false });
  lens.color.setScalar(2.6);
  lens.mrtNode = mrt({ emissive: vec4(output.rgb, output.a) });
  lens.name = 'Light lenses';
  kit.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = obj.material as THREE.MeshStandardMaterial;
    if (mat.name !== lens.name && mat.name !== glow.name) return;
    tintLamps(obj.geometry, mat.name === glow.name);
    if (mat.name === lens.name) obj.material = lens;
    if (mat.name === glow.name) {
      obj.material = glow;
      obj.renderOrder = 2;
    }
  });
}

function seating(shell: THREE.Mesh, rows: number[], red: boolean): THREE.InstancedMesh {
  // One record per row: horizontal centre, depth from the boards, elevation, count.
  let count = 0;
  for (let i = 3; i < rows.length; i += 4) count += rows[i];
  const seats = new THREE.InstancedMesh(shell.geometry, shell.material, count);
  seats.name = 'Seating';
  const transform = new THREE.Matrix4();
  const colour = new THREE.Color(red ? 0xa52b40 : 0x244e9f);
  const tint = new THREE.Color();
  let k = 0;
  for (let i = 0; i < rows.length; i += 4) {
    const [x, depth, height, n] = rows.slice(i, i + 4);
    for (let j = 0; j < n; j++) {
      const offset = (j - (n - 1) / 2) * 0.59;
      seats.setMatrixAt(k, transform.makeTranslation(x + offset, height, -depth));
      const variation = 0.79 + ((k * 83) % 29) * 0.012;
      const exposure = height > 8 ? 0.35 : 1 - 0.38 * THREE.MathUtils.smoothstep(depth, 4, 7);
      seats.setColorAt(k++, tint.copy(colour).multiplyScalar(variation * exposure));
    }
  }
  return seats;
}

export class Grandstand extends THREE.Group {
  private readonly sections: Section[] = [];

  constructor() {
    super();
    this.name = 'Grandstand';
    void this.load().catch(error => console.error('[Grandstand] Failed to load stadium kit', error));
  }

  private async load(): Promise<void> {
    const { scene } = await new GLTFLoader().loadAsync(
      `${import.meta.env.BASE_URL}assets/models/grandstand.glb`,
    );
    prepareKit(scene);
    const chair = scene.getObjectByName('Seat') as THREE.Mesh;
    const add = (name: string, x: number, z: number, angle: number) => {
      const base = scene.getObjectByName(name)!.clone();
      const roof = base.getObjectByName(name + 'Roof')!;
      base.position.set(x, 0, z);
      base.rotation.y = angle;
      const red = z < 0;
      base.add(seating(chair, base.userData.rows, red));
      const normal = new THREE.Vector3(-Math.sin(angle), 0, -Math.cos(angle));
      this.sections.push({ base, roof, normal, boundary: normal.dot(base.position) });
      this.add(base);
    };

    for (const side of [-1, 1]) {
      add('End', 0, side * PITCH_HALF_L, side < 0 ? 0 : Math.PI);
      add('Side', side * PITCH_HALF_W, 0, -side * HALF_PI);
      for (const end of [-1, 1]) {
        add('Corner', side * (PITCH_HALF_W - SECTION_OFFSET),
          end * (PITCH_HALF_L - SECTION_OFFSET), Math.atan2(-side, -end));
      }
    }
  }

  updateVisibility(camera: THREE.Vector3): void {
    // Remove only the foreground sectors when orbiting through the stands.
    for (const { base, roof, normal, boundary } of this.sections) {
      const depth = normal.dot(camera) - boundary;
      base.visible = depth < 1.45;
      roof.visible = depth < -1.55;
    }
  }
}
