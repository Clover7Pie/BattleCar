import { createRenderer, drawHero } from './render.js';
import { createSound } from './sound.js';

const $ = id => document.getElementById(id);
const modes = { versus: '好友對戰', solo: '單人爬塔', coop: '合作爬塔' };
const screen = { home: $('home'), lobby: $('lobby'), play: $('play') };
const canvas = /** @type {HTMLCanvasElement} */ ($('game-canvas'));
const nameField = /** @type {HTMLInputElement} */ ($('player-name'));
const inviteField = /** @type {HTMLInputElement} */ ($('invite-url'));
const roomCodeField = /** @type {HTMLInputElement} */ ($('room-code'));
const joinRoomForm = /** @type {HTMLFormElement} */ ($('join-room-form'));
const vehicleField = /** @type {HTMLSelectElement} */ ($('vehicle-select'));
const weaponField = /** @type {HTMLSelectElement} */ ($('weapon-select'));
const startButton = /** @type {HTMLButtonElement} */ ($('start-room'));
const modeButtons = /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('button[data-mode]'));
const towerControls = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.tower-control'));
const sound = createSound();
const render = createRenderer(canvas, effect => sound.effect(effect));
const keys = new Set();
const keyBindings = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'KeyE', 'KeyR', 'KeyF']);

let config;
let session;
let stream;
let state;
let pointer;
let fire = false;
let toggle = 0;
let sending = false;
let working = false;
let noticeTimeout;
let stageKey = '';
let lobbyKey = '';
let rosterKey = '';
let pendingLoadout = false;

function show(name) {
  for (const [key, node] of Object.entries(screen)) node.hidden = name !== key;
}

function setText(node, value) {
  if (node.textContent !== String(value)) node.textContent = value;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function notify(message) {
  clearTimeout(noticeTimeout);
  const node = $('notice');
  node.textContent = message;
  node.hidden = !message;
  if (message) noticeTimeout = setTimeout(() => { node.hidden = true; }, 5500);
}

async function request(path, data) {
  const options = data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {};
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error ?? '無法連線，請重試'), { status: response.status });
  return result;
}

function action(type, extra = {}) {
  return request('/api/action', { token: session.token, type, ...extra });
}

function lock(operation) {
  return async () => {
    if (working) return;
    working = true;
    try { await operation(); }
    catch (error) { notify(error.message || '操作失敗，請重試'); }
    finally { working = false; }
  };
}

function inviteUrl(code) {
  const url = new URL(config.publicOrigin ?? location.origin);
  if (!config.publicOrigin && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && config.lanAddresses.length) {
    url.hostname = config.lanAddresses[0];
  }
  url.pathname = '/';
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', code);
  return url.href;
}

function connectionLabel(text, online) {
  const status = $('connection');
  if (status.lastChild.nodeValue !== ` ${text}`) status.lastChild.nodeValue = ` ${text}`;
  status.classList.toggle('offline', !online);
}

function resetControls() {
  keys.clear();
  fire = false;
}

function connect(entry) {
  stream?.close();
  session = entry;
  sessionStorage.setItem('iron-session', JSON.stringify(entry));
  stageKey = lobbyKey = rosterKey = '';
  toggle = 0;
  pointer = null;
  resetControls();
  const source = new EventSource(`/api/events?token=${encodeURIComponent(entry.token)}`);
  stream = source;
  connectionLabel('連線中', false);
  source.onmessage = ({ data }) => {
    if (source !== stream) return;
    const next = JSON.parse(data);
    const previousPhase = state?.phase;
    const previousSerial = state?.serial;
    toggle = Math.max(toggle, next.you.toggle ?? 0);
    state = next;
    connectionLabel('已連線', true);
    if (next.phase === 'lobby') {
      show('lobby');
      renderLobby(next);
      render.clear();
    } else {
      show('play');
      renderPlay(next);
      render.push(next);
      if (next.phase === 'battle' && (previousPhase !== 'battle' || next.serial !== previousSerial)) {
        pointer = null;
        resetControls();
        canvas.focus({ preventScroll: true });
      }
    }
  };
  source.onerror = async () => {
    if (source !== stream) return;
    resetControls();
    connectionLabel('重新連線中', false);
    try { await action('resume'); }
    catch (error) {
      if (source === stream && error.status === 401) home(error.message);
    }
  };
}

function home(message) {
  stream?.close();
  stream = session = state = null;
  pendingLoadout = false;
  render.clear();
  resetControls();
  sessionStorage.removeItem('iron-session');
  if (location.search) history.replaceState(null, '', '/');
  connectionLabel('桌機版', true);
  show('home');
  notify(message);
}

const leave = lock(async () => {
  try { if (session) await action('leave'); }
  finally { home(); }
});

function makeMode(mode) {
  return lock(async () => connect(await request('/api/room', { mode })));
}

const joinRoom = lock(async () => {
  const code = roomCodeField.value.trim().toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) throw new Error('請輸入 6 位有效房間邀請碼');
  connect(await request('/api/join', { code }));
});

function loadout() {
  return {
    name: nameField.value,
    vehicle: vehicleField.value,
    weapon: weaponField.value,
  };
}

function fillSelect(select, values) {
  select.replaceChildren(...values.map(value => {
    const option = element('option', '', value.name);
    option.value = value.id;
    return option;
  }));
}

function loadoutDescription() {
  const vehicle = config.vehicles.find(entry => entry.id === vehicleField.value);
  const weapon = config.weapons.find(entry => entry.id === weaponField.value);
  if (vehicle) setText($('vehicle-stats'), `${vehicle.description}　耐久 ${vehicle.armor} · 速度 ${vehicle.speed}`);
  if (weapon) setText($('weapon-stats'), `${weapon.description}　單枚傷害 ${weapon.damage}`);
}

function renderLobby(next) {
  const you = next.players.find(player => player.id === next.you.id);
  if (!you) return;
  const host = next.host === you.id;
  const online = next.players.filter(player => player.connected).length;
  const solo = next.mode === 'solo';
  setText($('lobby-title'), modes[next.mode]);
  setText($('room-label'), solo ? '車庫配置' : `房間 ${next.code}`);
  setText($('room-count'), `${online} / ${solo ? 1 : 4}`);
  startButton.hidden = !host;
  startButton.disabled = online < (solo ? 1 : 2);
  $('invite').hidden = solo;
  if (!solo) inviteField.value = inviteUrl(next.code);
  setText($('lobby-status'), solo ? '選擇車輛與武器後開始挑戰。' : online < 2 ? '等待至少 2 名車手連線。' : host ? '房主可以開始遊戲。' : '等待房主開始遊戲。');
  if (!pendingLoadout) {
    if (document.activeElement !== nameField) nameField.value = you.name;
    vehicleField.value = you.vehicle;
    weaponField.value = you.weapon;
    loadoutDescription();
  }
  const fingerprint = JSON.stringify(next.players.map(player => [player.id, player.name, player.vehicle, player.weapon, player.connected, next.host]));
  if (fingerprint === lobbyKey) return;
  lobbyKey = fingerprint;
  $('member-list').replaceChildren(...next.players.map(player => {
    const row = element('li', 'member');
    const badge = element('span', `avatar${player.connected ? '' : ' disconnected'}`, player.name.slice(0, 1));
    const profile = element('div', 'member-profile');
    profile.append(element('strong', '', `${player.name}${player.id === you.id ? '（你）' : ''}`),
      element('small', '', `${config.vehicles.find(vehicle => vehicle.id === player.vehicle).name} · ${config.weapons.find(weapon => weapon.id === player.weapon).name}`));
    row.append(badge, profile, element('span', 'small-text', !player.connected ? '重新連線中' : player.id === next.host ? '房主' : '已加入'));
    return row;
  }));
}

function progress(bar, value, max) {
  bar.max = max || 1;
  bar.value = value;
}

function renderPlay(next) {
  const { you, tower } = next;
  const mine = next.players.find(player => player.id === you.id);
  const versus = next.mode === 'versus';
  setText($('play-title'), versus ? next.map.name : tower.encounter ?? tower.actName);
  setText($('metric-label'), versus ? '剩餘時間' : `第 ${tower.act} / ${tower.acts} 大關`);
  const seconds = Math.ceil(next.time);
  setText($('metric-value'), versus ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : `${tower.stage} / ${tower.stages}`);
  setText($('roster-title'), versus ? '即時積分' : '小隊狀態');
  setText($('vehicle-health'), you.armorMax ? `${you.armor} / ${you.armorMax}` : '—');
  setText($('pilot-health'), you.healthMax ? `${you.health} / ${you.healthMax}` : '—');
  progress($('vehicle-bar'), you.armor, you.armorMax);
  progress($('pilot-bar'), you.health, you.healthMax);
  $('pilot-stat').hidden = $('pilot-bar').hidden = versus;
  towerControls.forEach(control => { control.hidden = versus; });
  const status = next.phase !== 'battle' ? '' :
    mine.respawn > 0 ? `重生倒數 ${Math.ceil(mine.respawn)} 秒` :
      mine.downed ? '已倒地 · 等候隊友救援' :
        mine.action?.type === 'repair' ? '修理車輛中' :
          mine.action?.type === 'rescue' ? '救援隊友中' :
            you.notice || (!versus ? mine.inCar ? (you.armor === 0 ? '車輛停駛 · E 下車搶修' : `剩餘 ${tower.enemyCount} 個敵人`) : '已下車 · 靠近自己的車輛按 E 上車' : '');
  setText($('status-line'), status);
  const rescue = mine.action?.type === 'rescue' ? mine.action : next.players.find(player => player.action?.type === 'rescue' && player.action.target === mine.id)?.action;
  $('rescue-hud').hidden = next.phase !== 'battle' || !rescue;
  progress($('rescue-bar'), rescue?.progress ?? 0, 1);
  const roster = [...next.players].sort((a, b) => b.score - a.score);
  const signature = JSON.stringify(roster.map(player => [player.id, player.name, player.score, player.connected, player.downed, player.respawn > 0, player.armor]));
  if (rosterKey !== signature) {
    rosterKey = signature;
    $('scoreboard').replaceChildren(...roster.map(player => {
      const row = element('div', 'score-row');
      const dot = element('i', 'score-dot');
      dot.style.backgroundColor = player.car?.color ?? '#f3ba67';
      const stat = !player.connected ? '離線' : versus ? `${player.score} 分` : player.downed ? '倒地' : `耐久 ${player.armor}`;
      row.append(dot, element('span', '', player.name), element('strong', '', stat));
      return row;
    }));
  }
  renderStage(next);
}

function option(title, description, id, type) {
  const button = element('button', 'stage-choice');
  button.type = 'button';
  button.dataset.choice = id;
  button.dataset.choiceType = type;
  button.append(element('strong', '', title), element('small', '', description), element('span', 'choice-arrow', '→'));
  button.onclick = lock(() => action(type, { id }));
  return button;
}

function renderStage(next) {
  const { phase, tower, you } = next;
  const host = next.host === you.id;
  const overlay = $('stage-overlay');
  overlay.hidden = phase === 'battle';
  const fingerprint = JSON.stringify([phase, tower?.act, tower?.stage, you.picked, you.upgrades, host,
    next.players.map(player => [player.connected, player.picked]), next.result]);
  if (stageKey === fingerprint) return;
  stageKey = fingerprint;
  const options = $('stage-options');
  const route = $('stage-route');
  options.replaceChildren();
  route.replaceChildren();
  $('return-lobby').hidden = phase !== 'result' || !host;
  if (phase === 'battle') return;
  setText($('stage-caption'), tower ? `第 ${tower.act} 大關 · ${tower.actName}` : '對戰結算');
  if (phase === 'route') {
    setText($('stage-title'), tower.choices.length === 1 && tower.choices[0].boss ? '首領關' : '選擇下一個小關');
    setText($('stage-detail'), host ? tower.intro : '等待房主選擇路線。');
    const steps = element('ol', 'route-steps');
    steps.setAttribute('aria-label', '大關進度');
    for (let index = 1; index <= tower.stages; index++) {
      steps.append(element('li', index === tower.stage ? 'current' : index < tower.stage ? 'cleared' : '',
        index === tower.stages ? '首領' : String(index).padStart(2, '0')));
    }
    route.append(steps);
    options.append(...tower.choices.map(entry => {
      const button = option(entry.name, entry.description, entry.id, 'route');
      button.disabled = !host;
      return button;
    }));
  } else if (phase === 'upgrade') {
    setText($('stage-title'), you.picked ? '升級已選定' : '選擇一項升級');
    setText($('stage-detail'), you.picked ? '等待其他車手選定升級。' : '升級會影響這趟爬塔的後續戰鬥。');
    options.append(...you.upgrades.map(entry => {
      const button = option(entry.name, entry.description, entry.id, 'upgrade');
      button.disabled = Boolean(you.picked);
      button.classList.toggle('chosen', entry.id === you.picked);
      return button;
    }));
  } else if (phase === 'result') {
    setText($('stage-title'), tower ? next.result.success ? '挑戰通關' : '挑戰結束' : '對戰結束');
    setText($('stage-detail'), next.result.note);
    if (!tower) options.append(...next.result.scores.map(score => {
      const row = element('div', 'result-row');
      row.append(element('span', '', score.name), element('strong', '', `${score.score} 分`));
      return row;
    }));
    if (!host) options.append(element('p', 'small-text', '等待房主返回車庫。'));
  }
}

$('hero-versus').onclick = makeMode('versus');
$('hero-solo').onclick = makeMode('solo');
modeButtons.forEach(button => { button.onclick = makeMode(button.dataset.mode); });
roomCodeField.oninput = () => { roomCodeField.value = roomCodeField.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); };
joinRoomForm.onsubmit = event => { event.preventDefault(); joinRoom(); };
$('lobby-back').onclick = $('play-back').onclick = leave;
$('return-lobby').onclick = lock(() => action('garage'));
startButton.onclick = lock(async () => { await action('loadout', loadout()); await action('start'); });
[nameField, vehicleField, weaponField].forEach(input => {
  input.onchange = async () => {
    if (!session || state?.phase !== 'lobby') return;
    pendingLoadout = true;
    loadoutDescription();
    try { await action('loadout', loadout()); }
    catch (error) { notify(error.message); }
    finally { pendingLoadout = false; }
  };
});
$('copy-invite').onclick = async () => {
  try {
    if (!navigator.clipboard) throw new Error();
    await navigator.clipboard.writeText(inviteField.value);
    notify('房間連結已複製');
  } catch {
    inviteField.focus();
    inviteField.select();
    if (document.execCommand('copy')) notify('房間連結已複製');
    else notify('請按 Ctrl + C 複製選取的房間連結');
  }
};
$('sound-toggle').onclick = async () => {
  const enabled = await sound.toggle();
  $('sound-toggle').setAttribute('aria-pressed', String(enabled));
  setText($('sound-toggle'), enabled ? '音效開啟' : '音效關閉');
};

function inBattle() { return state?.phase === 'battle'; }
window.addEventListener('keydown', event => {
  if (!inBattle() || !keyBindings.has(event.code)) return;
  event.preventDefault();
  if (event.code === 'KeyE' && !event.repeat) toggle++;
  keys.add(event.code);
});
window.addEventListener('keyup', event => keys.delete(event.code));
window.addEventListener('blur', resetControls);
document.addEventListener('visibilitychange', () => { if (document.hidden) resetControls(); });
canvas.addEventListener('pointermove', event => {
  const rect = canvas.getBoundingClientRect();
  pointer = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
  render.aim(pointer);
});
canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !inBattle()) return;
  canvas.focus({ preventScroll: true });
  fire = true;
});
window.addEventListener('pointerup', () => { fire = false; });

setInterval(async () => {
  if (!session || !inBattle() || sending || stream?.readyState !== EventSource.OPEN) return;
  const mine = state.players.find(player => player.id === state.you.id);
  if (!mine?.car) return;
  const { map } = state;
  const from = mine.inCar ? mine.car : mine.pilot;
  const aim = pointer ? Math.atan2(pointer.y * map.height - from.y, pointer.x * map.width - from.x) : mine.car.aim;
  const positiveX = keys.has('KeyD') || keys.has('ArrowRight');
  const negativeX = keys.has('KeyA') || keys.has('ArrowLeft');
  const positiveY = keys.has('KeyS') || keys.has('ArrowDown');
  const negativeY = keys.has('KeyW') || keys.has('ArrowUp');
  sending = true;
  try {
    await request('/api/input', { token: session.token, x: Number(positiveX) - Number(negativeX), y: Number(positiveY) - Number(negativeY),
      aim, fire, toggle, repair: keys.has('KeyR'), rescue: keys.has('KeyF') });
  } catch { /* EventSource supplies the connection state and restores the session. */ }
  finally { sending = false; }
}, 45);

async function initialize() {
  const actions = /** @type {HTMLButtonElement[]} */ ([...document.querySelectorAll('#home button')]);
  actions.forEach(button => { button.disabled = true; });
  try {
    config = await request('/api/config');
    fillSelect(vehicleField, config.vehicles);
    fillSelect(weaponField, config.weapons);
    setText($('hero-map-name'), config.map.name);
    drawHero($('hero-canvas'), config.map);
    const code = new URLSearchParams(location.search).get('room')?.toUpperCase();
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem('iron-session')); } catch { saved = null; }
    if (saved?.token && (!code || code === saved.code)) {
      try {
        await request('/api/action', { token: saved.token, type: 'resume' });
        connect(saved);
        return;
      } catch (error) {
        sessionStorage.removeItem('iron-session');
        if (error.status !== 401) throw error;
      }
    }
    if (code) connect(await request('/api/join', { code }));
  } catch (error) { home(error.message || '無法連上遊戲伺服器'); }
  finally { actions.forEach(button => { button.disabled = false; }); }
}

initialize();
