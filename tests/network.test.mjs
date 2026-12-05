import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createNetwork } from '../public/network.js';

const content = JSON.parse(await readFile(new URL('../data/content.json', import.meta.url), 'utf8'));

class EventTarget {
  listeners = new Map();

  on(name, callback) {
    const callbacks = this.listeners.get(name) ?? new Set();
    callbacks.add(callback);
    this.listeners.set(name, callbacks);
    return this;
  }

  once(name, callback) {
    const wrapped = (...args) => {
      this.listeners.get(name)?.delete(wrapped);
      callback(...args);
    };
    return this.on(name, wrapped);
  }

  emit(name, ...args) {
    for (const callback of [...(this.listeners.get(name) ?? [])]) callback(...args);
  }
}

class FakeConnection extends EventTarget {
  static all = [];
  static sent = [];
  open = false;
  closed = false;

  constructor(metadata, reliable, peer) {
    super();
    this.metadata = metadata;
    this.reliable = reliable;
    this.peer = peer;
    FakeConnection.all.push(this);
  }

  send(message) {
    if (!this.open || !this.other?.open) throw new Error('DataChannel is not open');
    const payload = JSON.parse(JSON.stringify(message));
    FakeConnection.sent.push({ channel: this.metadata.channel, message: payload, peer: this.peer });
    queueMicrotask(() => this.other.emit('data', payload));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    this.emit('close');
    if (!this.other?.closed) {
      this.other.closed = true;
      this.other.open = false;
      this.other.emit('close');
    }
  }
}

class FakePeer extends EventTarget {
  static peers = new Map();
  static nextId = 0;
  connections = new Set();
  disconnected = false;

  constructor(id) {
    super();
    this.id = id ?? `guest-${++FakePeer.nextId}`;
    setTimeout(() => {
      if (FakePeer.peers.has(this.id)) {
        this.emit('error', Object.assign(new Error('Peer ID is already in use'), { type: 'unavailable-id' }));
        return;
      }
      FakePeer.peers.set(this.id, this);
      this.emit('open', this.id);
    }, 0);
  }

  connect(id, options) {
    const host = FakePeer.peers.get(id);
    const local = new FakeConnection(options.metadata, options.reliable, this);
    this.connections.add(local);
    if (!host) {
      setTimeout(() => local.emit('error', Object.assign(new Error('Peer unavailable'), { type: 'peer-unavailable' })), 0);
      return local;
    }
    const remote = new FakeConnection(options.metadata, options.reliable, host);
    local.other = remote;
    remote.other = local;
    host.connections.add(remote);
    queueMicrotask(() => {
      host.emit('connection', remote);
      local.open = remote.open = true;
      local.emit('open');
      remote.emit('open');
    });
    return local;
  }

  destroy() {
    for (const connection of this.connections) connection.close();
    FakePeer.peers.delete(this.id);
  }
}

async function until(check, timeout = 2500) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('Timed out waiting for a simulated peer event');
}

test('兩名玩家透過可靠控制與不可靠快照通道加入、遊玩並恢復房間', async t => {
  globalThis.sessionStorage = {
    setItem() {},
    removeItem() {},
  };
  FakePeer.peers.clear();
  FakeConnection.all = [];
  FakeConnection.sent = [];
  const hostStates = [];
  const guestStates = [];
  const host = createNetwork({ content, PeerConstructor: FakePeer, onState: state => hostStates.push(state) });
  let guest;
  let recovered;
  t.after(() => {
    recovered?.close();
    guest?.close();
    host.close();
    delete globalThis.sessionStorage;
  });

  host.setRates({ inputHz: 40, snapshotHz: 20 });
  assert.deepEqual(host.getStats(), { inputRate: 40, snapshotRate: 20, tickRate: 0 });
  const hostSession = await host.createRoom('versus');
  guest = createNetwork({ content, PeerConstructor: FakePeer, onState: state => guestStates.push(state) });
  const guestSession = await guest.joinRoom(hostSession.code);

  assert.equal(guestSession.mode, 'versus');
  assert.ok(FakeConnection.all.some(connection => connection.metadata.channel === 'control' && connection.reliable));
  assert.ok(FakeConnection.all.some(connection => connection.metadata.channel === 'fast' && !connection.reliable));
  FakeConnection.sent = [];
  await host.action('start');
  await until(() => guestStates.some(state => state.phase === 'battle'));
  await new Promise(resolve => setTimeout(resolve, 450));

  const active = hostStates.at(-1);
  const guestPlayer = active.players.find(player => player.id === guestSession.playerId);
  assert.ok(active.tick >= 18 && active.tick <= 40, `expected fixed ticks near 60 Hz, received ${active.tick}`);
  const snapshots = FakeConnection.sent.filter(entry => entry.peer.id === hostSession.code.toLowerCase() && entry.channel === 'fast' &&
    entry.message.type === 'snapshot').length;
  assert.ok(snapshots >= 7 && snapshots <= 14, `expected 20 Hz snapshots, received ${snapshots} in 450 ms`);
  const startX = guestPlayer.car.x;
  guest.setRates({ inputHz: 40, snapshotHz: 20 });
  const guestAuthority = guestStates.at(-1).players.find(player => player.id === guestSession.playerId);
  guest.sendInput({ x: 1, y: 0, aim: 0, fire: false, toggle: 0 });
  assert.ok(guest.getPredictedPlayer().car.x > guestAuthority.car.x, 'local input should predict movement before host acknowledgement');
  await until(() => hostStates.at(-1).players.find(player => player.id === guestSession.playerId)?.inputAck > 0);
  await until(() => hostStates.at(-1).players.find(player => player.id === guestSession.playerId).car.x > startX);

  const fast = FakeConnection.all.find(connection =>
    connection.metadata.channel === 'fast' && connection.peer.id !== hostSession.code.toLowerCase());
  fast.close();
  const lastAck = hostStates.at(-1).players.find(player => player.id === guestSession.playerId).inputAck;
  guest.sendInput({ x: 0, y: 1, aim: 0, fire: false, toggle: 0 });
  await until(() => guestStates.at(-1).players.find(player => player.id === guestSession.playerId).inputAck > lastAck);
  assert.deepEqual(await guest.action('resume'), { code: hostSession.code, mode: 'versus' });

  guest.close();
  guest = null;
  await until(() => hostStates.at(-1).players.find(player => player.id === guestSession.playerId)?.connected === false);
  recovered = createNetwork({ content, PeerConstructor: FakePeer, onState: state => guestStates.push(state) });
  const restoredSession = await recovered.joinRoom(hostSession.code, guestSession);
  assert.equal(restoredSession.playerId, guestSession.playerId);
  await until(() => guestStates.at(-1)?.phase === 'battle' &&
    guestStates.at(-1).players.find(player => player.id === guestSession.playerId)?.connected);
});
