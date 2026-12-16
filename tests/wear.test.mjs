import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { uniform } from 'three/tsl';
import { CourtWear, WEAR_DEFAULTS } from '../src/render/courtWear.ts';
import { DeckFloor } from '../src/render/deckFloor.ts';
import { STEEL_DEFAULTS } from '../src/render/arenaDefaults.ts';

const digest = map => createHash('sha256').update(map.image.data).digest('hex');

test('opacity controls update uniforms without regenerating either texture', async () => {
  const wear = new CourtWear();
  const version = wear.court.map.version;
  const wallVersion = wear.wall.map.version;
  for (const key of ['boots', 'slides', 'paint', 'polish', 'boards', 'opacity']) {
    wear.set(key, 0);
    assert.equal(wear.layer[key].value, 0);
    wear.set(key, WEAR_DEFAULTS[key]);
    assert.equal(wear.layer[key].value, WEAR_DEFAULTS[key]);
  }
  await delay(130);
  assert.equal(wear.court.map.version, version);
  assert.equal(wear.wall.map.version, wallVersion);
});

test('a layout can be reproduced and density zero clears all layers', async () => {
  const wear = new CourtWear();
  const maps = [wear.court.map, wear.wall.map];
  const original = maps.map(digest);
  const start = maps[0].version;
  wear.set('seed', 34);
  wear.set('seed', 35);
  await delay(130);
  assert.equal(maps[0].version, start + 1);
  maps.forEach((map, i) => assert.notEqual(digest(map), original[i]));
  wear.set('density', 0);
  await delay(130);
  for (const map of maps) assert.ok(!map.image.data.some(Boolean));
  wear.set('seed', WEAR_DEFAULTS.seed);
  wear.set('density', WEAR_DEFAULTS.density);
  await delay(130);
  assert.deepEqual(maps.map(digest), original);
  wear.set('size', 1.5);
  await delay(130);
  maps.forEach((map, i) => assert.notEqual(digest(map), original[i]));
});

test('switching finishes keeps reflection settings and adds no decal meshes', () => {
  const deck = new DeckFloor({
    bevel: uniform(STEEL_DEFAULTS.bevel),
    roughScale: uniform(STEEL_DEFAULTS.roughScale),
  }, new CourtWear());
  assert.equal(deck.group.children[0].material.specularIntensity, STEEL_DEFAULTS.reflection);
  deck.setReflection(0.42);
  for (const style of ['vinyl', 'neo']) {
    deck.setStyle(style);
    assert.equal(deck.group.children.length, 1);
    assert.equal(deck.group.children[0].material.specularIntensity, 0.42);
  }
});
