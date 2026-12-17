import * as T from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { createTeamArmorTexture } from '../render/textures.ts';
import { W, D, type Fighter } from './sim.ts';

export function shadow(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, '#06091be0');
  g.addColorStop(0.38, '#06091b85');
  g.addColorStop(1, '#06091b00');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const mesh = new T.Mesh(
    new T.PlaneGeometry(size, size),
    new T.MeshBasicMaterial({
      map: new T.CanvasTexture(canvas),
      transparent: true,
      depthWrite: false,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.007;
  return mesh;
}

function aimBone(bone: T.Object3D, child: T.Object3D, direction: T.Vector3) {
  const current = child
    .getWorldPosition(new T.Vector3())
    .sub(bone.getWorldPosition(new T.Vector3()))
    .normalize();
  const adjustment = new T.Quaternion().setFromUnitVectors(current, direction.normalize());
  const parent = bone.parent!.getWorldQuaternion(new T.Quaternion());
  bone.quaternion.copy(
    parent.invert().multiply(adjustment).multiply(bone.getWorldQuaternion(new T.Quaternion())),
  );
}

function stunCue(root: T.Group) {
  const yellow = 0xffdb24;
  // The arc empties while a follow-up tackle is still available.
  const arc = new T.Mesh(new T.RingGeometry(0.9, 1.03, 96), new T.MeshBasicMaterial({ color: yellow }));
  arc.rotation.x = -Math.PI / 2;
  arc.position.y = 0.022;
  const shape = new T.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5,
      r = i % 2 ? 0.085 : 0.195;
    const x = Math.sin(a) * r,
      y = Math.cos(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  const geo = new T.ShapeGeometry(shape);
  const stars = Array.from(
    { length: 3 },
    () => new T.Mesh(geo, new T.MeshBasicMaterial({ color: yellow, side: T.DoubleSide })),
  );
  root.add(arc, ...stars);
  return (p: Fighter, time: number) => {
    arc.visible = p.stun > 0;
    for (const star of stars) star.visible = arc.visible;
    if (!p.stun) return;
    const remaining = p.stun / p.stunLength;
    arc.geometry.setDrawRange(0, Math.ceil(remaining * 96) * 6);
    arc.rotation.z = root.rotation.y + Math.PI / 2;
    stars.forEach((star, i) => {
      const angle = time * 6 + (i * 2 * Math.PI) / stars.length;
      star.position.set(Math.sin(angle) * 0.55, 2.04 + 0.06 * Math.sin(angle * 2), Math.cos(angle) * 0.33);
      star.quaternion.copy(root.quaternion).invert();
      star.rotateX(-0.9);
      star.rotateZ(-angle * 1.6);
    });
  };
}

export function makeActor(scene: T.Scene, asset: GLTF, red: boolean, runner = false) {
  const root = new T.Group();
  const cue = stunCue(root);
  const model = clone(asset.scene);
  // Match the league rigs' standing head-to-ankle spans.
  model.scale.setScalar(runner ? (2.03055 * 1.88) / 2.04 : 2.13157);
  const maps = new Map<T.Texture, T.Texture>();
  const mats = new Set<T.MeshStandardMaterial>();
  model.traverse((obj) => {
    if (!(obj instanceof T.Mesh)) return;
    obj.castShadow = obj.receiveShadow = true;
    obj.frustumCulled = false;
    const mat = (obj.material = obj.material.clone() as T.MeshStandardMaterial);
    if (red && mat.map) {
      if (!maps.has(mat.map)) maps.set(mat.map, createTeamArmorTexture(mat.map, true));
      mat.map = maps.get(mat.map)!;
    }
    mat.metalness = 0.12;
    mat.roughness = 0.6;
    mats.add(mat);
  });
  const tone = red ? 0xff4353 : 0x18c4ff;
  const ring = new T.Mesh(
    new T.RingGeometry(runner ? 0.62 : 0.8, runner ? 0.67 : 0.865, 72),
    new T.MeshBasicMaterial({ color: tone }),
  );
  const playerRing = new T.Mesh(
    new T.RingGeometry(0.75, 0.79, 72),
    new T.MeshBasicMaterial({ color: 0xffffff }),
  );
  playerRing.rotation.x = -Math.PI / 2;
  playerRing.position.y = 0.017;
  root.add(playerRing);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.015;
  const arrow = new T.Mesh(new T.PlaneGeometry(0.32, 0.32), new T.MeshBasicMaterial({ color: 0xffffff }));
  arrow.geometry.setAttribute(
    'position',
    new T.Float32BufferAttribute([-0.2, 0, 0, 0.2, 0, 0, 0, 0, 0.24, 0, 0, 0.08], 3),
  );
  arrow.geometry.setIndex([0, 3, 2, 3, 1, 2]);
  arrow.material.side = T.DoubleSide;
  arrow.position.set(0, 0.018, 0.94);
  const blob = shadow(2.4);
  root.add(model, blob, ring, arrow);
  scene.add(root);
  const mixer = new T.AnimationMixer(model);
  const actions = asset.animations
    .filter((c) => ['idle', 'run', 'knockdown', 'throw', 'hit'].includes(c.name))
    .map((clip) => {
      const act = mixer.clipAction(clip).play();
      act.paused = true;
      act.weight = clip.name === 'idle' ? 1 : 0;
      return act;
    });
  const bone = (name: string) => model.getObjectByName('mixamorig' + name)!;
  const upper = bone('RightArm'),
    lower = bone('RightForeArm'),
    hand = bone('RightHand');
  const spine = bone('Spine2');
  const thigh = bone('RightUpLeg'),
    shin = bone('RightLeg'),
    foot = bone('RightFoot');
  const overrides = [upper, lower, spine, thigh, shin].map((joint) => ({
    joint,
    base: joint.quaternion.clone(),
  }));
  let gait = 0,
    flash = 0,
    lean = 0;
  return {
    root,
    flash() {
      flash = 0.48;
    },
    update(
      p: Fighter,
      time: number,
      dt: number,
      carried: T.Object3D | null,
      finisher: boolean,
      marker: number,
    ) {
      if (time === 0) {
        flash = 0;
        gait = 0;
      }
      root.rotation.y = Math.atan2(p.dx, p.dz);
      const speed = Math.hypot(p.vx, p.vz);
      gait += (dt * Math.min(speed, 10)) / 5.42;
      cue(p, time);
      const missed = p.recovery > 0 && !p.recoil;
      const sliding = p.slide && (p.dash > 0 || p.recovery > 0.3);
      const gettingUp = p.slide && !sliding;
      const state = p.stun
        ? 'hit'
        : p.down || sliding || gettingUp
          ? 'knockdown'
          : missed
            ? 'hit'
            : p.wind || p.follow
              ? 'throw'
              : speed > 0.6
                ? 'run'
                : 'idle';
      const elapsed = p.downLength - p.down;
      const fall = Math.max(0, Math.min(1, elapsed / (p.wrecked ? 0.19 : 0.26), p.down / 0.26));
      // Keep the laid-out torso inside the boards as the capsule rebounds.
      const insetX = 0.55 + fall * 0.54 * Math.abs(p.dx),
        insetZ = 0.55 + fall * 0.54 * Math.abs(p.dz);
      root.position.set(
        T.MathUtils.clamp(p.x, -W + insetX, W - insetX),
        0,
        T.MathUtils.clamp(p.z, -D + insetZ, D - insetZ),
      );
      const sample: Record<string, number> = {
        idle: time || performance.now() * 0.001,
        run: gait,
        hit: missed
          ? 1.35 - 0.55 * Math.min(1, p.recovery / 0.36)
          : 0.18 + 0.98 * (1 - p.stun / (p.stunLength || 1)),
        knockdown: sliding ? 1.255 : gettingUp ? 0.36 + 0.895 * (p.recovery / 0.3) : 0.36 + 1.31 * fall,
        throw: p.wind ? 0.245 + 0.19 * (1 - p.wind / 0.115) : 0.435 + 0.37 * (1 - p.follow / 0.235),
      };
      for (const a of actions) {
        const name = a.getClip().name;
        a.time = sample[name] % a.getClip().duration;
        a.weight = T.MathUtils.lerp(
          a.weight,
          Number(name === state),
          time === 0 ? 1 : 1 - Math.exp(-dt * (p.wind || p.down || sliding || p.stun ? 56 : 22)),
        );
      }
      for (const { joint, base } of overrides) joint.quaternion.copy(base);
      mixer.update(0);
      for (const { joint, base } of overrides) base.copy(joint.quaternion);
      lean = T.MathUtils.lerp(
        lean,
        p.down || p.stun ? 0 : sliding ? 0.31 : p.dash ? 0.57 : p.tell ? 0.29 : p.charge ? 0.13 : 0,
        time === 0 ? 1 : 1 - Math.exp(-26 * dt),
      );
      const lift = p.down && p.wrecked ? Math.sin(Math.min(1, elapsed / 0.39) * Math.PI) * 0.53 : 0;
      model.position.y = lift - lean * (sliding ? 0.08 : 0.37);
      spine.rotateX(lean);
      spine.rotateY(-lean * 0.9);
      if (sliding) {
        aimBone(thigh, shin, new T.Vector3(-0.1, 0.04, 1).applyQuaternion(root.quaternion));
        aimBone(shin, foot, new T.Vector3(-0.12, -0.36, 1).applyQuaternion(root.quaternion));
      }
      if (p.stun) spine.rotateZ(Math.sin(time * 13) * 0.18);
      ring.visible = !p.down;
      playerRing.visible = (marker !== 0 || finisher) && !p.down && !missed;
      playerRing.material.color.setHex(finisher ? 0xffdb24 : marker || 0xffffff);
      playerRing.scale.setScalar(runner ? 0.77 : 1);
      ring.material.color.setHex(p.tell || p.charge >= 0.43 ? 0xffed96 : missed ? 0x434957 : tone);
      ring.scale.setScalar(p.tell ? 1 + p.tell : 1);
      arrow.visible = !p.down && !p.stun && !missed && (marker !== 0 || !!p.tell || !!p.charge);
      arrow.scale.z = 1 + p.charge * 4;
      arrow.material.color.setHex(p.charge ? 0xffcd42 : marker || tone);
      blob.scale.set(1, 1 + fall * 0.65, 1);
      mats.forEach((m) => m.emissive.setRGB(flash, flash * 0.47, flash * 0.26));
      flash = Math.max(0, flash - dt * 6);
      if (carried) {
        if (!p.wind) {
          aimBone(upper, lower, new T.Vector3(-0.32, -1, -0.48).applyQuaternion(root.quaternion));
          aimBone(
            lower,
            hand,
            new T.Vector3(0.18, 0.21 + p.charge * 0.85, 1).applyQuaternion(root.quaternion),
          );
        }
        hand.getWorldPosition(carried.position);
        carried.position.add(new T.Vector3(0.02, 0.09, 0.1).applyQuaternion(root.quaternion));
      }
    },
  };
}
