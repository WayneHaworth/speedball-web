import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlsFor, assignPads } from '../src/pit/input.ts';
import { Pit, STEP, defaults } from '../src/pit/sim.ts';
import { Match } from '../src/pit/match.ts';
import { atRest, Inbox, GuestFeed, snapshot } from '../src/pit/sync.ts';

test('shared keyboard splits directions, sprint and action without breaking solo arrows', () => {
  const keys = new Set(['KeyW', 'ArrowLeft', 'ShiftRight', 'Space']);
  assert.deepEqual(controlsFor(keys, 0, true), { ...atRest, z: -1, held: true });
  assert.deepEqual(controlsFor(keys, 1, true), { ...atRest, x: -1, sprint: true });
  assert.equal(controlsFor(keys, 0, false).x, -1);
  keys.delete('Space');
  keys.add('Enter');
  assert.equal(controlsFor(keys, 0, true).held, false);
  assert.equal(controlsFor(keys, 1, true).held, true);
});
test('one controller is P2 in local, two are P1 and P2, online uses only one', () => {
  const pad = { axes: [0, -1], buttons: [{}, { pressed: true }] },
    other = { axes: [1, 0], buttons: [] };
  assert.deepEqual(assignPads([pad], true), [undefined, pad]);
  assert.deepEqual(assignPads([pad, other], true), [pad, other]);
  assert.deepEqual(assignPads([pad, other], false), [pad]);
  assert.deepEqual(controlsFor(new Set(), 1, true, pad), { ...atRest, z: -1, held: true });
});
for (const side of [1, 2]) {
  const name = side === 2 ? 'co-op' : 'versus';
  test(name + ' gives two humans independent actions and keeps the two bots active', () => {
    const tune = { ...defaults, bot: 0 };
    const match = new Match('local', side, tune, false);
    const [heavy, ...others] = match.pit.players;
    const p2 = match.pit.players[side];
    const bots = others.filter((p) => p !== p2);
    assert.equal(match.pit.players.length, 4);
    match.advance(STEP, (i) => ({ ...atRest, pressed: true, held: !i }));
    assert.ok(heavy.charge && p2.dash);
    assert.ok(bots.every((p) => p.think < 0.38));
    assert.equal(tune.bot, 0);
    match.reset();
    match.pit.ball.owner = side;
    match.advance(STEP, (i) => ({ ...atRest, pressed: true, held: !!i }));
    assert.ok(match.pit.players[0].dash && match.pit.players[side].charge);
  });
  test(name + ' host and guest stay in sync across loss, scoring and restart', () => {
    const messages = [],
      inputs = [];
    const host = new Match('host', side, { ...defaults }, false, (m) => messages.push(structuredClone(m)));
    const guest = new Match('guest', 1, { ...defaults }, false, (m) => inputs.push(structuredClone(m)));
    const drain = (queue, to) => {
      while (queue.length) to.receive(queue.shift());
    };
    const reset = () => {
      host.reset();
      drain(messages, guest);
      drain(inputs, host);
      host.advance(2 * STEP, () => atRest);
      drain(messages, guest);
    };
    reset();
    assert.equal(guest.side, side);
    const x = guest.pit.players[side].x;
    guest.advance(2 * STEP, () => ({ ...atRest, x: 1 }));
    assert.ok(guest.pit.players[side].x > x);
    assert.equal(host.pit.players[side].x, x);
    inputs.shift();
    guest.advance(2 * STEP, () => ({ ...atRest, x: 1 }));
    drain(inputs, host);
    host.advance(2 * STEP, () => atRest);
    assert.ok(host.pit.players[side].x > x);
    const stale = messages.shift();
    host.pit.score[1] = 3;
    host.advance(2 * STEP, () => atRest);
    drain(messages, guest);
    guest.receive(stale);
    assert.deepEqual(guest.pit.score, [0, 3]);
    assert.deepEqual(guest.pit.players[side], host.pit.players[side]);
    reset();
    guest.receive(stale);
    assert.deepEqual(guest.pit.score, [0, 0]);
    assert.equal(guest.pit.time, 0);
  });
}

test('a dropped press is recovered once, late inputs are ignored, stale movement expires', () => {
  const box = new Inbox();
  const packet = { ...atRest, type: 'input', epoch: 1, taps: 1, x: 8, seq: 3 };
  box.accept(packet);
  box.accept({ ...packet, seq: 2, taps: 0 });
  assert.deepEqual(box.consume(), { ...atRest, x: 1, pressed: true });
  box.accept({ ...packet, seq: 4 });
  assert.equal(box.consume().pressed, false);
  for (let i = 0; i < 31; i++) box.consume();
  assert.deepEqual(box.consume(), atRest);
});
test('replay keeps confirmed impacts and only predicts the guest, never score or hits', () => {
  const feed = new GuestFeed(1, 1),
    world = new Pit(undefined, true, 1);
  feed.receive(structuredClone(snapshot(world, 1, 1, 0)));
  feed.pit.events.push({ kind: 'strike' });
  feed.step({ ...atRest, pressed: true });
  feed.receive(structuredClone(snapshot(world, 1, 2, 0)));
  assert.ok(feed.pit.players[1].dash > 0);
  assert.deepEqual(feed.pit.events, [{ kind: 'strike' }]);
  for (let i = 0; i < 25; i++) feed.step(atRest);
  assert.deepEqual(feed.pit.players[0], world.players[0]);
  assert.deepEqual(feed.pit.score, [0, 0]);
  assert.equal(feed.pit.ball.owner, 0);
});
