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
let versions = [];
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

// Skin rendering: draws the 64x64 (or old 64x32) skin as a front-facing character.
function loadImage(dataUri) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That image is not a usable skin.'));
    img.src = dataUri;
  });
}

// 3D character: the six body boxes, each face textured from the skin and turned by a slow sway.
// Skin layout follows the Minecraft model: each box's faces sit in one texture region.
function characterParts(modern) {
  const box = (part, x0, x1, y0, y1, z0, z1, u, v, w, h, d, opts = {}) => ({
    part, x0, x1, y0, y1, z0, z1, u, v, w, h, d, e: opts.e || 0, mirror: !!opts.mirror,
  });
  const parts = [
    box('head', -4, 4, 24, 32, -4, 4, 0, 0, 8, 8, 8),
    box('body', -4, 4, 12, 24, -2, 2, 16, 16, 8, 12, 4),
    box('rightArm', -8, -4, 12, 24, -2, 2, 40, 16, 4, 12, 4),
    box('leftArm', 4, 8, 12, 24, -2, 2, modern ? 32 : 40, modern ? 48 : 16, 4, 12, 4, { mirror: !modern }),
    box('rightLeg', -4, 0, 0, 12, -2, 2, 0, 16, 4, 12, 4),
    box('leftLeg', 0, 4, 0, 12, -2, 2, modern ? 16 : 0, modern ? 48 : 16, 4, 12, 4, { mirror: !modern }),
  ];
  if (modern) {
    parts.push(
      box('hat', -4, 4, 24, 32, -4, 4, 32, 0, 8, 8, 8, { e: 0.5 }),
      box('jacket', -4, 4, 12, 24, -2, 2, 16, 32, 8, 12, 4, { e: 0.25 }),
      box('rightSleeve', -8, -4, 12, 24, -2, 2, 40, 32, 4, 12, 4, { e: 0.25 }),
      box('leftSleeve', 4, 8, 12, 24, -2, 2, 48, 48, 4, 12, 4, { e: 0.25 }),
      box('rightPants', -4, 0, 0, 12, -2, 2, 0, 32, 4, 12, 4, { e: 0.25 }),
      box('leftPants', 0, 4, 0, 12, -2, 2, 0, 48, 4, 12, 4, { e: 0.25 }),
    );
  }
  return parts;
}

// The six faces of one box. A, B, C are 3D corners of the texture region: A is its top-left,
// B its top-right and C its bottom-left. Texture size is fw x fh.
function faceSpecs(b) {
  const x0 = b.x0 - b.e;
  const x1 = b.x1 + b.e;
  const y0 = b.y0 - b.e;
  const y1 = b.y1 + b.e;
  const z0 = b.z0 - b.e;
  const z1 = b.z1 + b.e;
  const { u, v, w, h, d } = b;
  return [
    { sx: u + d, sy: v + d, fw: w, fh: h, A: [x0, y1, z0], B: [x1, y1, z0], C: [x0, y0, z0], n: [0, 0, -1], shade: 0 },
    { sx: u + 2 * d + w, sy: v + d, fw: w, fh: h, A: [x1, y1, z1], B: [x0, y1, z1], C: [x1, y0, z1], n: [0, 0, 1], shade: 0.18 },
    { sx: u, sy: v + d, fw: d, fh: h, A: [x0, y1, z1], B: [x0, y1, z0], C: [x0, y0, z1], n: [-1, 0, 0], shade: 0.12 },
    { sx: u + d + w, sy: v + d, fw: d, fh: h, A: [x1, y1, z0], B: [x1, y1, z1], C: [x1, y0, z0], n: [1, 0, 0], shade: 0.12 },
    { sx: u + d, sy: v, fw: w, fh: d, A: [x0, y1, z1], B: [x1, y1, z1], C: [x0, y1, z0], n: [0, 1, 0], shade: 0 },
    { sx: u + d + w, sy: v, fw: w, fh: d, A: [x0, y0, z0], B: [x1, y0, z0], C: [x0, y0, z1], n: [0, -1, 0], shade: 0.3 },
  ];
}

function rotateYaw(p, yaw) {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return [p[0] * cos + p[2] * sin, p[1], -p[0] * sin + p[2] * cos];
}

// Draws the character at one yaw angle onto a canvas that fills its CSS box.
function drawCharacterFrame(canvas, img, yaw, modern) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = false;

  const scale = (h * 0.92) / 32; // the model is 32 skin-pixels tall
  const cx = w / 2;
  const cy = h / 2;
  const project = (p) => {
    const r = rotateYaw(p, yaw);
    return { x: cx + r[0] * scale, y: cy - (p[1] - 16) * scale, z: r[2] };
  };

  const faces = [];
  for (const part of characterParts(modern)) {
    for (const f of faceSpecs(part)) {
      if (rotateYaw(f.n, yaw)[2] >= 0) continue; // faces away from the viewer
      const A = project(f.A);
      const B = project(f.B);
      const C = project(f.C);
      faces.push({ f, A, B, C, mirror: part.mirror, depth: (A.z + B.z + C.z) / 3 });
    }
  }
  // Painter's order: far faces first
  faces.sort((p, q) => q.depth - p.depth);

  for (const { f, A, B, C, mirror } of faces) {
    const a = mirror ? B : A;
    const b = mirror ? A : B;
    const exX = (b.x - a.x) / f.fw;
    const exY = (b.y - a.y) / f.fw;
    const eyX = (C.x - A.x) / f.fh;
    const eyY = (C.y - A.y) / f.fh;
    const D = { x: b.x + C.x - A.x, y: b.y + C.y - A.y };
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(D.x, D.y);
    ctx.lineTo(C.x, C.y);
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(dpr * exX, dpr * exY, dpr * eyX, dpr * eyY, dpr * a.x, dpr * a.y);
    ctx.drawImage(img, f.sx, f.sy, f.fw, f.fh, 0, 0, f.fw, f.fh);
    if (f.shade) {
      ctx.fillStyle = `rgba(0, 0, 0, ${f.shade})`;
      ctx.fillRect(0, 0, f.fw, f.fh);
    }
    ctx.restore();
  }
}

const characterViews = [];
let characterClock = null;

function tickCharacters(now) {
  if (characterClock === null) characterClock = now;
  const t = (now - characterClock) / 1000;
  const yaw = 0.45 + Math.sin(t * 0.6) * 0.35;
  for (const view of characterViews) {
    if (view.canvas.offsetParent !== null) drawCharacterFrame(view.canvas, view.img, yaw, view.modern);
  }
  requestAnimationFrame(tickCharacters);
}
requestAnimationFrame(tickCharacters);

async function drawCharacter(canvas, dataUri) {
  const index = characterViews.findIndex((v) => v.canvas === canvas);
  if (!dataUri) {
    if (index >= 0) characterViews.splice(index, 1);
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const img = await loadImage(dataUri);
  const entry = { canvas, img, modern: img.height >= 64 };
  if (index >= 0) characterViews[index] = entry;
  else characterViews.push(entry);
  drawCharacterFrame(canvas, img, 0.45, entry.modern);
}

async function drawHead(canvas, dataUri) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!dataUri) return;
  const img = await loadImage(dataUri);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 8, 8, 8, 8, 0, 0, 8, 8);
  ctx.drawImage(img, 40, 8, 8, 8, 0, 0, 8, 8);
}

async function refreshSkin() {
  if (!signedIn) {
    $('profile-name').textContent = 'Not signed in';
    $('profile-sub').textContent = 'Sign in to show your skin';
    $('skin-current').textContent = 'Sign in to see your skin';
    await drawCharacter($('character'), null);
    await drawCharacter($('skin-character'), null);
    await drawHead($('profile-head'), null);
    await drawHead($('avatar'), null);
    return;
  }
  try {
    const skin = await window.phantom.getSkin();
    if (!skin) return;
    currentSkin = skin;
    $('profile-name').textContent = skin.name;
    $('profile-sub').textContent = skin.variant === 'slim' ? 'Slim arms' : 'Classic arms';
    $('account-name').textContent = skin.name;
    $('skin-current').textContent = `${skin.name} · ${skin.variant === 'slim' ? 'Slim' : 'Classic'} arms`;
    await drawCharacter($('character'), skin.dataUri);
    await drawCharacter($('skin-character'), skin.dataUri);
    await drawHead($('profile-head'), skin.dataUri);
    await drawHead($('avatar'), skin.dataUri);
  } catch (err) {
    toast(`Could not load your skin: ${err.message}`);
  }
}

// Account
function showAccount(name) {
  signedIn = !!name;
  $('account-name').textContent = name || 'Not signed in';
  $('signin').hidden = signedIn;
  $('signout').hidden = !signedIn;
  $('offline-name').hidden = signedIn;
  $('apply-skin').disabled = !signedIn || !skinBase64;
  refreshSkin();
}

$('signin').addEventListener('click', async () => {
  $('signin').disabled = true;
  toast('Starting Microsoft sign-in...');
  await window.phantom.signIn();
  $('signin').disabled = false;
});
$('signout').addEventListener('click', () => window.phantom.signOut());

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
    versions = await window.phantom.listVersions();
  } catch (err) {
    toast(`Could not load versions: ${err.message}`);
  }
  for (const select of [$('home-version'), $('world-version'), $('server-version'), $('mod-version')]) {
    select.innerHTML = '';
    versions.forEach((v) => select.append(new Option(`Minecraft ${v}`, v)));
  }
  const best = defaultVersion();
  if (best) $('home-version').value = best;
}

// Recent: worlds and servers you last opened, newest first.
let recentFilter = 'all';

function readRecent() {
  try {
    return JSON.parse(localStorage.getItem('phantom.recent')) || [];
  } catch {
    return [];
  }
}

function recordRecent(entry) {
  try {
    const list = readRecent().filter((r) => !(r.kind === entry.kind && r.key === entry.key));
    list.unshift({ ...entry, at: Date.now() });
    localStorage.setItem('phantom.recent', JSON.stringify(list.slice(0, 30)));
  } catch {
    // Storage can be unavailable; the list just won't update.
  }
}

async function recentData() {
  const [worlds, servers, playtime] = await Promise.all([
    window.phantom.listWorlds().catch(() => []),
    window.phantom.listServers().catch(() => []),
    window.phantom.getPlaytime().catch(() => ({ totals: {} })),
  ]);
  playtimeTotals = playtime.totals || {};
  const entries = readRecent().filter((e) => (e.kind === 'world'
    ? worlds.some((w) => w.id === e.key)
    : servers.some((s) => s.address === e.key)));
  // Ping the servers in the list so their icons and status fill in.
  await pingAll(servers.filter((s) => entries.some((e) => e.kind === 'server' && e.key === s.address)));
  return { worlds, entries };
}

function recentRow(entry, worlds) {
  const isWorld = entry.kind === 'world';
  let icon = null;
  if (isWorld) {
    const w = worlds.find((x) => x.id === entry.key);
    icon = w ? w.icon : null;
  } else {
    const status = serverStatus[entry.key];
    icon = status ? status.favicon : null;
  }
  const kind = isWorld ? 'World' : 'Server';
  const played = playtimeTotals[`${entry.kind}:${entry.key}`];
  const meta = [kind, `Minecraft ${entry.version}`, formatDate(entry.at), played ? `${fmtDuration(played)} played` : '']
    .filter(Boolean).join(' · ');
  const extra = isWorld ? { world: entry.key, name: entry.name } : { server: entry.key, name: entry.name };
  return row(iconBox(icon, entry.name.charAt(0)), info(entry.name, meta), playButton(entry.version, extra));
}

async function loadRecentPanel() {
  const { worlds, entries } = await recentData();
  const list = $('recent-home');
  list.innerHTML = '';
  entries.slice(0, 5).forEach((e) => list.append(recentRow(e, worlds)));
  $('recent-home-empty').hidden = entries.length > 0;
  $('recent-home-count').textContent = entries.length ? `${entries.length}` : '';
}

async function loadRecent() {
  const { worlds, entries } = await recentData();
  const shown = recentFilter === 'all' ? entries : entries.filter((e) => e.kind === recentFilter);
  const list = $('recent-list');
  list.innerHTML = '';
  shown.forEach((e) => list.append(recentRow(e, worlds)));
  $('recent-empty').hidden = shown.length > 0;
  $('recent-count').textContent = shown.length ? `${shown.length} shown` : '';
}

document.querySelectorAll('#view-recent .seg').forEach((seg) => {
  seg.addEventListener('click', () => {
    recentFilter = seg.dataset.filter;
    document.querySelectorAll('#view-recent .seg').forEach((s) => s.classList.toggle('active', s === seg));
    loadRecent();
  });
});

// Worlds
async function loadWorlds() {
  const [worlds, playtime] = await Promise.all([
    window.phantom.listWorlds(),
    window.phantom.getPlaytime().catch(() => ({ totals: {} })),
  ]);
  playtimeTotals = playtime.totals || {};
  const list = $('world-list');
  list.innerHTML = '';
  $('world-empty').hidden = worlds.length > 0;
  $('world-count').textContent = worlds.length ? `${worlds.length} world${worlds.length === 1 ? '' : 's'}` : '';
  const version = $('world-version').value || defaultVersion();
  worlds.forEach((w) => {
    list.append(row(
      iconBox(w.icon, w.name.charAt(0)),
      info(w.name, [w.version ? `Minecraft ${w.version}` : '', `Last played ${formatDate(w.lastPlayed)}`, playtimeTotals[`world:${w.id}`] ? `${fmtDuration(playtimeTotals[`world:${w.id}`])} played` : '']
        .filter(Boolean).join(' · ')),
      playButton(version, { world: w.id, name: w.name })
    ));
  });
}

// Servers
async function pingAll(servers) {
  await Promise.all(servers.map(async (s) => {
    try {
      serverStatus[s.address] = await window.phantom.pingServer(s.address);
    } catch (err) {
      serverStatus[s.address] = { online: false, error: err.message };
    }
  }));
}

function serverRow(s) {
  const status = serverStatus[s.address];
  const online = !!(status && status.online);
  const box = info(s.name, null);
  const meta = document.createElement('p');
  meta.className = 'row-meta clamp';
  if (!status) {
    meta.textContent = `${s.address} · Checking...`;
  } else if (online) {
    const players = status.players ? `${status.players.online}/${status.players.max} players` : '';
    const ping = typeof status.ping === 'number' ? `${status.ping} ms` : '';
    meta.textContent = [s.address, players, ping, status.version].filter(Boolean).join(' · ');
  } else {
    meta.textContent = `${s.address} · Offline`;
  }
  box.append(meta);
  if (online && status.motd) {
    const motd = document.createElement('p');
    motd.className = 'row-meta clamp';
    motd.textContent = status.motd;
    box.append(motd);
  }
  const dot = document.createElement('span');
  dot.className = 'dot ' + (online ? 'on' : (status ? 'off' : 'wait'));
  dot.title = online ? 'Online' : (status ? 'Offline' : 'Checking');
  const join = document.createElement('button');
  join.className = 'ghost';
  const joinVersion = () => $('server-version').value || defaultVersion();
  const gameOpen = Object.values(live).some((g) => g.running);
  join.textContent = gameOpen ? 'Join in game' : 'Join';
  join.title = gameOpen ? 'Switch your open game to this server' : 'Start Minecraft and join';
  join.addEventListener('click', () => launch(joinVersion(), { server: s.address, name: s.name }));
  const remove = document.createElement('button');
  remove.className = 'icon-btn';
  remove.title = 'Remove server';
  remove.setAttribute('aria-label', `Remove ${s.name}`);
  remove.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-x"/></svg>';
  remove.addEventListener('click', async () => {
    await window.phantom.removeServer(s.address);
    delete serverStatus[s.address];
    loadServers();
  });
  return row(iconBox(status && status.favicon, s.name.charAt(0)), box, dot, join, remove);
}

async function loadServers() {
  const servers = await window.phantom.listServers();
  const list = $('server-list');
  $('server-empty').hidden = servers.length > 0;
  list.innerHTML = '';
  servers.forEach((s) => list.append(serverRow(s)));
  await pingAll(servers);
  list.innerHTML = '';
  servers.forEach((s) => list.append(serverRow(s)));
  startServerRefresh();
}

// While the Servers tab is open, player counts and ping refresh every 30 seconds.
let serverTimer = null;
function startServerRefresh() {
  if (serverTimer) return;
  serverTimer = setInterval(async () => {
    if (!$('view-servers').classList.contains('active')) return stopServerRefresh();
    const servers = await window.phantom.listServers();
    await pingAll(servers);
    const list = $('server-list');
    list.innerHTML = '';
    servers.forEach((s) => list.append(serverRow(s)));
  }, 30000);
}
function stopServerRefresh() {
  clearInterval(serverTimer);
  serverTimer = null;
}
$('server-version').addEventListener('change', () => loadServers());

$('server-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await window.phantom.addServer({
      name: $('server-name').value,
      address: $('server-address').value,
    });
    $('server-name').value = '';
    $('server-address').value = '';
    toast('Server added.');
    loadServers();
  } catch (err) {
    toast(`Error: ${err.message}`);
  }
});

// Mods
function modVersion() {
  return $('mod-version').value || defaultVersion();
}

function buildChips() {
  const box = $('category-chips');
  box.innerHTML = '';
  CATEGORIES.forEach(([value, label]) => {
    const chip = document.createElement('button');
    chip.className = 'chip' + (value === browseCategory ? ' active' : '');
    chip.textContent = label;
    chip.addEventListener('click', () => {
      browseCategory = value;
      browsePage = 0;
      buildChips();
      searchModrinth();
    });
    box.append(chip);
  });
}

function loadModsView() {
  buildChips();
  searchModrinth();
  loadInstalled();
}

function showModPanel(name) {
  document.querySelectorAll('.seg').forEach((s) => s.classList.toggle('active', s.dataset.panel === name));
  $('panel-browse').classList.toggle('active', name === 'browse');
  $('panel-installed').classList.toggle('active', name === 'installed');
  if (name === 'installed') loadInstalled();
}

document.querySelectorAll('.seg').forEach((s) => {
  s.addEventListener('click', () => showModPanel(s.dataset.panel));
});

async function searchModrinth() {
  const version = modVersion();
  if (!version) return;
  const box = $('mod-results');
  box.innerHTML = '<p class="empty">Loading...</p>';
  try {
    const [{ hits, total }, installed] = await Promise.all([
      window.phantom.modrinthSearch({
        query: $('mod-search').value,
        version,
        category: browseCategory,
        offset: browsePage * PAGE_SIZE,
      }),
      window.phantom.listMods(version).catch(() => []),
    ]);
    const installedNames = installed.map((m) => m.name);
    box.innerHTML = '';
    $('mod-results-empty').hidden = hits.length > 0;
    hits.forEach((hit) => box.append(modRow(hit, version, installedNames)));
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    $('page-label').textContent = `${browsePage + 1} / ${pages}`;
    $('prev').disabled = browsePage === 0;
    $('next').disabled = browsePage + 1 >= pages;
  } catch (err) {
    box.innerHTML = '';
    toast(`Search failed: ${err.message}`);
  }
}

// Mod jar names don't match Modrinth ids exactly ("ferrite-core" ships as "ferritecore-…"),
// so both are compared with only their letters and digits.
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function isInstalled(slug, installedNames) {
  const key = squash(slug);
  return installedNames.some((name) => squash(name).startsWith(key));
}

function markInstalled(button, title) {
  button.disabled = true;
  button.classList.add('done');
  button.title = 'Installed';
  button.setAttribute('aria-label', `${title} is installed`);
  button.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-check"/></svg>';
}

function modRow(hit, version, installedNames) {
  const box = info(hit.title, null);
  const desc = document.createElement('p');
  desc.className = 'row-meta clamp';
  desc.textContent = hit.description;
  const meta = document.createElement('p');
  meta.className = 'row-meta';
  meta.textContent = `${hit.author} · ${fmtDownloads(hit.downloads)} downloads`;
  box.append(desc, meta);
  const install = document.createElement('button');
  install.className = 'primary install-btn';
  install.title = 'Install';
  install.setAttribute('aria-label', `Install ${hit.title}`);
  install.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-download"/></svg>';
  if (isInstalled(hit.slug, installedNames)) {
    markInstalled(install, hit.title);
  } else {
    install.addEventListener('click', async () => {
      install.disabled = true;
      toast(`Installing ${hit.title}...`);
      try {
        await window.phantom.modrinthInstall({ version, slug: hit.slug });
        toast(`Installed ${hit.title}. Restart the game to load it.`);
        markInstalled(install, hit.title);
        loadInstalled();
      } catch (err) {
        toast(`Could not install ${hit.title}: ${err.message}`);
        install.disabled = false;
      }
    });
  }
  return row(iconBox(hit.icon, hit.title.charAt(0)), box, install);
}

$('mod-search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  browsePage = 0;
  searchModrinth();
});

$('prev').addEventListener('click', () => {
  if (browsePage > 0) {
    browsePage -= 1;
    searchModrinth();
  }
});

$('next').addEventListener('click', () => {
  browsePage += 1;
  searchModrinth();
});

$('mod-version').addEventListener('change', () => {
  browsePage = 0;
  searchModrinth();
  loadInstalled();
});

async function loadInstalled() {
  const version = modVersion();
  if (!version) return;
  loadProfiles(version);
  autoCheckUpdates(version);
  const list = $('mod-list');
  list.innerHTML = '';
  try {
    const mods = await window.phantom.listMods(version);
    mods.forEach((mod) => {
      const label = document.createElement('p');
      label.className = 'row-title' + (mod.enabled ? '' : ' off');
      label.textContent = mod.name;
      const toggle = document.createElement('label');
      toggle.className = 'switch';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = mod.enabled;
      input.disabled = mod.builtIn;
      input.title = mod.builtIn ? 'Part of Phantom' : (mod.enabled ? 'Turn off' : 'Turn on');
      input.setAttribute('aria-label', `${mod.enabled ? 'Turn off' : 'Turn on'} ${mod.name}`);
      input.addEventListener('change', async () => {
        try {
          await window.phantom.toggleMod({ version, name: mod.name, enabled: input.checked });
        } catch (err) {
          toast(`Could not change ${mod.name}: ${err.message}`);
        }
        loadInstalled();
      });
      toggle.append(input);
      list.append(row(label, toggle));
    });
    $('mod-empty').hidden = mods.length > 0;
  } catch (err) {
    toast(`Could not list mods: ${err.message}`);
  }
}

function fileToBase64(file) {
  return file.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  });
}

async function addModFile(file) {
  if (!file.name.toLowerCase().endsWith('.jar')) {
    toast(`${file.name} is not a .jar file.`);
    return;
  }
  try {
    const name = await window.phantom.addMod({
      version: modVersion(),
      name: file.name,
      base64: await fileToBase64(file),
    });
    toast(`Added ${name}`);
  } catch (err) {
    toast(`Could not add ${file.name}: ${err.message}`);
  }
}

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

const drop = $('mod-drop');
['dragenter', 'dragover'].forEach((ev) => {
  drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
});
['dragleave', 'drop'].forEach((ev) => {
  drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.remove('over');
  });
});
drop.addEventListener('drop', async (e) => {
  for (const file of [...e.dataTransfer.files]) {
    await addModFile(file);
  }
  loadInstalled();
});

// Skins: preview a chosen PNG on the character, then apply it
$('skin-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.type !== 'image/png') {
    toast('Pick a PNG file.');
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = reader.result;
    skinBase64 = dataUrl.split(',')[1];
    pickedSkinName = file.name.replace(/\.png$/i, '');
    try {
      await drawCharacter($('skin-character'), dataUrl);
      $('skin-current').textContent = `Preview of ${file.name}. Apply to make it your skin.`;
    } catch (err) {
      toast(err.message);
      skinBase64 = null;
    }
    $('apply-skin').disabled = !signedIn || !skinBase64;
  };
  reader.readAsDataURL(file);
});

$('apply-skin').addEventListener('click', async () => {
  if (!skinBase64) {
    toast('Choose a PNG first.');
    return;
  }
  $('apply-skin').disabled = true;
  toast('Uploading skin...');
  await window.phantom.applySkin({ base64: skinBase64, variant: $('skin-variant').value });
  skinBase64 = null;
  $('skin-file').value = '';
  $('apply-skin').disabled = !signedIn;
  refreshSkin();
});

// Events from the main process
window.phantom.onStatus(toast);
window.phantom.onAccount(showAccount);
window.phantom.getAccount().then((name) => showAccount(name));
loadVersions().then(() => {
  loadRecentPanel();
  // Get the version you'll most likely play ready in the background (Java, Fabric, mods),
  // so pressing Play goes straight to starting the game.
  const best = defaultVersion();
  if (best) window.phantom.prepare(best);
});

// Picking another version on Home gets that one ready too.
$('home-version').addEventListener('change', () => {
  window.phantom.prepare($('home-version').value);
  updatePlayButton();
});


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
// Live game link: what the open game is doing, shown on Home.

const live = {}; // version -> latest info from the main process

function isLive(version) {
  return !!(live[version] && live[version].running);
}

function updatePlayButton() {
  const running = isLive($('home-version').value);
  const b = $('hero-play');
  b.disabled = running;
  b.lastChild.textContent = running ? ' Playing' : ' Play';
}

function renderLive() {
  const sessions = Object.values(live).filter((s) => s.running);
  const card = $('live-card');
  card.hidden = sessions.length === 0;
  if (!sessions.length) return;
  const s = sessions.sort((a, b) => b.startedAt - a.startedAt)[0];
  $('live-title').textContent = `Playing Minecraft ${s.version}`;
  let place = 'Loading...';
  if (s.place) place = s.place.name;
  else if (s.state === 'menu') place = 'In the menu';
  else if (s.state === 'server') place = 'On a server';
  $('live-place').textContent = place;
  const parts = [fmtDuration(Date.now() - s.startedAt)];
  if (s.linked && s.fps) parts.push(`${s.fps} FPS`);
  if (s.place) parts.push(s.place.kind === 'world' ? 'Singleplayer' : 'Multiplayer');
  $('live-meta').textContent = parts.join(' · ');
}

window.phantom.onLive((info) => {
  if (info.running) live[info.version] = info;
  else delete live[info.version];
  renderLive();
  updatePlayButton();
});
setInterval(renderLive, 15000);
window.phantom.liveSessions().then((list) => {
  list.forEach((info) => { live[info.version] = info; });
  renderLive();
  updatePlayButton();
});

// ---------------------------------------------------------------------------------------------
// When the game closes: the crash doctor after a crash, otherwise a session recap.

window.phantom.onGameClosed(({ recap, crash, opts }) => {
  loadRecentPanel();
  if (crash) showCrash(crash, opts);
  else if (recap && recap.ms >= 60000 && settingsCache.showRecap !== false) showRecap(recap, opts);
});

function stat(value, label) {
  const box = el('div', 'stat');
  box.append(el('b', '', String(value)), el('span', '', label));
  return box;
}

function clock(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function showRecap(recap, opts) {
  openModal((card) => {
    card.append(el('h2', '', 'Session recap'));
    card.append(el('p', 'muted', `Minecraft ${recap.version} · ${clock(recap.startedAt)} to ${clock(recap.endedAt)}`));
    const stats = el('div', 'stats');
    stats.append(
      stat(fmtDuration(recap.ms), 'played'),
      stat(recap.blocksMined.toLocaleString(), 'blocks mined'),
      stat(recap.deaths, recap.deaths === 1 ? 'death' : 'deaths'),
      stat(recap.bestFps || '-', 'best FPS'),
    );
    card.append(stats);
    if (recap.places.length) {
      const list = el('ul', 'places');
      recap.places.slice(0, 5).forEach((p) => {
        const li = el('li');
        li.append(el('span', '', `${p.kind === 'world' ? 'World' : 'Server'}: ${p.name}`), el('span', '', fmtDuration(p.ms)));
        list.append(li);
      });
      card.append(list);
    }
    if (recap.screenshots.length) {
      const n = recap.screenshots.length;
      const label = el('p', 'muted', `${n} screenshot${n === 1 ? '' : 's'} this session`);
      label.style.marginTop = '14px';
      card.append(label);
      const strip = el('div', 'shot-strip');
      recap.screenshots.slice(0, 8).forEach(async (p) => {
        const img = el('img');
        img.alt = '';
        strip.append(img);
        try { img.src = await window.phantom.shotThumb(p); } catch { img.remove(); }
      });
      card.append(strip);
    }
    const buttons = [button('Close', 'ghost', closeModal)];
    if (recap.screenshots.length) buttons.unshift(button('Open gallery', 'ghost', () => { closeModal(); showView('gallery'); }));
    buttons.push(button('Play again', 'primary text-btn', () => relaunch(opts)));
    card.append(actions(...buttons));
  });
}

function showCrash(crash, opts) {
  openModal((card) => {
    card.append(el('h2', 'warn', 'Minecraft crashed'));
    card.append(el('p', 'muted', `Minecraft ${crash.version}. Here's what Phantom found.`));
    card.append(el('p', 'reason', crash.reason));
    const box = el('div', 'suspect');
    if (crash.suspect) {
      const p = el('p', '');
      p.style.margin = '0';
      p.append('The crash points to ', el('b', '', crash.suspect.name), ` (${crash.suspect.file}).`);
      box.append(p);
      if (crash.suspect.alsoInvolved) {
        box.append(el('p', 'note', `${crash.suspect.alsoInvolved} was also involved. If turning off ${crash.suspect.name} doesn't help, try ${crash.suspect.alsoInvolved} next.`));
      }
      if (!crash.suspect.canDisable) {
        box.append(el('p', 'note', 'That mod is part of Phantom, so it stays on. Try playing again; if it keeps crashing, a mod you added may not suit this version.'));
      }
    } else {
      box.append(el('p', 'note', 'No single mod stood out. Mods you added recently are the most likely cause; you can turn them off in Mods > Installed.'));
    }
    card.append(box);
    const buttons = [button('Close', 'ghost', closeModal)];
    if (crash.file) {
      buttons.unshift(button('Open report', 'ghost', () => window.phantom.crashOpen({ version: crash.version, file: crash.file })
        .catch((err) => toast(err.message))));
    }
    if (crash.suspect && crash.suspect.canDisable) {
      buttons.push(button(`Turn off ${crash.suspect.name} and play`, 'primary text-btn', async () => {
        try {
          await window.phantom.crashDisable({ version: crash.version, file: crash.suspect.file });
          toast(`Turned off ${crash.suspect.name}. You can turn it back on in Mods.`);
          relaunch(opts);
        } catch (err) {
          toast(`Could not turn it off: ${err.message}`);
        }
      }));
    } else {
      buttons.push(button('Play again', 'primary text-btn', () => relaunch(opts)));
    }
    card.append(actions(...buttons));
  });
}

// ---------------------------------------------------------------------------------------------
// Mod profiles (Mods > Installed)

let customProfiles = [];

async function loadProfiles(version) {
  try {
    const result = await window.phantom.listProfiles(version);
    const select = $('profile-select');
    const previous = select.value;
    select.innerHTML = '';
    result.presets.forEach((p) => select.append(new Option(p, p)));
    customProfiles = result.custom;
    if (customProfiles.length) {
      const group = document.createElement('optgroup');
      group.label = 'Your profiles';
      customProfiles.forEach((p) => group.append(new Option(p, p)));
      select.append(group);
    }
    const values = [...select.options].map((o) => o.value);
    select.value = result.active || (values.includes(previous) ? previous : result.presets[0]);
    $('profile-note').textContent = `${result.active ? `Using ${result.active}` : 'Your own mix'} · ${result.enabledCount} of ${result.total} mods on`;
    $('profile-delete').hidden = !customProfiles.includes(select.value);
  } catch (err) {
    $('profile-note').textContent = `Could not load profiles: ${err.message}`;
  }
}

$('profile-select').addEventListener('change', () => {
  $('profile-delete').hidden = !customProfiles.includes($('profile-select').value);
});

$('profile-apply').addEventListener('click', async () => {
  const version = modVersion();
  const name = $('profile-select').value;
  try {
    const changed = await window.phantom.applyProfile({ version, name });
    toast(changed ? `Switched to ${name} (${changed} mod${changed === 1 ? '' : 's'} changed).` : `${name} is already in use.`);
  } catch (err) {
    toast(`Could not switch: ${err.message}`);
  }
  loadInstalled();
});

$('profile-save').addEventListener('click', () => {
  openModal((card) => {
    card.append(el('h2', '', 'Save mod profile'));
    card.append(el('p', 'muted', `Saves which mods are on right now for Minecraft ${modVersion()}, so you can switch back to this set later.`));
    const input = el('input');
    input.type = 'text';
    input.maxLength = 30;
    input.placeholder = 'Profile name, like PvP';
    input.style.width = '100%';
    input.style.marginTop = '14px';
    const save = async () => {
      try {
        const name = await window.phantom.saveProfile({ version: modVersion(), name: input.value });
        toast(`Saved profile ${name}.`);
        closeModal();
        loadInstalled();
      } catch (err) {
        toast(err.message);
      }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    card.append(input, actions(button('Cancel', 'ghost', closeModal), button('Save', 'primary text-btn', save)));
    setTimeout(() => input.focus(), 0);
  });
});

$('profile-delete').addEventListener('click', async () => {
  const name = $('profile-select').value;
  await window.phantom.deleteProfile({ version: modVersion(), name });
  toast(`Deleted profile ${name}. Your mods were not changed.`);
  loadInstalled();
});

// ---------------------------------------------------------------------------------------------
// Screenshot gallery

let shots = [];
const thumbObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const img = entry.target;
    thumbObserver.unobserve(img);
    window.phantom.shotThumb(img.dataset.path).then((src) => { if (src) img.src = src; }).catch(() => {});
  }
}, { rootMargin: '200px' });

async function loadGallery() {
  shots = await window.phantom.listShots().catch(() => []);
  const grid = $('gallery-grid');
  grid.innerHTML = '';
  $('gallery-empty').hidden = shots.length > 0;
  $('gallery-count').textContent = shots.length ? `${shots.length} screenshot${shots.length === 1 ? '' : 's'}` : '';
  shots.forEach((shot, i) => {
    const b = el('button', 'shot');
    b.title = shot.name;
    const img = el('img');
    img.alt = shot.name;
    img.dataset.path = shot.path;
    b.append(img, el('span', '', `${formatDate(shot.at)} · ${shot.version}`));
    b.addEventListener('click', () => showShot(i));
    grid.append(b);
    thumbObserver.observe(img);
  });
}

async function showShot(index) {
  const shot = shots[index];
  if (!shot) return;
  let src;
  try {
    src = await window.phantom.shotFull(shot.path);
  } catch (err) {
    toast(err.message);
    return;
  }
  openModal((card) => {
    const img = el('img', 'viewer');
    img.src = src;
    img.alt = shot.name;
    card.append(img);
    const meta = el('p', 'muted', `${shot.name} · Minecraft ${shot.version} · ${index + 1} of ${shots.length}`);
    meta.style.marginTop = '10px';
    card.append(meta);
    const prev = iconButton('prev', 'Previous', () => showShot(index - 1));
    const next = iconButton('next', 'Next', () => showShot(index + 1));
    prev.disabled = index === 0;
    next.disabled = index === shots.length - 1;
    card.append(actions(
      prev,
      next,
      button('Copy', 'ghost', async () => { await window.phantom.copyShot(shot.path); toast('Copied to the clipboard.'); }),
      button('Show in folder', 'ghost', () => window.phantom.revealShot(shot.path)),
      button('Delete', 'ghost', async () => {
        await window.phantom.deleteShot(shot.path);
        toast('Moved to the Recycle Bin.');
        closeModal();
        loadGallery();
      }),
      button('Close', 'primary text-btn', closeModal),
    ));
  }, {
    wide: true,
    onKey: (e) => {
      if (e.key === 'ArrowLeft' && index > 0) showShot(index - 1);
      if (e.key === 'ArrowRight' && index < shots.length - 1) showShot(index + 1);
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Skin wardrobe

async function loadWardrobe() {
  const skins = await window.phantom.listWardrobe().catch(() => []);
  const grid = $('wardrobe-list');
  grid.innerHTML = '';
  $('wardrobe-empty').hidden = skins.length > 0;
  $('wardrobe-count').textContent = skins.length ? String(skins.length) : '';
  for (const skin of skins) {
    const card = el('div', 'skin-card');
    const canvas = el('canvas');
    canvas.setAttribute('aria-label', skin.name);
    const name = el('p', '', skin.name);
    name.title = `${skin.name} · ${skin.variant === 'slim' ? 'Slim' : 'Classic'} arms`;
    const use = button('Use', 'primary text-btn', async () => {
      if (!signedIn) {
        toast('Sign in with Microsoft to change your skin.');
        return;
      }
      use.disabled = true;
      toast(`Switching to ${skin.name}...`);
      try {
        await window.phantom.useWardrobeSkin(skin.id);
        toast(`Your skin is now ${skin.name}.`);
        refreshSkin();
      } catch (err) {
        toast(`Could not switch skin: ${err.message}`);
      }
      use.disabled = false;
    });
    const remove = iconButton('trash', `Remove ${skin.name}`, async () => {
      await window.phantom.removeFromWardrobe(skin.id);
      loadWardrobe();
    });
    const buttons = el('div', 'card-actions');
    buttons.append(use, remove);
    card.append(canvas, name, buttons);
    grid.append(card);
    loadImage(skin.dataUri).then((img) => drawCharacterFrame(canvas, img, 0.45, img.height >= 64)).catch(() => {});
  }
}

$('wardrobe-add').addEventListener('click', async () => {
  let data;
  if (skinBase64) {
    data = { name: pickedSkinName || 'Skin', variant: $('skin-variant').value, base64: skinBase64 };
  } else if (currentSkin && currentSkin.dataUri) {
    data = {
      name: `${currentSkin.name} ${new Date().toLocaleDateString()}`,
      variant: currentSkin.variant,
      base64: currentSkin.dataUri.split(',')[1],
    };
  } else {
    toast('Pick a skin PNG first, or sign in to save your current skin.');
    return;
  }
  try {
    await window.phantom.saveToWardrobe(data);
    toast(`Saved ${data.name} to your wardrobe.`);
    loadWardrobe();
  } catch (err) {
    toast(err.message);
  }
});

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
  if (!world || compareVersions(world.version, version) !== 1) return true;
  openModal((card) => {
    card.append(el('h2', 'warn', 'This world is from a newer version'));
    card.append(el('p', 'muted', `${world.name} was last saved in Minecraft ${world.version}. Opening it in ${version} can break blocks, items and chunks that ${version} doesn't know about, and that can't be undone.`));
    const buttons = [button('Cancel', 'ghost', closeModal)];
    buttons.push(button(`Open in ${version} anyway`, 'ghost', () => {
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

// ---------------------------------------------------------------------------------------------
// Mod updates (Mods > Installed). Checked quietly once per version each time the launcher runs.

const updateState = {}; // version -> list of updates from the last check

function showUpdateCount(version) {
  const b = $('mods-updates');
  const list = updateState[version];
  b.classList.toggle('has-updates', !!(list && list.length));
  b.textContent = !list ? 'Check for updates' : (list.length ? `Update mods (${list.length})` : 'Up to date');
}

async function autoCheckUpdates(version) {
  if (updateState[version] === undefined) {
    updateState[version] = null;
    try {
      updateState[version] = await window.phantom.checkModUpdates(version);
    } catch {
      delete updateState[version]; // offline; try again later
    }
  }
  if (modVersion() === version) showUpdateCount(version);
}

$('mods-updates').addEventListener('click', async () => {
  const version = modVersion();
  const b = $('mods-updates');
  b.disabled = true;
  b.textContent = 'Checking...';
  try {
    updateState[version] = await window.phantom.checkModUpdates(version);
  } catch (err) {
    toast(`Could not check for updates: ${err.message}`);
  }
  b.disabled = false;
  showUpdateCount(version);
  const list = updateState[version] || [];
  if (!list.length) {
    toast(`All mods for Minecraft ${version} are up to date.`);
    return;
  }
  openModal((card) => {
    card.append(el('h2', '', `${list.length} mod update${list.length === 1 ? '' : 's'}`));
    card.append(el('p', 'muted', `Newest builds for Minecraft ${version} from Modrinth. Each download is checked against Modrinth's checksum. Mods you turned off stay off.`));
    const rows = el('ul', 'places');
    rows.style.marginTop = '14px';
    list.forEach((u) => {
      const li = el('li');
      li.append(el('span', '', u.current.replace(/\.jar$/i, '')), el('span', '', `→ ${u.versionNumber}`));
      rows.append(li);
    });
    card.append(rows);
    const go = button('Update all', 'primary text-btn', async () => {
      go.disabled = true;
      go.textContent = 'Updating...';
      try {
        const n = await window.phantom.updateMods(version);
        toast(`Updated ${n} mod${n === 1 ? '' : 's'}. They load the next time you play.`);
        updateState[version] = [];
        closeModal();
        loadInstalled();
      } catch (err) {
        toast(`Update failed: ${err.message}`);
        go.disabled = false;
        go.textContent = 'Update all';
      }
    });
    card.append(actions(button('Not now', 'ghost', closeModal), go));
  });
});

// ---------------------------------------------------------------------------------------------
// Settings

let settingsCache = {};
window.phantom.getSettings().then((r) => { settingsCache = r.settings; }).catch(() => {});

function gb(mb) {
  return `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB`;
}

async function loadSettings() {
  const r = await window.phantom.getSettings();
  settingsCache = r.settings;
  const mem = $('set-memory');
  mem.innerHTML = '';
  mem.append(new Option(`Automatic (${gb(r.autoMemoryMb)})`, '0'));
  r.memoryChoices.forEach((mb) => mem.append(new Option(gb(mb), String(mb))));
  mem.value = String(r.settings.memoryMb);
  const win = $('set-window');
  win.innerHTML = '';
  r.windowSizes.forEach((w) => win.append(new Option(w === 'fullscreen' ? 'Fullscreen' : w.replace('x', ' × '), w)));
  win.value = r.settings.window;
  $('set-recap').checked = r.settings.showRecap;
}

async function saveSetting(changes) {
  try {
    settingsCache = await window.phantom.setSettings(changes);
    toast('Saved.');
  } catch (err) {
    toast(err.message);
    loadSettings();
  }
}

$('set-memory').addEventListener('change', () => saveSetting({ memoryMb: Number($('set-memory').value) }));
$('set-window').addEventListener('change', () => saveSetting({ window: $('set-window').value }));
$('set-recap').addEventListener('change', () => saveSetting({ showRecap: $('set-recap').checked }));
$('open-settings').addEventListener('click', () => showView('settings'));

// Changing "Play with" redraws the worlds, so their Play buttons use the version picked.
$('world-version').addEventListener('change', () => loadWorlds());
