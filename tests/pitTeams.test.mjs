import test from 'node:test';
import assert from 'node:assert/strict';
import { Pit, defaults, neutral, W, D, STEP } from '../src/pit/sim.ts';

function run(pit, ticks) {
  for (let i = 0; i < ticks; i++) pit.tick(neutral);
}

test('the Runner can finish a Heavy throw for one shared point', () => {
  const pit = new Pit({ ...defaults }, true);
  pit.tick({ ...neutral, ...pit.action(true, false) });
  run(pit, 92);
  assert.deepEqual(pit.score, [1, 0]);
  assert.ok(pit.players[2].slide && pit.players[2].recovery);
  assert.ok(pit.players[3].down);
  assert.equal(pit.events.filter((e) => e.kind === 'eject').length, 1);
});

test('the thrower cannot score or cancel their own stun after the ball changes hands', () => {
  const pit = new Pit({ ...defaults, bot: 0 }, true);
  const [you, target, runner] = pit.players;
  Object.assign(target, { x: you.x + 1.4, z: you.z });
  Object.assign(pit.ball, { owner: -1, shooter: you.id, live: true, x: target.x - 0.5, z: target.z, vx: 20 });
  run(pit, 1);
  assert.equal(target.stunnedBy, you.id);
  Object.assign(pit.ball, { owner: runner.id, shooter: -1 });
  assert.ok(!pit.canFinish(you, target) && pit.canFinish(runner, target));
  pit.tick({ ...neutral, x: 1, ...pit.action(true, false) });
  run(pit, 24);
  assert.ok(you.dash && !you.slide);
  assert.ok(target.stun > 0 && !target.down);
  assert.deepEqual(pit.score, [0, 0]);
  run(pit, 125);
  assert.equal(target.stunnedBy, -1);
  assert.ok(!pit.canFinish(runner, target));
});

test('a Runner stun lets the Heavy slide even after catching the rebound', () => {
  const pit = new Pit({ ...defaults, bot: 0 }, true);
  const [you, target, runner] = pit.players;
  Object.assign(target, { x: you.x + 1.4, z: you.z });
  Object.assign(pit.ball, {
    owner: -1,
    shooter: runner.id,
    live: true,
    x: target.x - 0.5,
    z: target.z,
    vx: 22,
  });
  run(pit, 1);
  Object.assign(pit.ball, { owner: you.id, shooter: -1 });
  pit.tick({ ...neutral, ...pit.action(true, false) });
  run(pit, 20);
  assert.ok(you.slide && target.down);
  assert.deepEqual(pit.score, [1, 0]);
});

function saveAttempt(x, z) {
  const pit = new Pit({ ...defaults }, true);
  const [you, enemy, mate, other] = pit.players;
  Object.assign(you, { x: -3, z: 0, stun: 1, stunLength: 1, stunnedBy: other.id });
  Object.assign(enemy, { x: 2.5, z: 0 });
  Object.assign(mate, { x, z });
  Object.assign(other, { down: 1.5, downLength: 1.5, immunity: 1.7 });
  Object.assign(pit.ball, { x: 5, z: 2, owner: -1 });
  return pit;
}

test('a covering Runner reacts to an incoming slide and intercepts before contact', () => {
  const pit = saveAttempt(-1, -2);
  run(pit, 18);
  const [you, enemy, mate] = pit.players;
  assert.ok(enemy.slide && enemy.dash && !mate.dash);
  run(pit, 20);
  assert.ok(pit.events.some((e) => e.kind === 'save'));
  assert.ok(enemy.down && mate.recovery && !you.down);
  assert.deepEqual(pit.score, [0, 0]);
});

test('the same slide scores if the defender is out of reach', () => {
  const pit = saveAttempt(-6, 3);
  run(pit, 65);
  assert.deepEqual(pit.score, [0, 1]);
  assert.ok(pit.players[0].down && !pit.events.some((e) => e.kind === 'save'));
});

test('teammates cannot tackle or stun each other', () => {
  const pit = new Pit({ ...defaults, bot: 0 }, true);
  const [you, , mate] = pit.players;
  Object.assign(mate, { x: you.x + 1.4, z: you.z });
  pit.ball.owner = 2;
  pit.tick({ ...neutral, x: 1, smash: true });
  assert.ok(!mate.down && pit.ball.owner === 2);
  Object.assign(pit.ball, { owner: -1, shooter: 0, x: mate.x - 0.4, z: mate.z, vx: 18, live: true });
  run(pit, 1);
  assert.ok(!mate.stun && pit.ball.live);
});

test('a score ejects a teammate’s caught rebound from their actual position and cancels their throw', () => {
  const pit = new Pit({ ...defaults, bot: 0 }, true);
  const [you, enemy, mate] = pit.players;
  Object.assign(enemy, { x: you.x + 1.4, z: you.z, stun: 0.6, stunLength: 1, stunnedBy: mate.id });
  pit.ball.owner = mate.id;
  mate.charge = 0.2;
  pit.tick({ ...neutral, ...pit.action(true, false) });
  assert.deepEqual(pit.score, [1, 0]);
  assert.equal(pit.ball.owner, -1);
  assert.ok(!mate.charge && !mate.wind);
  assert.equal(pit.events.find((e) => e.kind === 'eject').x, mate.x);
});

test('a minute of 2v2 with bank shots and standard rules keeps one ball and two team scores', () => {
  for (const requireBank of [true, false]) {
    const pit = new Pit({ ...defaults, requireBank }, true);
    for (let i = 0; i < 60 / STEP; i++) {
      pit.tick({
        ...neutral,
        x: Math.sin(i * 0.019),
        z: Math.cos(i * 0.018),
        sprint: true,
        ...pit.action(i % 87 === 0, i % 87 < 23),
      });
      for (const p of [...pit.players, pit.ball]) assert.ok(Math.abs(p.x) <= W && Math.abs(p.z) <= D);
      assert.ok(pit.ball.owner >= -1 && pit.ball.owner < 4);
      if (pit.ball.owner >= 0) assert.ok(!pit.ball.live && !pit.ball.scramble);
    }
    assert.equal(pit.score.length, 2);
    assert.ok(pit.score[0] + pit.score[1] > 0);
    assert.equal(pit.score[0] + pit.score[1], pit.events.filter((e) => e.kind === 'eject').length);
  }
});
