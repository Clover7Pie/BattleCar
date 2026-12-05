import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createRooms, GameError } from './rooms.mjs';
import { loadContent } from './content.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/render.js', ['render.js', 'text/javascript; charset=utf-8']],
  ['/sound.js', ['sound.js', 'text/javascript; charset=utf-8']],
]);

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function body(request) {
  let data = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    data += chunk;
    if (data.length > 4096) throw new GameError('請求內容過大', 413);
  }
  try {
    const parsed = JSON.parse(data);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new GameError('請求格式有誤');
  }
}

export function createGameServer({
  contentPath = process.env.CONTENT_PATH ?? new URL('./data/content.json', import.meta.url),
  publicUrl = process.env.PUBLIC_URL,
} = {}) {
  let publicOrigin = null;
  if (publicUrl) {
    let url;
    try { url = new URL(publicUrl); }
    catch { throw new Error('PUBLIC_URL 必須是公開的 HTTP 或 HTTPS 網址'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
      throw new Error('PUBLIC_URL 必須是公開的 HTTP 或 HTTPS 網址，且不可包含路徑、帳密、查詢或片段');
    }
    publicOrigin = url.origin;
  }
  const content = loadContent(contentPath);
  const rooms = createRooms(content);
  const lanAddresses = Object.values(networkInterfaces()).flat().filter(entry => entry.family === 'IPv4' && !entry.internal).map(entry => entry.address);
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const asset = assets.get(url.pathname);
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'same-origin');
      if (request.method === 'GET' && asset) {
        const data = await readFile(new URL(`./public/${asset[0]}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-cache' });
        return response.end(data);
      }
      if (request.method === 'GET' && url.pathname === '/api/config') {
        const hostname = new URL(`http://${request.headers.host ?? 'localhost'}`).hostname;
        const bound = server.address();
        const showLan = ['localhost', '127.0.0.1', '[::1]'].includes(hostname) &&
          bound && typeof bound !== 'string' && ['0.0.0.0', '::'].includes(bound.address);
        return json(response, 200, { vehicles: content.vehicles, weapons: content.weapons,
          map: content.maps.find(map => map.id === content.rules.versus.map),
          lanAddresses: showLan ? lanAddresses : [], publicOrigin });
      }
      if (request.method === 'GET' && url.pathname === '/api/events') {
        return rooms.watch(url.searchParams.get('token'), response);
      }
      if (request.method === 'POST') {
        if (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host) {
          throw new GameError('請從遊戲頁面操作', 403);
        }
        const handlers = {
          '/api/room': data => rooms.create(data.mode),
          '/api/join': data => rooms.join(data.code),
          '/api/action': data => rooms.action(data.token, data),
          '/api/input': data => rooms.input(data.token, data),
        };
        const handler = Object.hasOwn(handlers, url.pathname) && handlers[url.pathname];
        if (handler) return json(response, 200, handler(await body(request)) ?? {});
      }
      return json(response, 404, { error: '找不到頁面' });
    } catch (error) {
      if (response.headersSent || response.destroyed) return response.end();
      if (error instanceof GameError) return json(response, error.status, { error: error.message });
      if (error.code === 'ENOENT') return json(response, 404, { error: '找不到頁面' });
      console.error(error);
      return json(response, 500, { error: '伺服器暫時無法處理，請稍後再試' });
    }
  });
  let previous = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const elapsed = Math.min(0.08, (now - previous) / 1000);
    previous = now;
    rooms.update(elapsed);
  }, 50);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '0.0.0.0';
  createGameServer().listen(port, host, () => console.log(`鐵律競場：http://localhost:${port}`));
}
