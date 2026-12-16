import * as THREE from 'three';
import { ARCHETYPE_STATS, type PlayerArchetype } from '../sim/constants.ts';
import type { PlayerState } from '../sim/types.ts';

type Motion = Pick<PlayerState, 'x' | 'z' | 'vx' | 'vz' | 'yaw'>;

// Exponential filters turn discrete simulation velocity updates into a continuous
// load, then let the body catch up. Keep the load in court space through turns.
export class MovementLoad {
  private initialized = false;
  private x = 0;
  private z = 0;
  private vx = 0;
  private vz = 0;
  private ax = 0;
  private az = 0;
  private loadX = 0;
  private loadZ = 0;
  forward = 0;
  right = 0;

  constructor(private readonly role: PlayerArchetype) {}

  update(dt: number, motion: Motion, active: boolean) {
    const { x, z, vx, vz, yaw } = motion;
    const heavy = this.role === 'brawler';
    if (!this.initialized || dt > 0.1 || Math.hypot(x - this.x, z - this.z) > 2) {
      this.ax = this.az = this.loadX = this.loadZ = 0;
    } else if (!active) {
      // Ease out during action crossfades. Ignore tackle and hit impulses
      // while tracking velocity so the next run starts without a kick.
      this.ax = this.az = 0;
      const decay = Math.exp(-dt / 0.04);
      this.loadX *= decay;
      this.loadZ *= decay;
    } else if (dt > 0) {
      const response = 1 - Math.exp(-dt / (heavy ? 0.08 : 0.05));
      const gain = response / (dt * ARCHETYPE_STATS[this.role].accel);
      this.ax = this.ax * (1 - response) + (vx - this.vx) * gain;
      this.az = this.az * (1 - response) + (vz - this.vz) * gain;
      const limit = Math.max(1, Math.hypot(this.ax, this.az) / 1.4);
      this.ax /= limit;
      this.az /= limit;
      const follow = 1 - Math.exp(-dt / (heavy ? 0.055 : 0.035));
      this.loadX += (this.ax - this.loadX) * follow;
      this.loadZ += (this.az - this.loadZ) * follow;
    }
    this.initialized = true;
    this.x = x;
    this.z = z;
    this.vx = vx;
    this.vz = vz;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    this.forward = THREE.MathUtils.clamp(-sin * this.loadX - cos * this.loadZ, -1, 1);
    this.right = THREE.MathUtils.clamp(cos * this.loadX - sin * this.loadZ, -1, 1);
  }
}

const worldAxis = new THREE.Vector3();
const delta = new THREE.Quaternion();
const parent = new THREE.Quaternion();

export class MovementInertia {
  private readonly load: MovementLoad;
  private readonly joints: THREE.Bone[];
  private readonly pose: THREE.Quaternion[];
  private readonly pelvis = new THREE.Vector3();
  private adjusted = false;

  constructor(private readonly role: PlayerArchetype, private readonly hips: THREE.Bone,
    spine: THREE.Bone, chest: THREE.Bone, neck: THREE.Bone) {
    this.load = new MovementLoad(role);
    this.joints = [spine, chest, neck];
    this.pose = this.joints.map(() => new THREE.Quaternion());
  }

  restore() {
    if (!this.adjusted) return;
    this.hips.position.copy(this.pelvis);
    this.joints.forEach((joint, i) => joint.quaternion.copy(this.pose[i]));
    this.adjusted = false;
  }

  // After mixing, before the leg solve. The player root, facing, ring and
  // collision volume remain exactly where the simulation put them.
  apply(dt: number, motion: Motion, active: boolean, weight: number, plantFeet: boolean): number {
    this.load.update(dt, motion, active);
    const { forward, right } = this.load;
    const heavy = this.role === 'brawler';
    const strength = weight * (heavy ? 1 : 0.77);
    const effort = Math.min(1, Math.hypot(forward, right));
    if (strength * effort < 0.005) return 0;

    this.pelvis.copy(this.hips.position);
    this.adjusted = true;
    const drop = plantFeet ? strength * (0.065 * effort + 0.04 * Math.max(0, -forward)) : 0;
    if (drop > 0) {
      // Convert a world-space compression in metres to the rig's local units.
      this.hips.getWorldPosition(worldAxis);
      worldAxis.y -= drop;
      this.hips.position.copy(this.hips.parent!.worldToLocal(worldAxis));
    }

    const pitch = forward * (forward > 0 ? 13 : 10);
    const bank = right * 18;
    const sin = Math.sin(motion.yaw), cos = Math.cos(motion.yaw);
    // Split the lean across the back. Turn the shoulders into the cut and
    // counter-rotate the neck to keep the player's gaze up.
    for (let i = 0; i < this.joints.length; i++) {
      const joint = this.joints[i];
      this.pose[i].copy(joint.quaternion);
      const share = i === 0 ? 0.62 : i === 1 ? 0.38 : -0.55;
      const twist = right * (i === 0 ? 3 : i === 1 ? 7 : 0);
      worldAxis.set(-share * (pitch * cos + bank * sin), -twist, share * (pitch * sin - bank * cos));
      const angle = worldAxis.length() * THREE.MathUtils.DEG2RAD * strength;
      joint.parent!.getWorldQuaternion(parent).invert();
      worldAxis.normalize().applyQuaternion(parent);
      joint.quaternion.premultiply(delta.setFromAxisAngle(worldAxis, angle));
    }
    this.hips.updateMatrixWorld(true);
    return drop;
  }
}
