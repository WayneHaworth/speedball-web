import * as THREE from 'three';
import { padHeight } from './staminaPads.ts';
import type { PlayerArchetype } from '../sim/constants.ts';

// Forward speed in m/s that cancels the sole's backward travel during stance
// at 1x playback of run.fbx, measured after retargeting each model.
const STRIDE_SPEED = { brawler: 5.42, striker: 5.62 };

export function runPlaybackRate(role: PlayerArchetype, speed: number, planted = true): number {
  if (!planted) return THREE.MathUtils.clamp((speed / 7.6) * 1.12, 0.65, 1.42);
  return THREE.MathUtils.clamp(speed / STRIDE_SPEED[role], 0.45, 2.2);
}

// Build a sparse set of actual skin vertices that can contact the floor when
// the shoe banks, rolls onto the toe, or lands on the heel. The two team
// colours share geometry and a rest pose, so do the scan once per model.
const soles = new WeakMap<THREE.BufferGeometry, number[][]>();

function sampleSoles(mesh: THREE.SkinnedMesh, left: THREE.Bone, right: THREE.Bone) {
  const cached = soles.get(mesh.geometry);
  if (cached) return cached;
  const l = left.getWorldPosition(new THREE.Vector3());
  const r = right.getWorldPosition(new THREE.Vector3());
  const v = new THREE.Vector3();
  const directions = [new THREE.Vector3(0, -1, 0)];
  for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8;
    for (const tilt of [0.12, 0.36, 0.7, 1.15, Math.PI / 2]) {
      directions.push(new THREE.Vector3(Math.cos(angle) * Math.sin(tilt), -Math.cos(tilt),
        Math.sin(angle) * Math.sin(tilt)));
    }
  }
  const best = [new Map<THREE.Vector3, number>(), new Map<THREE.Vector3, number>()];
  const indices = [new Map<THREE.Vector3, number>(), new Map<THREE.Vector3, number>()];
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
    mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
    if (v.y > Math.max(l.y, r.y) + 0.12) continue;
    const side = v.distanceToSquared(l) < v.distanceToSquared(r) ? 0 : 1;
    for (const d of directions) {
      const score = v.dot(d);
      if (score > (best[side].get(d) ?? -Infinity)) {
        best[side].set(d, score);
        indices[side].set(d, i);
      }
    }
  }
  const samples = indices.map(side => [...new Set(side.values())]);
  soles.set(mesh.geometry, samples);
  return samples;
}

const point = new THREE.Vector3();
const hip = new THREE.Vector3(), knee = new THREE.Vector3(), ankle = new THREE.Vector3();
const axis = new THREE.Vector3(), bend = new THREE.Vector3(), kneeGoal = new THREE.Vector3();
const from = new THREE.Vector3(), to = new THREE.Vector3(), goal = new THREE.Vector3();
const parentQ = new THREE.Quaternion(), worldQ = new THREE.Quaternion(), rotation = new THREE.Quaternion();
const ankleQ = new THREE.Quaternion();

function aim(bone: THREE.Bone, origin: THREE.Vector3, child: THREE.Vector3, target: THREE.Vector3) {
  from.subVectors(child, origin).normalize();
  to.subVectors(target, origin).normalize();
  rotation.setFromUnitVectors(from, to);
  bone.parent!.getWorldQuaternion(parentQ).invert();
  bone.getWorldQuaternion(worldQ);
  bone.quaternion.copy(parentQ).multiply(rotation).multiply(worldQ).normalize();
  bone.updateMatrixWorld(true);
}

// Two-bone IK. Retain the original bend plane and the artist's boot roll.
// Limit horizontal reach before sacrificing vertical contact or stretching a limb.
function solveLeg(thigh: THREE.Bone, shin: THREE.Bone, foot: THREE.Bone, target: THREE.Vector3) {
  hip.setFromMatrixPosition(thigh.matrixWorld);
  knee.setFromMatrixPosition(shin.matrixWorld);
  ankle.setFromMatrixPosition(foot.matrixWorld);
  const upper = hip.distanceTo(knee), lower = knee.distanceTo(ankle);
  axis.subVectors(target, hip);
  const reach = upper + lower - 0.001;
  const lateral = Math.hypot(axis.x, axis.z);
  const limit = Math.sqrt(Math.max(0, reach * reach - axis.y * axis.y));
  if (lateral > limit) {
    axis.x *= limit / lateral;
    axis.z *= limit / lateral;
  }
  const distance = Math.min(reach, axis.length());
  if (distance <= Math.abs(upper - lower) + 0.001) return;
  axis.normalize();
  const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
  // Transport the pose's knee direction to the new hip-to-ankle axis.
  // Projecting the knee onto the target directly can flip an almost straight leg.
  from.subVectors(ankle, hip).normalize();
  bend.subVectors(knee, hip);
  bend.addScaledVector(from, -bend.dot(from)).applyQuaternion(rotation.setFromUnitVectors(from, axis));
  if (bend.lengthSq() < 1e-8) return;
  kneeGoal.copy(hip).addScaledVector(axis, along)
    .addScaledVector(bend.normalize(), Math.sqrt(Math.max(0, upper * upper - along * along)));
  target.copy(hip).addScaledVector(axis, distance);
  foot.getWorldQuaternion(ankleQ);
  aim(thigh, hip, knee, kneeGoal);
  knee.setFromMatrixPosition(shin.matrixWorld);
  ankle.setFromMatrixPosition(foot.matrixWorld);
  aim(shin, knee, ankle, target);
  foot.quaternion.copy(shin.getWorldQuaternion(parentQ).invert()).multiply(ankleQ).normalize();
  foot.updateMatrixWorld(true);
}

class Plant {
  private readonly priorPoint = new THREE.Vector3();
  private lastIndex = -1;
  private readonly pose = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
  private adjusted = false;
  lift = 0;

  constructor(private readonly mesh: THREE.SkinnedMesh, private readonly indices: number[],
    private readonly thigh: THREE.Bone, private readonly shin: THREE.Bone, private readonly foot: THREE.Bone) {}

  restore() {
    if (!this.adjusted) return;
    this.thigh.quaternion.copy(this.pose[0]);
    this.shin.quaternion.copy(this.pose[1]);
    this.foot.quaternion.copy(this.pose[2]);
    this.adjusted = false;
  }

  private vertex(index: number) {
    return this.mesh.getVertexPosition(index, point).applyMatrix4(this.mesh.matrixWorld);
  }

  apply(weight: number, lock: boolean, running: number, drop: number) {
    let y = Infinity, id = -1;
    for (const index of this.indices) {
      const height = this.vertex(index).y;
      if (height < y) { y = height; id = index; }
    }
    // Evaluate stance on the authored stride. Let the knees absorb pelvis
    // compression without pushing the swing foot into the floor.
    const sole = this.vertex(id);
    const floorY = padHeight(sole.x, sole.z);
    y += drop - floorY;
    const support = drop * (1 - THREE.MathUtils.smoothstep(y, 0.095, 0.24));
    const contact = weight * (1 - THREE.MathUtils.smoothstep(y, 0.045, 0.095));
    this.lift = Math.max(0, y - drop);
    if ((contact <= 0 && support <= 0) || id < 0) {
      this.lastIndex = -1;
      return;
    }
    goal.setFromMatrixPosition(this.foot.matrixWorld);
    goal.y += support;
    // During toe-off the longer Brawler boot can still intersect the court
    // after its ankle has risen. Release the anchor as the heel comes up.
    const toeOff = running * THREE.MathUtils.smoothstep(goal.y - floorY, 0.23, 0.39);
    goal.y += (0.001 + 0.08 * toeOff - y) * contact;
    const grip = contact * (1 - toeOff);

    // Follow the same bit of tread across consecutive frames. Transfer the
    // anchor to the new lowest point as the foot rolls instead of pinning the ankle.
    if (lock && this.lastIndex >= 0) {
      const old = this.vertex(this.lastIndex);
      const dx = this.priorPoint.x - old.x, dz = this.priorPoint.z - old.z;
      const drift = Math.hypot(dx, dz);
      if (drift < 0.35) {
        const amount = grip * Math.min(1, 0.115 / Math.max(0.001, drift));
        goal.x += dx * amount;
        goal.z += dz * amount;
      }
    }

    this.pose[0].copy(this.thigh.quaternion);
    this.pose[1].copy(this.shin.quaternion);
    this.pose[2].copy(this.foot.quaternion);
    this.adjusted = true;
    solveLeg(this.thigh, this.shin, this.foot, goal);
    this.priorPoint.copy(this.vertex(id));
    this.lift = Math.max(0, this.priorPoint.y - padHeight(this.priorPoint.x, this.priorPoint.z));
    this.lastIndex = lock && grip > 0.5 ? id : -1;
  }
}

export class FootPlant {
  private constructor(readonly left: Plant, readonly right: Plant) {}

  static create(mesh: THREE.SkinnedMesh, left: THREE.Bone | null, right: THREE.Bone | null) {
    if (!left || !right || !(left.parent instanceof THREE.Bone) || !(right.parent instanceof THREE.Bone) ||
        !(left.parent.parent instanceof THREE.Bone) || !(right.parent.parent instanceof THREE.Bone)) return null;
    const [l, r] = sampleSoles(mesh, left, right);
    if (!l.length || !r.length) return null;
    return new FootPlant(new Plant(mesh, l, left.parent.parent, left.parent, left),
      new Plant(mesh, r, right.parent.parent, right.parent, right));
  }

  // Restore before mixing, even if a paused action skips its property writes.
  restore() {
    this.left.restore();
    this.right.restore();
  }

  apply(weight: number, lock: boolean, running: number, drop = 0) {
    this.left.apply(weight, lock, running, drop);
    this.right.apply(weight, lock, running, drop);
  }
}
