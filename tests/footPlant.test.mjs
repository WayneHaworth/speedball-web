import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AnimationMixer, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { normalizeCharacterRoot, retargetFbxClip } from '../src/render/characterRig.ts';
import { FootPlant, runPlaybackRate } from '../src/render/footPlant.ts';
import { MovementInertia } from '../src/render/movementInertia.ts';
import { ARCHETYPE_STATS } from '../src/sim/constants.ts';
import { TUNING } from '../src/sim/gameSim.ts';

const asset = name => new Uint8Array(readFileSync(new URL('../public/assets/' + name, import.meta.url))).buffer;

test('original footwork restores the shared run timing and sprint cap', () => {
  for (const role of ['brawler', 'striker']) {
    assert.equal(runPlaybackRate(role, 1, false), 0.65);
    assert.equal(runPlaybackRate(role, 7.6, false), 1.12);
    assert.equal(runPlaybackRate(role, 12, false), 1.42);
    assert.equal(runPlaybackRate(role, 7.6), runPlaybackRate(role, 7.6, true));
    assert.ok(runPlaybackRate(role, 7.6) > runPlaybackRate(role, 7.6, false));
  }
});

for (const [role, height] of [['brawler', 2.04], ['striker', 1.88]]) {
  test(role + ' boots plant without clipping, sliding or losing flight', async () => {
    // Load the actual skeleton and skin in Node without decoding textures.
    globalThis.self ??= globalThis;
    const loader = new GLTFLoader();
    loader.register(() => ({ name: 'noImages', loadTexture: () => Promise.resolve(null) }));
    const { scene } = await loader.parseAsync(asset('models/speedball_' + role + '.glb'), '');
    const mesh = normalizeCharacterRoot(scene, height);
    const clips = {};
    for (const key of ['idle', 'run', 'throw']) {
      const source = new FBXLoader().parse(asset('animations/' + key + '.fbx'), '');
      clips[key] = retargetFbxClip(scene, mesh, source, key);
    }
    scene.rotation.y = Math.PI;
    scene.updateMatrixWorld(true);
    const feet = ['left', 'right'].map(side =>
      mesh.skeleton.bones.find(b => b.name.toLowerCase().endsWith(side + 'foot')));
    const plant = FootPlant.create(mesh, ...feet);
    assert.ok(plant);
    const mixer = new AnimationMixer(mesh);

    // Check the entire lower boot independently of the runtime sample set.
    const point = new Vector3();
    const vertex = i => mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
    const rest = feet.map(foot => foot.getWorldPosition(new Vector3()));
    const boots = [[], []];
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
      const p = vertex(i);
      if (p.y < 0.24) boots[Number(p.distanceToSquared(rest[0]) > p.distanceToSquared(rest[1]))].push(i);
    }
    const joints = feet.flatMap(foot => [foot.parent.parent, foot.parent, foot]);
    const speed = ARCHETYPE_STATS[role].moveSpeed;
    for (const [name, velocity] of [['idle', 0], ['throw', 0], ['run', speed], ['run', speed * TUNING.sprintSpeedMult]]) {
      const clip = clips[name];
      const rate = velocity ? runPlaybackRate(role, velocity) : 1;
      const previous = [null, null];
      let slide = 0, contacts = 0, flight = 0, lowest = Infinity;
      const action = mixer.clipAction(clip).reset().play();
      const frames = Math.ceil(60 * (velocity ? 1 : clip.duration));
      for (let i = 0; i < frames; i++) {
        scene.position.z = -velocity * i / 60;
        mixer.setTime(rate * i / 60);
        scene.updateMatrixWorld(true);
        const pose = joints.map(joint => joint.quaternion.clone());
        plant.apply(1, velocity > 0, Number(velocity > 0));
        let floor = Infinity;
        for (const [side, indices] of boots.entries()) {
          const last = previous[side];
          // During stance compare the same point on the tread in world space.
          if (velocity && last && Math.abs(last.y) < 0.02) {
            const p = vertex(last.id);
            if (Math.abs(p.y) < 0.02) {
              slide += Math.hypot(p.x - last.x, p.z - last.z);
              contacts++;
            }
          }
          let y = Infinity, id = -1;
          for (const index of indices) {
            if (vertex(index).y < y) { y = point.y; id = index; }
          }
          const p = vertex(id);
          previous[side] = { id, y, x: p.x, z: p.z };
          floor = Math.min(floor, y);
        }
        if (floor > 0.02) flight++;
        lowest = Math.min(lowest, floor);
        plant.restore();
        for (const [j, joint] of joints.entries()) assert.ok(joint.quaternion.equals(pose[j]));
      }
      assert.ok(Math.abs(lowest) < 0.01, name + ' lowest sole height ' + lowest);
      if (velocity) {
        assert.ok(flight > 0 && contacts > 5);
        assert.ok(slide / contacts < 0.01, 'mean planted travel ' + slide / contacts);
      }
      // A zero-weight solve (e.g. diving) must leave the authored pose intact.
      scene.updateMatrixWorld(true);
      const pose = joints.map(joint => joint.quaternion.clone());
      plant.apply(0, false, 0);
      for (const [j, joint] of joints.entries()) assert.ok(joint.quaternion.equals(pose[j]));
      action.stop();
    }

    // Exercise the coupled pelvis and leg solve across a launch, cut and stop.
    const bone = name => mesh.skeleton.bones.find(b => b.name.toLowerCase().endsWith(name));
    const hips = bone('hips'), spine = bone('spine'), chest = bone('spine2'), neck = bone('neck');
    const inertia = new MovementInertia(role, hips, spine, chest, neck);
    const upper = [spine, chest, neck];
    const motion = { x: 0, z: 0, yaw: 0, vx: 0, vz: 0 };
    const dt = 1 / 60;
    const change = ARCHETYPE_STATS[role].accel * dt;
    let maxDrop = 0, worst = Infinity;
    mixer.clipAction(clips.run).reset().play();
    for (let frame = 0; frame < 90; frame++) {
      motion.vz = frame < 30 ? Math.max(-speed, motion.vz - change) : Math.min(0, motion.vz + change);
      if (frame >= 30) motion.vx = frame < 60 ? Math.min(speed, motion.vx + change) : Math.max(0, motion.vx - change);
      motion.x += motion.vx * dt;
      motion.z += motion.vz * dt;
      if (motion.vx || motion.vz) motion.yaw = Math.atan2(-motion.vx, -motion.vz);
      scene.position.set(motion.x, 0, motion.z);
      scene.rotation.y = Math.PI + motion.yaw;
      mixer.update(dt * runPlaybackRate(role, Math.hypot(motion.vx, motion.vz)));
      scene.updateMatrixWorld(true);
      const start = hips.position.clone();
      const pose = upper.map(b => b.quaternion.clone());
      const drop = inertia.apply(dt, motion, true, 1, true);
      maxDrop = Math.max(maxDrop, drop);
      plant.apply(1, true, 1, drop);
      for (const boot of boots) {
        for (const i of boot) worst = Math.min(worst, vertex(i).y);
      }
      plant.restore();
      inertia.restore();
      assert.ok(hips.position.equals(start));
      upper.forEach((b, i) => assert.ok(b.quaternion.equals(pose[i])));
    }
    assert.ok(maxDrop > 0.05 && maxDrop <= 0.106);
    assert.ok(Math.abs(worst) < 0.01, 'lowest boot during cut ' + worst);
  });
}
