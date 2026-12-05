const tau = Math.PI * 2;
const themes = {
  steel: ['#242923', '#30362f', '#121713', '#e0ab53'],
  moss: ['#222b29', '#2b3b36', '#121c19', '#71ad94'],
  rust: ['#302820', '#42362a', '#1d1714', '#d2a364'],
  ember: ['#302721', '#402e28', '#211714', '#f28e66'],
};

function circle(ctx, x, y, radius, fill, line) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, tau);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (line) { ctx.strokeStyle = line; ctx.stroke(); }
}

function shape(ctx, points, fill, line) {
  ctx.beginPath();
  for (const [index, [x, y]] of points.entries()) {
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (line) { ctx.strokeStyle = line; ctx.stroke(); }
}

function light(ctx, x, y, radius, color) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, '#00000000');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function warehouse(ctx, [x, y, width, height], accent) {
  ctx.fillStyle = '#0c110d99';
  ctx.fillRect(x + 6, y + 10, width + 4, height + 3);
  ctx.fillStyle = '#181d19';
  ctx.fillRect(x, y + 7, width, height);
  const gradient = ctx.createLinearGradient(x, y, x, y + height);
  gradient.addColorStop(0, '#535c53');
  gradient.addColorStop(1, '#363c35');
  ctx.fillStyle = gradient;
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = '#86908265';
  ctx.strokeRect(x + 2, y + 2, width - 4, height - 4);
  ctx.fillStyle = '#171d19';
  ctx.fillRect(x + 12, y + 9, width - 24, height - 18);
  for (let row = y + 12; row < y + height - 9; row += 7) {
    ctx.fillStyle = '#68736965';
    ctx.fillRect(x + 14, row, width - 28, 2);
  }
  ctx.fillStyle = accent;
  ctx.fillRect(x + 4, y + 5, 3, 10);
  ctx.fillRect(x + width - 7, y + height - 15, 3, 10);
  circle(ctx, x + width - 6, y + 6, 1.6, '#b4b6a8');
  circle(ctx, x + 6, y + height - 6, 1.6, '#b4b6a8');
}

function mapLayer(map) {
  const canvas = document.createElement('canvas');
  canvas.width = map.width;
  canvas.height = map.height;
  const ctx = canvas.getContext('2d');
  const [base, tile, dark, accent] = themes[map.theme] ?? themes.steel;
  const { width, height } = map;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, width, height);
  for (let x = 28; x < width - 24; x += 34) {
    for (let y = 27; y < height - 24; y += 34) {
      const seed = (x * 33 + y * 159) % 34;
      ctx.globalAlpha = 0.13 + seed / 105;
      ctx.fillStyle = tile;
      ctx.fillRect(x, y, 32, 32);
      ctx.fillStyle = '#a6b6a0';
      ctx.fillRect(x + seed % 7, y + 8, 2, 1);
    }
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = `${accent}26`;
  ctx.setLineDash([8, 10]);
  for (const y of [height * 0.22, height * 0.78]) {
    ctx.beginPath(); ctx.moveTo(32, y); ctx.lineTo(width - 32, y); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = `${accent}18`;
  ctx.lineWidth = 3;
  circle(ctx, width / 2, height / 2, 77, null, `${accent}21`);
  ctx.lineWidth = 1;
  circle(ctx, width / 2, height / 2, 64, null, `${accent}2c`);
  for (const [x, y] of map.pickups) {
    circle(ctx, x, y, 21, '#11171245', `${accent}3c`);
    ctx.strokeStyle = `${accent}28`;
    ctx.strokeRect(x - 5, y - 5, 10, 10);
  }
  for (const [x, y] of map.spawns) {
    ctx.strokeStyle = '#73b99b36';
    ctx.strokeRect(x - 21, y - 21, 42, 42);
    ctx.strokeRect(x - 17, y - 17, 34, 34);
  }
  for (const obstacle of map.obstacles) warehouse(ctx, obstacle, accent);
  for (let index = 0; index < 4; index++) {
    const x = index % 2 ? width - 34 : 34;
    const y = index < 2 ? 36 : height - 36;
    light(ctx, x, y, 160, `${accent}24`);
    circle(ctx, x, y, 4, accent);
  }
  ctx.lineWidth = 35;
  ctx.strokeStyle = dark;
  ctx.strokeRect(5, 5, width - 10, height - 10);
  ctx.lineWidth = 2;
  ctx.strokeStyle = `${accent}5a`;
  ctx.strokeRect(24, 24, width - 48, height - 48);
  for (const [x, y] of [[29, 29], [width - 122, 29], [29, height - 45], [width - 122, height - 45]]) {
    for (let index = 0; index < 10; index++) {
      const start = x + index * 9;
      shape(ctx, [[start, y], [start + 4, y], [start + 11, y + 13], [start + 7, y + 13]], `${accent}5c`);
    }
  }
  return canvas;
}

function vehicle(ctx, body, armor, highlight, shield, time) {
  const { x, y, color, heading, aim, radius } = body;
  const r = radius / 22;
  const wreck = armor <= 0;
  if (highlight) {
    ctx.lineWidth = 1;
    circle(ctx, x, y, radius + 8, null, '#f9ce805d');
    ctx.fillStyle = '#f7cc78';
    ctx.fillRect(x - 3, y + radius + 5, 6, 2);
  }
  if (shield) circle(ctx, x, y, radius + 11 + Math.sin(time / 180) * 2, '#84d6da12', '#9be6e0');
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(heading);
  ctx.scale(r, r);
  ctx.fillStyle = '#0a0e0cb0';
  ctx.fillRect(-20, -13, 44, 32);
  for (const side of [-1, 1]) {
    const top = side * 12 - 5;
    ctx.fillStyle = '#141916'; ctx.fillRect(-20, top, 36, 10);
    for (let index = -16; index <= 13; index += 5) {
      ctx.fillStyle = '#69716a'; ctx.fillRect(index, top + 1, 2, 8);
    }
  }
  shape(ctx, [[-20,-11],[-12,-16],[11,-15],[21,-7],[21,7],[11,15],[-12,16],[-20,11]], wreck ? '#443a34' : color, '#171d19');
  shape(ctx, [[-15,-9],[-10,-13],[10,-11],[17,-7],[17,7],[9,11],[-10,13],[-15,9]], wreck ? '#282723' : '#3a4139', '#181b17');
  ctx.fillStyle = wreck ? '#a34b32' : '#f3d59c';
  ctx.fillRect(15, -9, 5, 3); ctx.fillRect(15, 6, 5, 3);
  ctx.fillStyle = '#f0654b'; ctx.fillRect(-19, -9, 3, 3); ctx.fillRect(-19, 6, 3, 3);
  ctx.strokeStyle = '#cdd6b969'; ctx.strokeRect(-15, -5, 10, 10);
  ctx.restore();

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(aim);
  ctx.scale(r, r);
  ctx.fillStyle = '#0e1411'; ctx.fillRect(2, -5, 27, 10);
  ctx.fillStyle = wreck ? '#64554a' : color; ctx.fillRect(4, -3, 24, 6);
  ctx.fillStyle = '#272e28'; ctx.fillRect(24, -4, 7, 8);
  circle(ctx, 0, 0, 9, '#202823', wreck ? '#564a41' : color);
  circle(ctx, 0, 0, 4, wreck ? '#372b25' : '#babbae');
  ctx.restore();
  if (wreck) light(ctx, x - 4, y - 1, 27, '#ee724951');
}

function pilot(ctx, state, color, time) {
  const body = state.pilot;
  ctx.save();
  ctx.translate(body.x, body.y);
  ctx.rotate(body.heading);
  if (state.downed) {
    shape(ctx, [[-11,-4],[-8,-6],[5,-6],[9,-3],[9,3],[5,6],[-8,6],[-11,4]], '#764c44', '#e18c75');
    circle(ctx, 11, 0, 3, '#efb49c');
  } else {
    const bend = state.action?.type === 'rescue' ? 1 + 2.5 * Math.sin(time / 88) : Math.hypot(body.vx, body.vy) > 5 ? Math.sin(time / 60) * 2 : 0;
    ctx.fillStyle = '#121b17'; ctx.fillRect(-8 - bend, -5, 11, 3); ctx.fillRect(-8 + bend, 2, 11, 3);
    circle(ctx, -1, 0, 7, '#404f45', color);
    circle(ctx, 4, 0, 4, '#d3c3a2');
    ctx.fillStyle = color;
    ctx.fillRect(2 + bend, -8, 7, 3); ctx.fillRect(2 + bend, 5, 7, 3);
  }
  ctx.restore();
  if (state.downed) {
    ctx.lineWidth = 2;
    circle(ctx, body.x, body.y, 17 + 2 * Math.sin(time / 110), null, '#fa806d');
    ctx.fillStyle = '#fa806d';
    ctx.fillRect(body.x - 1, body.y - 28, 2, 10); ctx.fillRect(body.x - 5, body.y - 24, 10, 2);
  }
}

function label(ctx, body, name, fraction, fill) {
  const y = body.y - (body.radius ?? 12) - 12;
  const width = Math.max(30, (body.radius ?? 16) * 1.8);
  ctx.fillStyle = '#131713'; ctx.fillRect(body.x - width / 2, y, width, 4);
  ctx.fillStyle = fill; ctx.fillRect(body.x - width / 2, y, width * Math.min(1, Math.max(0, fraction)), 4);
  ctx.font = '12px "Microsoft JhengHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.strokeStyle = '#191d17'; ctx.lineWidth = 3;
  ctx.strokeText(name, body.x, y - 6);
  ctx.fillStyle = '#f1eee0'; ctx.fillText(name, body.x, y - 6);
}

function pickup(ctx, entry, time) {
  const { x, y, item } = entry;
  light(ctx, x, y, 31 + Math.sin(time / 200) * 5, `${item.color}53`);
  shape(ctx, [[x,y-13],[x+13,y],[x,y+13],[x-13,y]], '#202923', item.color);
  ctx.font = 'bold 15px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = item.color; ctx.fillText(item.symbol, x, y + 0.5); ctx.textBaseline = 'alphabetic';
}

function shot(ctx, bullet) {
  const speed = Math.hypot(bullet.vx, bullet.vy) || 1;
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = bullet.color;
  ctx.beginPath(); ctx.moveTo(bullet.x - bullet.vx / speed * 13, bullet.y - bullet.vy / speed * 13);
  ctx.lineTo(bullet.x, bullet.y); ctx.stroke();
  circle(ctx, bullet.x, bullet.y, 2, '#fff2cc');
}

function effect(ctx, event, time) {
  const age = (time - event.time) / (event.kind === 'shot' ? 130 : 470);
  if (age < 0 || age > 1) return;
  const impact = ['wreck', 'revive', 'down'].includes(event.kind);
  ctx.save(); ctx.globalAlpha = (1 - age) ** 1.6;
  if (impact || event.kind === 'pickup') {
    light(ctx, event.x, event.y, 24 + age * 46, `${event.color}92`);
    circle(ctx, event.x, event.y, 5 + age * 29, null, event.color);
  }
  const count = impact ? 15 : 6;
  for (let index = 0; index < count; index++) {
    const angle = index * 2.37 + event.id * 2;
    const radius = age * (9 + 3 * (index % 5)) * (impact ? 2.5 : 1);
    ctx.fillStyle = event.color;
    ctx.fillRect(event.x + Math.cos(angle) * radius, event.y + Math.sin(angle) * radius, impact ? 4 : 2, 2);
  }
  ctx.restore();
}

export function createRenderer(canvas, onEffect) {
  const ctx = canvas.getContext('2d');
  let state;
  let snapshots = [];
  let predictedPlayer;
  let layer;
  let mapId;
  let serial;
  let lastEffect = 0;
  let effects = [];
  let aim;

  function interpolateBody(current, old, blend) {
    if (!old || Math.hypot(current.x - old.x, current.y - old.y) > 65) return { ...current };
    return { ...current, x: old.x + (current.x - old.x) * blend, y: old.y + (current.y - old.y) * blend };
  }

  function interpolatedState(time) {
    const newest = snapshots.at(-1)?.state ?? state;
    if (snapshots.length < 2) return newest;
    const target = time - 100;
    let older = snapshots[0];
    let newer = snapshots.at(-1);
    for (let index = 1; index < snapshots.length; index++) {
      if (snapshots[index].time >= target) {
        older = snapshots[index - 1];
        newer = snapshots[index];
        break;
      }
    }
    if (older.state.phase !== newer.state.phase || older.state.serial !== newer.state.serial) return newest;
    const blend = Math.max(0, Math.min(1, (target - older.time) / Math.max(1, newer.time - older.time)));
    const players = newer.state.players.map(player => {
      const old = older.state.players.find(entry => entry.id === player.id);
      if (!old) return player;
      return {
        ...player,
        car: player.car && old.car ? interpolateBody(player.car, old.car, blend) : player.car,
        pilot: player.pilot && old.pilot ? interpolateBody(player.pilot, old.pilot, blend) : player.pilot,
      };
    });
    const enemies = newer.state.enemies.map(enemy => {
      const old = older.state.enemies.find(entry => entry.id === enemy.id);
      return old ? interpolateBody(enemy, old, blend) : enemy;
    });
    return { ...newer.state, players, enemies };
  }

  function paint(time) {
    requestAnimationFrame(paint);
    if (!state || canvas.hidden || !layer) return;
    const visual = interpolatedState(time);
    const players = visual.players.map(player => player.id === visual.you.id && predictedPlayer
      ? { ...player, car: predictedPlayer.car, pilot: predictedPlayer.pilot, inCar: predictedPlayer.inCar }
      : player);
    ctx.drawImage(layer, 0, 0);
    for (const item of visual.pickups) pickup(ctx, item, time);
    for (const bullet of visual.bullets) shot(ctx, bullet);
    for (const unit of visual.enemies) {
      const body = unit;
      vehicle(ctx, body, unit.health, false, false, time);
      label(ctx, body, unit.name, unit.health / unit.healthMax, '#de816c');
    }
    for (const player of visual.phase === 'route' ? [] : players) {
      if (!player.car || player.respawn > 0 || !player.connected) continue;
      const isYou = player.id === visual.you.id;
      const car = { ...player.car };
      if (isYou && aim && player.inCar && visual.phase === 'battle') car.aim = Math.atan2(aim.y * visual.map.height - car.y, aim.x * visual.map.width - car.x);
      vehicle(ctx, car, player.armor, isYou && player.inCar, player.shield, time);
      if (player.inCar) label(ctx, car, isYou ? `${player.name}（你）` : player.name, player.armor / player.armorMax, car.color);
      else {
        const pilotBody = { ...player.pilot };
        if (player.action?.type === 'rescue') {
          const target = players.find(entry => entry.id === player.action.target);
          if (target?.pilot) {
            pilotBody.heading = Math.atan2(target.pilot.y - pilotBody.y, target.pilot.x - pilotBody.x);
            const x = (pilotBody.x + target.pilot.x) / 2;
            const y = (pilotBody.y + target.pilot.y) / 2;
            circle(ctx, x, y, 13 + Math.sin(time / 115) * 2, '#7febc11a', '#8edac3a0');
            ctx.fillStyle = '#111913'; ctx.fillRect(x - 20, y + 22, 40, 4);
            ctx.fillStyle = '#92ebca'; ctx.fillRect(x - 20, y + 22, 40 * player.action.progress, 4);
          }
        }
        if (player.action?.type === 'repair') {
          const target = players.find(entry => entry.id === player.action.target);
          if (target?.car) light(ctx, target.car.x, target.car.y, 26 + Math.sin(time / 70) * 5, '#f1ca6a63');
        }
        pilot(ctx, { ...player, pilot: pilotBody }, car.color, time);
        label(ctx, pilotBody, player.downed ? `${player.name} · 倒地` : player.name, player.downed ? 0 : isYou ? visual.you.health / visual.you.healthMax : 1, '#97d5b9');
      }
    }
    for (const entry of effects) effect(ctx, entry, time);
    effects = effects.filter(entry => time - entry.time < 480);
    if (aim && visual.phase === 'battle') {
      const x = aim.x * visual.map.width;
      const y = aim.y * visual.map.height;
      ctx.strokeStyle = '#f1d19bc7'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x - 8, y); ctx.lineTo(x + 8, y); ctx.moveTo(x, y - 8); ctx.lineTo(x, y + 8); ctx.stroke();
      circle(ctx, x, y, 5, null, '#f1d19bc7');
    }
  }

  requestAnimationFrame(paint);
  return {
    push(next) {
      if (mapId !== next.map.id) {
        mapId = next.map.id;
        layer = mapLayer(next.map);
        canvas.width = next.map.width;
        canvas.height = next.map.height;
        canvas.style.aspectRatio = `${next.map.width} / ${next.map.height}`;
      }
      if (serial !== next.serial) {
        serial = next.serial;
        lastEffect = 0;
        effects = [];
        aim = null;
        snapshots = [];
        predictedPlayer = null;
        state = null;
      }
      state = next;
      const arrived = performance.now();
      snapshots.push({ state: next, time: arrived });
      while (snapshots.length > 12 || snapshots.length > 2 && snapshots[0].time < arrived - 300) snapshots.shift();
      for (const entry of next.events) {
        if (entry.id <= lastEffect) continue;
        lastEffect = entry.id;
        effects.push({ ...entry, time: arrived });
        if (next.phase === 'battle') onEffect(entry.kind);
      }
    },
    predict(player) { predictedPlayer = player; },
    aim(point) { aim = point; },
    clear() { state = aim = predictedPlayer = null; snapshots = []; effects = []; serial = null; lastEffect = 0; },
  };
}

export function drawHero(canvas, map) {
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#1f231c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(442, 279);
  ctx.rotate(-0.25);
  ctx.scale(1.04, 0.75);
  ctx.translate(-595, -376);
  ctx.drawImage(mapLayer(map), 0, 0, 1200, 720);
  light(ctx, 616, 418, 300, '#df9b451f');
  light(ctx, 819, 323, 237, '#6ad4af27');
  for (const [index, body] of [
    { x: 632, y: 499, radius: 35, heading: -0.4, aim: -0.63, color: '#f6ba56' },
    { x: 835, y: 290, radius: 32, heading: 2.23, aim: 2.36, color: '#77c7a6' },
    { x: 995, y: 529, radius: 26, heading: -2.12, aim: -2.0, color: '#d97661' },
  ].entries()) {
    const trail = ctx.createLinearGradient(body.x, body.y, body.x - Math.cos(body.heading) * 155, body.y - Math.sin(body.heading) * 155);
    trail.addColorStop(0, `${body.color}60`); trail.addColorStop(1, '#00000000');
    ctx.strokeStyle = trail;
    ctx.lineWidth = 3;
    for (const side of [-1, 1]) {
      const x = body.x + Math.sin(body.heading) * side * 19;
      const y = body.y - Math.cos(body.heading) * side * 19;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - Math.cos(body.heading) * 155, y - Math.sin(body.heading) * 155); ctx.stroke();
    }
    ctx.lineWidth = 1;
    vehicle(ctx, body, 100, index === 0, false, 0);
    for (let i = 0; i < 5; i++) {
      const offset = 67 + i * 22;
      shot(ctx, { x: body.x + Math.cos(body.aim) * offset, y: body.y + Math.sin(body.aim) * offset,
        vx: Math.cos(body.aim), vy: Math.sin(body.aim), color: body.color });
    }
  }
  [0, 1, 2].forEach((index) => effect(ctx, { id: index, x: 736 + 24 * index, y: 413 - index * 16, color: '#f6b35e', kind: 'wreck', time: 0 }, 80 + index * 70));
  ctx.restore();
}
