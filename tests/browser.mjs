import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

export async function until(check, message, timeout = 6000) {
  const expires = Date.now() + timeout;
  while (Date.now() < expires) {
    const result = await check();
    if (result) return result;
    await delay(45);
  }
  throw new Error(message);
}

async function connect(url) {
  const socket = new WebSocket(url);
  await once(socket, 'open');
  let sequence = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    clearTimeout(task.timer);
    if (message.error) task.reject(new Error(message.error.message));
    else task.resolve(message.result);
  };
  socket.onclose = () => {
    for (const task of pending.values()) {
      clearTimeout(task.timer);
      task.reject(new Error(`瀏覽器連線已關閉（${task.method}）`));
    }
    pending.clear();
  };
  return {
    call(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`瀏覽器操作逾時 ${method}`));
        }, 5000);
        pending.set(id, { resolve, reject, timer, method });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    close: () => socket.close(),
  };
}

export async function openBrowser() {
  const executable = [
    process.env.BROWSER_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(path => path && existsSync(path));
  if (!executable) throw new Error('請用 BROWSER_PATH 指定 Chrome、Chromium 或 Edge 執行檔');
  const profile = await mkdtemp(join(tmpdir(), 'iron-circuit-browser-'));
  const child = spawn(executable, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-extensions', '--disable-gpu', '--in-process-gpu', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    '--disable-features=CalculateNativeWinOcclusion',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: process.env.BROWSER_DEBUG ? 'inherit' : 'ignore', windowsHide: true });
  const exited = new Promise(resolve => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  let root;
  async function close() {
    if (root) {
      try { await root.call('Browser.close'); } catch { child.kill(); }
      root.close();
    } else child.kill();
    if (!await Promise.race([exited.then(() => true), delay(3000, false)])) {
      child.kill();
      await exited;
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  try {
    const endpoint = await until(async () => {
      try { return await readFile(join(profile, 'DevToolsActivePort'), 'utf8'); } catch { return null; }
    }, 'Chromium 未開啟除錯連線', 15000);
    const [port, path] = endpoint.trim().split(/\r?\n/);
    root = await connect(`ws://127.0.0.1:${port}${path}`);
    return {
      async page(url) {
        const { browserContextId } = await root.call('Target.createBrowserContext');
        const { targetId } = await root.call('Target.createTarget', { url: 'about:blank', browserContextId, width: 1440, height: 960 });
        const { sessionId } = await root.call('Target.attachToTarget', { targetId, flatten: true });
        const call = (method, params) => root.call(method, params, sessionId);
        await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
        const evaluate = async (expression, ...args) => {
          const code = typeof expression === 'function' ? `(${expression})(...${JSON.stringify(args)})` : expression;
          const { result, exceptionDetails } = await call('Runtime.evaluate', { expression: code, returnByValue: true, awaitPromise: true });
          if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
          return result.value;
        };
        async function goto(address) {
          await call('Page.navigate', { url: address });
          await until(() => evaluate(expected => {
            const target = new URL(expected);
            return location.origin === target.origin && location.pathname === target.pathname && document.readyState === 'complete';
          }, address), `頁面未載入 ${address}`);
        }
        await goto(url);
        return {
          goto, evaluate, call,
          async wait(selector) {
            await until(() => evaluate(target => Boolean(document.querySelector(target)?.getClientRects().length), selector), `缺少可見元素 ${selector}`);
          },
          async click(selector) {
            await this.wait(selector);
            await evaluate(target => document.querySelector(target).click(), selector);
          },
          close: () => root.call('Target.disposeBrowserContext', { browserContextId }),
        };
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
