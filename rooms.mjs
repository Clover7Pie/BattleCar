import { advanceBattle, awardUpgrade, dropPickup, makeBattle, makeEnemies, placePlayer } from './arena.mjs';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ROOM_COUNT = 80;
const RESUME_SECONDS = 45;
const PUBLIC_ROLES = ['versus', 'solo', 'coop'];
const EMPTY_INPUT = { x: 0, y: 0, aim: 0, fire: false, repair: false, rescue: false };

function randomInt(maximum) {
  const value = new Uint32Array(1);
  globalThis.crypto.getRandomValues(value);
  return Math.floor(value[0] / 0x100000000 * maximum);
}

function randomId() {
  return globalThis.crypto.randomUUID();
}

function makeRoomCode() {
  return Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

export class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function chooseOptions(upgrades, count) {
  const pool = [...upgrades];
  return Array.from({ length: Math.min(count, pool.length) }, () => pool.splice(randomInt(pool.length), 1)[0]);
}

function privateData(player, now) {
  return {
    id: player.id,
    armor: Math.ceil(player.armor ?? 0), armorMax: player.armorMax ?? 0,
    health: Math.ceil(player.health ?? 0), healthMax: player.healthMax ?? 0,
    notice: player.notice?.until > now ? player.notice.text : '',
    upgrades: player.options ?? [], picked: player.picked ?? null,
    toggle: player.toggleId,
  };
}

function snapshot(room, now) {
  const { battle, content } = room;
  const players = room.players.map(player => ({
    id: player.id, name: player.name, vehicle: player.vehicle, weapon: player.weapon, connected: player.connected,
    car: player.car, pilot: player.pilot, inCar: player.inCar, downed: player.downed, action: player.action,
    score: player.score ?? 0, armor: Math.ceil(player.armor ?? 0), armorMax: player.armorMax ?? 0,
    respawn: Math.max(0, (player.respawnAt ?? 0) - now), shield: player.guardUntil > now,
    inputAck: player.lastInputSequence ?? 0,
    upgrades: player.upgrades ?? null,
    picked: Boolean(player.picked),
  }));
  const act = content.acts[room.actIndex];
  const tower = room.mode === 'versus' || !act ? null : {
    act: room.actIndex + 1, acts: content.acts.length, stage: room.stageIndex + 1,
    stages: act.stages.length, actName: act.name, intro: act.intro, choices: room.phase === 'route'
      ? act.stages[room.stageIndex].map(id => content.encounters.find(encounter => encounter.id === id)) : [],
    encounter: room.encounter?.name, enemyCount: battle?.enemies.length ?? 0,
  };
  return structuredClone({
    code: room.code, mode: room.mode, phase: room.phase, host: room.host, tick: room.tick,
    players, tower, result: room.result, serial: room.serial,
    time: battle?.endsAt ? Math.max(0, battle.endsAt - now) : 0,
    map: battle?.map ?? content.maps.find(map => map.id === content.rules.versus.map),
    enemies: battle?.enemies ?? [], pickups: battle?.pickups ?? [], bullets: battle?.bullets ?? [], events: battle?.events ?? [],
  });
}

export function createRooms(content, clock = () => performance.now() / 1000, options = {}) {
  const rooms = new Map();
  const sessions = new Map();
  let snapshotInterval = options.snapshotInterval ?? 1 / 25;

  function addPlayer(room, clientId = randomId()) {
    const token = randomId();
    let slot = 1;
    while (room.players.some(player => player.slot === slot)) slot++;
    const player = { id: randomId(), clientId, token, slot, name: `車手 ${slot}`, vehicle: content.vehicles[0].id,
      weapon: content.weapons[0].id, connected: false, listeners: new Set(), offlineAt: clock(),
      lastInput: -Infinity, lastInputSequence: 0, toggleId: 0 };
    room.players.push(player);
    room.host ??= player.id;
    sessions.set(token, { room, player });
    broadcast(room);
    return { token, code: room.code, mode: room.mode };
  }

  function create(mode, requestedCode) {
    if (!PUBLIC_ROLES.includes(mode)) throw new GameError('請選擇遊戲模式');
    if (rooms.size >= MAX_ROOM_COUNT) throw new GameError('房間已滿，請稍後再試', 503);
    let code = requestedCode;
    if (code !== undefined && !new RegExp(`^[${ALPHABET}]{6}$`).test(code)) throw new GameError('房間邀請碼格式有誤');
    if (code && rooms.has(code)) throw new GameError('房間邀請碼已被使用', 409);
    while (!code || rooms.has(code)) code = makeRoomCode();
    const room = { code, mode, content, players: [], host: null, phase: 'lobby', actIndex: 0,
      stageIndex: 0, serial: 0, tick: 0 };
    rooms.set(code, room);
    return addPlayer(room);
  }

  function join(code, clientId = randomId()) {
    const room = rooms.get(String(code).trim().toUpperCase());
    if (!room || room.mode === 'solo') throw new GameError('找不到這個好友房間', 404);
    if (room.phase !== 'lobby') throw new GameError('遊戲已開始，請等房主回到車庫', 409);
    if (room.players.length >= 4) throw new GameError('這個房間已有 4 名車手', 409);
    if (room.players.some(player => player.clientId === clientId && player.connected)) {
      throw new GameError('這名玩家已在房間中', 409);
    }
    return addPlayer(room, clientId);
  }

  function resume(code, clientId) {
    const room = rooms.get(String(code).trim().toUpperCase());
    const player = room?.players.find(entry => entry.clientId === clientId && !entry.connected);
    if (!player || clock() - player.offlineAt > RESUME_SECONDS) {
      throw new GameError('無法恢復房間連線，請重新加入', 409);
    }
    sessions.delete(player.token);
    player.token = randomId();
    sessions.set(player.token, { room, player });
    return { token: player.token, code: room.code, mode: room.mode };
  }

  function authenticate(token) {
    const entry = sessions.get(token);
    if (!entry) throw new GameError('房間連線已失效，請重新加入', 401);
    return entry;
  }

  function broadcast(room) {
    const now = clock();
    room.lastBroadcast = now;
    const state = snapshot(room, now);
    for (const player of room.players) {
      if (!player.connected) continue;
      const personalState = { ...state, you: privateData(player, now) };
      for (const listener of player.listeners) listener(personalState);
    }
  }

  function subscribe(token, listener, onClose = () => {}) {
    const { room, player } = authenticate(token);
    player.listeners.add(listener);
    player.connected = true;
    player.offlineAt = null;
    let subscribed = true;
    const unsubscribe = () => {
      if (!subscribed) return;
      subscribed = false;
      player.listeners.delete(listener);
      if (player.listeners.size) return;
      player.connected = false;
      player.offlineAt = clock();
      player.action = null;
      player.input = EMPTY_INPUT;
      player.toggle = false;
      player.lastInput = -Infinity;
      if (room.host === player.id) room.host = room.players.find(other => other.connected)?.id ?? player.id;
      broadcast(room);
      onClose();
    };
    broadcast(room);
    return unsubscribe;
  }

  function remove(room, player) {
    player.listeners.clear();
    player.connected = false;
    sessions.delete(player.token);
    room.players = room.players.filter(other => other !== player);
    if (room.host === player.id) room.host = room.players.find(other => other.connected)?.id ?? room.players[0]?.id;
    if (!room.players.length) rooms.delete(room.code);
  }

  function pickRoute(room, id) {
    const act = content.acts[room.actIndex];
    if (!act.stages[room.stageIndex].includes(id)) throw new GameError('請從目前的路線選項中選擇');
    const encounter = content.encounters.find(entry => entry.id === id);
    const map = content.maps.find(entry => entry.id === encounter.map);
    const now = clock();
    const battle = makeBattle(map, 'tower', now, content.rules.tower);
    battle.enemies = makeEnemies(encounter, act, room.players.filter(player => player.connected).length, map, content);
    if (encounter.bonusItem) dropPickup(battle, content.items.find(item => item.id === encounter.bonusItem), map.pickups[0]);
    const first = room.actIndex === 0 && room.stageIndex === 0;
    room.players.forEach((player, index) => placePlayer(player, map.spawns[index], content, first));
    room.encounter = encounter;
    room.battle = battle;
    room.serial++;
    room.phase = 'battle';
  }

  function start(room) {
    if (room.phase !== 'lobby') throw new GameError('這場遊戲已經開始', 409);
    const minimum = room.mode === 'solo' ? 1 : 2;
    if (room.players.filter(player => player.connected).length < minimum) throw new GameError('請等隊友完成連線');
    room.players.filter(player => !player.connected).forEach(player => remove(room, player));
    room.actIndex = 0;
    room.stageIndex = 0;
    room.result = null;
    if (room.mode !== 'versus') {
      const firstEncounter = content.encounters.find(entry => entry.id === content.acts[0].stages[0][0]);
      const initialMap = content.maps.find(entry => entry.id === firstEncounter.map);
      room.players.forEach((player, index) => placePlayer(player, initialMap.spawns[index], content, true));
      room.phase = 'route';
      return;
    }
    const rules = content.rules.versus;
    const map = content.maps.find(entry => entry.id === rules.map);
    room.battle = makeBattle(map, 'versus', clock(), rules);
    room.players.forEach((player, index) => placePlayer(player, map.spawns[index], content, true));
    room.serial++;
    room.phase = 'battle';
  }

  function completeUpgrade(room) {
    if (room.players.some(player => player.connected && !player.picked)) return;
    const act = content.acts[room.actIndex];
    if (++room.stageIndex >= act.stages.length) {
      room.stageIndex = 0;
      room.actIndex++;
    }
    room.phase = 'route';
    room.battle = null;
    room.encounter = null;
  }

  function action(token, data) {
    const { room, player } = authenticate(token);
    const { type } = data;
    if (type === 'resume') return { code: room.code, mode: room.mode };
    if (type === 'leave') {
      remove(room, player);
      broadcast(room);
      return {};
    }
    if (type === 'loadout' && room.phase === 'lobby') {
      const name = String(data.name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
      player.name = Array.from(name).slice(0, 16).join('') || `車手 ${player.slot}`;
      if (content.vehicles.some(entry => entry.id === data.vehicle)) player.vehicle = data.vehicle;
      if (content.weapons.some(entry => entry.id === data.weapon)) player.weapon = data.weapon;
    } else if (type === 'upgrade' && room.phase === 'upgrade' && !player.picked) {
      const option = player.options.find(entry => entry.id === data.id);
      if (!option) throw new GameError('請選擇本小關提供的升級');
      awardUpgrade(player, option);
      player.picked = option.id;
      completeUpgrade(room);
    } else if (player.id !== room.host) {
      throw new GameError('這個操作由房主執行', 403);
    } else if (type === 'start') {
      start(room);
    } else if (type === 'route' && room.phase === 'route') {
      pickRoute(room, data.id);
    } else if (type === 'garage' && room.phase === 'result') {
      room.phase = 'lobby';
      room.battle = null;
      room.actIndex = room.stageIndex = 0;
      room.encounter = null;
      room.result = null;
      room.players.forEach(entry => { entry.picked = null; entry.options = []; });
    } else {
      throw new GameError('目前無法執行這個操作', 409);
    }
    broadcast(room);
    return {};
  }

  function input(token, data) {
    const { room, player } = authenticate(token);
    if (room.phase !== 'battle' || !player.connected) return;
    if (Number.isSafeInteger(data.seq) && data.seq <= player.lastInputSequence) return;
    if (Number.isSafeInteger(data.seq)) player.lastInputSequence = data.seq;
    player.lastInput = clock();
    player.input = { x: data.x === 1 ? 1 : data.x === -1 ? -1 : 0,
      y: data.y === 1 ? 1 : data.y === -1 ? -1 : 0,
      aim: Number.isFinite(data.aim) ? data.aim % (2 * Math.PI) : 0,
      fire: data.fire === true, rescue: data.rescue === true, repair: data.repair === true };
    if (Number.isSafeInteger(data.toggle) && data.toggle > player.toggleId) {
      if (room.mode !== 'versus') player.toggle = true;
      player.toggleId = data.toggle;
    }
  }

  function finish(room, success, note) {
    room.phase = 'result';
    room.result = { success, note, scores: room.players.map(player => ({ name: player.name, score: player.score }))
      .sort((a, b) => b.score - a.score) };
  }

  function resolveBattle(room, now) {
    if (room.mode === 'versus') {
      if (room.players.length < 2) finish(room, false, '房間人數不足，對戰結束。');
      else if (now >= room.battle.endsAt) {
        const highest = Math.max(...room.players.map(player => player.score));
        const leaders = room.players.filter(player => player.score === highest).map(player => player.name);
        const title = leaders.length > 1 ? '並列第一' : '獲勝';
        finish(room, true, `${leaders.join('、')} ${title}，取得 ${highest} 分。`);
      }
      return;
    }
    if (!room.players.some(player => player.connected && !player.downed)) {
      finish(room, false, room.mode === 'solo' ? '車手倒地，本次挑戰結束。' : '全隊倒地，本次挑戰結束。');
    } else if (!room.battle.enemies.length) {
      const finalAct = room.actIndex === content.acts.length - 1;
      const finalStage = room.stageIndex === content.acts[room.actIndex].stages.length - 1;
      if (finalAct && finalStage) {
        finish(room, true, `已擊敗「${room.encounter.name.replace(/^首領\s*·\s*/, '')}」。封鎖區通道重新開放。`);
        return;
      }
      room.phase = 'upgrade';
      for (const player of room.players) {
        player.options = chooseOptions(content.upgrades, content.rules.tower.upgradeOptions);
        player.picked = null;
      }
    }
  }

  function update(dt) {
    const now = clock();
    for (const room of rooms.values()) {
      const expired = room.players.filter(player => !player.connected && now - player.offlineAt > RESUME_SECONDS);
      expired.forEach(player => remove(room, player));
      if (!room.players.length) continue;
      if (!room.players.some(player => player.connected)) continue;
      if (room.phase === 'battle') {
        const phase = room.phase;
        advanceBattle(room.battle, room.players, content, dt, now);
        room.tick++;
        resolveBattle(room, now);
        if (phase !== room.phase || now - room.lastBroadcast >= snapshotInterval) broadcast(room);
      } else {
        const phase = room.phase;
        if (phase === 'upgrade') completeUpgrade(room);
        if (phase !== room.phase || expired.length || now - room.lastBroadcast >= 1) broadcast(room);
      }
    }
  }

  function setSnapshotRate(rate) {
    if (!Number.isFinite(rate) || rate < 10 || rate > 60) throw new RangeError('快照頻率必須介於 10 到 60 Hz');
    snapshotInterval = 1 / rate;
  }

  return { create, join, resume, subscribe, action, input, update, setSnapshotRate };
}
