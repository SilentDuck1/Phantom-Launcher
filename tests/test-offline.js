// Starts each Phantom version with the network blocked inside the launcher code, the way it
// runs with no internet: every connection fails as "host not found". Passes when the game
// still loads to its menu. Uses an offline test name, so no account is involved.
// Usage: node tests/test-offline.js [versions]   (default 1.21.11,1.21.1)
const Module = require('module');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');

// Block the network: TCP connections (used by https, tls and the request library) and fetch.
const realConnect = net.Socket.prototype.connect;
const attempts = [];
net.Socket.prototype.connect = function (...args) {
  const opts = typeof args[0] === 'object' && args[0] !== null ? args[0] : { port: args[0], host: args[1] };
  const host = opts.host || 'localhost';
  if (opts.path || /^(127\.|localhost$|::1$)/.test(host)) return realConnect.apply(this, args);
  attempts.push(host);
  process.nextTick(() => this.destroy(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })));
  return this;
};
globalThis.fetch = async (url) => {
  attempts.push(String(url).split('/')[2]);
  throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
};

const launcherDir = path.resolve(__dirname, '..');
const fakeElectron = { app: { getPath: () => process.env.APPDATA, isPackaged: false } };
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return fakeElectron;
  return load.call(this, request, ...rest);
};
const launcher = require(path.join(launcherDir, 'launcher.js'));
const { Authenticator } = require(path.join(launcherDir, 'node_modules', 'minecraft-launcher-core'));
const versions = (process.argv[2] || '1.21.11,1.21.1').split(',');

function gamePids() {
  return execFileSync('powershell', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='javaw.exe' or Name='java.exe'\" | Where-Object { $_.CommandLine -like '*\\.phantom\\*' } | ForEach-Object { $_.ProcessId }"],
  { windowsHide: true }).toString().split(/\s+/).filter(Boolean).map(Number);
}

(async () => {
  for (const version of versions) {
    const t0 = Date.now();
    const messages = [];
    let ready = false;
    let closed = null;
    try {
      await launcher.ensureInstalled((m) => messages.push(m), version);
      const auth = await Authenticator.getAuth('PhantomTest');
      await launcher.launchGame(auth, (m) => {
        messages.push(m);
        if (/is ready/.test(m)) ready = true;
      }, { version, onClose: (code) => { closed = code; } });
    } catch (err) {
      console.log(`FAIL ${version} could not start offline: ${err.message}`);
      continue;
    }
    for (let i = 0; i < 240 && !ready && closed === null; i++) await new Promise((r) => setTimeout(r, 1000));
    console.log(`${ready ? 'PASS' : 'FAIL'} ${version} loads with no internet${ready ? ` (${((Date.now() - t0) / 1000).toFixed(1)} s)` : ''}`
      + `${closed !== null ? `, game closed with code ${closed}` : ''}`);
    console.log(`  launcher messages: ${messages.filter((m) => !/^Downloading classes/.test(m)).join(' | ')}`);
    for (const pid of gamePids()) execFileSync('taskkill', ['/PID', String(pid)]);
    for (let i = 0; i < 30 && closed === null; i++) await new Promise((r) => setTimeout(r, 1000));
  }
  const hosts = [...new Set(attempts)];
  console.log(`blocked connection attempts: ${hosts.length ? hosts.join(', ') : 'none'}`);
  process.exit(0);
})();
