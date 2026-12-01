// Shared pieces: helpers, navigation, versions and setups, launching, the modal.
const $ = (id) => document.getElementById(id);

// Custom title bar buttons
document.querySelectorAll('.winbtn').forEach((b) => {
  b.addEventListener('click', () => window.phantom.windowControl(b.dataset.win));
});

const PAGE_SIZE = 20;
const CATEGORIES = [
  ['', 'All'],
  ['optimization', 'Optimization'],
  ['adventure', 'Adventure'],
  ['utility', 'Utility'],
  ['library', 'Library'],
  ['technology', 'Technology'],
  ['magic', 'Magic'],
  ['decoration', 'Decoration'],
  ['worldgen', 'World generation'],
  ['mobs', 'Mobs'],
  ['game-mechanics', 'Game mechanics'],
  ['equipment', 'Equipment'],
  ['food', 'Food'],
  ['storage', 'Storage'],
];

let signedIn = false;
let skinBase64 = null;
let toastTimer = null;
let versions = []; // setup ids
let setups = []; // [{ id, name, version, builtIn }]

// "Minecraft 1.21.11" for a built-in setup, "PvP (1.21.11)" for one you added.
function setupLabel(id) {
  const x = setups.find((s) => s.id === id);
  if (!x) return `Minecraft ${id}`;
  return x.builtIn ? x.name : `${x.name} (${x.version})`;
}

// The Minecraft version a setup runs.
function setupMc(id) {
  const x = setups.find((s) => s.id === id);
  return x ? x.version : id;
}
let browseCategory = '';
let browsePage = 0;
let serverStatus = {};
let playtimeTotals = {};
let currentSkin = null;
let pickedSkinName = '';

// Last-played times live in this launcher's own storage, so the order survives restarts.
function readLastPlayed() {
  try {
    return JSON.parse(localStorage.getItem('phantom.lastPlayed')) || {};
  } catch {
    return {};
  }
}

function markPlayed(version) {
  try {
    const played = readLastPlayed();
    played[version] = Date.now();
    localStorage.setItem('phantom.lastPlayed', JSON.stringify(played));
  } catch {
    // Storage can be unavailable; the order just won't update.
  }
}

function defaultVersion() {
  const played = readLastPlayed();
  return [...versions].sort((a, b) => (played[b] || 0) - (played[a] || 0))[0] || null;
}

function toast(msg) {
  const el = $('toast');
  // Errors thrown in the main process arrive as "Error invoking remote method 'x': Error: ...".
  msg = String(msg || '').replace(/Error invoking remote method '[^']*': (?:Error: )?/g, '');
  el.textContent = msg;
  el.hidden = !msg;
  clearTimeout(toastTimer);
  if (msg) toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

function formatDate(ms) {
  return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function fmtDownloads(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

function row(...children) {
  const el = document.createElement('div');
  el.className = 'row';
  el.append(...children);
  return el;
}

function info(titleText, metaText) {
  const box = document.createElement('div');
  box.className = 'row-info';
  const title = document.createElement('p');
  title.className = 'row-title';
  title.textContent = titleText;
  box.append(title);
  if (metaText) {
    const meta = document.createElement('p');
    meta.className = 'row-meta';
    meta.textContent = metaText;
    box.append(meta);
  }
  return box;
}

function iconBox(src, fallbackText) {
  if (src) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    img.className = 'thumb';
    return img;
  }
  const div = document.createElement('div');
  div.className = 'thumb thumb-empty';
  div.textContent = fallbackText || '';
  return div;
}

function playButton(version, extra) {
  const b = document.createElement('button');
  b.className = 'primary text-btn play';
  b.title = 'Play';
  b.setAttribute('aria-label', 'Play');
  b.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-play"/></svg>Play';
  b.addEventListener('click', () => launch(version, extra));
  return b;
}

// Navigation
function showView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  if (name === 'home') loadRecentPanel();
  if (name === 'mods') loadModsView();
  if (name === 'servers') loadServers();
  if (name === 'worlds') loadWorlds();
  if (name === 'skins') { refreshSkin(); loadWardrobe(); }
  if (name === 'gallery') loadGallery();
  if (name === 'settings') loadSettings();
  if (name !== 'servers') stopServerRefresh();
  if (name === 'recent') loadRecent();
}

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => showView(tab.dataset.view));
});

// Launching
function playOptions(version, extra = {}) {
  if (signedIn) return { mode: 'microsoft', version, ...extra };
  return { mode: 'offline', offlineName: $('offline-name').value.trim(), version, ...extra };
}

function setPlayDisabled(disabled) {
  document.querySelectorAll('button.play').forEach((b) => { b.disabled = disabled; });
  $('hero-play').disabled = disabled;
}

async function launch(version, extra) {
  if (!version) {
    toast('Add a Minecraft version first.');
    return;
  }
  if (extra && extra.world && !extra.allowOlder && !(await worldVersionOk(version, extra))) return;
  markPlayed(version);
  if (extra && (extra.world || extra.server)) {
    recordRecent({
      kind: extra.world ? 'world' : 'server',
      key: extra.world || extra.server,
      name: extra.name || extra.world || extra.server,
      version,
    });
  }
  setPlayDisabled(true);
  toast('Starting...');
  await window.phantom.play(playOptions(version, extra));
  setPlayDisabled(false);
  updatePlayButton();
  loadRecentPanel();
}

$('hero-play').addEventListener('click', () => launch($('home-version').value || defaultVersion()));

// Versions
async function loadVersions() {
  try {
    setups = await window.phantom.listVersions();
    versions = setups.map((x) => x.id);
  } catch (err) {
    toast(`Could not load versions: ${err.message}`);
  }
  for (const select of [$('home-version'), $('world-version'), $('server-version'), $('mod-version')]) {
    select.innerHTML = '';
    const keep = select.value;
    setups.forEach((x) => select.append(new Option(setupLabel(x.id), x.id)));
    if (versions.includes(keep)) select.value = keep;
  }
  const best = defaultVersion();
  if (best) $('home-version').value = best;
}

// ---------------------------------------------------------------------------------------------
// Shared helpers for the newer features

function fmtDuration(ms) {
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return `${Math.max(1, Math.round(ms / 1000))}s`;
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  return mins % 60 ? `${h}h ${mins % 60}m` : `${h}h`;
}

function fmtSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, className, onClick) {
  const b = el('button', className, label);
  b.addEventListener('click', onClick);
  return b;
}

function iconButton(icon, label, onClick) {
  const b = el('button', 'icon-btn');
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-${icon}"/></svg>`;
  b.addEventListener('click', onClick);
  return b;
}

// Modal: one card at a time. Esc or a click outside closes it.
let modalKeys = null;
function openModal(build, { wide = false, onKey = null } = {}) {
  const card = $('modal-card');
  card.innerHTML = '';
  card.classList.toggle('wide', wide);
  build(card);
  modalKeys = onKey;
  $('modal').hidden = false;
  const first = card.querySelector('.actions button.primary') || card.querySelector('button');
  if (first) first.focus();
}
function closeModal() {
  $('modal').hidden = true;
  $('modal-card').innerHTML = '';
  modalKeys = null;
}
$('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
document.addEventListener('keydown', (e) => {
  if ($('modal').hidden) return;
  if (e.key === 'Escape') closeModal();
  else if (modalKeys) modalKeys(e);
});

function actions(...buttons) {
  const box = el('div', 'actions');
  box.append(...buttons);
  return box;
}

// Turns the play options the main process sent back into launch() arguments.
function relaunch(opts) {
  const extra = {};
  if (opts.world) extra.world = opts.world;
  if (opts.server) extra.server = opts.server;
  if (opts.name) extra.name = opts.name;
  closeModal();
  launch(opts.version, Object.keys(extra).length ? extra : undefined);
}

// ---------------------------------------------------------------------------------------------
// Worlds from a newer version: opening one in an older version can damage it, so ask first.

function compareVersions(a, b) {
  const pa = /^\d+(\.\d+)*$/.test(a || '') ? a.split('.').map(Number) : null;
  const pb = /^\d+(\.\d+)*$/.test(b || '') ? b.split('.').map(Number) : null;
  if (!pa || !pb) return null;
  for (let k = 0; k < Math.max(pa.length, pb.length); k++) {
    const d = (pa[k] || 0) - (pb[k] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Resolves true when it's fine to open the world in this version right away.
async function worldVersionOk(version, extra) {
  const worlds = await window.phantom.listWorlds().catch(() => []);
  const world = worlds.find((w) => w.id === extra.world);
  if (!world || compareVersions(world.version, setupMc(version)) !== 1) return true;
  openModal((card) => {
    card.append(el('h2', 'warn', 'This world is from a newer version'));
    card.append(el('p', 'muted', `${world.name} was last saved in Minecraft ${world.version}. Opening it in ${setupMc(version)} can break blocks, items and chunks that ${setupMc(version)} doesn't know about, and that can't be undone.`));
    const buttons = [button('Cancel', 'ghost', closeModal)];
    buttons.push(button(`Open in ${setupMc(version)} anyway`, 'ghost', () => {
      closeModal();
      launch(version, { ...extra, allowOlder: true });
    }));
    if (versions.includes(world.version)) {
      buttons.push(button(`Play in ${world.version}`, 'primary text-btn', () => {
        closeModal();
        launch(world.version, extra);
      }));
    }
    card.append(actions(...buttons));
  });
  return false;
}
