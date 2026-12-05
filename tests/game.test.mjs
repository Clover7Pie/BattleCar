import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGameServer } from '../server.mjs';
import { openBrowser, until } from './browser.mjs';

let browser;
let server;
let origin;

before(async () => {
  server = createGameServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await openBrowser();
});

after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  await new Promise(resolve => server?.close(resolve) ?? resolve());
});

async function pageAt(t, address) {
  const page = await browser.page(address);
  t.after(page.close);
  return page;
}

async function invite(t, host, address) {
  await host.wait('#invite-url');
  const link = await host.evaluate('document.querySelector("#invite-url").value');
  return pageAt(t, `${address}/${new URL(link).search}`);
}

async function fixture(t, change, serverOptions = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'iron-circuit-content-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'content.json');
  const config = JSON.parse(await readFile(new URL('../data/content.json', import.meta.url), 'utf8'));
  change(config);
  await writeFile(file, JSON.stringify(config));
  const instance = createGameServer({ contentPath: file, ...serverOptions });
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  t.after(async () => {
    instance.closeAllConnections();
    await new Promise(resolve => instance.close(resolve));
  });
  return `http://127.0.0.1:${instance.address().port}`;
}

function text(page, selector) {
  return page.evaluate(target => document.querySelector(target).textContent, selector);
}

async function matches(page, selector, pattern) {
  return until(async () => {
    const value = await text(page, selector);
    return pattern.test(value) ? value : null;
  }, `${selector} 尚未顯示 ${pattern}`);
}

async function key(page, letter, type) {
  return page.call('Input.dispatchKeyEvent', { type, code: `Key${letter}`, key: letter.toLowerCase(), windowsVirtualKeyCode: letter.charCodeAt(0) });
}

async function hold(page, letter, ms) {
  await key(page, letter, 'rawKeyDown');
  await delay(ms);
  await key(page, letter, 'keyUp');
}

async function fireAt(page, x, y, ms = 170) {
  const point = await page.evaluate((aimX, aimY) => {
    const canvas = document.querySelector('#game-canvas');
    const box = canvas.getBoundingClientRect();
    return { x: box.left + box.width * aimX / canvas.width, y: box.top + box.height * aimY / canvas.height };
  }, x, y);
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
  await delay(ms);
  await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
}

async function capture(page, name) {
  const folder = process.env.SCREENSHOT_DIR;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  const { data } = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(join(folder, `${name}.png`), Buffer.from(data, 'base64'));
}

test('桌機瀏覽器能開啟繁中遊戲入口', async t => {
  const page = await pageAt(t, `${origin}/`);
  assert.equal(await page.evaluate('document.documentElement.lang'), 'zh-Hant');
  assert.match(await page.evaluate('document.title'), /鐵律競場/);
  await until(() => page.evaluate('!document.querySelector("#hero-versus").disabled'), '首頁尚未載入');
  await capture(page, 'home');
});

test('朋友用邀請連結加入同一間對戰房', async t => {
  const host = await browser.page(`${origin}/`);
  t.after(host.close);
  await host.click('#hero-versus');
  await host.wait('#invite-url');
  const invite = await host.evaluate('document.querySelector("#invite-url").value');
  assert.match(invite, /\?room=[A-Z0-9]{6}$/);
  const guest = await browser.page(`${origin}/${new URL(invite).search}`);
  t.after(guest.close);
  await guest.wait('#member-list');
  assert.equal(await guest.evaluate('document.querySelector("#room-count").textContent'), '2 / 4');
  await host.click('#start-room');
  await guest.wait('#game-canvas');
  assert.equal(await guest.evaluate('document.querySelector("#metric-label").textContent'), '剩餘時間');
  await delay(200);
  await capture(guest, 'match');
});

test('玩家可輸入房間邀請碼加入好友房', async t => {
  const host = await pageAt(t, `${origin}/`);
  await host.click('#hero-versus');
  await host.wait('#invite-url');
  const code = await host.evaluate('document.querySelector("#room-label").textContent.match(/[A-Z0-9]{6}/)[0]');

  const guest = await pageAt(t, `${origin}/`);
  await guest.evaluate(roomCode => {
    const input = document.querySelector('#room-code');
    input.value = roomCode.toLowerCase();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#join-room-form').requestSubmit();
  }, code);

  await guest.wait('#member-list');
  assert.equal(await guest.evaluate('document.querySelector("#room-count").textContent'), '2 / 4');
  assert.equal(await guest.evaluate('document.querySelector("#room-label").textContent'), `房間 ${code}`);
});

test('設定公開網址時邀請連結會使用公開網址', async t => {
  const address = await fixture(t, () => {}, { publicUrl: 'https://battle.example' });
  const host = await pageAt(t, `${address}/`);
  await host.click('#hero-versus');
  await host.wait('#invite-url');
  const invite = await host.evaluate('document.querySelector("#invite-url").value');
  assert.match(invite, /^https:\/\/battle\.example\/\?room=[A-Z0-9]{6}$/);
});

test('公開網址不可包含路徑或使用非 HTTP 協定', () => {
  assert.throws(() => createGameServer({ publicUrl: 'https://battle.example/game' }), /PUBLIC_URL/);
  assert.throws(() => createGameServer({ publicUrl: 'ftp://battle.example' }), /PUBLIC_URL/);
});

test('好友房容納四人並拒絕第五人', async t => {
  const host = await pageAt(t, `${origin}/`);
  await host.click('#hero-versus');
  const guests = [];
  for (let index = 0; index < 3; index++) {
    const guest = await invite(t, host, origin);
    await guest.wait('#member-list');
    guests.push(guest);
  }
  await matches(host, '#room-count', /^4 \/ 4$/);
  const extra = await invite(t, host, origin);
  await matches(extra, '#notice', /已有 4 名車手/);
  await host.click('#start-room');
  await Promise.all(guests.map(guest => guest.wait('#game-canvas')));
  assert.equal(await host.evaluate('document.querySelectorAll(".score-row").length'), 4);
});

test('兩個瀏覽器同步道具、命中、重生、積分與限時結果', async t => {
  const address = await fixture(t, config => {
    const map = config.maps[0];
    map.spawns = [[200, 360], [480, 360], [200, 520], [480, 520]];
    map.obstacles = [];
    map.pickups = [[260, 360]];
    for (const item of config.items) if (item.id !== 'flux') item.weight = 0;
    config.weapons[0].damage = 250;
    Object.assign(config.rules.versus, { seconds: 8, respawnSeconds: 0.9 });
  });
  const host = await pageAt(t, `${address}/`);
  await host.click('#hero-versus');
  const guest = await invite(t, host, address);
  await guest.wait('#member-list');
  await host.click('#start-room');
  await host.wait('#game-canvas');
  await guest.wait('#game-canvas');
  await hold(host, 'D', 355);
  await matches(host, '#status-line', /取得 增幅線圈/);
  await fireAt(host, 480, 360);
  await matches(host, '#scoreboard .score-row strong', /^1 分$/);
  await matches(guest, '#status-line', /重生倒數/);
  await matches(guest, '#vehicle-health', /^92 \/ 92$/);
  await until(() => guest.evaluate('document.querySelector("#stage-title").textContent === "對戰結束"'), '對戰未按時結束', 10000);
  assert.match(await text(host, '#stage-detail'), /車手 1 獲勝，取得 1 分/);
  assert.equal(await text(host, '#stage-detail'), await text(guest, '#stage-detail'));
});

test('單人可走完三大關，選擇升級並在下一場重置', async t => {
  const address = await fixture(t, config => {
    for (const map of config.maps) {
      map.obstacles = [];
      map.spawns = [[160, 360], [160, 260], [160, 460], [230, 360]];
      map.enemySpawns = [[430, 360]];
    }
    for (const encounter of config.encounters) encounter.enemies = encounter.enemies.slice(0, 1);
    for (const enemy of config.enemies) { enemy.speed = 0; enemy.health = 1; }
    config.upgrades = config.upgrades.filter(upgrade => upgrade.id === 'shell');
    config.rules.tower.upgradeOptions = 1;
    config.rules.tower.maxPickups = 0;
  });
  const page = await pageAt(t, `${address}/`);
  await page.click('#hero-solo');
  await page.click('#start-room');
  for (let act = 1; act <= 3; act++) {
    for (let stage = 1; stage <= 5; stage++) {
      await page.wait('[data-choice-type="route"]');
      assert.equal(await text(page, '#metric-label'), `第 ${act} / 3 大關`);
      assert.equal(await text(page, '#metric-value'), `${stage} / 5`);
      if (stage === 1 && act === 1) {
        assert.equal(await page.evaluate('document.querySelectorAll("[data-choice-type=route]").length'), 2);
        await capture(page, 'tower-route');
      }
      if (stage === 5) assert.equal(await text(page, '#stage-title'), '首領關');
      await page.click('[data-choice-type="route"]');
      await until(() => page.evaluate('document.querySelector("#stage-overlay").hidden'), '小關未開始');
      if (act === 1 && stage === 2) assert.equal(await text(page, '#vehicle-health'), '116 / 116');
      await fireAt(page, 430, 360);
      if (act < 3 || stage < 5) await page.click('[data-choice-type="upgrade"]');
    }
  }
  await page.wait('#return-lobby');
  assert.equal(await text(page, '#stage-title'), '挑戰通關');
  await page.click('#return-lobby');
  await page.click('#start-room');
  await page.click('[data-choice-type="route"]');
  await matches(page, '#vehicle-health', /^92 \/ 92$/);
});

function rescueFixture(config) {
  for (const map of config.maps) {
    map.obstacles = [];
    map.spawns = [[190, 360], [340, 360], [130, 460], [140, 260]];
    map.enemySpawns = [[500, 360], [925, 610]];
  }
  for (const encounter of config.encounters) encounter.enemies = [encounter.enemies[0]];
  Object.assign(config.enemies[0], { speed: 0, range: 215, damage: 25, interval: 0.23 });
  Object.assign(config.rules.tower, { maxPickups: 0, pilotHealth: 150, rescueSeconds: 0.65, rescueRange: 85, revivedHealth: 0.85 });
}

test('合作爬塔可中途取消救援，受傷時仍可救起隊友', async t => {
  const address = await fixture(t, rescueFixture);
  const host = await pageAt(t, `${address}/`);
  await host.click('[data-mode="coop"]');
  const guest = await invite(t, host, address);
  await guest.wait('#member-list');
  await host.click('#start-room');
  await guest.wait('[data-choice-type="route"]');
  assert.equal(await guest.evaluate('document.querySelector("[data-choice-type=route]").disabled'), true);
  await host.click('[data-choice="sweep"]');
  await matches(host, '#status-line', /剩餘 2 個敵人/);
  await matches(guest, '#status-line', /已倒地/);
  await hold(host, 'D', 505);
  await hold(host, 'E', 75);
  await matches(host, '#status-line', /已下車/);
  await key(host, 'F', 'rawKeyDown');
  await guest.wait('#rescue-hud');
  await key(host, 'F', 'keyUp');
  await until(() => guest.evaluate('document.querySelector("#rescue-hud").hidden'), '鬆開救援鍵後仍在救援');
  await matches(guest, '#status-line', /已倒地/);
  const healthBefore = Number((await text(host, '#pilot-health')).split(' / ')[0]);
  await key(host, 'F', 'rawKeyDown');
  await guest.wait('#rescue-hud');
  await matches(guest, '#status-line', /已下車/);
  await key(host, 'F', 'keyUp');
  assert.ok(Number((await text(host, '#pilot-health')).split(' / ')[0]) < healthBefore);
  await matches(host, '#stage-title', /挑戰結束/);
  await matches(guest, '#stage-detail', /全隊倒地/);
});

test('停駛時仍可下車修理，人物倒地會結束單人挑戰', async t => {
  const address = await fixture(t, config => {
    rescueFixture(config);
    for (const map of config.maps) map.enemySpawns = [[340, 360]];
    config.enemies[0].damage = 34;
    config.rules.tower.pilotHealth = 240;
  });
  const page = await pageAt(t, `${address}/`);
  await page.click('#hero-solo');
  await page.click('#start-room');
  await page.click('[data-choice="sweep"]');
  await matches(page, '#status-line', /車輛停駛/);
  await hold(page, 'E', 75);
  await matches(page, '#status-line', /已下車/);
  await hold(page, 'R', 320);
  assert.match(await text(page, '#vehicle-health'), /^[1-9]\d* \/ 92$/);
  await matches(page, '#stage-title', /挑戰結束/);
  assert.match(await text(page, '#stage-detail'), /車手倒地/);
});
