import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { after, before, test } from 'node:test';
import { once } from 'node:events';
import { openBrowser, until } from './browser.mjs';

const dist = resolve('dist');
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};
let browser;
let server;
let origin;

before(async () => {
  server = createServer(async (request, response) => {
    const rawPath = new URL(request.url, 'http://localhost').pathname;
    const pathname = rawPath === '/BattleCar' || rawPath.startsWith('/BattleCar/')
      ? rawPath.slice('/BattleCar'.length) || '/'
      : rawPath;
    const file = resolve(dist, `.${pathname === '/' ? '/index.html' : decodeURIComponent(pathname)}`);
    if (file !== dist && !file.startsWith(`${dist}${sep}`)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await openBrowser();
});

after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  await new Promise(resolveClose => server?.close(resolveClose) ?? resolveClose());
});

test('GitHub Pages 子路徑上的純靜態頁面可載入並執行爬塔', async t => {
  const page = await browser.page(`${origin}/BattleCar/`);
  t.after(page.close);
  assert.equal(await page.evaluate('document.documentElement.lang'), 'zh-Hant');
  await until(() => page.evaluate('!document.querySelector("#hero-solo").disabled'), '靜態遊戲資料未載入');
  for (let round = 0; round < 2; round++) {
    await page.click('#hero-solo');
    await page.click('#start-room');
    await page.click('[data-choice-type="route"]');
    await until(() => page.evaluate('document.querySelector("#stage-overlay").hidden'), '本機戰鬥未開始');
    await page.call('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyE', key: 'e' });
    await page.call('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyE', key: 'e' });
    await until(() => page.evaluate('document.querySelector("#status-line").textContent.includes("已下車")'),
      `第 ${round + 1} 次進房後未收到下車按鍵`);
    await page.click('#play-back');
  }
  assert.match(await page.evaluate('document.querySelector("#diag-fps").textContent'), /FPS/);
});
