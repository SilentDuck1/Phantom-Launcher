// Drives the installed Phantom desktop app through its own UI (via the Chrome DevTools protocol):
// picks a version, types an offline name, clicks Play, follows the status messages, waits for
// the game to load, takes screenshots, then closes the game like a user would.
const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const exe = process.argv[2];
const outDir = process.argv[3];
const versions = (process.argv[4] || '1.21.11,1.21.1').split(',');
const PORT = Number(process.env.CDP_PORT || 9351);
const appData = process.env.APPDATA;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function screenshotDesktop(file) {
  const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing;
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;
$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;
$g=[System.Drawing.Graphics]::FromImage($bmp);$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size);
$bmp.Save('${file}',[System.Drawing.Imaging.ImageFormat]::Png)`;
  execFileSync('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true });
}

function gameProcesses() {
  const out = execFileSync('powershell', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='javaw.exe' or Name='java.exe'\" | Where-Object { $_.CommandLine -match '\\\\.phantom\\\\' } | ForEach-Object { $_.ProcessId }"],
  { windowsHide: true }).toString();
  return out.split(/\s+/).filter(Boolean).map(Number);
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const t0 = Date.now();
  const app = spawn(exe, ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion', `--remote-debugging-port=${PORT}`], { detached: false });
  let target = null;
  while (!target && Date.now() - t0 < 30000) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      target = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
    } catch { /* not up yet */ }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('App window never appeared');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const problems = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') problems.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails).slice(0, 400));
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      problems.push(`console.${msg.params.type}: ` + msg.params.args.map((a) => a.value || a.description).join(' ').slice(0, 300));
    }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const n = ++id;
    pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result.result.value;
  };
  const pageShot = async (name) => {
    const r = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), new Promise((ok) => setTimeout(() => ok({ result: { data: '' } }), 10000))]);
    fs.writeFileSync(path.join(outDir, name), Buffer.from(r.result.data, 'base64'));
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await evaluate("new Promise((r) => document.readyState === 'complete' ? r() : addEventListener('load', r))");
  console.log(`app window ready in ${Date.now() - t0} ms`);
  await sleep(1500);
  await pageShot('launcher-home.png');
  console.log('home:', JSON.stringify(await evaluate(`({
    account: document.getElementById('account-name').textContent,
    versions: [...document.getElementById('home-version').options].map(o => o.value),
    selected: document.getElementById('home-version').value,
    offlineVisible: !document.getElementById('offline-name').hidden,
  })`)));

  // Visit each tab once, to catch errors in any view.
  for (const view of ['mods', 'servers', 'worlds', 'skins', 'recent', 'home']) {
    await evaluate(`document.querySelector('.tab[data-view="${view}"]').click()`);
    await sleep(view === 'mods' ? 2500 : 700);
    if (view === 'mods') await pageShot('launcher-mods.png');
  }

  // Record status messages (the toast) as they change.
  await evaluate(`window.__toasts = []; new MutationObserver(() => {
    const t = document.getElementById('toast').textContent;
    if (t && window.__toasts[window.__toasts.length - 1] !== t) window.__toasts.push(t);
  }).observe(document.getElementById('toast'), { childList: true, characterData: true, subtree: true })`);

  for (const version of versions) {
    console.log(`\n=== ${version}`);
    await evaluate(`(() => { const s = document.getElementById('home-version'); s.value = '${version}'; s.dispatchEvent(new Event('change')); })()`);
    await evaluate(`(() => { const i = document.getElementById('offline-name'); i.value = 'PhantomTest'; i.dispatchEvent(new Event('input')); })()`);
    const logFile = path.join(appData, '.phantom', 'instances', version, 'logs', 'latest.log');
    const before = fs.existsSync(logFile) ? fs.statSync(logFile).mtimeMs : 0;
    await evaluate('window.__toasts.splice(0)');
    const clickAt = Date.now();
    await evaluate(`document.getElementById('hero-play').click()`);

    let loadedAt = null;
    let crashed = false;
    while (Date.now() - clickAt < 300000) {
      await sleep(1000);
      const toasts = await evaluate('window.__toasts.slice()');
      if (toasts.some((t) => /is ready/.test(t))) loadedAt = Date.now();
      if (toasts.some((t) => /Error|closed with an error/.test(t))) crashed = true;
      if (loadedAt || crashed) break;
    }
    const logOk = fs.existsSync(logFile) && fs.statSync(logFile).mtimeMs > before;
    if (logOk) {
      const log = fs.readFileSync(logFile, 'utf8');
      const took = /Game took ([0-9.]+) seconds/.exec(log);
      console.log(`log in instance folder: yes${took ? ', game reports ' + took[1] + ' s to start' : ''}`);
    } else console.log('log in instance folder: NO');
    console.log(`Play → game loaded: ${loadedAt ? ((loadedAt - clickAt) / 1000).toFixed(1) + ' s' : 'NO'}${crashed ? ' (ERROR)' : ''}`);
    if (loadedAt) {
      await sleep(6000); // let the title screen draw a few frames
      try { console.log(execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'shot-game.ps1'), path.join(outDir, `game-${version}.png`)]).toString().trim()); } catch (e) { console.log('shot failed', e.message); }
      const pids = gameProcesses();
      for (const pid of pids) execFile('taskkill', ['/PID', String(pid)], () => {});
      const closeBy = Date.now() + 40000;
      while (Date.now() < closeBy) {
        const toasts = await evaluate('window.__toasts.slice()');
        if (toasts.some((t) => /Game closed/.test(t))) break;
        await sleep(500);
      }
    }
    const toasts = await evaluate('window.__toasts.splice(0)');
    console.log('status messages:', toasts.join(' | '));
    const leftover = gameProcesses();
    if (leftover.length) {
      console.log('force-closing leftover game', leftover.join(','));
      for (const pid of leftover) execFile('taskkill', ['/F', '/PID', String(pid)], () => {});
    }
  }

  console.log('\nUI problems:', problems.length ? '\n  ' + problems.join('\n  ') : 'none');
  ws.close();
  app.kill();
  process.exit(0);
})().catch((err) => { console.error('FAILED', err); process.exit(1); });
