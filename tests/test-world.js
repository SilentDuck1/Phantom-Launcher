// Opens a throwaway copy of a world through the launcher's Worlds tab and checks:
// the live card naming the world, joining a server from inside the world
// (the game must leave the world and connect), and the recap listing the world.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [exe, ...exeArgs] = process.argv.slice(2);
const OUT = process.env.OUT;
const PORT = Number(process.env.CDP_PORT || 9381);
const VERSION = '1.21.11';
const root = path.join(process.env.APPDATA, '.phantom');
const inst = path.join(root, 'instances', VERSION);
const WORLD = 'Phantom Link Test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`); console.log(results[results.length - 1]); };
const gamePids = () => execFileSync('powershell', ['-NoProfile', '-Command',
  "Get-CimInstance Win32_Process -Filter \"Name='javaw.exe' or Name='java.exe'\" | Where-Object { $_.CommandLine -match '\\\\.phantom\\\\' } | ForEach-Object { $_.ProcessId }"],
{ windowsHide: true }).toString().split(/\s+/).filter(Boolean).map(Number);
const readLink = () => { try { return JSON.parse(fs.readFileSync(path.join(inst, 'phantom-link.json'), 'utf8')); } catch { return {}; } };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const src = path.join(root, 'saves', 'New World');
  const dst = path.join(root, 'saves', WORLD);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true, filter: (p) => !p.endsWith('session.lock') });

  const app = spawn(exe, [...exeArgs, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion', `--remote-debugging-port=${PORT}`], { cwd: (process.env.LAUNCHER_DIR || require('path').resolve(__dirname, '..')) || process.cwd() });
  const appLog = fs.createWriteStream(path.join(OUT, 'app.log'));
  app.stdout.pipe(appLog); app.stderr.pipe(appLog);
  app.on('exit', (code, sig) => console.log('APP EXITED', code, sig));
  let target = null;
  const t0 = Date.now();
  while (!target && Date.now() - t0 < 30000) {
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page' && /index\.html/.test(t.url)); } catch { /* not yet */ }
    if (!target) await sleep(200);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('close', () => { console.log('CDP CLOSED'); process.exit(2); });
  let id = 0;
  const pending = new Map();
  const problems = [];
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') problems.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails).slice(0, 400));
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
  await sleep(1500);

  // Open the world from the Worlds tab.
  await ev(`document.querySelector('.tab[data-view="worlds"]').click()`);
  await sleep(1000);
  await ev(`(() => { const s = document.getElementById('world-version'); s.value = '${VERSION}'; s.dispatchEvent(new Event('change')); })()`);
  await ev(`[...document.querySelectorAll('#world-list .row')].find(r => r.textContent.includes('${WORLD}')).querySelector('button.play').click()`);
  const clickAt = Date.now();
  let inWorld = false;
  for (let i = 0; i < 240 && !inWorld; i++) {
    await sleep(1000);
    inWorld = readLink().state === 'world';
  }
  check('game reports it is in the world', inWorld, `${((Date.now() - clickAt) / 1000).toFixed(1)} s, link=${JSON.stringify(readLink()).slice(0, 200)}`);
  await sleep(4000);
  await ev(`document.querySelector('.tab[data-view="home"]').click()`);
  await sleep(500);
  const card = await ev(`document.getElementById('live-card').innerText`);
  await shot('live-world.png');
  try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'shot-game.ps1'), path.join(OUT, 'game-world.png')]); } catch { /* optional */ }
  check('live card names the world', card.includes('New World') && /Singleplayer/.test(card), card.replace(/\s+/g, ' '));

  // Join a server from inside the world (an address nothing listens on): the game must save
  // and leave the world, then try to connect.
  fs.writeFileSync(path.join(inst, 'phantom-command.json'), JSON.stringify({ action: 'join', address: '127.0.0.1:1', name: 'Phantom test' }));
  let left = false;
  for (let i = 0; i < 30 && !left; i++) {
    await sleep(1000);
    left = readLink().state !== 'world';
  }
  await sleep(3000);
  try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'shot-game.ps1'), path.join(OUT, 'game-after-join.png')]); } catch { /* optional */ }
  const log = fs.readFileSync(path.join(inst, 'logs', 'latest.log'), 'utf8');
  check('join from inside a world leaves the world and connects', left && /Connecting to 127\.0\.0\.1, 1/.test(log), `state=${readLink().state}`);
  check('game still running after the join attempt', gamePids().length > 0);

  // Close normally and check the recap lists the world.
  while (Date.now() - clickAt < 75000) await sleep(1000);
  for (const pid of gamePids()) execFileSync('taskkill', ['/PID', String(pid)]);
  let recap = false;
  for (let i = 0; i < 40 && !recap; i++) {
    await sleep(1000);
    recap = await ev(`!document.getElementById('modal').hidden && document.querySelector('#modal-card h2')?.textContent === 'Session recap'`);
  }
  await shot('recap-world.png');
  const recapText = await ev(`document.getElementById('modal-card').innerText`);
  check('recap lists time in the world', recap && recapText.includes('World: New World'), recapText.replace(/\s+/g, ' ').slice(0, 250));
  const totals = (await ev('window.phantom.getPlaytime()')).totals;
  check('world playtime saved', (totals[`world:${WORLD}`] || 0) > 0, JSON.stringify(totals));
  check('no UI errors', problems.length === 0, problems.join(' | '));

  for (const pid of gamePids()) { try { execFileSync('taskkill', ['/F', '/PID', String(pid)]); } catch { /* gone */ } }
  await sleep(1500);
  fs.rmSync(dst, { recursive: true, force: true });
  ws.close();
  app.kill();
  process.exit(0);
})().catch((err) => { console.error('FAILED', err); process.exit(1); });
