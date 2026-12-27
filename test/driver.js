// Starts the real app with its own data folder and drives it over the DevTools protocol.
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const root = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, what, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const r = await fn();
    if (r) return r;
  }
  throw new Error(`Timed out: ${what}`);
}

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// args are more switches for the app, such as a stand-in microphone.
async function start(dataDir, env = process.env, focused = true, args = []) {
  const port = await freePort();
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(CLAUDE|ELECTRON_|NODE_OPTIONS)/i.test(k)));
  const child = spawn(require('electron'), ['.', `--user-data-dir=${dataDir}`, `--remote-debugging-port=${port}`, ...args], { cwd: root, env: { ...clean, CMUX_HIDDEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const exited = new Promise((r) => child.on('exit', r));
  const target = await until(
    () => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.url.endsWith('index.html'))).catch(() => null),
    'window'
  );
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let n = 0;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description);
    waiting.get(d.id)?.(d);
  };
  const cdp = (method, params = {}) =>
    new Promise((resolve) => {
      waiting.set(++n, resolve);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const run = async (expression) => {
    const { result } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  await cdp('Runtime.enable');
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: focused });
  await until(() => run('typeof env === "object" && document.readyState === "complete"'), 'renderer');
  const key = async (key, modifiers = 0, code = 0) => {
    const p = { key, modifiers, windowsVirtualKeyCode: code };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...p });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...p });
  };
  return {
    cdp, run, key, errors, exited,
    log: () => log,
    type: (text) => cdp('Input.insertText', { text }),
    enter: () => run('cmux.write(active.focus, "\\r"), focusedView().term.input("", true)'),
    screen: () => run(`(() => { const t = focusedView()?.term; if (!t) return ''; const b = t.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + '\\n'; return s.trimEnd(); })()`),
    shot: async (file) => fs.writeFileSync(file, Buffer.from((await cdp('Page.captureScreenshot')).result.data, 'base64')),
    close: async () => {
      cdp('Runtime.evaluate', { expression: 'window.close()' });
      const code = await Promise.race([exited, sleep(10000).then(() => { child.kill(); throw new Error('App did not close'); })]);
      if (code) throw new Error(`App ended with exit code ${code}`);
    },
  };
}
module.exports = { start, until, sleep };
