// End-to-end test of the new launcher features, driven through the app's own UI over CDP.
// Usage: node test-features.js <exe> [args...]   (env OUT = screenshot folder, CDP_PORT)
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const AdmZip = require(path.join((process.env.LAUNCHER_DIR || require('path').resolve(__dirname, '..')), 'node_modules', 'adm-zip'));

const [exe, ...exeArgs] = process.argv.slice(2);
const OUT = process.env.OUT;
const PORT = Number(process.env.CDP_PORT || 9371);
const VERSION = process.env.VERSION || '1.21.11';
const root = path.join(process.env.APPDATA, '.phantom');
const inst = path.join(root, 'instances', VERSION);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`); console.log(results[results.length - 1]); };

function gamePids() {
  const out = execFileSync('powershell', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='javaw.exe' or Name='java.exe'\" | Where-Object { $_.CommandLine -match '\\\\.phantom\\\\' } | ForEach-Object { $_.ProcessId }"],
  { windowsHide: true }).toString();
  return out.split(/\s+/).filter(Boolean).map(Number);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const app = spawn(exe, [...exeArgs, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion', `--remote-debugging-port=${PORT}`], { cwd: (process.env.LAUNCHER_DIR || require('path').resolve(__dirname, '..')) });
  const appLog = fs.createWriteStream(path.join(OUT, 'app.log'));
  app.stdout.pipe(appLog); app.stderr.pipe(appLog);
  app.on('exit', (code) => { console.log('APP EXITED', code); });
  let target = null;
  const t0 = Date.now();
  while (!target && Date.now() - t0 < 30000) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page' && /index\.html/.test(t.url));
    } catch { /* not yet */ }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('no window');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('close', () => { console.log('CDP CLOSED'); process.exit(2); });
  let id = 0;
  const pending = new Map();
  const problems = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') problems.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails).slice(0, 500));
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      problems.push(`console.${msg.params.type}: ` + msg.params.args.map((a) => a.value || a.description).join(' ').slice(0, 300));
    }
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
  const shot = async (name) => {
    const r = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), new Promise((ok) => setTimeout(() => ok({ result: { data: '' } }), 10000))]);
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'));
  };
  const tab = (v) => ev(`document.querySelector('.tab[data-view="${v}"]').click()`);
  const toasts = () => ev('window.__toasts.slice()');
  await send('Runtime.enable');
  await send('Page.enable');
  for (let i = 0; i < 100; i++) {
    try { if (await ev("document.readyState === 'complete' && !!document.getElementById('toast')")) break; } catch { /* navigating */ }
    await sleep(200);
  }
  await ev(`window.__toasts = []; new MutationObserver(() => { const t = document.getElementById('toast').textContent;
    if (t && window.__toasts[window.__toasts.length - 1] !== t) window.__toasts.push(t); })
    .observe(document.getElementById('toast'), { childList: true, characterData: true, subtree: true })`);
  await sleep(2000);
  await ev(`(() => { const s = document.getElementById('home-version'); s.value = '${VERSION}'; s.dispatchEvent(new Event('change')); })()`);

  // ---- Tabs render
  for (const v of ['mods', 'servers', 'worlds', 'skins', 'gallery', 'recent', 'home']) {
    await tab(v);
    await sleep(v === 'mods' ? 2500 : 900);
    await shot(`tab-${v}.png`);
  }
  check('all tabs open without errors', problems.length === 0, problems.join(' | '));

  // ---- Mod profiles
  await tab('mods');
  await ev(`(() => { const s = document.getElementById('mod-version'); s.value = '${VERSION}'; s.dispatchEvent(new Event('change')); })()`);
  await ev(`document.querySelector('.seg[data-panel="installed"]').click()`);
  await sleep(1200);
  const before = await ev(`window.phantom.listMods('${VERSION}')`);
  const note0 = await ev(`document.getElementById('profile-note').textContent`);
  await ev(`window.phantom.saveProfile({ version: '${VERSION}', name: 'ZZ test backup' })`);
  await ev(`(() => { const s = document.getElementById('profile-select'); s.value = 'Minimal'; s.dispatchEvent(new Event('change')); document.getElementById('profile-apply').click(); })()`);
  await sleep(1500);
  const minimal = await ev(`window.phantom.listMods('${VERSION}')`);
  const note1 = await ev(`document.getElementById('profile-note').textContent`);
  await shot('profiles-minimal.png');
  const onMinimal = minimal.filter((m) => m.enabled).map((m) => m.name);
  check('Minimal profile turns off extra mods', onMinimal.every((n) => /^(fabric-api|sodium|lithium|ferritecore|phantom)/i.test(n)) && /Using Minimal/.test(note1), `${note1}; on: ${onMinimal.join(', ')}`);
  await ev(`window.phantom.applyProfile({ version: '${VERSION}', name: 'ZZ test backup' })`);
  const after = await ev(`window.phantom.listMods('${VERSION}')`);
  check('custom profile restores the exact mod set', JSON.stringify(after) === JSON.stringify(before), note0);
  await ev(`window.phantom.deleteProfile({ version: '${VERSION}', name: 'ZZ test backup' })`);

  // ---- Wardrobe
  await tab('skins');
  await sleep(2500);
  const hadSkin = await ev(`!!currentSkin`);
  const wardrobeBefore = await ev(`window.phantom.listWardrobe().then(l => l.length)`);
  await ev(`document.getElementById('wardrobe-add').click()`);
  await sleep(1200);
  const wardrobe = await ev(`window.phantom.listWardrobe()`);
  await shot('wardrobe.png');
  check('Save to wardrobe stores the current skin', !hadSkin || wardrobe.length === wardrobeBefore + 1, `had skin ${hadSkin}, count ${wardrobe.length}`);
  if (hadSkin && wardrobe.length > wardrobeBefore) await ev(`window.phantom.removeFromWardrobe('${wardrobe[0].id}')`);

  // ---- Crash doctor: a broken test mod makes Fabric refuse to start
  const bad = path.join(inst, 'mods', 'crash-test-1.0.jar');
  const zip = new AdmZip();
  zip.addFile('fabric.mod.json', Buffer.from(JSON.stringify({ schemaVersion: 1, id: 'crashtest', version: '1.0', name: 'Crash Test', depends: { 'phantom-missing-library': '*' } })));
  zip.writeZip(bad);
  await tab('home');
  await ev('window.__toasts.splice(0)');
  await ev(`document.getElementById('hero-play').click()`);
  let crashShown = false;
  for (let i = 0; i < 120 && !crashShown; i++) {
    await sleep(1000);
    const _t = Date.now(); crashShown = await ev(`!document.getElementById('modal').hidden && document.querySelector('#modal-card h2')?.textContent === 'Minecraft crashed'`); if (i % 10 === 0 || Date.now() - _t > 500) console.log('crash poll', i, crashShown, Date.now() - _t, 'ms', JSON.stringify(await ev('window.__toasts.slice(-2)')));
  }
  await shot('crash-doctor.png');
  const crashText = await ev(`document.getElementById('modal-card').innerText`);
  check('crash doctor names the broken mod', crashShown && /Crash Test/.test(crashText), crashText.replace(/\s+/g, ' ').slice(0, 300));

  // "Turn off Crash Test and play" relaunches without it.
  await ev(`[...document.querySelectorAll('#modal-card button')].find(b => b.textContent.startsWith('Turn off')).click()`);
  const launchAt = Date.now();
  let ready = false;
  for (let i = 0; i < 180 && !ready; i++) {
    await sleep(1000);
    ready = (await toasts()).some((t) => /is ready/.test(t));
  }
  check('fixed game starts after turning the mod off', ready && fs.existsSync(`${bad}.disabled`), `${((Date.now() - launchAt) / 1000).toFixed(1)} s`);

  // ---- Live link
  await sleep(5000);
  const liveText = await ev(`document.getElementById('live-card').hidden ? 'hidden' : document.getElementById('live-card').innerText`);
  await shot('live-menu.png');
  const link = JSON.parse(fs.readFileSync(path.join(inst, 'phantom-link.json'), 'utf8'));
  check('live card shows the game in the menu', /In the menu/.test(liveText) && /FPS/.test(liveText) && link.state === 'menu', liveText.replace(/\s+/g, ' '));
  check('hero Play button shows Playing', await ev(`document.getElementById('hero-play').disabled && /Playing/.test(document.getElementById('hero-play').textContent)`));

  // Join command: an address nothing listens on, so the game shows its connect screen and fails safely.
  fs.writeFileSync(path.join(inst, 'phantom-command.json'), JSON.stringify({ action: 'join', address: '127.0.0.1:1', name: 'Phantom test' }));
  await sleep(4000);
  check('game picked up the join command', !fs.existsSync(path.join(inst, 'phantom-command.json')));
  try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'shot-game.ps1'), path.join(OUT, 'game-join.png')]); } catch { /* optional */ }

  // ---- Session recap: wait past a minute, then close the game normally.
  while (Date.now() - launchAt < 70000) await sleep(1000);
  for (const pid of gamePids()) execFileSync('taskkill', ['/PID', String(pid)]);
  let recap = false;
  for (let i = 0; i < 40 && !recap; i++) {
    await sleep(1000);
    recap = await ev(`!document.getElementById('modal').hidden && document.querySelector('#modal-card h2')?.textContent === 'Session recap'`);
  }
  await shot('session-recap.png');
  const recapText = await ev(`document.getElementById('modal-card').innerText`);
  check('session recap appears after closing', recap, recapText.replace(/\s+/g, ' ').slice(0, 200));
  const playtime = await ev(`window.phantom.getPlaytime()`);
  check('playtime is recorded', (playtime.totals[`version:${VERSION}`] || 0) > 60000, JSON.stringify(playtime.totals).slice(0, 200));
  check('live card hides after the game closes', await ev(`document.getElementById('live-card').hidden`));

  // ---- Server status with ping
  await ev('closeModal()');
  await tab('servers');
  await sleep(5000);
  await shot('servers.png');
  const serverText = await ev(`document.getElementById('server-list').innerText`);
  console.log('servers:', serverText.replace(/\s+/g, ' ').slice(0, 300));

  fs.rmSync(`${bad}.disabled`, { force: true });
  fs.rmSync(bad, { force: true });
  for (const pid of gamePids()) { try { execFileSync('taskkill', ['/F', '/PID', String(pid)]); } catch { /* gone */ } }
  check('no UI errors during the whole run', problems.length === 0, problems.join(' | '));
  ws.close();
  app.kill();
  console.log('\n' + results.join('\n'));
  process.exit(0);
})().catch((err) => { console.error('FAILED', err); process.exit(1); });
