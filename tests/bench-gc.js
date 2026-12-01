// Compares Java settings on the same scenario: start 1.21.11, open a copy of "New World",
// stay 60 seconds, close normally. Reports start time, time into the world, average FPS
// (from the Phantom mod's link file) and garbage-collection pauses from Java's GC log.
// Usage: node tests/bench-gc.js [configs] [runs]   configs: g1,zgc,g1-cds (default g1,zgc)
const Module = require('module');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const launcherDir = path.resolve(__dirname, '..');
const load = Module._load;
Module._load = function (r, ...a) {
  if (r === 'electron') return { app: { getPath: () => process.env.APPDATA, isPackaged: false } };
  return load.call(this, r, ...a);
};
const launcher = require(path.join(launcherDir, 'launcher.js'));
const { Client, Authenticator } = require(path.join(launcherDir, 'node_modules', 'minecraft-launcher-core'));

const VERSION = '1.21.11';
const WORLD = 'Phantom Bench';
const root = path.join(process.env.APPDATA, '.phantom');
const inst = launcher.instanceDir(VERSION);
const configs = (process.argv[2] || 'g1,zgc').split(',');
const runs = Number(process.argv[3] || 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cdsFile = path.join(root, 'bench.jsa');

// Java settings per config. "g1" is what the launcher uses today.
const G1 = launcher.JVM_FLAGS;
const FLAGS = {
  g1: () => G1,
  // G1 aiming for short pauses instead of the 200 ms server-style target.
  'g1-40': () => G1.map((f) => (f.startsWith('-XX:MaxGCPauseMillis=') ? '-XX:MaxGCPauseMillis=40' : f)),
  zgc: () => ['-XX:+UseZGC', '-XX:+ZGenerational', '-XX:+PerfDisableSharedMem', '-XX:+DisableExplicitGC', '-Dfabric.noGui=true'],
  'g1-cds': () => (fs.existsSync(cdsFile) ? [...G1, `-XX:SharedArchiveFile=${cdsFile}`] : [...G1, `-XX:ArchiveClassesAtExit=${cdsFile}`]),
};

let current = null;
const origLaunch = Client.prototype.launch;
Client.prototype.launch = function (opts) {
  // gc+phases adds ZGC's short pause lines ("Pause Mark Start 0.01ms"); G1 logs its pauses at gc level.
  opts.customArgs = [...current.flags, `-Xlog:gc,gc+phases:file=${current.gcLog}:uptime`];
  return origLaunch.call(this, opts);
};

const gamePids = () => execFileSync('powershell', ['-NoProfile', '-Command',
  "Get-CimInstance Win32_Process -Filter \"Name='javaw.exe'\" | Where-Object { $_.CommandLine -like '*\\.phantom\\*' } | ForEach-Object { $_.ProcessId }"])
  .toString().split(/\s+/).filter(Boolean);

function gcPauses(file) {
  const pauses = [];
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      // G1: "Pause Young (Normal) (G1 Evacuation Pause) 300M->100M(1024M) 12.345ms"
      // ZGC: "Pause Mark Start 0.012ms" style lines (generational ZGC: "Y: Pause Mark Start ...")
      if (/Concurrent/.test(line)) continue;
      const m = /Pause[^\n]*?(\d+\.\d+)ms\s*$/.exec(line);
      if (m) pauses.push(Number(m[1]));
    }
  } catch {
    // No log.
  }
  pauses.sort((a, b) => b - a);
  return pauses;
}

async function runOnce(name) {
  fs.rmSync(path.join(root, 'saves', WORLD), { recursive: true, force: true });
  fs.cpSync(path.join(root, 'saves', 'New World'), path.join(root, 'saves', WORLD), { recursive: true, filter: (p) => !p.endsWith('session.lock') });
  fs.rmSync(path.join(inst, 'phantom-link.json'), { force: true });
  current = { flags: FLAGS[name](), gcLog: path.join(root, `bench-gc-${name}.log`) };
  fs.rmSync(current.gcLog, { force: true });
  await launcher.ensureInstalled(() => {}, VERSION);
  const auth = await Authenticator.getAuth('PhantomBench');
  let closed = null;
  const t0 = Date.now();
  await launcher.launchGame(auth, () => {}, { version: VERSION, world: WORLD, onClose: (c) => { closed = c; } });
  let inWorldAt = null;
  const fps = [];
  for (let i = 0; i < 300 && closed === null; i++) {
    await sleep(1000);
    let link = null;
    try { link = JSON.parse(fs.readFileSync(path.join(inst, 'phantom-link.json'), 'utf8')); } catch { /* not yet */ }
    if (link && link.state === 'world') {
      if (!inWorldAt) inWorldAt = Date.now();
      if (Date.now() - inWorldAt > 5000) fps.push(link.fps);
      if (Date.now() - inWorldAt > 65000) break;
    }
  }
  const log = fs.readFileSync(path.join(inst, 'logs', 'latest.log'), 'utf8');
  const took = /Game took ([0-9.]+) seconds/.exec(log);
  for (const pid of gamePids()) { try { execFileSync('taskkill', ['/PID', pid], { stdio: 'ignore' }); } catch { /* already closing */ } }
  for (let i = 0; i < 60 && closed === null; i++) await sleep(1000);
  const pauses = gcPauses(current.gcLog);
  const total = pauses.reduce((a, b) => a + b, 0);
  const avgFps = fps.length ? Math.round(fps.reduce((a, b) => a + b, 0) / fps.length) : 0;
  const minFps = fps.length ? Math.min(...fps) : 0;
  console.log(`${name.padEnd(7)} start ${took ? took[1] + ' s' : '?'} | into world ${inWorldAt ? ((inWorldAt - t0) / 1000).toFixed(1) + ' s' : 'NO'}`
    + ` | FPS avg ${avgFps} low ${minFps} | GC pauses ${pauses.length}, total ${total.toFixed(0)} ms, worst ${pauses.slice(0, 3).map((p) => p.toFixed(1)).join(' / ')} ms`
    + ` | exit ${closed}`);
  fs.rmSync(path.join(root, 'saves', WORLD), { recursive: true, force: true });
}

(async () => {
  for (let r = 0; r < runs; r++) {
    for (const name of configs) await runOnce(name);
  }
  process.exit(0);
})().catch((err) => { console.error('FAILED', err); process.exit(1); });
