import * as THREE from 'three';
import { abs, float, texture, uniform, vec2 } from 'three/tsl';
import { BOUNCE_DOMES, PITCH_HALF_L, PITCH_HALF_W } from '../sim/constants.ts';

export const WEAR_DEFAULTS = {
  opacity: 0.7, boots: 0.8, slides: 0.74, paint: 0.75, polish: 0.55, boards: 0.5,
  density: 1, size: 1, seed: 17,
};
export type WearKey = keyof typeof WEAR_DEFAULTS;

const WIDTH = 2 * PITCH_HALF_W;
const LENGTH = 2 * PITCH_HALF_L;
const PERIMETER = 2 * (WIDTH + LENGTH);
const TAU = Math.PI * 2;

// Paint directly into a linear mask in metres. Every stroke has a soft envelope,
// a broken edge and fine parallel grooves running along the direction of travel.
class WearMap {
  readonly map: THREE.DataTexture;
  readonly data: Uint8Array;
  private readonly sx: number;
  private readonly sy: number;

  constructor(private width: number, private height: number, metresX: number, metresY: number) {
    this.data = new Uint8Array(width * height * 4);
    this.sx = width / metresX;
    this.sy = height / metresY;
    this.map = new THREE.DataTexture(this.data, width, height);
    this.map.generateMipmaps = true;
    this.map.minFilter = THREE.LinearMipmapLinearFilter;
    this.map.magFilter = THREE.LinearFilter;
    this.map.anisotropy = 4;
  }

  stroke(channel: number, x: number, y: number, angle: number, length: number, width: number,
         bend: number, strength: number, broken = 0.5): void {
    const c = Math.cos(angle), s = Math.sin(angle);
    const half = length / 2, radius = width / 2, reach = radius + Math.abs(bend);
    const dx = Math.abs(c) * half + Math.abs(s) * reach;
    const dy = Math.abs(s) * half + Math.abs(c) * reach;
    const left = Math.max(0, Math.floor((x - dx) * this.sx));
    const right = Math.min(this.width, Math.ceil((x + dx) * this.sx));
    const top = Math.max(0, Math.floor((y - dy) * this.sy));
    const bottom = Math.min(this.height, Math.ceil((y + dy) * this.sy));
    for (let j = top; j < bottom; j++) {
      const py = (j + 0.5) / this.sy - y;
      for (let i = left; i < right; i++) {
        const px = (i + 0.5) / this.sx - x;
        const u = (px * c + py * s) / half;
        const v = (py * c - px * s - bend * u * u) / radius;
        const falloff = 1 - u * u - v * v;
        if (falloff <= 0) continue;
        let grain = Math.imul(i + 1201, 73856093) ^ Math.imul(j + 7, 19349663);
        grain = Math.imul(grain ^ (grain >>> 16), 0x45d9f3b);
        const tooth = (grain >>> 24) / 255;
        const groove = Math.sin(v * 15 + u * 1.4);
        const ink = Math.max(0, 1 - broken * (tooth + 0.36 * groove));
        const at = (j * this.width + i) * 4 + channel;
        const a = Math.min(1, strength * ink * falloff);
        this.data[at] += Math.round((255 - this.data[at]) * a);
      }
    }
  }
}

export class CourtWear {
  readonly settings = { ...WEAR_DEFAULTS };
  private readonly layer = {
    opacity: uniform(0), boots: uniform(0), slides: uniform(0), paint: uniform(0),
    polish: uniform(0), boards: uniform(0),
  };
  // RGBA = boot transfers, slides, lost paint and polished finish. One sample per surface.
  private readonly court = new WearMap(1536, 2304, WIDTH, LENGTH);
  private readonly wall = new WearMap(4096, 128, PERIMETER, 2);
  private pending?: ReturnType<typeof setTimeout>;

  constructor() {
    for (const key of Object.keys(this.layer) as (keyof typeof this.layer)[]) {
      this.layer[key].value = this.settings[key];
    }
    this.rebuild();
  }

  set(key: WearKey, value: number): void {
    if (value === this.settings[key]) return;
    this.settings[key] = value;
    if (key === 'density' || key === 'size' || key === 'seed') {
      clearTimeout(this.pending);
      this.pending = setTimeout(() => this.rebuild(), 100);
    } else {
      this.layer[key].value = value;
    }
  }

  // Separate random streams keep existing marks in place when the density changes.
  private rebuild(): void {
    const { size, density, seed } = this.settings;
    const floor = this.court;
    floor.data.fill(0);
    this.wall.data.fill(0);
    const scatter = (stream: number, count: number, place: (i: number, rand: () => number) => void) => {
      let n = seed * 7919 + stream * 104729;
      const rand = () => ((n = n * 16807 % 2147483647) - 1) / 2147483646;
      for (let i = 0; i < Math.round(count * density); i++) place(i, rand);
    };

    // Hard cuts at the circle, around bumpers, in front of the keeper and on the wings.
    scatter(1, 150, (i, rand) => {
      const end = rand() < 0.5 ? -1 : 1;
      const a = rand() * TAU;
      const r = 2.4 + rand() * 3.2;
      let x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (i % 4 === 1) {
        const dome = BOUNCE_DOMES[Math.floor(rand() * BOUNCE_DOMES.length)];
        x = dome.x + Math.cos(a) * (dome.radius + r * 0.36);
        z = dome.z + Math.sin(a) * (dome.radius + r * 0.36);
      } else if (i % 4 === 2) {
        x = (rand() - 0.5) * 11;
        z = end * (PITCH_HALF_L - 1.4 - rand() * 6.1);
      } else if (i % 4 === 3) {
        x = end * (7 + rand() * 5);
        z = (rand() - 0.5) * 31;
      }
      x += PITCH_HALF_W;
      z += PITCH_HALF_L;
      const angle = rand() * TAU;
      const span = (0.23 + rand() * 0.53) * size;
      const bend = (rand() - 0.5) * span * 0.44;
      for (let k = -1; k <= 1; k++) {
        const offset = k * 0.041 * size;
        floor.stroke(0, x - Math.sin(angle) * offset, z + Math.cos(angle) * offset,
          angle, span * (0.7 + rand() * 0.3), 0.052 * size, bend, 0.55 + rand() * 0.45, 0.75);
      }
      floor.stroke(3, x, z, angle, span * 2.8, size * 0.57, bend, 0.45, 0.18);
    });

    // Long tapering pairs left by slides into the crease and across passing lanes.
    scatter(2, 34, (i, rand) => {
      const end = i % 2 ? -1 : 1;
      const goal = i % 3 !== 0;
      const x = PITCH_HALF_W + (rand() - 0.5) * (goal ? 11 : 20);
      const z = PITCH_HALF_L + end * (goal ? 13.5 + rand() * 5.7 : rand() * 11);
      const angle = Math.atan2(end * 5, PITCH_HALF_W - x) + (rand() - 0.5) * 1.2;
      const len = (0.85 + rand() * 1.8) * size;
      const bend = (rand() - 0.5) * 0.22 * size;
      for (const off of [-0.1, 0.1]) {
        floor.stroke(1, x - Math.sin(angle) * off, z + Math.cos(angle) * off, angle,
          len * (0.68 + 0.32 * rand()), (0.07 + rand() * 0.09) * size, bend, 0.95, 0.68);
      }
      floor.stroke(3, x, z, angle, len * 1.2, size * 0.54, bend, 0.55, 0.27);
    });

    // Seed chips along the actual arcs. The shader clips them to painted areas.
    scatter(3, 165, (i, rand) => {
      const a = rand() * Math.PI, sign = rand() < 0.5 ? 1 : -1;
      let x = Math.cos(a) * 4.6, z = Math.sin(a) * 4.6 * sign;
      if (i % 3 === 1) {
        x = Math.cos(a) * 6.8;
        z = sign * (PITCH_HALF_L - Math.sin(a) * 6.2);
      } else if (i % 3 === 2) {
        x = (rand() - 0.5) * WIDTH;
        z = i % 2 ? 0 : sign * (PITCH_HALF_L - 1.2);
      }
      for (let k = 0; k < 6; k++) {
        floor.stroke(2, PITCH_HALF_W + x + (rand() - 0.5) * 0.34 * size,
          PITCH_HALF_L + z + (rand() - 0.5) * 0.21, a * sign + 1.7,
          (0.045 + rand() * 0.17) * size, 0.065 * size, 0, 1.25, 1.08);
      }
    });

    // Unwrap the boards once around the court. Rubber smears and short scrapes
    // sit below the rail, with most of the contact near the base.
    scatter(4, 104, (_, rand) => {
      const x = rand() * PERIMETER, y = 0.37 + rand() ** 1.7 * 1.22;
      const a = (rand() - 0.5) * 1.5;
      const length = (0.12 + rand() * 0.5) * size;
      this.wall.stroke(0, x, y, a, length, 0.16 * size, 0.025, 0.84, 0.86);
      for (let k = 0; k < 4; k++) {
        this.wall.stroke(1, x, y + (rand() - 0.5) * 0.13 * size, a + rand() * 0.12,
          length * (0.35 + rand()), 0.032 * size, 0.018, 0.94, 0.4);
      }
    });
    floor.map.needsUpdate = this.wall.map.needsUpdate = true;
  }

  floorMask(p: any) {
    const mask = texture(this.court.map, p.div(vec2(WIDTH, LENGTH)).add(0.5));
    const { opacity, boots, slides, paint, polish } = this.layer;
    const rubber = mask.r.mul(boots).add(mask.g.mul(slides)).min(1).mul(opacity);
    const buff = mask.a.mul(polish).mul(opacity);
    return {
      colour: float(1).sub(rubber.mul(0.78)).add(buff.mul(0.08)),
      roughness: rubber.mul(0.21).sub(buff.mul(0.095)),
      paint: float(1).sub(mask.b.mul(paint).mul(opacity)),
    };
  }

  boardMask(p: any) {
    const east = p.x.greaterThan(0);
    const south = p.z.greaterThan(0);
    const side = east.select(p.z.add(PITCH_HALF_L + WIDTH), float(PERIMETER - PITCH_HALF_L).sub(p.z));
    const end = south.select(float(WIDTH + LENGTH + PITCH_HALF_W).sub(p.x), p.x.add(PITCH_HALF_W));
    const atEnd = abs(p.z).sub(abs(p.x)).greaterThan(PITCH_HALF_L - PITCH_HALF_W);
    const uv = vec2(atEnd.select(end, side).div(PERIMETER), p.y.mul(0.5));
    const mask = texture(this.wall.map, uv);
    return mask.r.add(mask.g.mul(0.8)).min(1).mul(this.layer.boards).mul(this.layer.opacity);
  }
}
