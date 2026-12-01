// Launcher settings, saved in the launcher's own folder as settings.json.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const file = () => path.join(app.getPath('userData'), 'settings.json');

// Window sizes the game can open at. "fullscreen" opens it fullscreen.
const WINDOW_SIZES = ['1280x720', '1600x900', '1920x1080', 'fullscreen'];

const DEFAULTS = {
  memoryMb: 0, // 0 = automatic (a quarter of the PC's memory, 2 to 4 GB)
  window: '1280x720',
  showRecap: true,
  trayWhilePlaying: true, // hide the launcher in the tray while a game runs
  discordAppId: '', // Discord status is off until an application ID is set
  discordShowPlace: true, // include the world or server name in the Discord status
  gc: 'g1', // 'g1' (faster start, higher average FPS) or 'zgc' (no garbage-collection stutter)
};

// Memory choices: 2 GB up to the PC's memory minus 2 GB for Windows, at most 16 GB.
function memoryChoices() {
  const totalMb = Math.floor(os.totalmem() / 1024 / 1024);
  const max = Math.min(16384, totalMb - 2048);
  const list = [];
  for (let mb = 2048; mb <= max; mb += mb < 8192 ? 1024 : 2048) list.push(mb);
  return list;
}

function readSettings() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    // No settings yet.
  }
  return { ...DEFAULTS, ...saved };
}

function writeSettings(changes) {
  const next = { ...readSettings() };
  if ('memoryMb' in changes) {
    const mb = Number(changes.memoryMb);
    if (mb !== 0 && !memoryChoices().includes(mb)) throw new Error('That memory size is not available on this PC.');
    next.memoryMb = mb;
  }
  if ('window' in changes) {
    if (!WINDOW_SIZES.includes(changes.window)) throw new Error('That window size is not available.');
    next.window = changes.window;
  }
  if ('showRecap' in changes) next.showRecap = !!changes.showRecap;
  if ('gc' in changes) {
    if (!['g1', 'zgc'].includes(changes.gc)) throw new Error('Unknown smoothness setting.');
    next.gc = changes.gc;
  }
  if ('trayWhilePlaying' in changes) next.trayWhilePlaying = !!changes.trayWhilePlaying;
  if ('discordShowPlace' in changes) next.discordShowPlace = !!changes.discordShowPlace;
  if ('discordAppId' in changes) {
    const id = String(changes.discordAppId || '').trim();
    if (id && !/^\d{17,20}$/.test(id)) throw new Error('A Discord application ID is a number of 17 to 20 digits.');
    next.discordAppId = id;
  }
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 2));
  return next;
}

module.exports = { readSettings, writeSettings, memoryChoices, WINDOW_SIZES };
