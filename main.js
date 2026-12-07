const { app, BrowserWindow, ipcMain, shell, Menu, Tray } = require('electron');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { ensureInstalled, prepare, launchGame, listWorlds, listVersions, listUserMods, addUserMod, setUserModEnabled, installForVersion, checkModUpdates, updateMods, isRunning, anyRunning, instanceDir, newerWorldVersion, MC_VERSION, PHANTOM_VERSIONS, isSetup, mcOf, listSetups, setupLabel } = require('./launcher');
const { getAuthorization, signIn, signOut, offlineAuth, uploadSkin } = require('./auth');
const updater = require('./updater');
const features = require('./features');

// Launcher log: %APPDATA%phantom-launcherlogslauncher.log (the previous run is kept as
// launcher.old.log). Game output isn't copied here; each setup has its own logslatest.log.
// Requests from the window that fail or take over 5 seconds are written down, so a stuck
// launcher leaves a trace.
const logDir = path.join(app.getPath('userData'), 'logs');
const logFile = path.join(logDir, 'launcher.log');
try {
  fs.mkdirSync(logDir, { recursive: true });
  if (fs.existsSync(logFile)) fs.renameSync(logFile, path.join(logDir, 'launcher.old.log'));
} catch {
  // Logging is best effort.
}
function writeLog(level, args) {
  const text = args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  if (text.startsWith('[game]') || text.startsWith('[mclc]')) return;
  try {
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${level} ${text}
`);
  } catch {
    // Disk full or folder gone.
  }
}
for (const level of ['log', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    writeLog(level.toUpperCase(), args);
  };
}
process.on('uncaughtException', (err) => writeLog('FATAL', [err]));
process.on('unhandledRejection', (err) => writeLog('ERROR', ['Unhandled rejection:', err]));
const realHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => realHandle(channel, async (...args) => {
  const started = Date.now();
  try {
    return await handler(...args);
  } catch (err) {
    writeLog('ERROR', [`${channel} failed: ${err && err.message}`]);
    throw err;
  } finally {
    const took = Date.now() - started;
    if (took > 5000 && !['play', 'prepare', 'signin', 'packs:import', 'mods:update'].includes(channel)) {
      writeLog('SLOW', [`${channel} took ${took} ms`]);
    }
  }
});
writeLog('INFO', [`Phantom ${app.getVersion()} started`]);

let win;
let cachedName = null;

const serversFile = () => path.join(app.getPath('userData'), 'servers.json');

function readServers() {
  try {
    return JSON.parse(fs.readFileSync(serversFile(), 'utf8'));
  } catch {
    return [];
  }
}

function writeServers(list) {
  fs.mkdirSync(path.dirname(serversFile()), { recursive: true });
  fs.writeFileSync(serversFile(), JSON.stringify(list, null, 2));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 640,
    minWidth: 800,
    minHeight: 540,
    resizable: true,
    maximizable: true,
    fullscreenable: true,
    backgroundColor: '#0c0a12', // matches the UI, so there's no white flash while it loads
    show: false,
    icon: path.join(__dirname, 'icon.ico'),
    frame: false,
    title: 'Phantom',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    },
  });
  win.loadFile(path.join(__dirname, 'ui', 'v2', 'index.html'));
  // Show the window once the page has painted, instead of an empty frame first.
  win.once('ready-to-show', () => win.show());

  // F11 toggles fullscreen, Esc leaves it.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
    } else if (input.key === 'Escape' && win.isFullScreen()) {
      win.setFullScreen(false);
    }
  });
}

// Only one launcher at a time: opening it again brings the open window to the front.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();
    updater.start(send);
    features.refreshNews();
  });
}
app.on('window-all-closed', () => app.quit());

const send = (channel, payload) => win && win.webContents.send(channel, payload);

ipcMain.handle('update:get', () => updater.ready());
ipcMain.handle('update:install', () => {
  if (anyRunning()) throw new Error('Close Minecraft first, then update.');
  updater.install();
});

ipcMain.handle('account:get', async () => {
  if (cachedName) return cachedName;
  try {
    const auth = await getAuthorization();
    cachedName = auth ? auth.name : null;
  } catch (err) {
    console.error(err);
    cachedName = null;
  }
  return cachedName;
});

ipcMain.handle('signin', async () => {
  try {
    const auth = await signIn(({ userCode, verificationUri }) => {
      send('status', `Enter code ${userCode} in the browser window that just opened.`);
      shell.openExternal(verificationUri);
    });
    cachedName = auth.name;
    skinCache = null;
    send('account', cachedName);
    send('status', `Signed in as ${cachedName}.`);
  } catch (err) {
    console.error(err);
    send('status', `Error: ${err.message}`);
  }
});

ipcMain.handle('signout', () => {
  signOut();
  cachedName = null;
  skinCache = null;
  send('account', null);
  send('status', 'Signed out.');
});

// Custom title bar buttons: minimize, maximize or restore, close.
ipcMain.handle('win:control', (_event, action) => {
  if (!win) return;
  if (action === 'min') win.minimize();
  else if (action === 'max') (win.isMaximized() ? win.unmaximize() : win.maximize());
  else if (action === 'close') win.close();
});

ipcMain.handle('worlds:list', () => listWorlds());

ipcMain.handle('versions:list', () => listVersions());

ipcMain.handle('mods:list', (_event, version) => listUserMods(version));

ipcMain.handle('mods:add', (_event, { version, name, base64 }) => {
  return addUserMod(version, name, Buffer.from(base64, 'base64'));
});

ipcMain.handle('mods:toggle', (_event, { version, name, enabled }) => {
  return setUserModEnabled(version, name, enabled);
});

// Words that mark cheat clients and X-ray mods. Results with these in the name are hidden.
const BLOCKED_WORDS = ['wurst', 'meteor', 'xray', 'x-ray', 'aristois', 'liquidbounce', 'killaura', 'baritone', 'cheat', 'hack'];

const MODRINTH_CATEGORIES = [
  'optimization', 'adventure', 'utility', 'library', 'technology', 'magic', 'decoration',
  'worldgen', 'mobs', 'game-mechanics', 'equipment', 'food', 'storage',
  // shader styles and resource pack themes
  'realistic', 'semi-realistic', 'cartoon', 'fantasy', 'vanilla-like', 'simplistic', 'themed', 'combat', '16x', '32x',
];
// What Browse searches: mods, shaders (ones that run on Iris) or resource packs.
const BROWSE_TYPES = {
  mod: [['categories:fabric'], ['project_type:mod']],
  shader: [['categories:iris'], ['project_type:shader']],
  resourcepack: [['project_type:resourcepack']],
};

// Browses Modrinth Fabric mods for one version. Returns one page of results plus the total.
ipcMain.handle('modrinth:search', async (_event, { query, version, category, offset, kind = 'mod' }) => {
  if (!isSetup(version)) throw new Error('Pick a Minecraft version first.');
  if (!BROWSE_TYPES[kind]) throw new Error('Unknown type.');
  const q = String(query || '').trim().slice(0, 80);
  const facets = [[`versions:${mcOf(version)}`], ...BROWSE_TYPES[kind]];
  if (category) {
    if (!MODRINTH_CATEGORIES.includes(category)) throw new Error('Unknown category.');
    facets.push([`categories:${category}`]);
  }
  const start = Math.max(0, Math.min(1000, Number(offset) || 0));
  const index = q ? 'relevance' : 'downloads';
  const url = `https://api.modrinth.com/v2/search?query=${encodeURIComponent(q)}`
    + `&facets=${encodeURIComponent(JSON.stringify(facets))}&index=${index}&limit=20&offset=${start}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'PhantomLauncher/0.1.3' } });
  if (!res.ok) throw new Error(`Modrinth search failed (HTTP ${res.status}).`);
  const data = await res.json();
  const hits = data.hits
    .filter((h) => {
      const text = `${h.slug} ${h.title}`.toLowerCase();
      return !BLOCKED_WORDS.some((w) => text.includes(w));
    })
    .map((h) => ({
      slug: h.slug,
      title: h.title,
      description: h.description,
      icon: h.icon_url,
      downloads: h.downloads,
      author: h.author,
      // A screenshot for shaders and resource packs, where the look is the point.
      preview: kind !== 'mod' && typeof h.featured_gallery === 'string' && h.featured_gallery.startsWith('https://cdn.modrinth.com/')
        ? h.featured_gallery : null,
    }));
  return { hits, total: data.total_hits };
});

ipcMain.handle('modrinth:install', async (_event, { version, slug, kind = 'mod' }) => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(slug || '')) throw new Error('That mod id is not valid.');
  if (kind === 'mod') await installForVersion(version, slug);
  else await packs.installPack(version, slug, kind, (msg) => send('status', msg));
  return slug;
});

// Shader and resource packs in a setup
const packs = require('./packs');
ipcMain.handle('packs:list', (_event, { version, kind }) => packs.listPacks(version, kind));
ipcMain.handle('packs:set', (_event, { version, kind, name, enabled }) => packs.setPack(version, kind, name, enabled));

// Minecraft's status ping: varint-framed packets, then a JSON reply with name, players, MOTD and icon.
function varint(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    bytes.push(b);
  } while (v);
  return Buffer.from(bytes);
}

function readVarint(buf, offset) {
  let value = 0;
  let shift = 0;
  let i = offset;
  for (;;) {
    if (i >= buf.length) return null;
    const b = buf[i++];
    value |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return { value, next: i };
    shift += 7;
    if (shift > 28) throw new Error('Bad reply from server.');
  }
}

function mcString(s) {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([varint(b.length), b]);
}

function framed(...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([varint(body.length), body]);
}

function flattenText(component) {
  if (typeof component === 'string') return component.replace(/§./g, '');
  if (!component || typeof component !== 'object') return '';
  const own = component.text || '';
  const extra = Array.isArray(component.extra) ? component.extra.map(flattenText).join('') : '';
  return (own + extra).replace(/§./g, '');
}

function pingServer(address, timeoutMs = 4000) {
  const [host, portText] = address.split(':');
  const port = Number(portText) || 25565;
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let buffer = Buffer.alloc(0);
    let done = false;
    const finish = (err, result) => {
      if (done) return;
      done = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(result);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error('Timed out.')));
    socket.on('error', (err) => finish(err));
    let sentAt = 0;
    socket.on('connect', () => {
      sentAt = Date.now();
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port);
      // Handshake (id 0, protocol 767, host, port, next state 1 = status), then the status request.
      socket.write(framed(varint(0), varint(767), mcString(host), portBuf, varint(1)));
      socket.write(framed(varint(0)));
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const len = readVarint(buffer, 0);
      if (!len || buffer.length < len.next + len.value) return;
      try {
        const body = buffer.subarray(len.next, len.next + len.value);
        const id = readVarint(body, 0);
        const strLen = readVarint(body, id.next);
        const json = body.subarray(strLen.next, strLen.next + strLen.value).toString('utf8');
        const info = JSON.parse(json);
        finish(null, {
          online: true,
          ping: Date.now() - sentAt,
          motd: flattenText(info.description).trim(),
          players: info.players ? { online: info.players.online, max: info.players.max } : null,
          version: info.version ? info.version.name : '',
          favicon: typeof info.favicon === 'string' && info.favicon.startsWith('data:image/png;base64,')
            ? info.favicon
            : null,
        });
      } catch (err) {
        finish(err);
      }
    });
  });
}

ipcMain.handle('servers:ping', async (_event, address) => {
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(address || '')) return { online: false, error: 'Bad address.' };
  try {
    return await pingServer(address);
  } catch (err) {
    return { online: false, error: err.message };
  }
});

// Your current skin, read from your Minecraft profile (the skin marked ACTIVE).
// The skin is kept for 10 minutes, so switching tabs doesn't download it again.
let skinCache = null; // { at, value }
const SKIN_CACHE_MS = 10 * 60 * 1000;

ipcMain.handle('skin:current', async () => {
  if (skinCache && Date.now() - skinCache.at < SKIN_CACHE_MS) return skinCache.value;
  const value = await readCurrentSkin();
  skinCache = value ? { at: Date.now(), value } : null;
  return value;
});

// Starts getting a version ready (Java, Fabric, mods) in the background, so Play starts faster.
ipcMain.handle('prepare', async (_event, version) => {
  try {
    await prepare(String(version || ''));
  } catch (err) {
    // Play will show the error if it happens again; the background run stays quiet.
    console.error('Background prepare failed:', err.message);
  }
});

async function readCurrentSkin() {
  const auth = await getAuthorization();
  if (!auth) return null;
  const res = await fetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${auth.access_token}`, 'User-Agent': 'PhantomLauncher/0.1.3' },
  });
  if (!res.ok) throw new Error(`Could not read your profile (HTTP ${res.status}).`);
  const profile = await res.json();
  const skins = profile.skins || [];
  const skin = skins.find((s) => s.state === 'ACTIVE') || skins[0];
  const variant = skin && skin.variant ? skin.variant.toLowerCase() : 'classic';
  if (!skin) return { name: profile.name, variant, dataUri: null };
  const tex = await fetch(skin.url);
  if (!tex.ok) throw new Error('Could not download your skin.');
  const buf = Buffer.from(await tex.arrayBuffer());
  return { name: profile.name, variant, dataUri: `data:image/png;base64,${buf.toString('base64')}` };
}

// Friends are stored on this PC. Live status needs a Phantom friends service, which doesn't exist yet.
const friendsFile = () => path.join(app.getPath('userData'), 'friends.json');

function readFriends() {
  try {
    return JSON.parse(fs.readFileSync(friendsFile(), 'utf8'));
  } catch {
    return [];
  }
}

function writeFriends(list) {
  fs.mkdirSync(path.dirname(friendsFile()), { recursive: true });
  fs.writeFileSync(friendsFile(), JSON.stringify(list, null, 2));
}

ipcMain.handle('friends:list', () => readFriends());

ipcMain.handle('friends:add', (_event, name) => {
  const clean = String(name || '').trim();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(clean)) {
    throw new Error('Minecraft names are 3-16 letters, numbers or underscores.');
  }
  const list = readFriends();
  if (list.some((f) => f.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error('That friend is already in your list.');
  }
  list.push({ name: clean, added: Date.now() });
  writeFriends(list);
  return list;
});

ipcMain.handle('friends:remove', (_event, name) => {
  const list = readFriends().filter((f) => f.name !== name);
  writeFriends(list);
  return list;
});

ipcMain.handle('servers:list', () => readServers());

ipcMain.handle('servers:add', (_event, { name, address }) => {
  const cleanName = (name || '').trim().slice(0, 40);
  const cleanAddress = (address || '').trim();
  if (!cleanName) throw new Error('Give the server a name.');
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(cleanAddress)) {
    throw new Error('Address must look like play.example.net or play.example.net:25565.');
  }
  const list = readServers().filter((s) => s.address !== cleanAddress);
  list.push({ name: cleanName, address: cleanAddress });
  writeServers(list);
  return list;
});

ipcMain.handle('servers:remove', (_event, address) => {
  const list = readServers().filter((s) => s.address !== address);
  writeServers(list);
  return list;
});

// opts: { mode: 'offline' | 'microsoft', offlineName, version, world, server }
ipcMain.handle('play', async (_event, opts = {}) => {
  const progress = (msg) => send('status', msg);
  try {
    const version = opts.version || MC_VERSION;
    if (!isSetup(version)) throw new Error('That setup no longer exists.');

    let auth;
    if (opts.mode === 'offline') {
      if (!/^[A-Za-z0-9_]{3,16}$/.test(opts.offlineName || '')) {
        throw new Error('Offline name must be 3-16 letters, numbers or underscores.');
      }
      auth = await offlineAuth(opts.offlineName);
    } else {
      auth = await getAuthorization();
      if (!auth) throw new Error('Sign in with your Microsoft account first.');
      cachedName = auth.name;
      if (auth.offlineFallback) progress("No internet: using your last sign-in. Singleplayer works; servers need a connection.");
    }

    if (opts.world && !/^[^\\/:*?"<>|]{1,100}$/.test(opts.world)) {
      throw new Error('That world name is not valid.');
    }
    if (opts.server && !/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(opts.server)) {
      throw new Error('That server address is not valid.');
    }

    // Joining a server while a Phantom game is open: the open game switches to it, even when
    // "Join with" names the other version (it would otherwise start a second game).
    if (opts.server) {
      const open = [version, ...listSetups().map((x) => x.id).filter((v) => v !== version)].find((v) => isRunning(v));
      if (open) {
        if (features.joinInRunningGame(open, opts.server, opts.name || opts.server)) {
          progress(`Joining ${opts.name || opts.server} in your open ${setupLabel(open)}...`);
          return;
        }
        throw new Error(`${setupLabel(open)} is still starting. Join once its menu shows, or close it first.`);
      }
    }

    // A world saved in a newer version can be damaged by an older one, so the launcher asks first.
    if (opts.world && !opts.allowOlder) {
      const saved = newerWorldVersion(opts.world, mcOf(version));
      if (saved) {
        throw new Error(`${opts.name || opts.world} was saved in Minecraft ${saved}. Opening it in ${mcOf(version)} can damage it.`);
      }
    }

    // Every setup runs Fabric with the Phantom mod; this installs whatever is missing.
    await ensureInstalled(progress, version);
    features.syncHud(version); // the HUD layout from the launcher's HUD settings
    features.syncPhantomFeatures(version); // zoom, armor warning, overlays (Settings → Phantom features)
    features.syncNews(version); // news for the menu's News screen
    let startedAt = Date.now();
    await launchGame(auth, progress, {
      version,
      world: opts.world,
      server: opts.server,
      onStart: () => {
        startedAt = Date.now();
        features.startSession(version, (channel, payload) => {
          send(channel, payload);
          if (channel === 'game:live') onLive(payload);
        });
      },
      onClose: (code) => {
        const recap = features.endSession(version, code);
        let crash = null;
        if (code !== 0) {
          try {
            crash = features.diagnoseCrash(version, startedAt);
          } catch (err) {
            console.error('Crash check failed:', err);
          }
        }
        send('game:live', { version, running: false });
        onLive({ version, running: false });
        send('game:closed', { recap, crash, opts: { ...opts, version } });
      },
    });
    progress('Minecraft is starting...');
  } catch (err) {
    console.error(err);
    send('status', `Error: ${err.message}`);
  }
});

// Applies a skin to the signed-in account. Needs Mojang approval to work.
ipcMain.handle('skin:apply', async (_event, { base64, variant }) => {
  try {
    const auth = await getAuthorization();
    if (!auth) throw new Error('Sign in with your Microsoft account first.');
    if (!['classic', 'slim'].includes(variant)) throw new Error('Pick Classic or Slim.');
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0 || buffer.length > 1024 * 1024) {
      throw new Error('Skin file must be a PNG under 1 MB.');
    }
    await uploadSkin(auth, buffer, variant);
    skinCache = null;
    send('status', 'Skin updated.');
  } catch (err) {
    console.error(err);
    send('status', `Error: ${err.message}`);
  }
});

// ---------------------------------------------------------------------------------------------
// Live game link, sessions and playtime
ipcMain.handle('game:live', () => features.liveSessions());
ipcMain.handle('playtime:get', () => features.readPlaytime());

// Crash doctor
ipcMain.handle('crash:disable', (_event, { version, file }) => setUserModEnabled(version, file, false));
ipcMain.handle('crash:open', (_event, { version, file }) => {
  // Only crash reports and logs inside that version's folder can be opened.
  const root = path.resolve(instanceDir(String(version || '')));
  const target = path.resolve(String(file || ''));
  const inside = ['crash-reports', 'logs'].some((d) => path.dirname(target) === path.join(root, d));
  if (!isSetup(version) || !inside || !fs.existsSync(target)) throw new Error('That report was not found.');
  shell.openPath(target);
});

// Mod profiles
ipcMain.handle('profiles:list', (_event, version) => features.listProfiles(version));
ipcMain.handle('profiles:apply', (_event, { version, name }) => features.applyProfile(version, name));
ipcMain.handle('profiles:save', (_event, { version, name }) => features.saveProfile(version, name));
ipcMain.handle('profiles:delete', (_event, { version, name }) => features.deleteProfile(version, name));

// Screenshot gallery
ipcMain.handle('shots:list', () => features.listScreenshots());
ipcMain.handle('shots:thumb', (_event, p) => features.screenshotThumb(p));
ipcMain.handle('shots:full', (_event, p) => features.screenshotFull(p));
ipcMain.handle('shots:copy', (_event, p) => features.copyScreenshot(p));
ipcMain.handle('shots:reveal', (_event, p) => features.revealScreenshot(p));
ipcMain.handle('shots:delete', (_event, p) => features.deleteScreenshot(p));

// Skin wardrobe
ipcMain.handle('wardrobe:list', () => features.listWardrobe());
ipcMain.handle('wardrobe:save', (_event, data) => features.saveToWardrobe(data));
ipcMain.handle('wardrobe:remove', (_event, id) => features.removeFromWardrobe(id));
ipcMain.handle('wardrobe:use', async (_event, id) => {
  const auth = await getAuthorization();
  if (!auth) throw new Error('Sign in with your Microsoft account first.');
  const skin = features.wardrobeSkin(id);
  await uploadSkin(auth, skin.buffer, skin.variant);
  skinCache = null;
  return skin.name;
});

// Mod updates from Modrinth
ipcMain.handle('mods:checkUpdates', (_event, version) => checkModUpdates(version));
ipcMain.handle('mods:update', (_event, version) => updateMods(version));

// Settings (gear button next to the account)
const { readSettings, writeSettings, memoryChoices, WINDOW_SIZES } = require('./settings');
const { MEMORY_MB } = require('./launcher');
ipcMain.handle('settings:get', () => ({
  settings: readSettings(),
  memoryChoices: memoryChoices(),
  autoMemoryMb: MEMORY_MB,
  windowSizes: WINDOW_SIZES,
}));
ipcMain.handle('settings:set', (_event, changes) => writeSettings(changes || {}));

// Setups: several game folders per version, each with its own mods and settings
const launcherApi = require('./launcher');
ipcMain.handle('setups:list', () => launcherApi.listSetups());
ipcMain.handle('setups:create', async (_event, data) => {
  const setup = launcherApi.createSetup({ name: data && data.name, version: data && data.version });
  await features.tuneGraphics(setup.id).catch(() => {});
  return setup;
});
ipcMain.handle('setups:rename', (_event, { id, name }) => launcherApi.renameSetup(id, name));
ipcMain.handle('setups:delete', (_event, id) => launcherApi.deleteSetup(id));

// Modpack import (.mrpack): becomes a new setup
const { importModpack } = require('./modpacks');
ipcMain.handle('packs:import', async (_event, base64) => {
  const result = await importModpack(Buffer.from(String(base64 || ''), 'base64'), (msg) => send('status', msg));
  return { name: result.setup.name, id: result.setup.id, files: result.files };
});

// HUD layout for the Phantom mod
ipcMain.handle('hud:get', () => features.readHud());
ipcMain.handle('hud:set', (_event, hud) => features.saveHud(hud));
ipcMain.handle('phantomFeatures:get', () => features.readPhantomFeatures());
ipcMain.handle('phantomFeatures:set', (_event, input) => features.savePhantomFeatures(input));

// ---------------------------------------------------------------------------------------------
// While playing: the launcher hides in the system tray (Settings → "Hide in the tray while
// playing") and comes back when the last game closes, and Discord shows what you're playing
// (Settings → Discord status, needs a Discord application ID).
const discord = require('./discord');
let tray = null;
const liveGames = new Map(); // setup id -> latest live info
let lastPresence = '';

function showFromTray() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function ensureTray() {
  if (tray) return;
  tray = new Tray(path.join(__dirname, 'icon.ico'));
  tray.setToolTip('Phantom: Minecraft is running');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Phantom', click: showFromTray },
    { type: 'separator' },
    { label: 'Quit Phantom', click: () => app.quit() },
  ]));
  tray.on('click', showFromTray);
}

function updatePresence() {
  const s = readSettings();
  const games = [...liveGames.values()].sort((a, b) => b.startedAt - a.startedAt);
  let activity = null;
  if (games.length) {
    const g = games[0];
    let state = 'Starting the game';
    if (g.place) {
      state = s.discordShowPlace
        ? `${g.place.kind === 'world' ? 'In' : 'On'} ${g.place.name}`
        : (g.place.kind === 'world' ? 'Singleplayer' : 'Multiplayer');
    } else if (g.state === 'menu') {
      state = 'In the menu';
    }
    activity = {
      details: `Playing ${setupLabel(g.version)}`,
      state,
      timestamps: { start: g.startedAt },
      // The Phantom logo, uploaded to the Discord application under Rich Presence → Art Assets
      // with the name "phantom" (build/discord-logo.png). Without it Discord shows no image.
      assets: { large_image: 'phantom', large_text: 'Phantom launcher' },
      instance: false,
    };
  }
  const key = JSON.stringify([s.discordAppId, activity]);
  if (key === lastPresence) return; // Discord allows only a few updates a minute
  lastPresence = key;
  try {
    discord.setActivity(s.discordAppId, activity);
  } catch (err) {
    console.error('Discord status:', err.message);
  }
}

function onLive(info) {
  const started = info.running && !liveGames.has(info.version);
  if (info.running) liveGames.set(info.version, info);
  else liveGames.delete(info.version);
  if (started && readSettings().trayWhilePlaying && win && win.isVisible()) {
    ensureTray();
    win.hide();
  }
  if (!liveGames.size && tray) {
    showFromTray();
    tray.destroy();
    tray = null;
  }
  updatePresence();
}

app.on('before-quit', () => discord.close());

// Graphics tuned to this PC
ipcMain.handle('graphics:plan', () => features.graphicsPlan());
ipcMain.handle('graphics:tune', (_event, setup) => features.tuneGraphics(setup));
