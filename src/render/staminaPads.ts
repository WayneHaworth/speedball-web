import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, texture, uniform, vec3 } from 'three/tsl';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PAD_COOLDOWN, PAD_RADIUS, PAD_X, PAD_Z, STAMINA_PADS } from '../sim/constants.ts';

// The pad changes the visual contact plane. Horizontal physics stays on the court.
const RISE = 0.1;
export function padHeight(x: number, z: number, margin = 0): number {
  const dx = Math.abs(x) - PAD_X,
    dz = Math.abs(z) - PAD_Z;
  const r = PAD_RADIUS + margin;
  if (dx * dx + dz * dz >= r * r) return 0;
  const d = Math.max(0, Math.sqrt(dx * dx + dz * dz) - margin);
  return (RISE + 0.019) * (1 - THREE.MathUtils.smoothstep(d, PAD_RADIUS * 0.8, PAD_RADIUS));
}

// Batch the mechanical parts by finish. All four pads share the static geometry.
function batch(group: THREE.Group) {
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const mesh of [...group.children] as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[]) {
    if (mesh.material.transparent) continue;
    mesh.updateMatrix();
    const list = buckets.get(mesh.material) ?? [];
    list.push(mesh.geometry.applyMatrix4(mesh.matrix));
    buckets.set(mesh.material, list);
    group.remove(mesh);
  }
  for (const [mat, parts] of buckets) {
    const mesh = new THREE.Mesh(mergeGeometries(parts), mat);
    mesh.receiveShadow = true;
    group.add(mesh);
    for (const part of parts) part.dispose();
  }
}

export function createStaminaPads(parent: THREE.Group) {
  const rise = RISE;
  const tau = Math.PI * 2,
    metal = (color: number, metalness = 0.72, roughness = 0.28) =>
      new THREE.MeshStandardMaterial({ color, metalness, roughness });
  const black = metal(0x060912, 0.15, 0.56),
    dark = metal(0x171f29, 0.6, 0.36),
    rim = metal(0x2a3443, 0.77, 0.35),
    silver = metal(0xaec4d0, 0.87, 0.24),
    edge = metal(0x386471, 0.72, 0.21),
    satin = metal(0x27303b, 0.76, 0.32);
  const light = new THREE.MeshBasicMaterial({ color: 0xb9d3dd });
  const textSurface = document.createElement('canvas');
  textSurface.width = 512;
  textSurface.height = 128;
  const ctx = textSurface.getContext('2d')!;
  ctx.font = '600 85px Segoe UI';
  ctx.fillStyle = '#c6d0da';
  ctx.textAlign = 'center';
  ctx.fillText('C – 04', 256, 99);
  const nameMap = new THREE.CanvasTexture(textSurface);
  const textMat = new THREE.MeshBasicMaterial({ map: nameMap, alphaTest: 0.4 });
  // A shared reflection texture keeps the stadium highlights cheap on WebGPU.
  const sheen = document.createElement('canvas');
  sheen.width = 1024;
  sheen.height = 1024;
  const pencil = sheen.getContext('2d')!;
  pencil.fillStyle = 'rgb(109,182,227)';
  pencil.globalAlpha = 0.038;
  pencil.fillRect(0, 0, 1024, 1024);
  pencil.translate(512, 512);
  pencil.rotate(0.33);
  const glassReflection = pencil.createRadialGradient(132, -338, 2, 132, -338, 305);
  glassReflection.addColorStop(0, 'rgba(173,212,255,.44)');
  glassReflection.addColorStop(1, 'rgba(120,182,224,0)');
  pencil.globalAlpha = 1;
  pencil.fillStyle = glassReflection;
  pencil.fillRect(-700, -700, 1400, 1400);
  pencil.filter = 'blur(5px)';
  pencil.fillStyle = '#ecfaff';
  pencil.globalAlpha = 0.84;
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 6; col++) pencil.fillRect(24 + col * 38, -392 + row * 33, 30, 23);
  pencil.filter = 'none';
  pencil.strokeStyle = '#d6f2ff';
  let seed = 82;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let k = 0; k < 67; k++) {
    const a = rand() * tau,
      r = rand() * 492,
      x = r * Math.cos(a),
      y = r * Math.sin(a);
    pencil.globalAlpha = rand() * 0.32;
    pencil.lineWidth = 0.3 + rand() * 0.9;
    pencil.beginPath();
    pencil.moveTo(x, y);
    pencil.lineTo(x + rand() * 81 - 32, y + rand() * 40 - 12);
    pencil.stroke();
  }
  const lensTex = new THREE.CanvasTexture(sheen);
  lensTex.colorSpace = THREE.SRGBColorSpace;
  const lensMat = new THREE.MeshBasicMaterial({ map: lensTex, transparent: true, depthWrite: false });
  const ribs = document.createElement('canvas');
  ribs.width = ribs.height = 1536;
  const pen = ribs.getContext('2d')!;
  pen.translate(768, 768);
  const shade = pen.createRadialGradient(0, 0, 620, 0, 0, 768);
  (
    [
      [0, '#363636'],
      [0.09, '#888888'],
      [0.23, '#dddddd'],
      [0.55, '#ffffff'],
      [0.85, '#c8c8c8'],
      [1, '#444444'],
    ] as [number, string][]
  ).forEach(([t, h]) => shade.addColorStop(t, h));
  pen.fillStyle = shade;
  pen.fillRect(-768, -768, 1536, 1536);
  pen.fillStyle = 'rgba(0,0,0,.16)';
  for (let i = 0; i < 850; i++) {
    pen.rotate(tau / 850);
    pen.fillRect(-0.83, 615, 1.66, 160);
  }
  const diffuser = new THREE.CanvasTexture(ribs);
  diffuser.anisotropy = 4;

  const base = new THREE.Group();
  base.name = 'Graphite C.04';
  base.scale.set(PAD_RADIUS, 1, PAD_RADIUS);
  const add = (geometry: THREE.BufferGeometry, mat: THREE.Material, y = 0) => {
    const obj = new THREE.Mesh(geometry, mat);
    obj.position.y = y;
    obj.receiveShadow = !mat.transparent;
    base.add(obj);
    return obj;
  };
  const lathe = (p: number[][], mat: THREE.Material) =>
    add(
      new THREE.LatheGeometry(
        p.map(([x, y]) => new THREE.Vector2(x, y)),
        144,
      ),
      mat,
    );
  const torus = (r: number, w: number, h: number, m: THREE.Material) => {
    const a = add(new THREE.TorusGeometry(r, w, 8, 96), m, h);
    a.rotation.x = -Math.PI / 2;
    return a;
  };
  const ring = (r: number, R: number, h: number, mat: THREE.Material, start = 0, len = tau) => {
    const a = add(new THREE.RingGeometry(r, R, Math.round((180 * len) / tau), 1, start, len), mat, h);
    a.rotation.x = -Math.PI / 2;
    return a;
  };
  const polar = (o: THREE.Mesh, t: number, r: number) => {
    o.position.x = r * Math.sin(t);
    o.position.z = r * Math.cos(t);
    o.rotation.y = t;
    return o;
  };
  const cap = (r: number, h: number, m: THREE.Material, seg = 96) =>
    add(new THREE.CylinderGeometry(r, r, 0.006, seg), m, h - 0.003);
  const y = (v: number) => v * rise;
  const body = metal(0x334357, 0.71, 0.34);
  const profile = (arr: number[][], m: THREE.Material) => {
    const a = lathe(
      arr.map(([r, h]) => [r, y(h)]),
      m,
    );
    return a;
  };
  profile(
    [
      [0.001, -1.06],
      [0.989, -1.06],
      [1, -1.001],
      [1, -0.965],
      [0.995, -0.92],
      [0.98, -0.86],
      [0.96, -0.84],
      [0.96, -0.74],
    ],
    black,
  );
  profile(
    [
      [0.956, -0.91],
      [0.98, -0.87],
      [0.99, -0.827],
      [0.991, -0.777],
      [0.985, -0.735],
      [0.975, -0.7],
      [0.95, -0.68],
    ],
    dark,
  );
  profile(
    [
      [0.95, -0.8],
      [0.971, -0.705],
      [0.975, -0.665],
      [0.974, -0.644],
      [0.955, -0.59],
      [0.94, -0.58],
    ],
    black,
  );
  profile(
    [
      [0.94, -0.66],
      [0.975, -0.615],
      [0.976, -0.579],
      [0.972, -0.53],
      [0.944, -0.28],
      [0.924, -0.112],
      [0.915, -0.061],
      [0.897, -0.033],
    ],
    body,
  );
  profile(
    [
      [0.888, -0.09],
      [0.91, -0.064],
      [0.911, -0.035],
      [0.903, -0.004],
      [0.898, 0],
      [0.88, 0.005],
    ],
    black,
  );
  lathe(
    [
      [0.9, -0.012],
      [0.905, -0.004],
      [0.906, 0.001],
      [0.897, 0.008],
      [0.89, 0.009],
      [0.794, 0.009],
      [0.785, 0.004],
      [0.785, -0.113],
      [0.754, -0.135],
    ],
    rim,
  );
  torus(0.98, 0.0025, y(-0.733), rim);
  torus(0.913, 0.0035, y(-0.057), silver);
  torus(0.898, 0.003, 0.007, silver);
  torus(0.791, 0.003, 0.008, silver);
  torus(0.782, 0.005, 0.003, edge);
  ring(0.885, 0.888, 0.0092, dark);
  ring(0.751, 0.776, -0.009, black);
  torus(0.755, 0.003, -0.009, edge);
  ring(0.51, 0.763, -0.046, dark);
  ring(0.55, 0.736, -0.042, black);
  torus(0.554, 0.006, -0.037, edge);
  torus(0.729, 0.005, -0.037, edge);
  const panelMat = metal(0x12202b, 0.29, 0.53);
  const coilMat = metal(0x14212a, 0.84, 0.295);
  // One draw per luminous material. Each segment carries its order in the charge cycle.
  function numberPart(mesh: THREE.Mesh, index: number) {
    const count = mesh.geometry.getAttribute('position').count;
    mesh.geometry.setAttribute('partIndex', new THREE.BufferAttribute(new Float32Array(count).fill(index), 1));
  }
  for (let k = 0; k < 6; k++) {
    const t = (k * tau) / 6;
    const len = tau / 6 - 0.101;
    numberPart(ring(0.575, 0.711, -0.036, panelMat, t + 0.05, len), k);
    ring(0.562, 0.572, -0.036, satin, t + 0.04, len);
    const strut = add(new THREE.BoxGeometry(0.048, 0.012, 0.177), black, -0.032);
    polar(strut, t + Math.PI / 6, 0.645);
  }
  for (let i = 0; i < 7; i++) {
    const r = 0.518 - i * 0.042;
    numberPart(torus(r, 0.0187, -0.062 - i * 0.005, coilMat), i);
  }
  cap(0.765, -0.097, black);
  cap(0.248, -0.06, dark);
  torus(0.248, 0.005, -0.059, rim);
  cap(0.237, -0.055, satin);
  for (let i = 0; i < 18; i++) ring(0.042 + 0.0105 * i, 0.0427 + 0.0105 * i, -0.0545, rim);
  torus(0.034, 0.003, -0.054, rim);
  cap(0.029, -0.053, dark, 32);
  cap(0.015, -0.052, black, 6);
  for (let i = 0; i < 6; i++) {
    const t = (tau * (i + 0.5)) / 6;
    for (const [r, h, m, n] of [
      [0.031, 0.01, black, 32],
      [0.025, 0.011, silver, 32],
      [0.012, 0.012, black, 6],
    ] as const)
      polar(cap(r, h, m, n), t, 0.842);
    const mark = add(new THREE.BoxGeometry(0.004, 0.002, 0.032), light, 0.01);
    polar(mark, (i * tau) / 6 - 0.16, 0.852);
  }
  for (let a = 0; a < 6; a++)
    for (let k = -1; k < 2; k++) {
      const t = (a * tau) / 6 + k * 0.023;
      polar(add(new THREE.BoxGeometry(0.011, 0.002, 0.058), black, 0.0098), t, 0.843);
      polar(add(new THREE.BoxGeometry(0.003, 0.002, 0.058), rim, 0.01), t + 0.0065, 0.843);
    }
  const serial = add(new THREE.PlaneGeometry(0.167, 0.044), textMat, 0.0104);
  polar(serial, 0.172, 0.843);
  serial.rotateX(-Math.PI / 2);
  const glass = add(new THREE.CircleGeometry(0.781, 144), lensMat, 0.011);
  glass.rotation.x = -Math.PI / 2;
  const v = glass.geometry.attributes.position;
  for (let i = 0; i < v.count; i++) if (v.getX(i) === 0 && v.getY(i) === 0) v.setZ(i, 0.008);

  batch(base);
  // Each copy has its own charge uniforms, but reuses the same meshes.
  const devices = STAMINA_PADS.map(({ x, z }) => {
    const group = base.clone();
    group.position.set(x, rise, z);
    parent.add(group);
    const lens = group.children[base.children.indexOf(glass)] as THREE.Mesh;
    const charge = uniform(1);
    const elapsed = uniform(1);
    const part = attribute('partIndex', 'float');
    for (const mesh of group.children as THREE.Mesh[]) {
      if (mesh.material !== panelMat && mesh.material !== coilMat) continue;
      const mat = mesh.material === panelMat ? panelMat : coilMat;
      const surface = new MeshStandardNodeMaterial({
        color: mat.color,
        metalness: mat.metalness,
        roughness: mat.roughness,
      });
      if (mat === panelMat) {
        const level = charge.mul(6).sub(part).clamp(0, 1).max(elapsed.mul(-7).add(1).max(0));
        surface.emissiveNode = vec3(0.052, 1.05, 0.532).mul(texture(diffuser).rgb).mul(level.mul(1.79));
      } else {
        const pulse = elapsed.sub(part.mul(0.024).add(0.035)).div(0.058);
        surface.emissiveNode = vec3(0.037, 0.83, 0.57).mul(pulse.mul(pulse).negate().exp().mul(1.85).add(0.008));
      }
      mesh.material = surface;
    }
    return { lens, charge, elapsed, x, z };
  });
  panelMat.dispose();
  coilMat.dispose();
  const flash = new THREE.PointLight(0x40ffbd, 0, 1.22, 1);
  parent.add(flash);
  return {
    update(cooldowns: number[]) {
      flash.intensity = 0;
      devices.forEach((pad, i) => {
        const remaining = cooldowns[i] ?? 0;
        const t = PAD_COOLDOWN - remaining;
        pad.elapsed.value = t;
        pad.charge.value = THREE.MathUtils.clamp((t - 0.55) / (PAD_COOLDOWN - 0.55), 0, 1);
        if (t < 0.4) {
          const intensity = Math.exp(-Math.pow((t - 0.117) / 0.091, 2)) * 1.8;
          if (intensity > flash.intensity) {
            flash.intensity = intensity;
            flash.position.set(pad.x, rise + 0.24, pad.z);
          }
        }
      });
    },
    reflect(camera: THREE.Vector3) {
      for (const pad of devices) pad.lens.rotation.z = Math.atan2(camera.x - pad.x, camera.z - pad.z) * 0.62;
    },
  };
}
