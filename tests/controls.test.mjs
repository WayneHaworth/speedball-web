import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { ActionButtons } from '../src/controls.ts';
import { RoomClient } from '../src/net/roomClient.ts';
import { GameSim, predictLocalPlayerStep, TUNING } from '../src/sim/gameSim.ts';

const dt = 1 / 60;
const idle = {
  moveX: 0, moveZ: 0, steerX: 0, steerZ: 0,
  primaryHeld: false, primaryJustPressed: false, switchJustPressed: false,
  useMouseAim: false, aimWorldX: 0, aimWorldZ: 0,
};

function setup(carry = false) {
  const sim = new GameSim();
  const human = sim.addHuman('local', 0);
  const player = sim.players[human.activePlayerId];
  // In the assist cone but well outside even a brawler's shot spread.
  Object.assign(sim.players[1], { x: 3, z: -4 });
  if (carry) sim.ball.carrierId = player.id;
  const step = (input = {}) => sim.step(dt, new Map([['local', { ...idle, ...input }]]));
  return { sim, human, player, step };
}

test('a long pass still finds a receiver and never enables aftertouch', () => {
  const { step, player, human } = setup(true);
  step({ primaryHeld: true, primaryJustPressed: true });
  for (let i = 0; i < 60; i++) step({ primaryHeld: true });
  assert.equal(player.chargeRatio, 1);
  assert.equal(player.throwKind, 'pass');
  const { ball } = step();
  assert.equal(human.activePlayerId, 1);
  assert.ok(ball.vx > 5);
  assert.equal(ball.aftertouchTimer, 0);
});

test('a sub-tick pass never replays as a dive on the receiver', () => {
  const { step, human } = setup(true);
  const snap = step({ primaryJustPressed: true });
  assert.equal(human.activePlayerId, 1);
  assert.equal(snap.players[1].tackleTimer, 0);
  assert.equal(snap.events.filter(e => e.type === 'throw').length, 1);
});

test('short and long shots ignore pass assist and retain aftertouch', () => {
  for (const ticks of [0, 1, 60]) {
    const { step, human } = setup(true);
    for (let i = 0; i < ticks; i++) step({ shootHeld: true, shootJustPressed: i === 0 });
    const { ball } = step({ shootJustPressed: ticks === 0 });
    assert.equal(human.activePlayerId, 0);
    assert.ok(ball.vz < -13 && Math.abs(ball.vx / ball.vz) < 0.16);
    assert.ok(ball.aftertouchTimer > 0);
  }
});

test('pass into space stays straight and cannot be turned into a shot by overlapping buttons', () => {
  const { step, sim, human } = setup(true);
  sim.players[1].z = 6;
  step({ primaryJustPressed: true, primaryHeld: true });
  step({ primaryHeld: true, shootHeld: true, shootJustPressed: true });
  const { ball } = step({ shootHeld: true });
  assert.equal(human.activePlayerId, 0);
  assert.equal(ball.vx, 0);
  assert.equal(ball.aftertouchTimer, 0);
  assert.ok(ball.vz < 0);
});

test('buffered one-touch and volley remember the button after it is released', () => {
  for (const shot of [false, true]) {
    const { step, player, sim } = setup();
    step({ volleyModHeld: true, primaryJustPressed: !shot, shootJustPressed: shot });
    assert.equal(player.throwKind, shot ? 'shot' : 'pass');
    Object.assign(sim.ball, { x: player.x, z: player.z, pickupLockTimer: 0 });
    const { events, ball } = step();
    assert.equal(events.find(e => e.type === 'volley')?.text, shot ? 'PERFECT AIR VOLLEY!' : 'ONE-TOUCH!');
    assert.equal(ball.aftertouchTimer > 0, shot);
    assert.equal(player.throwKind, null);
  }
});

test('a held dive can scoop the ball without accidentally passing on release', () => {
  const { step, player, sim } = setup();
  Object.assign(sim.ball, { x: player.x, z: player.z - 1, pickupLockTimer: 0 });
  step({ primaryJustPressed: true, primaryHeld: true });
  for (let i = 0; i < 24; i++) step({ primaryHeld: true });
  assert.equal(step().ball.carrierId, player.id);
  assert.equal(player.tackleWhiffed, false);
});

test('sprint exhausts at 60 Hz, enforces fatigue and recovers identically in guest prediction', () => {
  const { step, player } = setup();
  const predicted = { ...player };
  const tick = input => {
    predictLocalPlayerStep(predicted, false, dt, { ...idle, ...input });
    step(input);
    for (const k of ['stamina', 'exhaustTimer', 'isSprinting', 'sprintRegenDelayTimer']) {
      assert.equal(predicted[k], player[k], k);
    }
  };
  tick({ sprintHeld: true });
  assert.equal(player.stamina, 1);
  const burst = { sprintHeld: true, moveX: 1 };
  for (let i = 0; i < 109; i++) tick(burst);
  assert.ok(player.isSprinting && player.stamina > 0);
  tick(burst);
  assert.equal(player.exhaustTimer, TUNING.exhaustDuration);
  assert.equal(player.stamina, 0);
  for (let i = 0; i < 120; i++) tick(burst);
  assert.equal(player.isSprinting, false);
  for (let i = 0; i < 200; i++) tick({});
  assert.equal(player.exhaustTimer, 0);
  assert.equal(player.stamina, 1);
});

test('sprint pauses on charges, volley stance, dives and stuns, and resets on kickoff', () => {
  const { sim, player, step } = setup(true);
  const burst = { sprintHeld: true, moveX: 1 };
  step(burst);
  const reserve = player.stamina;
  step({ ...burst, shootJustPressed: true, shootHeld: true });
  assert.equal(player.stamina, reserve);
  step();
  step({ ...burst, volleyModHeld: true });
  assert.equal(player.isSprinting, false);
  step({ ...burst, primaryJustPressed: true });
  assert.equal(player.isSprinting, false);
  player.stunTimer = 0.5;
  const predicted = { ...player };
  for (let i = 0; i < 75; i++) {
    predictLocalPlayerStep(predicted, false, dt, { ...idle, ...burst });
    step(burst);
    assert.equal(predicted.stamina, player.stamina);
  }
  sim.startNewMatch();
  assert.equal(player.stamina, 1);
  assert.equal(player.exhaustTimer, 0);
  assert.equal(player.throwKind, null);
});

test('keyboard bindings separate local players, sprint and switch, including quick taps', () => {
  const keys = new Set(['ShiftRight', 'KeyF', 'Enter']);
  const taps = new Set(['Comma', 'KeyE']);
  const p1 = new ActionButtons().read(keys, taps, undefined, 'p1');
  const p2 = new ActionButtons().read(keys, taps, undefined, 'p2');
  assert.ok(p1.shootHeld && !p1.primaryHeld && !p1.sprintHeld && p1.switchJustPressed);
  assert.ok(!p2.shootHeld && p2.shootJustPressed && p2.primaryHeld && p2.sprintHeld && !p2.switchJustPressed);
});

test('RB sprints, LB switches, A passes and B shoots', () => {
  const actions = new ActionButtons();
  const pad = { buttons: [] };
  const read = () => actions.read(new Set(), new Set(), pad, 'solo');
  pad.buttons[5] = { pressed: true };
  const rb = read();
  assert.ok(rb.sprintHeld && !rb.switchJustPressed);
  pad.buttons[4] = pad.buttons[0] = { pressed: true };
  const a = read();
  assert.ok(a.switchJustPressed && a.primaryJustPressed && !a.shootHeld);
  assert.equal(read().primaryJustPressed, false);
  pad.buttons[1] = { pressed: true };
  assert.equal(read().shootJustPressed, true);
});

test('LB selects the nearest teammate in either mode and stays there on a second press', () => {
  for (const match of [false, true]) {
    const { sim, human, step } = setup();
    if (match) sim.startNewMatch();
    const buttons = new ActionButtons();
    const pad = { buttons: [] };
    const tick = pressed => {
      pad.buttons[4] = { pressed };
      step(buttons.read(new Set(), new Set(), pad, 'solo'));
    };
    const target = sim.players[2];
    Object.assign(sim.ball, { x: target.x + 0.5, z: target.z, y: 3, pickupLockTimer: 1 });
    tick(true);
    assert.equal(human.activePlayerId, target.id);
    tick(false);
    tick(true);
    assert.equal(human.activePlayerId, target.id);
  }
});

test('switching skips opponents and a co-op partner even when they are closer', () => {
  const { sim, human, step } = setup();
  const partner = sim.addHuman('local2', 0);
  const target = sim.players[2];
  Object.assign(sim.ball, { x: 5, z: 5, pickupLockTimer: 1 });
  Object.assign(sim.players[partner.activePlayerId], { x: 5, z: 5 });
  Object.assign(sim.players[4], { x: 5, z: 6 });
  step({ switchJustPressed: true });
  assert.equal(human.activePlayerId, target.id);
  assert.equal(sim.players[partner.activePlayerId].controlledBy, 'local2');
});

test('partial and full RT presses leave all actions idle', () => {
  const actions = new ActionButtons();
  const pad = { buttons: [] };
  const read = () => actions.read(new Set(), new Set(), pad, 'solo');
  const neutral = read();
  for (const value of [0.4, 1, 0]) {
    pad.buttons[7] = { value, pressed: value >= 0.5 };
    assert.deepEqual(read(), neutral);
  }
});

test('host recovers a dropped shot press once and ignores late inputs', () => {
  const room = new RoomClient();
  const channel = Object.assign(new EventEmitter(), { peer: 'friend', label: 'ctrl', send() {} });
  room.attachHostGuestChannel(0, 'TEST', channel);
  channel.emit('data', { type: 'join' });
  const send = input => channel.emit('data', { type: 'input', input });
  const read = () => room.consumeRemoteInputs().get('friend');
  send({ seq: 2, shootPressSeq: 1, shootHeld: false, sprintHeld: true });
  send({ seq: 1, shootJustPressed: true, shootHeld: true });
  const tap = read();
  assert.ok(tap.shootJustPressed && !tap.shootHeld && tap.sprintHeld && !tap.primaryJustPressed);
  send({ seq: 3, shootPressSeq: 1 });
  assert.equal(read().shootJustPressed, false);
});

test('the selection band shows stamina without an extra arc, glow plane or bloom', async () => {
  const { Group, NormalBlending } = await import('three');
  const { PlayerIndicator, INDICATOR_STYLES } = await import('../src/render/playerIndicator.ts');
  const { player } = setup();
  for (const role of ['brawler', 'striker']) {
    const ring = new PlayerIndicator(new Group(), 0, role);
    for (const { id } of INDICATOR_STYLES) {
      const draw = (stamina, exhaustTimer, tint) =>
        ring.update(dt, { ...player, stamina, exhaustTimer }, true, id, tint);
      draw(1, 0);
      assert.equal(ring.bandMat.color.getHex(), 0x3bc4ff);
      assert.equal(ring.stamina.value, 1);
      const visible = [];
      ring.root.traverseVisible(obj => { if (obj.isMesh) visible.push(obj); });
      assert.equal(visible.length, { fat: 2, chevron: 4, pulse: 3, reticle: 9 }[id]);
      assert.ok(visible.some(m => m.material === ring.bandMat && m.material.colorNode));
      for (const mat of ring.ownedMaterials) {
        assert.equal(mat.blending, NormalBlending);
        assert.deepEqual(mat.mrtNode.get('emissive').value.toArray(), [0, 0, 0]);
      }
      draw(0.5, 0, 0xffd84d);
      assert.equal(ring.stamina.value, 0.5);
      assert.equal(ring.bandMat.color.getHex(), 0xffd84d);
      draw(0.2, 0);
      assert.equal(ring.bandMat.color.getHex(), 0xffb632);
      draw(0, 2);
      assert.equal(ring.stamina.value, 0);
      assert.ok(ring.spentColor.value.r > ring.spentColor.value.b);
      assert.ok(ring.coreMat.opacity > 0.9);
      draw(0.12, 1);
      assert.equal(ring.stamina.value, 0.12);
      draw(1, 0);
      assert.equal(ring.bandMat.color.getHex(), 0x3bc4ff);
    }
    ring.dispose();
  }
});

test('active rings follow local control and retain stamina when switching looks', async () => {
  const { Group } = await import('three');
  const { PlayerIndicator } = await import('../src/render/playerIndicator.ts');
  const { player } = setup();
  for (const role of ['brawler', 'striker']) {
    const ring = new PlayerIndicator(new Group(), 0, role);
    const draw = local => ring.update(dt, { ...player, stamina: 0.62 }, local, 'chevron');
    const slim = ring.bandMesh.geometry;
    const width = mesh => Math.round((mesh.geometry.parameters.outerRadius - mesh.geometry.parameters.innerRadius) * 100);
    draw(false);
    assert.ok(ring.root.visible && ring.unselectedRing.visible);
    assert.equal(width(ring.unselectedRing), 6);
    draw(true);
    assert.ok(ring.root.visible && ring.selectedGroup.visible);
    assert.equal(width(ring.bandMesh), 18);
    ring.setDisplay('all', false);
    assert.equal(width(ring.bandMesh), 27);
    assert.equal(width(ring.unselectedRing), 7);
    const resources = ring.ownedGeometries.length;
    ring.setDisplay('active');
    draw(false);
    assert.equal(ring.root.visible, false);
    draw(true);
    assert.equal(ring.root.visible, true);
    assert.equal(ring.stamina.value, 0.62);
    assert.equal(ring.bandMesh.geometry, slim);
    ring.setDisplay('off');
    draw(true);
    assert.equal(ring.root.visible, false);
    ring.setDisplay('all');
    draw(false);
    assert.ok(ring.root.visible && ring.unselectedRing.visible);
    assert.equal(ring.bandMesh.geometry, slim);
    assert.equal(ring.ownedGeometries.length, resources);
    ring.dispose();
  }
});

test('a co-op restart gives one player the ball and the other a separate teammate', () => {
  const { sim } = setup();
  sim.addHuman('local2', 0);
  sim.startNewMatch();
  sim.nextKickoffTeam = 0;
  sim.kickoffPause = dt;
  const snap = sim.step(dt, new Map([
    ['local', { ...idle, moveX: 1, sprintHeld: true }],
    ['local2', { ...idle, moveX: -1 }],
  ]));
  const carrier = snap.players[snap.ball.carrierId];
  const teammate = snap.players.find(p => p.controlledBy === 'local2');
  assert.equal(carrier.controlledBy, 'local');
  assert.ok(carrier.isSprinting && carrier.vx > 0);
  assert.ok(teammate && !teammate.isSprinting && teammate.vx < 0);
});
