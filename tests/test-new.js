// End to end: setups, graphics tuning, HUD layout, shaders and resource packs, tray mode,
// the stats panel. Creates a throwaway "Test PvP" setup on 1.21.11, opens a copy of "New World"
// in it with a shader and the keystrokes HUD on, screenshots the game, then removes everything.
// Usage: OUT=<folder> node tests/test-new.js <Phantom.exe or electron.exe> [.]
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [exe, ...exeArgs] = process.argv.slice(2);
const OUT = process.env.OUT;
const PORT = Number(process.env.CDP_PORT || 9411);
const root = path.join(process.env.APPDATA, '.phantom');
const WORLD = 'Phantom Setup Test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`); console.log(results[results.length - 1]); };
const gamePids = () => execFileSync('powershell', ['-NoProfile', '-Command',
  "Get-CimInstance Win32_Process -Filter \"Name='javaw.exe' or Name='java.exe'\" | Where-Object { $_.CommandLine -like '*\\.phantom\\*' } | ForEach-Object { $_.ProcessId }"],
{ windowsHide: true }).toString().split(/\s+/).filter(Boolean).map(Number);

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const app = spawn(exe, [...exeArgs, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion', `--remote-debugging-port=${PORT}`], { cwd: path.resolve(__dirname, '..') });
  let target = null;
  for (let i = 0; i < 150 && !target; i++) {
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
    const r = await Promise.race([
      send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }),
      new Promise((_, no) => setTimeout(() => no(new Error(`no answer in 60 s from: ${expr.slice(0, 120)}`)), 60000)),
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
  await sleep(2000);

  // ---- Setups + graphics tuning
  await ev(`document.getElementById('open-settings').click()`);
  await sleep(1500);
  await ev(`(() => { document.getElementById('setup-name').value = 'Test PvP'; document.getElementById('setup-version').value = '1.21.11';
    document.getElementById('setup-form').requestSubmit(); })()`);
  await sleep(2500);
  const setups = await ev('window.phantom.listSetups()');
  const setup = setups.find((s) => s.name === 'Test PvP');
  check('new setup is created', !!setup && setup.version === '1.21.11', JSON.stringify(setup));
  const inst = path.join(root, 'instances', setup.id);
  const options = fs.readFileSync(path.join(inst, 'options.txt'), 'utf8');
  const plan = await ev('window.phantom.graphicsPlan()');
  check('new setup starts with graphics tuned to this PC', options.includes(`renderDistance:${plan.values.renderDistance}`) && options.includes(`simulationDistance:${plan.values.simulationDistance}`),
    `${plan.gpu} → ${plan.tier}`);
  check('setup shows in the Home version list', await ev(`[...document.getElementById('home-version').options].some(o => o.value === '${setup.id}' && o.text === 'Test PvP (1.21.11)')`));

  // ---- HUD: turn on keystrokes and armor; the layout reaches every setup's config.
  await ev(`(() => { const rows = [...document.querySelectorAll('#hud-modules .hud-module')];
    for (const r of rows) if (/Keystrokes|Armor/.test(r.textContent)) { const i = r.querySelector('input'); i.checked = true; i.dispatchEvent(new Event('change')); } })()`);
  await sleep(1500);
  await shot('settings.png');
  const hudFile = JSON.parse(fs.readFileSync(path.join(inst, 'config', 'phantom-hud.json'), 'utf8'));
  const hudMain = JSON.parse(fs.readFileSync(path.join(root, 'instances', '1.21.11', 'config', 'phantom-hud.json'), 'utf8'));
  check('HUD layout written to setups', hudFile.modules.keystrokes.on && hudFile.modules.armor.on && hudMain.modules.keystrokes.on);
  check('HUD preview shows the modules', await ev(`document.querySelector('.hud-corner.br').textContent.includes('W A S D')`));

  // ---- Shaders: browse, install (adds Iris), turn on.
  await ev(`document.querySelector('.tab[data-view="mods"]').click()`);
  await sleep(500);
  await ev(`(() => { const s = document.getElementById('mod-version'); s.value = '${setup.id}'; s.dispatchEvent(new Event('change')); })()`);
  await ev(`document.querySelector('#view-mods .seg[data-kind="shader"]').click()`);
  await sleep(4000);
  const shaderHits = await ev(`document.querySelectorAll('#mod-results .row').length`);
  const previews = await ev(`document.querySelectorAll('#mod-results img.preview').length`);
  await shot('shaders-browse.png');
  check('shader browse lists shaders with previews', shaderHits > 0 && previews > 0, `${shaderHits} results, ${previews} previews`);
  await ev(`window.phantom.modrinthInstall({ version: '${setup.id}', slug: 'complementary-reimagined', kind: 'shader' })`);
  const shaderPacks = fs.readdirSync(path.join(inst, 'shaderpacks'));
  const iris = fs.readdirSync(path.join(inst, 'mods')).filter((f) => f.toLowerCase().startsWith('iris'));
  check('installing a shader adds the pack and Iris', shaderPacks.length === 1 && iris.length === 1, `${shaderPacks} + ${iris}`);
  await ev(`document.querySelector('#view-mods .seg[data-panel="installed"]').click()`);
  await sleep(1500);
  await ev(`(() => { const i = document.querySelector('#pack-list input'); i.checked = true; i.dispatchEvent(new Event('change')); })()`);
  await sleep(1000);
  const irisProps = fs.readFileSync(path.join(inst, 'config', 'iris.properties'), 'utf8');
  check('turning a shader on sets Iris to use it', irisProps.includes(`shaderPack=${shaderPacks[0]}`) && irisProps.includes('enableShaders=true'));
  await shot('shaders-installed.png');

  // ---- Resource packs
  await ev(`document.querySelector('#view-mods .seg[data-kind="resourcepack"]').click()`);
  await sleep(1500);
  await ev(`window.phantom.modrinthInstall({ version: '${setup.id}', slug: 'default-dark-mode', kind: 'resourcepack' })`);
  await ev(`document.querySelector('#view-mods .seg[data-panel="installed"]').click()`);
  await sleep(1500);
  await ev(`(() => { const i = document.querySelector('#pack-list input'); i.checked = true; i.dispatchEvent(new Event('change')); })()`);
  await sleep(1000);
  const rp = fs.readdirSync(path.join(inst, 'resourcepacks'))[0];
  const opts2 = fs.readFileSync(path.join(inst, 'options.txt'), 'utf8');
  check('turning a resource pack on adds it to options.txt', !!rp && opts2.includes(`"file/${rp}"`), rp);

  // ---- Play: open a copy of New World in the new setup. Tray mode hides the launcher.
  fs.rmSync(path.join(root, 'saves', WORLD), { recursive: true, force: true });
  fs.cpSync(path.join(root, 'saves', 'New World'), path.join(root, 'saves', WORLD), { recursive: true, filter: (p) => !p.endsWith('session.lock') });
  await ev(`launch('${setup.id}', { world: '${WORLD}', name: 'Setup test world' })`);
  const t0 = Date.now();
  let inWorld = false;
  for (let i = 0; i < 300 && !inWorld; i++) {
    await sleep(1000);
    try { inWorld = JSON.parse(fs.readFileSync(path.join(inst, 'phantom-link.json'), 'utf8')).state === 'world'; } catch { /* not yet */ }
  }
  check('new setup downloads its mods and opens the world', inWorld, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
  check('launcher hid in the tray while playing', await ev(`document.visibilityState === 'hidden'`));
  await sleep(12000); // shaders compile on first use
  try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'shot-game.ps1'), path.join(OUT, 'game-shader-hud.png')]); } catch { /* optional */ }
  const log = fs.readFileSync(path.join(inst, 'logs', 'latest.log'), 'utf8');
  check('Iris loaded the shader', /Using shaderpack|shaderpack.*complementary/i.test(log), (log.match(/.*shaderpack.*/i) || [''])[0].slice(0, 120));
  for (const pid of gamePids()) execFileSync('taskkill', ['/PID', String(pid)]);
  let back = false;
  for (let i = 0; i < 40 && !back; i++) {
    await sleep(1000);
    back = await ev(`document.visibilityState === 'visible'`);
  }
  check('launcher came back when the game closed', back);
  await sleep(3000);
  await ev('closeModal()');

  // ---- Stats (top of Recent)
  await ev(`document.querySelector('.tab[data-view="recent"]').click()`);
  await sleep(1500);
  await shot('stats.png');
  check('stats panel shows playtime', await ev(`!document.getElementById('stats').hidden && document.querySelectorAll('#week-bars .week-bar').length === 8`),
    (await ev(`document.getElementById('stats').innerText`)).replace(/\s+/g, ' ').slice(0, 160));

  // ---- Clean up: remove the setup (to the Recycle Bin) and the world copy.
  for (let i = 0; i < 10 && gamePids().length; i++) await sleep(1000);
  await ev(`window.phantom.deleteSetup('${setup.id}')`);
  check('setup removed, shared worlds untouched', !fs.existsSync(inst) && fs.existsSync(path.join(root, 'saves', 'New World', 'level.dat')));
  fs.rmSync(path.join(root, 'saves', WORLD), { recursive: true, force: true });
  await ev(`(async () => { const h = await window.phantom.getHud(); h.modules.keystrokes.on = false; h.modules.armor.on = false; await window.phantom.setHud(h); })()`);
  check('no UI errors', problems.length === 0, problems.join(' | '));
  ws.close();
  app.kill();
  console.log('\n' + results.join('\n'));
  process.exit(0);
})().catch((err) => { console.error('FAILED', err); console.log(results.join('\n')); process.exit(1); });
