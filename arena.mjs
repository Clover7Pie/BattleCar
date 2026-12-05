const TAU = Math.PI * 2;
const EDGE = 25;
const FOOT_RADIUS = 11;
const STILL = { x: 0, y: 0, aim: 0, fire: false, repair: false, rescue: false };

const limit = (value, low, high) => Math.max(low, Math.min(high, value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function blocked(x, y, radius, map) {
  return map.obstacles.some(([left, top, width, height]) => {
    const dx = x - limit(x, left, left + width);
    const dy = y - limit(y, top, top + height);
    return dx * dx + dy * dy < radius * radius;
  });
}

function drive(body, x, y, speed, radius, map, dt) {
  const factor = 1 - Math.exp(-13 * dt);
  const length = Math.max(1, Math.hypot(x, y));
  body.vx += (x * speed / length - body.vx) * factor;
  body.vy += (y * speed / length - body.vy) * factor;
  const steps = Math.max(1, Math.ceil(dt * Math.max(Math.abs(body.vx), Math.abs(body.vy)) / radius));
  const stepTime = dt / steps;
  for (let step = 0; step < steps; step++) {
    const nextX = limit(body.x + body.vx * stepTime, EDGE + radius, map.width - EDGE - radius);
    const nextY = limit(body.y + body.vy * stepTime, EDGE + radius, map.height - EDGE - radius);
    if (!blocked(nextX, body.y, radius, map)) body.x = nextX;
    else body.vx = 0;
    if (!blocked(body.x, nextY, radius, map)) body.y = nextY;
    else body.vy = 0;
  }
  if (Math.hypot(body.vx, body.vy) > 12) body.heading = Math.atan2(body.vy, body.vx);
}

function wallHit(x, y, dx, dy, obstacles) {
  let nearest = Infinity;
  for (const [left, top, width, height] of obstacles) {
    let enter = 0;
    let leave = 1;
    for (const [start, delta, min, max] of [[x, dx, left, left + width], [y, dy, top, top + height]]) {
      if (!delta) {
        if (start < min || start > max) leave = -1;
        continue;
      }
      const a = (min - start) / delta;
      const b = (max - start) / delta;
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
    }
    if (enter <= leave) nearest = Math.min(nearest, enter);
  }
  return nearest;
}

function circleHit(x, y, dx, dy, body, radius) {
  const ox = x - body.x;
  const oy = y - body.y;
  const length = dx * dx + dy * dy;
  const c = ox * ox + oy * oy - radius * radius;
  if (c < 0) return 0;
  const projection = ox * dx + oy * dy;
  const discriminant = projection * projection - length * c;
  if (length === 0 || projection >= 0 || discriminant < 0) return Infinity;
  const time = (-projection - Math.sqrt(discriminant)) / length;
  return time <= 1 ? time : Infinity;
}

export function placePlayer(player, spawn, content, fresh = false) {
  const spec = content.vehicles.find(vehicle => vehicle.id === player.vehicle);
  if (fresh) {
    player.armorMax = spec.armor;
    player.armor = spec.armor;
    player.healthMax = content.rules.tower.pilotHealth;
    player.health = player.healthMax;
    player.upgrades = { speed: 0, damage: 0, fireRate: 0, repair: 0 };
    player.score = 0;
    player.downed = false;
    player.respawnAt = 0;
  }
  const [x, y] = spawn;
  player.car = { x, y, vx: 0, vy: 0, heading: 0, aim: 0, radius: spec.radius, color: spec.color };
  player.pilot = { x, y, vx: 0, vy: 0, heading: 0 };
  player.inCar = !player.downed && player.armor > 0;
  if (!player.inCar) player.pilot.y += spec.radius + FOOT_RADIUS + 3;
  player.input = STILL;
  player.toggle = false;
  player.action = null;
  player.cooldown = 0;
  player.guardUntil = 0;
  player.boosts = {};
}

export function makeBattle(map, mode, now, rules) {
  return { map, mode, bullets: [], enemies: [], pickups: [], events: [], serial: 0,
    nextPickup: now, endsAt: mode === 'versus' ? now + rules.seconds : null };
}

export function makeEnemies(encounter, act, count, map, content) {
  const types = [...encounter.enemies];
  const extra = (count - 1) * content.rules.tower.coopEnemies;
  for (let index = 0; index < extra; index++) types.push(encounter.enemies.at(-1));
  return types.map((id, index) => {
    const spec = content.enemies.find(enemy => enemy.id === id);
    const spawn = map.enemySpawns[index % map.enemySpawns.length];
    const maximum = Math.round(spec.health * act.enemyScale * (1 + (count - 1) * (spec.radius >= 35 ? 0.42 : 0.12)));
    return { id: `enemy-${index}`, name: spec.name, x: spawn[0], y: spawn[1], vx: 0, vy: 0, heading: Math.PI,
      aim: Math.PI, radius: spec.radius, health: maximum, healthMax: maximum, color: spec.color,
      spec, damage: spec.damage * act.enemyScale, cooldown: 0.95 + index * 0.26 };
  });
}

function event(battle, kind, x, y, color) {
  battle.events.push({ id: ++battle.serial, kind, x, y, color });
  if (battle.events.length > 24) battle.events.shift();
}

function fire(battle, origin, owner, team, weapon, damage) {
  for (let i = 0; i < weapon.pellets; i++) {
    const offsetAngle = weapon.pellets > 1 ? i / (weapon.pellets - 1) - 0.5 : (Math.random() - 0.5);
    const angle = origin.aim + offsetAngle * weapon.spread;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const offset = origin.radius + 4;
    const x = origin.x + dx * offset;
    const y = origin.y + dy * offset;
    if (wallHit(origin.x, origin.y, x - origin.x, y - origin.y, battle.map.obstacles) < Infinity) continue;
    battle.bullets.push({ x, y, vx: dx * weapon.speed, vy: dy * weapon.speed, owner, team,
      damage, life: weapon.life ?? 1.05, color: weapon.color });
  }
  event(battle, 'shot', origin.x, origin.y, weapon.color);
}

function pilotAction(player, players, battle, rules, dt) {
  if (player.inCar || player.downed) {
    player.action = null;
    return;
  }
  const { pilot, input } = player;
  if (input.rescue) {
    const target = players.filter(other => other.connected && other.downed && other !== player)
      .sort((a, b) => distance(pilot, a.pilot) - distance(pilot, b.pilot))[0];
    if (target && distance(pilot, target.pilot) <= rules.rescueRange) {
      const previous = player.action?.type === 'rescue' && player.action.target === target.id ? player.action.elapsed : 0;
      const elapsed = previous + dt;
      player.action = { type: 'rescue', target: target.id, elapsed, progress: Math.min(1, elapsed / rules.rescueSeconds) };
      if (elapsed >= rules.rescueSeconds) {
        target.downed = false;
        target.health = Math.max(1, Math.round(target.healthMax * rules.revivedHealth));
        target.action = null;
        player.action = null;
        event(battle, 'revive', target.pilot.x, target.pilot.y, '#8fffce');
      }
      return;
    }
  }
  if (input.repair) {
    const target = players.filter(other => other.connected && !other.inCar && other.armor < other.armorMax)
      .sort((a, b) => distance(pilot, a.car) - distance(pilot, b.car))[0];
    if (target && distance(pilot, target.car) <= rules.repairRange) {
      target.armor = Math.min(target.armorMax, target.armor + rules.repairPerSecond * (1 + player.upgrades.repair) * dt);
      player.action = { type: 'repair', target: target.id, progress: target.armor / target.armorMax };
      return;
    }
  }
  player.action = null;
}

function toggleVehicle(player, map) {
  if (!player.inCar) {
    if (player.armor > 0 && distance(player.pilot, player.car) <= 65) {
      player.inCar = true;
      player.action = null;
    }
    return;
  }
  const car = player.car;
  const offset = car.radius + FOOT_RADIUS + 4;
  for (let index = 0; index < 8; index++) {
    const angle = car.heading + Math.PI / 2 + index * TAU / 8;
    const x = car.x + Math.cos(angle) * offset;
    const y = car.y + Math.sin(angle) * offset;
    if (x < EDGE + FOOT_RADIUS || x > map.width - EDGE - FOOT_RADIUS ||
        y < EDGE + FOOT_RADIUS || y > map.height - EDGE - FOOT_RADIUS || blocked(x, y, FOOT_RADIUS, map)) continue;
    player.pilot = { x, y, vx: 0, vy: 0, heading: angle };
    car.vx = car.vy = 0;
    player.inCar = false;
    return;
  }
}

function movePlayer(player, players, battle, content, dt, now) {
  if (!player.connected || player.downed) return;
  const { map, mode } = battle;
  if (player.respawnAt) {
    if (now < player.respawnAt) return;
    const otherCars = players.filter(other => other !== player && other.connected && !other.respawnAt);
    const separation = ([x, y]) => Math.min(...otherCars.map(other => distance({ x, y }, other.car)));
    const spawn = [...map.spawns].sort((a, b) => separation(b) - separation(a))[0];
    const score = player.score;
    placePlayer(player, spawn, content, true);
    player.score = score;
    player.guardUntil = now + content.rules.versus.respawnGuard;
    return;
  }
  if (mode === 'tower' && player.toggle) toggleVehicle(player, map);
  player.toggle = false;
  const input = now - player.lastInput <= 0.45 ? player.input : STILL;
  if (input === STILL) player.input = STILL;
  if (!player.inCar) {
    drive(player.pilot, input.x, input.y, content.rules.tower.pilotSpeed, FOOT_RADIUS, map, dt);
    pilotAction(player, players, battle, content.rules.tower, dt);
    return;
  }
  const car = player.car;
  const speed = content.vehicles.find(vehicle => vehicle.id === player.vehicle).speed * (1 + player.upgrades.speed);
  car.aim = input === STILL ? car.aim : input.aim;
  if (player.armor <= 0) return;
  drive(car, input.x, input.y, speed * (player.boosts.speed?.until > now ? player.boosts.speed.amount : 1), car.radius, map, dt);
  player.cooldown -= dt;
  if (!input.fire || player.cooldown > 0) return;
  const weapon = content.weapons.find(entry => entry.id === player.weapon);
  const boost = player.boosts.damage?.until > now ? player.boosts.damage.amount : 1;
  fire(battle, car, player.id, 'player', weapon, weapon.damage * (1 + player.upgrades.damage) * boost);
  player.cooldown = Math.max(0.055, weapon.interval * (1 - player.upgrades.fireRate));
}

export function predictPlayerMovement(source, input, content, map, dt) {
  const player = {
    ...source,
    car: source.car ? { ...source.car } : null,
    pilot: source.pilot ? { ...source.pilot } : null,
    upgrades: source.upgrades ?? { speed: 0 },
  };
  if (!player.car || !player.pilot || player.downed || player.respawn > 0) return player;
  if (input.toggle) toggleVehicle(player, map);
  if (!player.inCar) {
    drive(player.pilot, input.x, input.y, content.rules.tower.pilotSpeed, FOOT_RADIUS, map, dt);
  } else if (player.armor > 0) {
    const speed = content.vehicles.find(vehicle => vehicle.id === player.vehicle).speed * (1 + player.upgrades.speed);
    player.car.aim = input.aim;
    drive(player.car, input.x, input.y, speed, player.car.radius, map, dt);
  }
  return player;
}

function driveEnemies(battle, players, dt) {
  const targets = players.filter(player => player.connected && !player.downed).map(player => player.inCar ? player.car : player.pilot);
  for (const enemy of battle.enemies) {
    const target = targets.reduce((best, body) => !best || distance(enemy, body) < distance(enemy, best) ? body : best, null);
    if (!target) continue;
    const dx = target.x - enemy.x;
    const dy = target.y - enemy.y;
    const range = Math.hypot(dx, dy);
    const sight = wallHit(enemy.x, enemy.y, dx, dy, battle.map.obstacles) === Infinity;
    enemy.aim = Math.atan2(dy, dx);
    let direction = enemy.aim;
    if (!sight) {
      const choices = [0, 0.7, -0.7, 1.28, -1.28, 1.81, -1.81];
      const length = enemy.radius + 23;
      direction += choices.find(offset => !blocked(enemy.x + Math.cos(direction + offset) * length,
        enemy.y + Math.sin(direction + offset) * length, enemy.radius, battle.map)) ?? Math.PI / 2;
    }
    const advance = !sight || range > enemy.spec.range * 0.63 ? 1 : range < 65 ? -0.7 : 0.26;
    if (advance === 0.26) direction += Math.PI / 2;
    drive(enemy, Math.cos(direction) * advance, Math.sin(direction) * advance, enemy.spec.speed, enemy.radius, battle.map, dt);
    enemy.cooldown -= dt;
    if (sight && range <= enemy.spec.range && enemy.cooldown <= 0) {
      fire(battle, enemy, enemy.id, 'enemy', { ...enemy.spec, speed: 355, color: '#ff8a70', life: 1.45 }, enemy.damage);
      enemy.cooldown = enemy.spec.interval;
    }
  }
}

function applyHit(target, bullet, battle, players, rules, now) {
  if (target.spec) {
    target.health -= bullet.damage;
    if (target.health <= 0) event(battle, 'wreck', target.x, target.y, target.color);
    return;
  }
  if (target.inCar && target.armor > 0) {
    target.armor = Math.max(0, target.armor - bullet.damage);
    if (target.armor === 0) {
      target.car.vx = target.car.vy = 0;
      event(battle, 'wreck', target.car.x, target.car.y, target.car.color);
      if (battle.mode === 'versus') {
        target.respawnAt = now + rules.respawnSeconds;
        const owner = players.find(player => player.id === bullet.owner);
        if (owner) owner.score += rules.killScore;
      }
    }
    return;
  }
  target.health = Math.max(0, target.health - bullet.damage);
  if (target.health > 0) return;
  if (target.inCar) {
    const { x, y } = target.car;
    target.pilot = { x, y, vx: 0, vy: 0, heading: target.car.heading };
    target.inCar = false;
  }
  target.downed = true;
  target.action = null;
  event(battle, 'down', target.pilot.x, target.pilot.y, '#ff8064');
}

function advanceBullets(battle, players, rules, dt, now) {
  battle.bullets = battle.bullets.filter(bullet => {
    bullet.life -= dt;
    if (bullet.life <= 0) return false;
    const dx = bullet.vx * dt;
    const dy = bullet.vy * dt;
    let fraction = wallHit(bullet.x, bullet.y, dx, dy, battle.map.obstacles);
    let target = null;
    if (battle.mode === 'versus' || bullet.team === 'enemy') {
      for (const player of players) {
        if (bullet.owner === player.id || player.respawnAt || !player.connected || player.downed || player.guardUntil > now) continue;
        const hit = circleHit(bullet.x, bullet.y, dx, dy, player.inCar ? player.car : player.pilot, player.inCar ? player.car.radius : FOOT_RADIUS);
        if (hit < fraction) { fraction = hit; target = player; }
      }
    } else {
      for (const enemy of battle.enemies) {
        if (enemy.health <= 0) continue;
        const hit = circleHit(bullet.x, bullet.y, dx, dy, enemy, enemy.radius);
        if (hit < fraction) { fraction = hit; target = enemy; }
      }
    }
    if (fraction < Infinity) {
      if (target) applyHit(target, bullet, battle, players, rules, now);
      event(battle, 'hit', bullet.x + dx * fraction, bullet.y + dy * fraction, bullet.color);
      return false;
    }
    bullet.x += dx;
    bullet.y += dy;
    return bullet.x >= EDGE && bullet.x <= battle.map.width - EDGE && bullet.y >= EDGE && bullet.y <= battle.map.height - EDGE;
  });
  battle.enemies = battle.enemies.filter(enemy => enemy.health > 0);
}

export function dropPickup(battle, item, position) {
  if (!item || !position) return;
  battle.pickups.push({ id: `pickup-${++battle.serial}`, item, x: position[0], y: position[1] });
}

function pickups(battle, players, content, now) {
  const rules = content.rules[battle.mode];
  if (now >= battle.nextPickup && battle.pickups.length < rules.maxPickups) {
    const points = battle.map.pickups.filter(([x, y]) => battle.pickups.every(item => distance(item, { x, y }) > 18));
    const enabled = content.items.filter(item => item.weight > 0);
    let roll = Math.random() * enabled.reduce((sum, item) => sum + item.weight, 0);
    const item = enabled.find(entry => (roll -= entry.weight) < 0);
    dropPickup(battle, item, points[Math.floor(Math.random() * points.length)]);
    battle.nextPickup = now + rules.pickupSeconds;
  }
  battle.pickups = battle.pickups.filter(pickup => {
    const player = players.find(entry => entry.connected && entry.inCar && !entry.downed && !entry.respawnAt && entry.armor > 0 &&
      (pickup.item.effect !== 'repair' || entry.armor < entry.armorMax) && distance(entry.car, pickup) < entry.car.radius + 15);
    if (!player) return true;
    if (pickup.item.effect === 'repair') player.armor = Math.min(player.armorMax, player.armor + pickup.item.amount);
    else player.boosts[pickup.item.effect] = { amount: pickup.item.amount, until: now + pickup.item.duration };
    player.notice = { text: `取得 ${pickup.item.name}`, until: now + 2.6 };
    event(battle, 'pickup', pickup.x, pickup.y, pickup.item.color);
    return false;
  });
}

export function advanceBattle(battle, players, content, dt, now) {
  for (const player of players) movePlayer(player, players, battle, content, dt, now);
  driveEnemies(battle, players, dt);
  advanceBullets(battle, players, content.rules.versus, dt, now);
  pickups(battle, players, content, now);
}

export function awardUpgrade(player, upgrade) {
  const { effect, amount, heal } = upgrade;
  if (effect === 'armor') {
    player.armorMax += amount;
    player.armor = Math.min(player.armorMax, player.armor + heal);
  } else if (effect === 'pilot') {
    player.healthMax += amount;
    if (!player.downed) player.health = Math.min(player.healthMax, player.health + heal);
  } else {
    player.upgrades[effect] += amount;
  }
}
