/** 起一个独立的无头 Chrome（单独的临时 user-data-dir，不碰正在用的浏览器），用 DevTools 协议开页面、执行脚本。 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export async function launch(): Promise<{ open: (url: string) => Promise<Page>; close: () => Promise<void> }> {
  const profile = await mkdtemp(join(tmpdir(), 'nh-bughunt-chrome-'));
  const proc: ChildProcess = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps', '--disable-extensions',
    '--window-size=1280,900', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('Chrome 没有启动：' + buf.slice(0, 300))), 20000);
    proc.stderr!.on('data', (d) => {
      buf += String(d);
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); resolve(m[1]!); }
    });
    proc.on('exit', () => reject(new Error('Chrome 退出了：' + buf.slice(0, 300))));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('连不上 DevTools')); });
  let id = 0;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
    }
  };
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  return {
    async open(url: string) {
      const { targetId } = await send('Target.createTarget', { url });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Runtime.enable', {}, sessionId);
      await send('Page.enable', {}, sessionId);
      return new Page((m, p) => send(m, p, sessionId));
    },
    async close() {
      ws.close();
      proc.kill('SIGKILL');
      await new Promise((r) => setTimeout(r, 300));
      await rm(profile, { recursive: true, force: true }).catch(() => {});
    },
  };
}

export class Page {
  constructor(private readonly send: (method: string, params?: object) => Promise<any>) {}
  /** 在页面里执行一段表达式，返回它的值（可以是 Promise） */
  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`页面脚本出错：${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value as T;
  }
  async reload(): Promise<void> {
    await this.send('Page.reload', {});
    await new Promise((r) => setTimeout(r, 300));
    await this.until(`document.readyState === 'complete' && document.getElementById('title').textContent !== 'novel-harness'`);
  }
  async until(expression: string, ms = 15000): Promise<void> {
    const t0 = Date.now();
    for (;;) {
      if (await this.eval(expression).catch(() => false)) return;
      if (Date.now() - t0 > ms) throw new Error(`等不到：${expression}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
