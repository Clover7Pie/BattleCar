import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createRooms, GameError } from '../rooms.mjs';
import { predictPlayerMovement } from '../arena.mjs';

const content = JSON.parse(await readFile(new URL('../data/content.json', import.meta.url), 'utf8'));

test('房主權威模擬以輸入序號確認並拒絕重複輸入', () => {
  let now = 0;
  const rooms = createRooms(content, () => now, { snapshotInterval: 1 / 20 });
  const host = rooms.create('versus', 'ABC234');
  const states = [];
  const guestStates = [];
  const stopHost = rooms.subscribe(host.token, state => states.push(state));
  const guest = rooms.join(host.code, 'guest-browser');
  const stopGuest = rooms.subscribe(guest.token, state => guestStates.push(state));

  rooms.action(host.token, { type: 'start' });
  const player = guestStates.at(-1).players.find(entry => entry.id === guestStates.at(-1).you.id);
  rooms.input(guest.token, { seq: 1, x: 1, y: 0, aim: 0 });
  rooms.input(guest.token, { seq: 1, x: -1, y: 0, aim: 0 });
  now += 0.05;
  rooms.update(1 / 60);

  const state = states.at(-1);
  const remote = state.players.find(entry => entry.id !== state.you.id);
  assert.equal(state.phase, 'battle');
  assert.equal(remote.inputAck, 1);
  assert.ok(remote.car.x > player.car.x);
  assert.equal(state.tick, 1);

  rooms.input(guest.token, { seq: 2, x: -1, y: 0, aim: 0 });
  now += 0.05;
  rooms.update(1 / 60);
  assert.equal(states.at(-1).players.find(entry => entry.id === remote.id).inputAck, 2);

  stopGuest();
  stopHost();
});

test('同步頻率有明確界限，斷線玩家可在期限內恢復同一份狀態', () => {
  let now = 0;
  const rooms = createRooms(content, () => now);
  const host = rooms.create('coop', 'DEF567');
  const stopHost = rooms.subscribe(host.token, () => {});
  const guest = rooms.join(host.code, 'recoverable-client');
  const stopGuest = rooms.subscribe(guest.token, () => {});
  const guestState = [];
  const stopAgain = rooms.subscribe(guest.token, state => guestState.push(state));
  const playerId = guestState.at(-1).you.id;

  assert.throws(() => rooms.setSnapshotRate(9), RangeError);
  rooms.setSnapshotRate(30);
  stopGuest();
  stopAgain();
  const restored = rooms.resume(host.code, 'recoverable-client');
  assert.notEqual(restored.token, guest.token);
  const stopRestored = rooms.subscribe(restored.token, state => guestState.push(state));
  assert.equal(guestState.at(-1).you.id, playerId);
  assert.equal(guestState.at(-1).players.find(player => player.id === playerId).connected, true);

  stopRestored();
  now = 46;
  assert.throws(() => rooms.resume(host.code, 'recoverable-client'), GameError);
  stopHost();
});

test('本機預測使用與權威模擬相同的碰撞移動規則', () => {
  const map = content.maps.find(entry => entry.id === content.rules.versus.map);
  const source = {
    vehicle: content.vehicles[0].id,
    car: { x: 300, y: 300, vx: 0, vy: 0, heading: 0, aim: 0, radius: content.vehicles[0].radius },
    pilot: { x: 300, y: 300, vx: 0, vy: 0, heading: 0 },
    inCar: true, downed: false, armor: 100, respawn: 0, upgrades: { speed: 0 },
  };
  const moved = predictPlayerMovement(source, { x: 1, y: 0, aim: 0 }, content, map, 1 / 30);
  assert.ok(moved.car.x > source.car.x);
  assert.equal(source.car.x, 300);
  assert.equal(predictPlayerMovement(source, { x: 1, y: 0, aim: 0 }, content, map, 1 / 30).pilot.x, 300);
});
