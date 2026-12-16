import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameSim } from '../src/sim/gameSim.ts';
import { BALL_RADIUS, LANE_X, NEO_SIDELINE_X, PAD_COOLDOWN, PAD_RESTORE, STAMINA_PADS } from '../src/sim/constants.ts';
import { padHeight } from '../src/render/staminaPads.ts';

const pad = STAMINA_PADS[3];
function setup() {
  const sim = new GameSim();
  const blue = sim.players[sim.addHuman('blue', 0).activePlayerId];
  const red = sim.players[sim.addHuman('red', 1).activePlayerId];
  const idle = {
    moveX: 0, moveZ: 0, steerX: 0, steerZ: 0,
    primaryHeld: false, primaryJustPressed: false, switchJustPressed: false,
    useMouseAim: false, aimWorldX: 0, aimWorldZ: 0,
  };
  const step = (moveX = 0) => sim.step(1 / 60, new Map([['blue', { ...idle, moveX }], ['red', idle]]));
  return { sim, blue, red, step };
}

test('all four pads clear the court lines and taper down to the floor', () => {
  for (const { x, z, radius } of STAMINA_PADS) {
    assert.ok(Math.abs(x) - radius > LANE_X && Math.abs(x) + radius < NEO_SIDELINE_X);
    const h = padHeight(x, z);
    const rim = padHeight(x + radius * 0.9, z);
    assert.ok(h > rim && rim > 0);
    assert.equal(padHeight(x + radius + 0.01, z), 0);
  }
});

test('full stamina leaves the pad ready, then a pickup is shared across teams and snapshots', () => {
  const { sim, blue, red, step } = setup();
  Object.assign(blue, { x: pad.x, z: pad.z, sprintRegenDelayTimer: 2 });
  assert.equal(step().padCooldowns[3], 0);
  blue.stamina = 0.4;
  const snap = step();
  assert.equal(blue.stamina, 0.4 + PAD_RESTORE);
  assert.equal(snap.events.filter(e => e.type === 'pad').length, 1);
  blue.x = 3;
  Object.assign(red, { x: pad.x, z: pad.z, stamina: 0.8, sprintRegenDelayTimer: 12 });
  for (let i = 0; i < PAD_COOLDOWN * 60 - 1; i++) step();
  assert.equal(red.stamina, 0.8);
  assert.equal(snap.padCooldowns[3], PAD_COOLDOWN);
  step();
  step();
  assert.equal(red.stamina, 1);
  sim.startNewMatch();
  assert.ok(sim.getSnapshot().padCooldowns.every(t => t === 0));
});

test('a tired runner recovers from exhaustion and can run across the rim', () => {
  const { blue, step } = setup();
  Object.assign(blue, { x: pad.x - 0.9, z: pad.z, stamina: 0, exhaustTimer: 2 });
  step(1);
  assert.equal(blue.exhaustTimer, 0);
  assert.ok(blue.stamina >= PAD_RESTORE);
  for (let i = 0; i < 35; i++) step(1);
  assert.ok(blue.x > pad.x + pad.radius);
});

test('a ball rolls through the old dome and the pad without deflection or points', () => {
  const { sim, step } = setup();
  Object.assign(sim.ball, { x: 4.5, z: pad.z, y: BALL_RADIUS, vx: 16, vy: 0, vz: 0, lastTouchTeam: 0 });
  for (let i = 0; i < 35; i++) step();
  assert.ok(sim.ball.x > pad.x + pad.radius);
  assert.equal(sim.ball.z, pad.z);
  assert.equal(sim.scoreBlue + sim.scoreRed, 0);
  assert.ok(sim.padCooldowns.every(t => t === 0));
});
