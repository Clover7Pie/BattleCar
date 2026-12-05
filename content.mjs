import { readFileSync } from 'node:fs';

function requireValue(condition, message) {
  if (!condition) throw new Error(`遊戲資料格式有誤。${message}`);
}

function rows(data, key, minimum = 1) {
  const values = data[key];
  requireValue(Array.isArray(values) && values.length >= minimum, `${key} 至少需要 ${minimum} 筆資料。`);
  return values;
}

function catalog(data, key) {
  const values = rows(data, key);
  const ids = new Set();
  for (const entry of values) {
    requireValue(typeof entry?.id === 'string' && entry.id.trim() && !ids.has(entry.id), `${key} 的識別碼必須有效且唯一。`);
    requireValue(typeof entry.name === 'string' && entry.name.trim(), `${key} 的 ${entry.id} 缺少名稱。`);
    if ('color' in entry) requireValue(/^#[0-9a-f]{6}$/i.test(entry.color), `${key} 的 ${entry.id} 顏色必須採六位十六進位格式。`);
    ids.add(entry.id);
  }
  return ids;
}

function numbers(data, label, bounds) {
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const value = data?.[key];
    requireValue(Number.isFinite(value) && value >= min && value <= max, `${label} 的 ${key} 必須介於 ${min} 到 ${max}。`);
  }
}

function validateMaps(config) {
  for (const map of config.maps) {
    numbers(map, map.name, { width: [400, 3000], height: [300, 2000] });
    rows(map, 'spawns', 4);
    rows(map, 'pickups', 0);
    rows(map, 'enemySpawns');
    rows(map, 'obstacles', 0);
    for (const point of [...map.spawns, ...map.pickups, ...map.enemySpawns]) {
      requireValue(Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) && point[0] > 25 &&
        point[0] < map.width - 25 && point[1] > 25 && point[1] < map.height - 25, `${map.name} 包含越界的出生點或補給點。`);
    }
    for (const obstacle of map.obstacles) {
      requireValue(Array.isArray(obstacle) && obstacle.length === 4 && obstacle.every(Number.isFinite) &&
        obstacle[0] >= 0 && obstacle[1] >= 0 && obstacle[2] > 0 && obstacle[3] > 0 &&
        obstacle[0] + obstacle[2] <= map.width && obstacle[1] + obstacle[3] <= map.height, `${map.name} 包含越界或尺寸無效的障礙物。`);
    }
  }
}

export function loadContent(path) {
  let config;
  try { config = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new Error('無法讀取遊戲資料。請檢查資料檔的位置與 JSON 語法。', { cause: error }); }
  requireValue(config && typeof config === 'object', '最外層必須是物件。');
  for (const key of ['vehicles', 'weapons', 'upgrades']) catalog(config, key);
  const mapIds = catalog(config, 'maps');
  const itemIds = catalog(config, 'items');
  const enemyIds = catalog(config, 'enemies');
  const encounterIds = catalog(config, 'encounters');
  validateMaps(config);
  const versus = config.rules?.versus;
  const tower = config.rules?.tower;
  requireValue(mapIds.has(versus?.map), '對戰規則指定的地圖不存在。');
  const pickupBounds = { pickupSeconds: [0.1, 300], maxPickups: [0, 40] };
  numbers(versus, '對戰規則', { ...pickupBounds, seconds: [1, 1800], killScore: [1, 100], respawnSeconds: [0.1, 60], respawnGuard: [0, 15] });
  numbers(tower, '爬塔規則', { ...pickupBounds, pilotSpeed: [1, 1200], pilotHealth: [1, 6000], repairRange: [15, 300],
    repairPerSecond: [1, 6000], rescueRange: [15, 300], rescueSeconds: [0.1, 40], revivedHealth: [0.01, 1],
    upgradeOptions: [1, config.upgrades.length], coopEnemies: [0, 6] });
  for (const vehicle of config.vehicles) numbers(vehicle, vehicle.name, { armor: [1, 6000], speed: [1, 1200], radius: [6, 60] });
  for (const weapon of config.weapons) {
    numbers(weapon, weapon.name, { damage: [1, 6000], interval: [0.04, 10], speed: [60, 3000], spread: [0, Math.PI], pellets: [1, 12] });
    if ('life' in weapon) numbers(weapon, weapon.name, { life: [0.05, 10] });
  }
  for (const item of config.items) {
    requireValue(['repair', 'speed', 'damage'].includes(item.effect), `${item.name} 的道具效果不明。`);
    numbers(item, item.name, { weight: [0, 100000], amount: [0.01, 6000], ...(item.effect === 'repair' ? {} : { duration: [0.1, 120] }) });
  }
  for (const upgrade of config.upgrades) {
    const recovery = ['armor', 'pilot'].includes(upgrade.effect);
    requireValue(recovery || ['speed', 'damage', 'repair', 'fireRate'].includes(upgrade.effect), `${upgrade.name} 的升級效果不明。`);
    numbers(upgrade, upgrade.name, { amount: [0.01, recovery ? 6000 : 5], ...(recovery ? { heal: [0, 6000] } : {}) });
  }
  for (const enemy of config.enemies) numbers(enemy, enemy.name, { health: [1, 10000], speed: [0, 1200], radius: [6, 80],
    damage: [1, 6000], interval: [0.04, 10], range: [30, 3000], spread: [0, Math.PI], pellets: [1, 14] });
  for (const encounter of config.encounters) {
    requireValue(mapIds.has(encounter.map) && rows(encounter, 'enemies').every(id => enemyIds.has(id)) &&
      (!encounter.bonusItem || itemIds.has(encounter.bonusItem)), `${encounter.name} 指定的地圖、敵人或道具不存在。`);
  }
  for (const act of rows(config, 'acts')) {
    requireValue(typeof act?.name === 'string' && typeof act.intro === 'string', '每個大關都須有名稱和開場文字。');
    numbers(act, act.name, { enemyScale: [0.1, 5] });
    const stages = rows(act, 'stages');
    for (const stage of stages) requireValue(Array.isArray(stage) && stage.length && stage.every(id => encounterIds.has(id)), `${act.name} 有無效的小關路線。`);
    requireValue(stages.at(-1).every(id => config.encounters.some(encounter => encounter.id === id && encounter.boss === true)), `${act.name} 的末尾小關須為首領關。`);
  }
  return config;
}
