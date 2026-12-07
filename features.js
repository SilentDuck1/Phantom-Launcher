// Launcher features beyond installing and starting the game:
// the live link with the Phantom mod, session recaps and playtime, the crash doctor,
// mod profiles, the screenshot gallery and the skin wardrobe.
const fs = require('fs');
const path = require('path');
const { app, nativeImage, clipboard, shell } = require('electron');
const AdmZip = require('adm-zip');
const {
  instanceDir, instanceModsDir, CLIENT_MODS, BUILT_IN_PREFIXES, isSetup, listSetups, setupLabel,
  isRunning, listUserMods, setUserModEnabled, USER_AGENT,
} = require('./launcher');

const userFile = (name) => path.join(app.getPath('userData'), name);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2));
  fs.renameSync(temp, file);
}

function checkVersion(version) {
  if (!isSetup(version)) throw new Error('That setup no longer exists.');
}

// ---------------------------------------------------------------------------------------------
// Live game link and sessions
// The Phantom mod writes phantom-link.json in its instance folder every 2 seconds. While a game
// runs, the launcher reads it to show what you're doing, adds up playtime per world and server,
// and builds a recap when the game closes.

const LINK_FRESH_MS = 10000;
const linkFile = (version) => path.join(instanceDir(version), 'phantom-link.json');
const commandFile = (version) => path.join(instanceDir(version), 'phantom-command.json');
const playtimeFile = () => userFile('playtime.json');
const sessions = new Map(); // version -> live session

function readPlaytime() {
  const data = readJson(playtimeFile(), {});
  return { totals: data.totals || {}, history: data.history || [] };
}

function placeOf(link) {
  if (!link) return null;
  if (link.state === 'world' && link.world) return { key: `world:${link.world}`, name: link.worldName || link.world, kind: 'world' };
  if (link.state === 'server' && link.server) return { key: `server:${link.server}`, name: link.serverName || link.server, kind: 'server' };
  return null;
}

function readLink(version, since) {
  const link = readJson(linkFile(version), null);
  if (!link || typeof link.at !== 'number' || link.at < since) return null;
  return link;
}

function startSession(version, send) {
  for (const f of [linkFile(version), commandFile(version)]) fs.rmSync(f, { force: true });
  const s = {
    version,
    startedAt: Date.now(),
    lastTick: Date.now(),
    place: null,
    places: new Map(), // key -> { name, kind, ms }
    link: null,
    timer: null,
  };
  const tick = () => {
    const now = Date.now();
    if (s.place) {
      const entry = s.places.get(s.place.key) || { name: s.place.name, kind: s.place.kind, ms: 0 };
      entry.ms += now - s.lastTick;
      entry.name = s.place.name;
      s.places.set(s.place.key, entry);
    }
    s.lastTick = now;
    const link = readLink(version, s.startedAt);
    if (link) s.link = link;
    s.place = placeOf(link);
    send('game:live', liveInfo(s));
  };
  s.tick = tick;
  s.timer = setInterval(tick, 2000);
  sessions.set(version, s);
  send('game:live', liveInfo(s));
}

function liveInfo(s) {
  const link = s.link || {};
  return {
    version: s.version,
    running: true,
    startedAt: s.startedAt,
    linked: !!s.link && Date.now() - s.link.at < LINK_FRESH_MS,
    state: link.state || 'loading',
    place: s.place,
    fps: link.fps || 0,
  };
}

function screenshotsSince(version, since) {
  const dir = path.join(instanceDir(version), 'screenshots');
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.png'))
      .map((f) => path.join(dir, f))
      .filter((p) => fs.statSync(p).mtimeMs >= since);
  } catch {
    return [];
  }
}

function endSession(version, code) {
  const s = sessions.get(version);
  if (!s) return null;
  clearInterval(s.timer);
  s.tick();
  sessions.delete(version);
  const endedAt = Date.now();
  const link = s.link || {};
  const places = [...s.places.entries()]
    .map(([key, p]) => ({ key, ...p }))
    .sort((a, b) => b.ms - a.ms);
  const recap = {
    version,
    startedAt: s.startedAt,
    endedAt,
    ms: endedAt - s.startedAt,
    places,
    deaths: link.deaths || 0,
    blocksMined: link.blocksMined || 0,
    bestFps: link.bestFps || 0,
    screenshots: screenshotsSince(version, s.startedAt),
    crashed: code !== 0,
  };
  const data = readPlaytime();
  data.totals[`version:${version}`] = (data.totals[`version:${version}`] || 0) + recap.ms;
  for (const p of places) data.totals[p.key] = (data.totals[p.key] || 0) + p.ms;
  data.history.unshift({ ...recap, screenshots: recap.screenshots.length });
  data.history = data.history.slice(0, 1000); // about a year of daily play, for the Stats charts
  writeJson(playtimeFile(), data);
  return recap;
}

function liveSessions() {
  return [...sessions.values()].map(liveInfo);
}

// Asks the open game to join a server. Only works when that game's Phantom mod is answering.
function joinInRunningGame(version, address, name) {
  const s = sessions.get(version);
  if (!s || !s.link || Date.now() - s.link.at > LINK_FRESH_MS) return false;
  fs.writeFileSync(commandFile(version), JSON.stringify({ action: 'join', address, name, at: Date.now() }));
  return true;
}

// ---------------------------------------------------------------------------------------------
// Crash doctor: reads the crash report (or the log when the game failed before writing one),
// works out which mod was involved, and offers to turn it off.

const SHARED_PACKAGES = /^(net\/minecraft|com\/mojang|java|javax|jdk|sun|org\/spongepowered|com\/google|org\/apache|it\/unimi|kotlin|org\/slf4j|com\/llamalad7|org\/objectweb|org\/lwjgl|io\/netty|net\/fabricmc|org\/jetbrains|org\/intellij|com\/sun|META-INF)/;
const modInfoCache = new Map(); // jar path + mtime -> info

function modInfo(jarPath) {
  const stat = fs.statSync(jarPath);
  const cacheKey = `${jarPath}|${stat.mtimeMs}`;
  if (modInfoCache.has(cacheKey)) return modInfoCache.get(cacheKey);
  let id = null;
  let name = null;
  const packages = new Set();
  try {
    const zip = new AdmZip(jarPath);
    for (const entry of zip.getEntries()) {
      const n = entry.entryName;
      if (n === 'fabric.mod.json') {
        const meta = JSON.parse(entry.getData().toString('utf8').replace(/^﻿/, ''));
        id = meta.id || null;
        name = meta.name || null;
      } else if (n.endsWith('.class') && !SHARED_PACKAGES.test(n)) {
        const parts = n.split('/');
        if (parts.length > 3) packages.add(parts.slice(0, 3).join('.'));
      }
    }
  } catch {
    // Not a readable jar; it just can't be matched.
  }
  const info = { id, name, packages: [...packages] };
  modInfoCache.set(cacheKey, info);
  return info;
}

function newestFile(dir, ext, since) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith(ext))
      .map((f) => ({ p: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .filter((f) => f.t >= since)
      .sort((a, b) => b.t - a.t)[0]?.p || null;
  } catch {
    return null;
  }
}

function readTail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function diagnoseCrash(version, since) {
  const dir = instanceDir(version);
  const report = newestFile(path.join(dir, 'crash-reports'), '.txt', since - 2000);
  const logPath = path.join(dir, 'logs', 'latest.log');
  const file = report || (fs.existsSync(logPath) ? logPath : null);
  if (!file) return { version, file: null, reason: 'The game closed before it wrote a log.', suspect: null };
  const text = readTail(file, 600 * 1024);

  // A short reason: the crash report's description and exception, or the first error in the log.
  let reason = '';
  const desc = /Description: (.+)\r?\n\r?\n(.+)/.exec(text);
  // Fabric explains mod problems itself, like "Mod 'X' (x) 1.0 requires ..., which is missing!"
  const fabric = /More details:\s*\r?\n\s*- (.+)/.exec(text);
  if (fabric) reason = fabric[1].trim();
  else if (desc) reason = `${desc[1].trim()}: ${desc[2].trim()}`;
  else {
    const err = /(Incompatible mods? found!?|Mod resolution failed|Exception in thread .+|Caused by: .+|\[main\/ERROR\].+)/.exec(text);
    reason = err ? err[1].trim() : 'No error message was found.';
  }
  reason = reason.slice(0, 300);

  // Where to look: the crash's own stack trace (the frames nearest the error matter most),
  // and the whole text for loader messages that name mods outright.
  const lines = text.split(/\r?\n/);
  let first = lines.findIndex((l) => /^\s+at /.test(l));
  const descAt = lines.findIndex((l) => l.startsWith('Description:'));
  if (descAt >= 0) first = lines.findIndex((l, k) => k > descAt && /^\s+at /.test(l));
  const frames = [];
  for (let k = Math.max(first, 0); k < lines.length && frames.length < 60; k++) {
    if (/^\s+at /.test(lines[k])) frames.push(lines[k]);
    else if (frames.length && !/^\s*(Caused by|\.\.\.|Suppressed)/.test(lines[k])) break;
  }
  // Frame 0 (where it broke) counts 100, each frame further down 40% less.
  const weight = (k) => 100 * 0.6 ** k;

  const modsDir = instanceModsDir(version);
  const scored = [];
  for (const file of fs.readdirSync(modsDir).filter((f) => f.toLowerCase().endsWith('.jar'))) {
    const info = modInfo(path.join(modsDir, file));
    if (!info.id || ['minecraft', 'java', 'fabricloader'].includes(info.id)) continue;
    if (info.id.startsWith('fabric') && info.id !== 'fabric-api' && !file.toLowerCase().startsWith('fabric-api')) continue;
    let score = 0;
    // Loader errors name mods outright, like "Mod 'Sodium' (sodium)": the strongest sign.
    score += 1000 * (text.match(new RegExp(`\\(${escapeRe(info.id)}\\)`, 'g')) || []).length;
    const handler = new RegExp(`\\$${escapeRe(info.id)}\\$`); // Mixin code: handler$abc000$sodium$render
    const own = info.packages.map((p) => `at ${p}.`); // the mod's own classes
    // A mod counts its highest frame, plus a little for each further one, so a mod that shows
    // up often deep in the stack (like a renderer) doesn't outweigh the one where it broke.
    const hits = [];
    frames.forEach((line, k) => {
      if (handler.test(line) || own.some((p) => line.includes(p))) hits.push(weight(k));
    });
    if (hits.length) {
      const top = Math.max(...hits);
      score += top + 0.1 * (hits.reduce((a, b) => a + b, 0) - top);
    }
    if (score > 0) scored.push({ score, file, id: info.id, name: info.name || info.id });
  }
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  const second = scored[1];
  let suspect = null;
  if (best) {
    const lower = best.file.toLowerCase();
    suspect = {
      id: best.id,
      name: best.name,
      file: best.file,
      canDisable: !BUILT_IN_PREFIXES.some((p) => lower.startsWith(p)),
      // Not sure when another mod scored nearly as high; the launcher names both.
      alsoInvolved: second && second.score * 2 > best.score ? second.name : null,
    };
  }
  return { version, file, reason, suspect };
}

// ---------------------------------------------------------------------------------------------
// Mod profiles: named sets of turned-on mods per version.

const profilesFile = () => userFile('profiles.json');
const PRESETS = ['All mods', 'Performance', 'Minimal'];
const perfPrefixes = () => [...CLIENT_MODS.map((m) => m.prefix), 'phantom'];
const requiredPrefixes = () => [...CLIENT_MODS.filter((m) => !m.optional).map((m) => m.prefix), 'phantom'];

// A mod's id from its fabric.mod.json. Profiles save ids, so they keep working after a mod
// updates (its file name changes, its id doesn't). Falls back to the file name.
function modId(version, mod) {
  const file = path.join(instanceModsDir(version), mod.enabled ? mod.name : `${mod.name}.disabled`);
  try {
    return modInfo(file).id || mod.name;
  } catch {
    return mod.name;
  }
}

// Older saved profiles listed file names; those still match.
const inProfile = (list, version, mod) => list.includes(modId(version, mod)) || list.includes(mod.name);

function presetWants(preset, lowerName) {
  if (preset === 'All mods') return true;
  const list = preset === 'Performance' ? perfPrefixes() : requiredPrefixes();
  return list.some((p) => lowerName.startsWith(p));
}

function listProfiles(version) {
  checkVersion(version);
  const custom = readJson(profilesFile(), {})[version] || {};
  const mods = listUserMods(version);
  const enabled = mods.filter((m) => m.enabled).map((m) => m.name).sort();
  const matches = (wants) => mods.every((m) => m.builtIn || wants(m) === m.enabled);
  let active = null;
  for (const preset of PRESETS) {
    if (matches((m) => presetWants(preset, m.name.toLowerCase()))) { active = preset; break; }
  }
  for (const [name, list] of Object.entries(custom)) {
    if (!active && matches((m) => inProfile(list, version, m))) active = name;
  }
  return { presets: PRESETS, custom: Object.keys(custom), active, enabledCount: enabled.length, total: mods.length };
}

function applyProfile(version, name) {
  checkVersion(version);
  if (isRunning(version)) throw new Error(`Close ${setupLabel(version)} first; mods can't change while it runs.`);
  const custom = readJson(profilesFile(), {})[version] || {};
  let wants;
  if (PRESETS.includes(name)) wants = (m) => presetWants(name, m.name.toLowerCase());
  else if (custom[name]) wants = (m) => inProfile(custom[name], version, m);
  else throw new Error('That profile no longer exists.');
  let changed = 0;
  for (const mod of listUserMods(version)) {
    if (mod.builtIn) continue;
    const want = wants(mod);
    if (want !== mod.enabled) {
      setUserModEnabled(version, mod.name, want);
      changed++;
    }
  }
  return changed;
}

function saveProfile(version, name) {
  checkVersion(version);
  const clean = String(name || '').trim().slice(0, 30);
  if (!clean) throw new Error('Give the profile a name.');
  if (PRESETS.includes(clean)) throw new Error('That name is taken by a built-in profile.');
  const all = readJson(profilesFile(), {});
  all[version] = all[version] || {};
  all[version][clean] = listUserMods(version).filter((m) => m.enabled).map((m) => modId(version, m));
  writeJson(profilesFile(), all);
  return clean;
}

function deleteProfile(version, name) {
  checkVersion(version);
  const all = readJson(profilesFile(), {});
  if (all[version]) delete all[version][name];
  writeJson(profilesFile(), all);
}

// ---------------------------------------------------------------------------------------------
// Screenshot gallery: screenshots from every Phantom version, newest first.

const thumbCache = new Map();

function screenshotDirs() {
  return listSetups().map((s) => ({ version: s.id, dir: path.join(instanceDir(s.id), 'screenshots') }));
}

function listScreenshots() {
  const all = [];
  for (const { version, dir } of screenshotDirs()) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.toLowerCase().endsWith('.png')) continue;
      const p = path.join(dir, f);
      all.push({ path: p, name: f, version, at: fs.statSync(p).mtimeMs });
    }
  }
  return all.sort((a, b) => b.at - a.at).slice(0, 300);
}

// Only files inside a screenshots folder can be opened, copied or deleted.
function checkShot(p) {
  const resolved = path.resolve(String(p || ''));
  const ok = screenshotDirs().some(({ dir }) => path.dirname(resolved) === path.resolve(dir));
  if (!ok || !resolved.toLowerCase().endsWith('.png') || !fs.existsSync(resolved)) {
    throw new Error('That screenshot was not found.');
  }
  return resolved;
}

// Thumbnails are made once (about 26 ms each for a 1080p screenshot) and saved in the
// launcher's thumbs folder, so later gallery visits, even after a restart, just read a small
// file. (Windows' own thumbnail API was tried: it took as long and also ran on the main thread.)
const thumbDir = () => userFile('thumbs');

function screenshotThumb(p) {
  const file = checkShot(p);
  const key = `${file}|${fs.statSync(file).mtimeMs}`;
  if (thumbCache.has(key)) return thumbCache.get(key);
  const cached = path.join(thumbDir(), `${require('crypto').createHash('sha1').update(key).digest('hex')}.jpg`);
  let jpeg = null;
  try {
    jpeg = fs.readFileSync(cached);
  } catch {
    const img = nativeImage.createFromPath(file);
    if (!img.isEmpty()) {
      jpeg = img.resize({ width: 360, quality: 'good' }).toJPEG(80);
      try {
        fs.mkdirSync(thumbDir(), { recursive: true });
        fs.writeFileSync(cached, jpeg);
      } catch {
        // Not cached on disk this time; still shown.
      }
    }
  }
  const uri = jpeg ? `data:image/jpeg;base64,${jpeg.toString('base64')}` : null;
  thumbCache.set(key, uri);
  return uri;
}

// Thumbnails of screenshots that no longer exist are removed once per launcher start.
function pruneThumbs() {
  try {
    const keep = new Set(listScreenshots().map((s) => {
      const key = `${path.resolve(s.path)}|${fs.statSync(s.path).mtimeMs}`;
      return `${require('crypto').createHash('sha1').update(key).digest('hex')}.jpg`;
    }));
    for (const f of fs.readdirSync(thumbDir())) if (!keep.has(f)) fs.rmSync(path.join(thumbDir(), f), { force: true });
  } catch {
    // No thumbs folder yet.
  }
}
setTimeout(pruneThumbs, 30000).unref(); // after startup has settled

function screenshotFull(p) {
  const img = nativeImage.createFromPath(checkShot(p));
  const sized = img.getSize().width > 1920 ? img.resize({ width: 1920, quality: 'best' }) : img;
  return `data:image/jpeg;base64,${sized.toJPEG(90).toString('base64')}`;
}

function copyScreenshot(p) {
  clipboard.writeImage(nativeImage.createFromPath(checkShot(p)));
}

function revealScreenshot(p) {
  shell.showItemInFolder(checkShot(p));
}

async function deleteScreenshot(p) {
  await shell.trashItem(checkShot(p)); // to the Recycle Bin, so it can be brought back
}

// ---------------------------------------------------------------------------------------------
// Skin wardrobe: skins saved on this PC, ready to switch to with one click.

const wardrobeDir = () => userFile('wardrobe');
const wardrobeIndex = () => path.join(wardrobeDir(), 'index.json');

function checkSkinPng(buffer) {
  const png = buffer.length > 24 && buffer.readUInt32BE(0) === 0x89504e47;
  if (!png) throw new Error('A skin must be a PNG file.');
  const w = buffer.readUInt32BE(16);
  const h = buffer.readUInt32BE(20);
  if (w !== 64 || (h !== 64 && h !== 32)) throw new Error('A skin must be 64x64 or 64x32 pixels.');
}

function listWardrobe() {
  return readJson(wardrobeIndex(), []).map((s) => {
    try {
      const data = fs.readFileSync(path.join(wardrobeDir(), `${s.id}.png`));
      return { ...s, dataUri: `data:image/png;base64,${data.toString('base64')}` };
    } catch {
      return null;
    }
  }).filter(Boolean);
}

function saveToWardrobe({ name, variant, base64 }) {
  const buffer = Buffer.from(String(base64 || ''), 'base64');
  if (buffer.length > 1024 * 1024) throw new Error('Skin file must be under 1 MB.');
  checkSkinPng(buffer);
  const list = readJson(wardrobeIndex(), []);
  if (list.length >= 60) throw new Error('The wardrobe is full (60 skins). Remove one first.');
  for (const s of list) {
    try {
      if (fs.readFileSync(path.join(wardrobeDir(), `${s.id}.png`)).equals(buffer)) {
        throw new Error(`That skin is already in your wardrobe as "${s.name}".`);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  fs.mkdirSync(wardrobeDir(), { recursive: true });
  fs.writeFileSync(path.join(wardrobeDir(), `${id}.png`), buffer);
  list.unshift({
    id,
    name: String(name || 'Skin').trim().slice(0, 30) || 'Skin',
    variant: variant === 'slim' ? 'slim' : 'classic',
    added: Date.now(),
  });
  writeJson(wardrobeIndex(), list);
  return id;
}

function removeFromWardrobe(id) {
  if (!/^[a-z0-9]{4,20}$/.test(id || '')) throw new Error('That skin is not valid.');
  writeJson(wardrobeIndex(), readJson(wardrobeIndex(), []).filter((s) => s.id !== id));
  fs.rmSync(path.join(wardrobeDir(), `${id}.png`), { force: true });
}

function wardrobeSkin(id) {
  if (!/^[a-z0-9]{4,20}$/.test(id || '')) throw new Error('That skin is not valid.');
  const entry = readJson(wardrobeIndex(), []).find((s) => s.id === id);
  if (!entry) throw new Error('That skin is no longer in your wardrobe.');
  return { ...entry, buffer: fs.readFileSync(path.join(wardrobeDir(), `${id}.png`)) };
}

module.exports = {
  startSession, endSession, liveSessions, joinInRunningGame, readPlaytime,
  diagnoseCrash,
  listProfiles, applyProfile, saveProfile, deleteProfile,
  listScreenshots, screenshotThumb, screenshotFull, copyScreenshot, revealScreenshot, deleteScreenshot,
  listWardrobe, saveToWardrobe, removeFromWardrobe, wardrobeSkin,
};

// ---------------------------------------------------------------------------------------------
// HUD layout for the Phantom mod: one layout for every setup, written to each setup's
// config/phantom-hud.json. The mod rereads that file every 2 seconds, so a running game
// picks up changes right away.

const HUD_MODULES = ['fps', 'coords', 'cps', 'keystrokes', 'armor', 'potions', 'ping', 'clock', 'speed', 'day'];
const HUD_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const HUD_DEFAULT = {
  color: '#B69CFF',
  background: true,
  modules: {
    fps: { on: true, corner: 'top-left' },
    coords: { on: true, corner: 'top-left' },
    cps: { on: false, corner: 'top-left' },
    keystrokes: { on: false, corner: 'bottom-right' },
    armor: { on: false, corner: 'bottom-left' },
    potions: { on: false, corner: 'top-right' },
    ping: { on: false, corner: 'top-left' },
    clock: { on: false, corner: 'top-right' },
    speed: { on: false, corner: 'top-left' },
    day: { on: false, corner: 'top-right' },
  },
};
const hudFile = () => userFile('hud.json');

function readHud() {
  const saved = readJson(hudFile(), {});
  const hud = { ...HUD_DEFAULT, ...saved, modules: { ...HUD_DEFAULT.modules } };
  for (const m of HUD_MODULES) hud.modules[m] = { ...HUD_DEFAULT.modules[m], ...((saved.modules || {})[m] || {}) };
  return hud;
}

function cleanHud(input) {
  const hud = readHud();
  if (typeof input.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(input.color)) hud.color = input.color;
  if ('background' in input) hud.background = !!input.background;
  for (const m of HUD_MODULES) {
    const given = (input.modules || {})[m];
    if (!given) continue;
    if ('on' in given) hud.modules[m].on = !!given.on;
    if (HUD_CORNERS.includes(given.corner)) hud.modules[m].corner = given.corner;
  }
  return hud;
}

function syncHud(setup) {
  const file = path.join(instanceDir(setup), 'config', 'phantom-hud.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(readHud(), null, 2));
}

function saveHud(input) {
  const hud = cleanHud(input || {});
  writeJson(hudFile(), hud);
  for (const s of listSetups()) {
    try {
      syncHud(s.id);
    } catch {
      // A setup folder that can't be written; it gets the layout at its next launch.
    }
  }
  return hud;
}

module.exports.readHud = readHud;
module.exports.saveHud = saveHud;
module.exports.syncHud = syncHud;

// ---------------------------------------------------------------------------------------------
// Graphics tuned to the PC: render distance and a few heavy settings, picked from the
// graphics card and memory. New setups get it automatically; any setup can be re-tuned from
// Settings. Only these lines of options.txt change; everything else stays as you set it.

let gpuCache = null;
async function detectGpus() {
  if (gpuCache) return gpuCache;
  try {
    const { execFile } = require('child_process');
    const out = await new Promise((resolve, reject) => execFile('powershell', ['-NoProfile', '-Command',
      'Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }'], { windowsHide: true, timeout: 15000 },
    (err, stdout) => (err ? reject(err) : resolve(stdout))));
    gpuCache = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch {
    gpuCache = [];
  }
  return gpuCache;
}

const DISCRETE = /nvidia|geforce|quadro|radeon\s*(rx|pro|r9|r7)|arc\s*a\d/i;

async function graphicsPlan() {
  const gpus = await detectGpus();
  const gpu = gpus.find((g) => DISCRETE.test(g)) || gpus[0] || 'Unknown graphics';
  const discrete = DISCRETE.test(gpu);
  const ramGb = require('os').totalmem() / 1024 ** 3;
  let tier = 'low';
  if (discrete && ramGb >= 14) tier = 'high';
  else if (discrete || ramGb >= 12) tier = 'medium';
  const values = {
    high: { renderDistance: 16, simulationDistance: 10, entityShadows: 'true', mipmapLevels: 4, biomeBlendRadius: 2, graphicsMode: 1 },
    medium: { renderDistance: 12, simulationDistance: 8, entityShadows: 'true', mipmapLevels: 4, biomeBlendRadius: 2, graphicsMode: 1 },
    low: { renderDistance: 8, simulationDistance: 6, entityShadows: 'false', mipmapLevels: 2, biomeBlendRadius: 1, graphicsMode: 0 },
  }[tier];
  return { tier, gpu, ramGb: Math.round(ramGb), values };
}

async function tuneGraphics(setup) {
  if (!isSetup(setup)) throw new Error('That setup no longer exists.');
  if (isRunning(setup)) throw new Error(`Close ${setupLabel(setup)} first; the game saves its own settings when it closes.`);
  const plan = await graphicsPlan();
  const file = path.join(instanceDir(setup), 'options.txt');
  let lines = [];
  let eol = '\r\n'; // the game writes Windows line endings; an existing file keeps its own
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('\r\n') && text.includes('\n')) eol = '\n';
    lines = text.split(/\r?\n/).filter((l, i, a) => l || i < a.length - 1);
  } catch {
    // New setup: the game fills in the rest on first start.
  }
  for (const [key, value] of Object.entries(plan.values)) {
    const at = lines.findIndex((l) => l.startsWith(`${key}:`));
    // 1.21.11 replaced graphicsMode with a preset; only set it where the game still uses it.
    if (key === 'graphicsMode' && at < 0 && lines.length) continue;
    if (at >= 0) lines[at] = `${key}:${value}`;
    else lines.push(`${key}:${value}`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join(eol) + eol);
  return plan;
}

module.exports.tuneGraphics = tuneGraphics;
module.exports.graphicsPlan = graphicsPlan;

// ---------------------------------------------------------------------------------------------
// Phantom features (Settings → Phantom features): zoom, armor break warning, light level and
// redstone power overlays. All off until you turn them on; your choices are remembered and
// written to each setup's config/phantom-features.json, which a running game rereads every
// 2 seconds.

const PHANTOM_FEATURES = ['zoom', 'armorWarning', 'lightLevels', 'redstonePower'];
const featuresFile = () => userFile('phantom-features.json');

function readPhantomFeatures() {
  const saved = readJson(featuresFile(), {});
  const out = {};
  for (const f of PHANTOM_FEATURES) out[f] = saved[f] === true;
  return out;
}

function syncPhantomFeatures(setup) {
  const file = path.join(instanceDir(setup), 'config', 'phantom-features.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(readPhantomFeatures(), null, 2));
}

function savePhantomFeatures(input) {
  const current = readPhantomFeatures();
  for (const f of PHANTOM_FEATURES) if (input && f in input) current[f] = !!input[f];
  writeJson(featuresFile(), current);
  for (const s of listSetups()) {
    try {
      syncPhantomFeatures(s.id);
    } catch {
      // A setup folder that can't be written; it gets the features at its next launch.
    }
  }
  return current;
}

// ---------------------------------------------------------------------------------------------
// Phantom News for the menu's News screen. news.json lives in the launcher's GitHub repository,
// so news can be posted by editing that one file, without a new release. The launcher
// downloads it in the background and copies it into each setup at Play; with no internet the
// last download (or the mod's built-in news) is shown.

const NEWS_URL = 'https://raw.githubusercontent.com/SilentDuck1/Phantom-Launcher/main/news.json';
const newsFile = () => userFile('news.json');

async function refreshNews() {
  try {
    const res = await fetch(NEWS_URL, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const text = await res.text();
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.items)) return;
    fs.mkdirSync(path.dirname(newsFile()), { recursive: true });
    fs.writeFileSync(newsFile(), JSON.stringify(parsed, null, 2));
  } catch {
    // Offline or a bad file: keep the last news.
  }
}

function syncNews(setup) {
  if (!fs.existsSync(newsFile())) return;
  const file = path.join(instanceDir(setup), 'config', 'phantom-news.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(newsFile(), file);
}

module.exports.readPhantomFeatures = readPhantomFeatures;
module.exports.savePhantomFeatures = savePhantomFeatures;
module.exports.syncPhantomFeatures = syncPhantomFeatures;
module.exports.refreshNews = refreshNews;
module.exports.syncNews = syncNews;

