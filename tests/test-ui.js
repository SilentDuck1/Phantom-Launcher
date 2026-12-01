// Screenshots of the new UI parts plus the older-world warning, without starting the game.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const [exe, ...exeArgs] = process.argv.slice(2);
const OUT = process.env.OUT;
const PORT = Number(process.env.CDP_PORT || 9391);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const app = spawn(exe, [...exeArgs, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion', `--remote-debugging-port=${PORT}`], { cwd: (process.env.LAUNCHER_DIR || require('path').resolve(__dirname, '..')) || process.cwd() });
  let target = null;
  const t0 = Date.now();
  while (!target && Date.now() - t0 < 30000) {
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page' && /index\.html/.test(t.url)); } catch { /* not yet */ }
    if (!target) await sleep(200);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const problems = [];
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') problems.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails).slice(0, 400));
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) problems.push('console: ' + msg.params.args.map((a) => a.value || a.description).join(' ').slice(0, 300));
  });
  const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => {
    // A step that never answers fails loudly instead of hanging the whole run.
    const r = await Promise.race([
      send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }),
      new Promise((_, no) => setTimeout(() => no(new Error(`no answer in 20 s from: ${expr.slice(0, 120)}`)), 20000)),
    ]);
    if (r.result.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result.result.value;
  };
  const shot = async (name) => fs.writeFileSync(path.join(OUT, name), Buffer.from((await Promise.race([send('Page.captureScreenshot', { format: 'png' }), new Promise((ok) => setTimeout(() => ok({ result: { data: '' } }), 10000))])).result.data, 'base64'));
  await send('Runtime.enable');
  await send('Page.enable');
  for (let i = 0; i < 100; i++) {
    try { if (await ev("document.readyState === 'complete' && !!document.getElementById('toast')")) break; } catch { /* loading */ }
    await sleep(200);
  }
  await sleep(2500);
  await shot('home.png');
  console.log('probe:', JSON.stringify(await ev("worldVersionOk('1.21.1', { world: 'New World', name: 'New World' }).then((r) => [r, document.getElementById('modal').hidden, document.getElementById('modal-card').innerText.slice(0, 80)]).catch((e) => 'ERR ' + e.message)")));
  await ev('closeModal()');
  console.log('world-version value before click:', 'see below');

  await ev(`document.getElementById('open-settings').click()`);
  await sleep(800);
  await shot('settings.png');
  console.log('settings:', (await ev(`document.getElementById('view-settings').innerText`)).replace(/\s+/g, ' ').slice(0, 300));

  await ev(`document.querySelector('.tab[data-view="mods"]').click()`);
  await sleep(800);
  await ev(`(() => { const s = document.getElementById('mod-version'); s.value = '1.21.1'; s.dispatchEvent(new Event('change')); })()`);
  await ev(`document.querySelector('.seg[data-panel="installed"]').click()`);
  await sleep(4000);
  console.log('update button (1.21.1):', await ev(`document.getElementById('mods-updates').textContent`));
  console.log('clicking updates'); await ev(`document.getElementById('mods-updates').click()`); console.log('clicked');
  await sleep(3000);
  console.log('shooting'); await shot('updates.png'); console.log('shot');
  console.log('updates modal:', (await ev(`document.getElementById('modal').hidden ? 'none' : document.getElementById('modal-card').innerText`)).replace(/\s+/g, ' ').slice(0, 300));
  await ev('closeModal()');

  await ev(`document.querySelector('.tab[data-view="worlds"]').click()`);
  await sleep(1000);
  await ev(`(() => { const s = document.getElementById('world-version'); s.value = '1.21.1'; s.dispatchEvent(new Event('change')); })()`);
  await sleep(800);
  console.log('worlds:', (await ev(`document.getElementById('world-list').innerText`)).replace(/\s+/g, ' ').slice(0, 200));
  console.log('select value:', await ev("document.getElementById('world-version').value"));
  await ev(`document.querySelector('#world-list button.play').click()`);
  await sleep(1500);
  await shot('older-world.png');
  console.log('older-world modal:', (await ev(`document.getElementById('modal').hidden ? 'NONE' : document.getElementById('modal-card').innerText`)).replace(/\s+/g, ' '));
  // The main process must refuse too, if something skips the warning.
  const toasts = [];
  await ev(`window.__t = []; window.phantom.onStatus((m) => window.__t.push(m))`);
  await ev(`window.phantom.play({ mode: 'microsoft', version: '1.21.1', world: 'New World' })`);
  await sleep(500);
  console.log('main process guard:', await ev('window.__t.join(" | ")'));
  await ev('closeModal()');

  for (const w of [800, 1000]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 560, deviceScaleFactor: 1, mobile: false });
    await ev(`document.querySelector('.tab[data-view="home"]').click()`);
    await sleep(800);
    await shot(`home-${w}.png`);
    console.log(`tabs fit at ${w}px:`, await ev(`(() => { const t = document.querySelector('.tabs').getBoundingClientRect(); const a = document.querySelector('.account').getBoundingClientRect(); return t.right <= a.left && t.left >= 0 && document.documentElement.scrollWidth <= ${w}; })()`));
  }
  console.log('UI problems:', problems.length ? problems.join(' | ') : 'none');
  ws.close();
  app.kill();
  process.exit(0);
})().catch((err) => { console.error('FAILED', err); process.exit(1); });
