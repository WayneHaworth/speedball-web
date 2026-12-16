import assert from 'node:assert/strict';
import test from 'node:test';
import { MovementLoad } from '../src/render/movementInertia.ts';
import { ARCHETYPE_STATS } from '../src/sim/constants.ts';

const rest = { x: 0, z: 0, vx: 0, vz: 0, yaw: 0 };

function accelerate(role, hz, yaw, dx, dz) {
  const load = new MovementLoad(role);
  load.update(1 / hz, rest, true);
  for (let i = 1; i <= hz / 5; i++) {
    const speed = ARCHETYPE_STATS[role].accel * i / hz;
    load.update(1 / hz, { ...rest, vx: speed * dx, vz: speed * dz, yaw }, true);
  }
  return load;
}

test('acceleration, braking and cuts resolve relative to the player facing', () => {
  for (const [yaw, x, z] of [[0, 0, -1], [-Math.PI / 2, 1, 0], [Math.PI, 0, 1]]) {
    const start = accelerate('brawler', 60, yaw, x, z);
    const brake = accelerate('brawler', 60, yaw, -x, -z);
    const cut = accelerate('brawler', 60, yaw, -z, x);
    assert.ok(start.forward > 0.7 && Math.abs(start.right) < 1e-6);
    assert.ok(brake.forward < -0.7);
    assert.ok(cut.right > 0.7 && Math.abs(cut.forward) < 1e-6);
  }
});

test('load is stable across render rates and the Striker settles first', () => {
  const residual = [];
  for (const role of ['brawler', 'striker']) {
    const load = accelerate(role, 60, 0, 0, -1);
    for (const hz of [30, 120]) {
      assert.ok(Math.abs(load.forward - accelerate(role, hz, 0, 0, -1).forward) < 0.04);
    }
    const coast = { ...rest, vz: -ARCHETYPE_STATS[role].accel / 5 };
    for (let i = 0; i < 9; i++) load.update(1 / 60, coast, true);
    residual.push(load.forward);
    for (let i = 0; i < 40; i++) load.update(1 / 60, coast, true);
    assert.ok(load.forward < 0.005);
  }
  assert.ok(residual[0] > residual[1] * 1.5);
});

test('warps, pauses and non-locomotion impulses cannot kick the next stride', () => {
  const load = accelerate('brawler', 60, 0, 0, -1);
  load.update(1 / 60, { ...rest, x: 8 }, true);
  assert.equal(Math.hypot(load.forward, load.right), 0);
  load.update(0.25, rest, true);
  load.update(1 / 60, { ...rest, vx: 14 }, false);
  load.update(1 / 60, rest, false);
  load.update(1 / 60, rest, true);
  assert.equal(Math.hypot(load.forward, load.right), 0);
});
