import test from 'node:test';
import assert from 'node:assert/strict';
import { Pit, W, D, STEP, neutral, defaults } from '../src/pit/sim.ts';

function advance(pit, ticks, command = {}) {
  for (let i = 0; i < ticks; i++) pit.tick({ ...neutral, ...command });
}

test('two taps on the same button throw then score with a buffered slide', () => {
  const p = new Pit();
  for (let i = 0; i < 160; i++) {
    p.tick({ ...neutral, ...p.action(i === 0 || i === 20, false) });
  }
  assert.deepEqual(p.score, [1, 0]);
});

test('holding through release does not auto-tackle or rethrow and stars override possession', () => {
  const p = new Pit();
  for (let i = 0; i < 160; i++) {
    p.tick({ ...neutral, ...p.action(i === 0, true) });
  }
  assert.equal(p.ball.owner, 0);
  assert.ok(p.players[1].stun > 0);
  assert.ok(!p.players[0].charge);
  assert.equal(p.events.filter((e) => e.kind === 'rush' || e.kind === 'launch').length, 1);
  p.action(false, false);
  p.tick({ ...neutral, ...p.action(true, true) });
  assert.ok(p.players[0].slide);
});

test('a press without possession tackles, and picking up the ball does not start a throw', () => {
  const p = new Pit();
  p.ball.owner = 1;
  assert.deepEqual(p.action(true, true), { smash: true, throw: false });
  p.ball.owner = 0;
  assert.deepEqual(p.action(false, true), { smash: false, throw: false });
});

function rush(sprint) {
  const pit = new Pit();
  if (sprint) advance(pit, 26, { x: 1, sprint: true });
  advance(pit, 1, { smash: true });
  advance(pit, 115);
  return pit;
}

test('opening tackle keeps possession and has a distinct wall impact. A run-up hits harder', () => {
  const fromRest = rush(false),
    running = rush(true);
  for (const pit of [fromRest, running]) {
    assert.deepEqual(
      pit.events.map((e) => e.kind),
      ['rush', 'hit', 'slam'],
    );
    assert.equal(pit.ball.owner, 0);
    assert.deepEqual(pit.score, [0, 0]);
    assert.ok(pit.players[1].down > 0 && pit.players[1].vx < 0);
  }
  for (const i of [1, 2]) assert.ok(running.events[i].strength > fromRest.events[i].strength);
});

test('a tackle strips a carrier and pauses simulation before the victim slides', () => {
  const pit = new Pit({ ...defaults, bot: 0, pause: 0.066 });
  pit.players[1].x = -1.6;
  pit.ball.owner = 1;
  advance(pit, 1, { smash: true });
  assert.equal(pit.ball.owner, -1);
  assert.ok(pit.ball.vy > 0 && pit.ball.lock > 0 && pit.freeze > 0);
  const before = pit.players[1].x;
  advance(pit, 5);
  assert.equal(pit.players[1].x, before);
  advance(pit, 10);
  assert.ok(pit.players[1].x > before);
});

test('default impacts keep the clock moving while players still stagger, recover and slam into walls', () => {
  const pit = new Pit({ ...defaults, bot: 0 });
  pit.players[1].x = -1.6;
  pit.ball.owner = 1;
  advance(pit, 1, { smash: true });
  assert.equal(pit.players[0].recovery, 0.145);
  assert.ok(pit.players[1].down);
  advance(pit, 100);
  assert.ok(pit.events.some((e) => e.kind === 'slam'));
  assert.ok(Math.abs(pit.time - 101 * STEP) < 1e-8);
  const throwing = new Pit({ ...defaults, bot: 0 });
  advance(throwing, 1, { throw: true });
  advance(throwing, 65);
  assert.ok(throwing.players[1].stun);
  assert.ok(Math.abs(throwing.time - 66 * STEP) < 1e-8);
});

test('a strip pops above head height and clears the tackle, with a bigger spill from a run-up', () => {
  function strip(vx) {
    const pit = new Pit({ ...defaults, bot: 0 });
    pit.players[0].vx = vx;
    pit.players[1].x = -1.6;
    pit.players[1].z = pit.players[0].z = 1;
    pit.ball.owner = 1;
    advance(pit, 1, { smash: true });
    while (pit.time < 0.32) advance(pit, 1);
    assert.equal(pit.ball.owner, -1);
    assert.equal(pit.ball.live, false);
    assert.ok(pit.ball.y > 2 && pit.ball.z < -1 && pit.ball.lock > 0);
    return Math.hypot(pit.ball.x + 1.6, pit.ball.z - 1);
  }
  const normal = strip(0);
  assert.ok(normal > 2.8 && strip(9) > normal);
});

function missSlide() {
  const pit = new Pit({ ...defaults, bot: 0 });
  pit.players[1].stun = pit.players[1].stunLength = 0.5;
  pit.ball.owner = -1;
  advance(pit, 1, { x: -1, smash: true });
  for (let i = 0; i < 50 && pit.players[0].dash; i++) advance(pit, 1);
  assert.ok(pit.players[0].slide);
  assert.equal(pit.players[0].recovery, 0.95);
  return pit;
}

test('a missed slide locks movement, tackles and loose ball pickups until recovery ends', () => {
  const pit = missSlide();
  const p = pit.players[0];
  const start = p.x;
  Object.assign(pit.ball, { x: start, y: 0.2, z: p.z });
  advance(pit, 1, { smash: true });
  advance(pit, 105, { x: 1, sprint: true });
  assert.equal(p.x, start);
  assert.equal(pit.ball.owner, -1);
  assert.equal(pit.events.filter((e) => e.kind === 'rush').length, 1);
  advance(pit, 12, { x: 1 });
  assert.ok(p.x > start);
  assert.equal(pit.ball.owner, 0);
});

test('a throw can punish a missed slide immediately, while a clean hit recovers quickly', () => {
  const pit = missSlide();
  Object.assign(pit.ball, { x: pit.players[0].x + 0.7, vx: -20, shooter: 1, live: true });
  advance(pit, 1);
  assert.ok(pit.players[0].stun > 0);
  const hit = new Pit();
  advance(hit, 1, { smash: true });
  for (let i = 0; i < 29 && !hit.players[1].down; i++) advance(hit, 1);
  assert.equal(hit.players[0].recovery, 0.145);
  advance(hit, 1);
  assert.equal(hit.players[0].recovery, 0.145 - STEP);
});

test('ball strikes leave a standing target vulnerable, with longer stuns from charged throws', () => {
  const shoot = (hold) => {
    const p = new Pit();
    advance(p, hold, { throw: true });
    advance(p, 95 - hold);
    const target = p.players[1];
    assert.ok(target.stun > 0 && !target.down && !target.immunity);
    assert.ok(target.x < 3);
    advance(p, 85);
    const kinds = p.events.map((e) => e.kind);
    assert.equal(kinds.filter((k) => k === 'launch').length, 1);
    assert.ok(kinds.includes('strike'));
    assert.equal(p.ball.owner, 0);
    assert.ok(!kinds.includes('slam'));
    assert.deepEqual(p.score, [0, 0]);
    return target.stunLength;
  };
  assert.ok(shoot(92) > shoot(1));
});

test('a buffered or reactive slide converts a stun into a heavy slam', () => {
  for (const [hold, press] of [
    [1, 19],
    [1, 68],
    [90, 82],
  ]) {
    const p = new Pit();
    let slid = false;
    for (let i = 0; i < 190; i++) {
      p.tick({ ...neutral, throw: i < hold, smash: i === press });
      slid ||= p.players[0].slide;
    }
    assert.ok(slid);
    assert.deepEqual(p.score, [1, 0]);
    assert.deepEqual(
      p.events.filter((e) => ['strike', 'hit', 'slam'].includes(e.kind)).map((e) => e.kind),
      ['strike', 'hit', 'slam'],
    );
    const target = p.players[1];
    assert.ok(target.down > 0 && target.wrecked && !target.stun);
  }
});

test('carriers are launched harder and stay down longer than a normal tackle victim', () => {
  function impact(owner) {
    const p = new Pit({ ...defaults, bot: 0 });
    p.players[1].x = -1.6;
    p.ball.owner = owner;
    advance(p, 1, { smash: true });
    return p.players[1];
  }
  const normal = impact(0),
    heavy = impact(1);
  assert.ok(heavy.vx > normal.vx * 1.5 && heavy.down > normal.down + 0.5);
});

test('a stunned player cannot tackle or collect the rebound and recovers without a follow-up', () => {
  const p = new Pit({ ...defaults, bot: 0 });
  Object.assign(p.ball, { owner: -1, shooter: 1, live: true, x: -2.3, vx: -20 });
  advance(p, 1);
  assert.ok(p.players[0].stun > 0);
  Object.assign(p.ball, { x: -3.3, vx: 0, vy: 0, lock: 0 });
  advance(p, 40, { smash: true });
  assert.equal(p.ball.owner, -1);
  assert.ok(!p.players[0].dash && !p.events.some((e) => e.kind === 'rush'));
  advance(p, 150);
  assert.equal(p.players[0].stun, 0);
  assert.equal(p.ball.owner, 0);
});

test('at equal impact speed a bank extends stun by half without changing the hit', () => {
  function strike(banked) {
    const p = new Pit({ ...defaults, bot: 0 });
    Object.assign(p.ball, { owner: -1, shooter: 0, live: true, x: 2.3, vx: 20, banked });
    advance(p, 1);
    return p;
  }
  const direct = strike(false);
  const bank = strike(true);
  assert.ok(direct.players[1].stun > 0);
  assert.equal(bank.players[1].stun, direct.players[1].stun * 1.5);
  assert.equal(bank.players[1].vx, direct.players[1].vx);
  assert.equal(bank.freeze, direct.freeze);
  assert.deepEqual(bank.score, direct.score);
  assert.equal(bank.ball.vx, direct.ball.vx);
});

test('bank-only rules turn even point-blank direct throws into catches and reset on release', () => {
  const pit = new Pit({ ...defaults, bot: 0, requireBank: true });
  pit.ball.banked = true;
  pit.players[1].x = -1.5;
  advance(pit, 1, { throw: true });
  advance(pit, 18);
  assert.equal(pit.ball.owner, 1);
  assert.equal(pit.players[1].stun, 0);
  assert.deepEqual(
    pit.events.map((e) => e.kind),
    ['launch', 'catch'],
  );
});

test('a floor bounce alone cannot arm a bank shot', () => {
  const pit = new Pit({ ...defaults, bot: 0, requireBank: true });
  Object.assign(pit.ball, { owner: -1, shooter: 0, live: true, x: 1.8, y: 0.21, vy: -4, vx: 20 });
  advance(pit, 5);
  assert.equal(pit.ball.owner, 1);
  assert.equal(pit.players[1].stun, 0);
});

test('the bot can score off the boards with bank-only rules', () => {
  const pit = new Pit({ ...defaults, requireBank: true });
  pit.ball.owner = 1;
  advance(pit, 220);
  assert.deepEqual(
    pit.events.slice(0, 3).map((e) => e.kind),
    ['launch', 'bounce', 'strike'],
  );
  assert.deepEqual(pit.score, [0, 1]);
});

test('a live bank shot can still stun a player with bank-only rules', () => {
  const pit = new Pit({ ...defaults, bot: 0, requireBank: true });
  pit.players[0].x = -4;
  pit.players[1].x = 4.6;
  advance(pit, 60, { x: 1, z: -1, throw: true });
  advance(pit, 100);
  const kinds = pit.events.map((e) => e.kind);
  assert.equal(kinds[1], 'bounce');
  assert.ok(kinds.includes('strike'));
});

test('the bot strips the carrier, recovers the ball and scores by sliding into the stun', () => {
  const p = new Pit();
  advance(p, 160);
  assert.equal(p.ball.owner, -1);
  assert.deepEqual(p.score, [0, 0]);
  advance(p, 440);
  const log = p.events.map((e) => e.kind).filter((k) => k !== 'bounce' && k !== 'slam');
  assert.deepEqual(log.slice(0, 8), ['rush', 'hit', 'catch', 'launch', 'strike', 'rush', 'eject', 'hit']);
  assert.deepEqual(p.score, [0, 1]);
  assert.deepEqual(new Pit(p.tune).score, [0, 0]);
});

test('scoring ejects a held or loose ball and keeps it neutral until both players are up', () => {
  for (const owner of [0, -1]) {
    const pit = new Pit({ ...defaults, bot: 0 });
    const [scorer, victim] = pit.players;
    victim.x = -1.6;
    victim.stun = victim.stunLength = 0.8;
    Object.assign(pit.ball, { owner, x: 4, z: 1 });
    advance(pit, 1, { smash: true });
    const b = pit.ball;
    assert.deepEqual(pit.score, [1, 0]);
    assert.equal(b.owner, -1);
    assert.ok(!b.live && b.scramble && b.x * b.vx < 0);
    assert.equal(scorer.recovery, 0.8);
    assert.equal(pit.events.find((e) => e.kind === 'eject').x, owner === 0 ? scorer.x : 4);
    advance(pit, 150);
    assert.ok(!scorer.recovery && victim.down && b.scramble);
    assert.ok(pit.events.some((e) => e.kind === 'bounce'));
    Object.assign(b, { x: scorer.x, z: scorer.z, y: 0.2, vx: 0, vy: 0, vz: 0 });
    advance(pit, 1);
    assert.equal(b.owner, -1);
    advance(pit, 100);
    assert.ok(!b.scramble && !victim.down);
    assert.equal(b.owner, 0);
  }
});

test('the player who conceded can beat the bot to the rebound without a restart', () => {
  const pit = new Pit();
  for (let i = 0; i < 750; i++) {
    const [you] = pit.players;
    const b = pit.ball;
    pit.tick(pit.score[1] ? { ...neutral, x: b.x - you.x, z: b.z - you.z, sprint: true } : neutral);
    if (pit.score[1] && b.owner >= 0) break;
  }
  assert.deepEqual(pit.score, [0, 1]);
  assert.equal(pit.ball.owner, 0);
});

test('a slide that lands after stun expires earns no points', () => {
  const p = new Pit({ ...defaults, bot: 0 });
  p.players[1].x = 0;
  p.players[1].stun = p.players[1].stunLength = 0.04;
  advance(p, 1, { smash: true });
  assert.ok(p.players[0].slide);
  advance(p, 45);
  assert.ok(p.players[1].down > 0);
  assert.deepEqual(p.score, [0, 0]);
});

test('30 seconds of continuous pressure keeps the ball and both fighters in bounds', () => {
  const p = new Pit();
  for (let i = 0; i < 30 / STEP; i++) {
    p.tick({
      x: Math.sin(i * 0.012),
      z: Math.cos(i * 0.018),
      smash: i % 105 === 0,
      throw: i % 120 > 60,
      sprint: true,
    });
    for (const obj of [...p.players, p.ball]) {
      assert.ok(Math.abs(obj.x) <= W && Math.abs(obj.z) <= D);
    }
    assert.ok(p.ball.y >= 0.2);
  }
});
