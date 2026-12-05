import { predictPlayerMovement } from '../arena.mjs';
import { createRooms } from '../rooms.mjs';

/** @typedef {new (id?: string, options?: import('peerjs').PeerJSOption) => import('peerjs').Peer} PeerConstructor */

const TICK_RATE = 60;
const DEFAULT_INPUT_RATE = 30;
const DEFAULT_SNAPSHOT_RATE = 25;
const DEFAULT_STUN = { urls: 'stun:stun.l.google.com:19302' };
const encoder = new TextEncoder();
const buildEnv = /** @type {Record<string, string | undefined>} */ (import.meta.env ?? {});

function bytesOf(message) {
  return encoder.encode(JSON.stringify(message)).byteLength;
}

function isCritical(state) {
  return JSON.stringify([
    state.phase, state.serial, state.host, state.tower?.act, state.tower?.stage,
    state.players.map(player => [player.id, player.name, player.vehicle, player.weapon, player.connected,
      player.picked, player.downed, player.respawn > 0, player.score, player.armor]),
    state.you.armor, state.you.health, state.result,
    state.events.filter(event => ['wreck', 'pickup', 'revive', 'down'].includes(event.kind)).map(event => event.id),
  ]);
}

/** @param {{message?:string, type?:string}} message */
function peerError(message) {
  const error = new Error(message?.message ?? 'P2P 連線失敗，請檢查網路後重試');
  return Object.assign(error, { type: message?.type });
}

/**
 * @param {{
 *   content?: any,
 *   onState?: (state: any) => void,
 *   onStatus?: (status: {text: string, online: boolean}) => void,
 *   onStats?: (stats: any) => void,
 *   PeerConstructor?: PeerConstructor,
 *   fetcher?: typeof fetch,
 * }} options
 */
export function createNetwork({
  content,
  onState = /** @type {(state:any)=>void} */ (() => {}),
  onStatus = /** @type {(status:{text:string, online:boolean})=>void} */ (() => {}),
  onStats = /** @type {(stats:any)=>void} */ (() => {}),
  PeerConstructor: injectedPeer,
  fetcher = fetch,
} = {}) {
  /** @type {PeerConstructor | undefined} */
  let PeerClass = injectedPeer;
  let peer;
  let rooms;
  let hostToken;
  let hostUnsubscribe;
  let localPlayerId;
  let currentSession;
  let currentState;
  let inputSequence = 0;
  let predictedToggle = 0;
  let pendingInputs = [];
  let predictedPlayer;
  let inputRate = DEFAULT_INPUT_RATE;
  let snapshotRate = DEFAULT_SNAPSHOT_RATE;
  let hostTimer;
  let statsTimer;
  let reconnectTimer;
  let closed = false;
  let guestControl;
  let guestFast;
  let guestConnecting = false;
  let welcomeResolve;
  let welcomeReject;
  let welcomeTimer;
  let lastStateSequence = 0;
  let lastFastSequence = 0;
  let missedSnapshots = 0;
  let receivedSnapshots = 0;
  let pingStarted = 0;
  let pingMs = null;
  let bytesSent = 0;
  let bytesReceived = 0;
  let previousStatsTime = performance.now();
  let previousTick = 0;
  let previousTickTime = previousStatsTime;
  let tickRate = 0;
  const hostClients = new Map();
  const pendingActions = new Map();

  async function getPeerConstructor() {
    if (PeerClass) return PeerClass;
    const peerModule = await import('peerjs');
    PeerClass = peerModule.Peer ?? peerModule.default.Peer;
    return PeerClass;
  }

  function status(text, online = false) {
    onStatus({ text, online });
  }

  function send(connection, message) {
    if (!connection?.open) return false;
    try {
      connection.send(message);
      bytesSent += bytesOf(message);
      return true;
    } catch (error) {
      console.error('DataChannel 傳送失敗', error);
      return false;
    }
  }

  function publish(state) {
    currentState = state;
    onState(state);
    reconcilePrediction();
  }

  async function iceServers() {
    const endpoint = buildEnv.VITE_TURN_CREDENTIALS_URL;
    let servers = [DEFAULT_STUN];
    if (buildEnv.VITE_ICE_SERVERS) {
      try {
        const configured = JSON.parse(buildEnv.VITE_ICE_SERVERS);
        if (!Array.isArray(configured)) throw new Error();
        servers = [...servers, ...configured];
      } catch {
        throw new Error('VITE_ICE_SERVERS 必須是有效的 JSON 陣列');
      }
    }
    if (endpoint) {
      const response = await fetcher(endpoint, { credentials: 'omit', cache: 'no-store' });
      if (!response.ok) throw new Error(`TURN 憑證服務回應 ${response.status}`);
      const result = await response.json();
      const turnServers = Array.isArray(result) ? result : result.iceServers;
      if (!Array.isArray(turnServers) || !turnServers.length) throw new Error('TURN 憑證服務未提供 iceServers');
      servers = [...servers, ...turnServers];
    }
    return servers;
  }

  function rebuildPeerOptions(servers) {
    return { config: { iceServers: servers } };
  }

  function stateForHostClient(record, state) {
    if (!record.ready) return;
    if (!record.playerId) record.playerId = state.you.id;
    if (record.playerId !== state.you.id) return;
    record.latestState = state;
    const sequence = ++record.stateSequence;
    const fastSequence = record.fastSequence + 1;
    const sentFast = send(record.fast, { type: 'snapshot', sequence, fastSequence, state });
    if (sentFast) record.fastSequence = fastSequence;
    const signature = isCritical(state);
    const criticalEvent = state.events.some(event =>
      event.id > record.lastEventId && ['wreck', 'pickup', 'revive', 'down'].includes(event.kind));
    const latestEventId = state.events.at(-1)?.id ?? record.lastEventId;
    if (!sentFast || signature !== record.lastCritical || criticalEvent || !record.welcomed) {
      send(record.control, { type: 'state', sequence, state });
      record.lastCritical = signature;
      record.welcomed = true;
    }
    record.lastEventId = Math.max(record.lastEventId, latestEventId);
  }

  function closeHostClient(record) {
    if (record.closed) return;
    record.closed = true;
    record.ready = false;
    record.unsubscribe?.();
    if (hostClients.get(record.clientId) === record) hostClients.delete(record.clientId);
    record.fast?.close();
    record.control?.close();
  }

  function attachHostConnection(connection) {
    const kind = connection.metadata?.channel;
    const clientId = connection.metadata?.clientId;
    if (!['control', 'fast'].includes(kind) || typeof clientId !== 'string' || clientId.length > 80) {
      connection.close();
      return;
    }
    let record = hostClients.get(clientId);
    if (kind === 'control' && record?.ready) {
      closeHostClient(record);
      record = null;
    }
    if (!record || record.closed) {
      record = { clientId, ready: false, stateSequence: 0, fastSequence: 0, lastEventId: 0,
        lastCritical: '', welcomed: false, closed: false };
      hostClients.set(clientId, record);
    }
    record[kind] = connection;
    connection.on('open', () => {
      if (kind === 'fast' && record.latestState) {
        send(connection, { type: 'snapshot', sequence: ++record.stateSequence,
          fastSequence: ++record.fastSequence, state: record.latestState });
      }
    });
    connection.on('data', message => {
      bytesReceived += bytesOf(message);
      if (!message || typeof message !== 'object') return;
      if (message.type === 'input') {
        if (record.ready) rooms.input(record.token, message.input);
      } else if (kind === 'control') handleHostControl(record, message);
    });
    connection.on('close', () => {
      if (kind === 'control' && record.control === connection) closeHostClient(record);
      else if (kind === 'fast' && record.fast === connection) record.fast = null;
    });
    connection.on('error', error => {
      console.warn('DataChannel 連線錯誤', error);
      if (kind === 'fast') connection.close();
    });
  }

  function handleHostControl(record, message) {
    if (message.type === 'hello') {
      if (record.ready) return;
      try {
        let session;
        try { session = rooms.resume(currentSession.code, record.clientId); }
        catch (error) {
          if (error.status !== 409) throw error;
          session = rooms.join(currentSession.code, record.clientId);
        }
        record.token = session.token;
        record.ready = true;
        record.unsubscribe = rooms.subscribe(session.token, state => stateForHostClient(record, state));
        send(record.control, { type: 'welcome', playerId: record.playerId, mode: session.mode });
      } catch (error) {
        send(record.control, { type: 'failure', message: error.message });
        closeHostClient(record);
      }
      return;
    }
    if (!record.ready) return;
    if (message.type === 'action' && typeof message.id === 'string') {
      try {
        const result = rooms.action(record.token, message.action);
        send(record.control, { type: 'action-result', id: message.id, result });
      } catch (error) {
        send(record.control, { type: 'action-result', id: message.id, error: error.message });
      }
    } else if (message.type === 'ping' && Number.isFinite(message.sentAt)) {
      send(record.control, { type: 'pong', sentAt: message.sentAt });
    }
  }

  function connectGuestChannels() {
    if (closed || guestConnecting || !peer || !currentSession || currentSession.isHost) return;
    guestConnecting = true;
    const oldControl = guestControl;
    const oldFast = guestFast;
    guestControl = guestFast = null;
    oldControl?.close();
    oldFast?.close();
    lastStateSequence = 0;
    lastFastSequence = 0;
    const metadata = { clientId: currentSession.clientId };
    const control = peer.connect(currentSession.code.toLowerCase(), {
      reliable: true, metadata: { ...metadata, channel: 'control' },
    });
    const fast = peer.connect(currentSession.code.toLowerCase(), {
      reliable: false, metadata: { ...metadata, channel: 'fast' },
    });
    guestControl = control;
    guestFast = fast;
    status('連線中', false);
    control.on('open', () => {
      guestConnecting = false;
      if (guestControl === control && control.open) send(control, { type: 'hello', clientId: currentSession.clientId });
    });
    control.on('data', message => handleGuestMessage(message));
    control.on('close', () => {
      if (guestControl !== control) return;
      guestConnecting = false;
      if (closed || control.open) return;
      status('連線中斷，嘗試恢復房間', false);
      scheduleReconnect();
    });
    control.on('error', error => {
      if (welcomeReject) {
        welcomeReject(peerError(error));
        clearTimeout(welcomeTimer);
        welcomeResolve = welcomeReject = null;
      } else {
        guestConnecting = false;
        status('控制通道發生錯誤，嘗試重新連線', false);
        scheduleReconnect();
      }
    });
    fast.on('data', message => {
      if (guestFast === fast) handleGuestMessage(message);
    });
    fast.on('error', error => {
      console.warn('不可靠 DataChannel 發生錯誤', error);
      fast.close();
    });
  }

  function scheduleReconnect() {
    if (closed || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (closed) return;
      try { connectGuestChannels(); }
      catch (error) {
        status(error.message, false);
        scheduleReconnect();
      }
    }, 1200);
  }

  function handleGuestMessage(message) {
    if (!message || typeof message !== 'object') return;
    bytesReceived += bytesOf(message);
    if (message.type === 'failure') {
      const error = new Error(message.message || '無法加入房間');
      welcomeReject?.(error);
      return;
    }
    if (message.type === 'welcome') {
      currentSession.mode = message.mode;
      currentSession.playerId = message.playerId;
      currentSession.isHost = false;
      globalThis.sessionStorage?.setItem('iron-session', JSON.stringify(currentSession));
      status('已連線', true);
      welcomeResolve?.(currentSession);
      welcomeResolve = welcomeReject = null;
      clearTimeout(welcomeTimer);
      startStats();
      return;
    }
    if (message.type === 'snapshot' || message.type === 'state') {
      if (!message.state || message.sequence < lastStateSequence) return;
      lastStateSequence = message.sequence;
      if (message.type === 'snapshot' && Number.isSafeInteger(message.fastSequence)) {
        if (lastFastSequence && message.fastSequence > lastFastSequence + 1) {
          missedSnapshots += message.fastSequence - lastFastSequence - 1;
        }
        lastFastSequence = message.fastSequence;
        receivedSnapshots++;
      }
      applyAuthoritativeState(message.state);
      if (message.type === 'state') status('已連線', true);
      return;
    }
    if (message.type === 'action-result') {
      const pending = pendingActions.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingActions.delete(message.id);
      if (message.error) pending.reject(new Error(message.error));
      else pending.resolve(message.result ?? {});
      if (pending.type === 'leave') setTimeout(close, 0);
    } else if (message.type === 'pong' && message.sentAt === pingStarted) {
      pingMs = performance.now() - message.sentAt;
    }
  }

  function applyAuthoritativeState(state) {
    const mine = state.players.find(player => player.id === state.you.id);
    if (mine) {
      inputSequence = Math.max(inputSequence, mine.inputAck);
      predictedToggle = Math.max(predictedToggle, state.you.toggle ?? 0);
      pendingInputs = pendingInputs.filter(input => input.seq > mine.inputAck);
      predictedPlayer = { ...mine, car: mine.car ? { ...mine.car } : null,
        pilot: mine.pilot ? { ...mine.pilot } : null };
    }
    publish(state);
  }

  function reconcilePrediction() {
    if (!currentState || currentSession?.isHost) return;
    const mine = currentState.players.find(player => player.id === currentState.you.id);
    if (!mine?.car || !currentState.map) return;
    let player = { ...mine, car: { ...mine.car }, pilot: { ...mine.pilot } };
    for (const input of pendingInputs) {
      player = predictPlayerMovement(player, input, content, currentState.map, input.dt);
    }
    predictedPlayer = player;
  }

  function startHostSimulation() {
    let previous = performance.now();
    let accumulator = 0;
    const step = 1000 / TICK_RATE;
    hostTimer = setInterval(() => {
      const now = performance.now();
      accumulator += Math.min(250, now - previous);
      previous = now;
      while (accumulator >= step) {
        rooms.update(step / 1000);
        accumulator -= step;
      }
    }, step);
    startStats();
  }

  function startStats() {
    if (statsTimer) return;
    previousStatsTime = performance.now();
    previousTickTime = previousStatsTime;
    previousTick = currentState?.tick ?? 0;
    bytesSent = bytesReceived = 0;
    statsTimer = setInterval(() => {
      const now = performance.now();
      if (currentState && now > previousTickTime) {
        tickRate = (currentState.tick - previousTick) * 1000 / (now - previousTickTime);
        previousTick = currentState.tick;
        previousTickTime = now;
      }
      const elapsed = Math.max(1, now - previousStatsTime);
      onStats({
        pingMs: pingMs === null ? '—' : `${Math.round(pingMs)} ms`,
        tickRate: `${Math.round(tickRate)} Hz`,
        packetLoss: `${receivedSnapshots + missedSnapshots ? Math.round(missedSnapshots / (receivedSnapshots + missedSnapshots) * 100) : 0}%`,
        throughput: `${Math.round((bytesSent + bytesReceived) * 1000 / elapsed / 1024)} KB/s`,
        bytesSent, bytesReceived,
      });
      bytesSent = bytesReceived = 0;
      previousStatsTime = now;
      if (guestControl?.open && !currentSession?.isHost) {
        pingStarted = now;
        send(guestControl, { type: 'ping', sentAt: pingStarted });
      }
    }, 1000);
  }

  async function createRoom(mode) {
    if (!content) throw new Error('遊戲資料尚未載入');
    const servers = mode === 'solo' ? null : await iceServers();
    closed = false;
    rooms = createRooms(content, () => performance.now() / 1000, { snapshotInterval: 1 / snapshotRate });
    const created = rooms.create(mode);
    hostToken = created.token;
    localPlayerId = null;
    currentSession = { code: created.code, mode, clientId: crypto.randomUUID(), isHost: true, token: hostToken };
    globalThis.sessionStorage?.setItem('iron-session', JSON.stringify(currentSession));
    if (mode !== 'solo') {
      const PeerClient = await getPeerConstructor();
      let opened = false;
      for (let attempt = 0; attempt < 5 && !opened; attempt++) {
        try {
          peer = new PeerClient(currentSession.code.toLowerCase(), rebuildPeerOptions(servers));
          peer.on('connection', attachHostConnection);
          peer.on('disconnected', () => {
            if (!closed && peer?.disconnected) {
              status('信令重新連線中', false);
              peer.reconnect();
            }
          });
          /** @type {Promise<void>} */
          const peerOpened = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('PeerJS 信令逾時，請稍後重試')), 15000);
            peer.once('open', () => { clearTimeout(timeout); resolve(); });
            peer.once('error', error => { clearTimeout(timeout); reject(error); });
          });
          await peerOpened;
          opened = true;
        } catch (error) {
          peer?.destroy();
          peer = null;
          if (error.type !== 'unavailable-id' || attempt === 4) {
            rooms.action(hostToken, { type: 'leave' });
            globalThis.sessionStorage?.removeItem('iron-session');
            throw peerError(error);
          }
          rooms.action(hostToken, { type: 'leave' });
          const replacement = rooms.create(mode);
          hostToken = replacement.token;
          currentSession.code = replacement.code;
          currentSession.token = hostToken;
          globalThis.sessionStorage?.setItem('iron-session', JSON.stringify(currentSession));
        }
      }
      if (!opened) throw new Error('無法建立 P2P 房間');
    }
    hostUnsubscribe = rooms.subscribe(hostToken, state => {
      localPlayerId = state.you.id;
      publish(state);
    });
    currentSession.playerId = localPlayerId;
    startHostSimulation();
    status('房間已建立', true);
    return currentSession;
  }

  async function joinRoom(code, savedSession) {
    if (!content) throw new Error('遊戲資料尚未載入');
    closed = false;
    currentSession = { code: String(code).toUpperCase(), clientId: savedSession?.clientId ?? crypto.randomUUID(),
      mode: savedSession?.mode, isHost: false };
    globalThis.sessionStorage?.setItem('iron-session', JSON.stringify(currentSession));
    const servers = await iceServers();
    const PeerClient = await getPeerConstructor();
    const instance = new PeerClient(undefined, rebuildPeerOptions(servers));
    peer = instance;
    instance.on('disconnected', () => {
      if (!closed && instance.disconnected) {
        status('信令重新連線中', false);
        instance.reconnect();
      }
    });
    /** @type {Promise<void>} */
    const peerOpened = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('PeerJS 信令逾時，請稍後重試')), 15000);
      instance.once('open', () => { clearTimeout(timeout); resolve(); });
      instance.once('error', error => { clearTimeout(timeout); reject(peerError(error)); });
    });
    await peerOpened;
    return new Promise((resolve, reject) => {
      welcomeResolve = resolve;
      welcomeReject = reject;
      welcomeTimer = setTimeout(() => {
        welcomeResolve = welcomeReject = null;
        reject(new Error('加入房間逾時，請確認房主仍在線上及房間碼正確'));
      }, 20000);
      connectGuestChannels();
    });
  }

  function action(type, extra = {}) {
    if (!currentSession) return Promise.reject(new Error('尚未連線至房間'));
    const data = { type, ...extra };
    if (currentSession.isHost) {
      const result = rooms.action(hostToken, data);
      if (type === 'leave') close();
      return Promise.resolve(result ?? {});
    }
    if (!guestControl?.open) return Promise.reject(new Error('房間連線尚未恢復'));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingActions.delete(id);
        reject(new Error('房主沒有回應，請確認房主仍在線上'));
      }, 8000);
      pendingActions.set(id, { resolve, reject, timer, type });
      if (!send(guestControl, { type: 'action', id, action: data })) {
        clearTimeout(timer);
        pendingActions.delete(id);
        reject(new Error('無法傳送操作，請重試'));
      }
    });
  }

  function sendInput(input) {
    if (!currentSession || !currentState || currentState.phase !== 'battle') return;
    const message = { ...input, seq: ++inputSequence };
    if (currentSession.isHost) {
      rooms.input(hostToken, message);
      return;
    }
    const dt = 1 / inputRate;
    const togglePressed = currentState.mode !== 'versus' &&
      Number.isSafeInteger(message.toggle) && message.toggle > predictedToggle;
    predictedToggle = Math.max(predictedToggle, Number.isSafeInteger(message.toggle) ? message.toggle : 0);
    pendingInputs.push({ ...message, dt, toggle: togglePressed });
    if (pendingInputs.length > 120) pendingInputs.splice(0, pendingInputs.length - 120);
    reconcilePrediction();
    const packet = { type: 'input', input: message };
    if (!send(guestFast, packet) && !send(guestControl, packet)) {
      status('移動同步中斷', false);
    }
  }

  function setRates({ inputHz = inputRate, snapshotHz = snapshotRate } = {}) {
    if (!Number.isFinite(inputHz) || inputHz < 10 || inputHz > 60 ||
      !Number.isFinite(snapshotHz) || snapshotHz < 10 || snapshotHz > 60) {
      throw new RangeError('同步頻率必須介於 10 到 60 Hz');
    }
    inputRate = inputHz;
    snapshotRate = snapshotHz;
    if (currentSession?.isHost && rooms) rooms.setSnapshotRate(snapshotRate);
    return { inputHz: inputRate, snapshotHz };
  }

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(hostTimer);
    clearInterval(statsTimer);
    clearTimeout(reconnectTimer);
    clearTimeout(welcomeTimer);
    statsTimer = reconnectTimer = null;
    hostUnsubscribe?.();
    hostUnsubscribe = null;
    for (const record of hostClients.values()) closeHostClient(record);
    for (const pending of pendingActions.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('已離開房間'));
    }
    pendingActions.clear();
    guestControl?.close();
    guestFast?.close();
    guestControl = guestFast = null;
    peer?.destroy();
    peer = null;
    rooms = null;
    hostToken = null;
    currentSession = null;
    currentState = null;
    localPlayerId = null;
    predictedPlayer = null;
    pendingInputs = [];
    guestConnecting = false;
    lastStateSequence = lastFastSequence = 0;
    missedSnapshots = receivedSnapshots = 0;
    pingMs = null;
    tickRate = 0;
    status('桌機版', true);
  }

  function getStats() {
    return { inputRate, snapshotRate, tickRate };
  }

  return {
    createRoom, joinRoom, action, sendInput, setRates, getStats,
    getPredictedPlayer: () => predictedPlayer,
    close,
  };
}
