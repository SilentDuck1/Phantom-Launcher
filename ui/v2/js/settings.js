// The Settings page: game settings, tray and Discord, graphics tuning, setups and modpacks, the HUD.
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
  $('set-gc').value = r.settings.gc;
  $('set-tray').checked = r.settings.trayWhilePlaying;
  $('set-discord').value = r.settings.discordAppId;
  $('set-discord-place').checked = r.settings.discordShowPlace;
  loadSetupList().then(fillTuneSetups);
  loadHud();
  loadPhantomFeatures();
  showGraphicsPlan();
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

// ---------------------------------------------------------------------------------------------
// Setups (Settings page)

async function loadSetupList() {
  await loadVersions();
  const list = $('setup-list');
  list.innerHTML = '';
  for (const x of setups) {
    const meta = [`Minecraft ${x.version}`, x.builtIn ? 'built in' : '', x.pack ? `from ${x.pack}` : ''].filter(Boolean).join(' · ');
    const parts = [info(x.name, meta)];
    if (!x.builtIn) {
      parts.push(button('Rename', 'ghost', () => renameSetupDialog(x)));
      const remove = button('Remove', 'ghost', async () => {
        if (remove.dataset.armed !== '1') {
          remove.dataset.armed = '1';
          remove.textContent = 'Click again to remove';
          return;
        }
        try {
          await window.phantom.deleteSetup(x.id);
          toast(`Removed ${x.name}. Its folder is in the Recycle Bin; worlds were not touched.`);
        } catch (err) {
          toast(err.message);
        }
        loadSetupList();
      });
      parts.push(remove);
    }
    list.append(row(...parts));
  }
  const pick = $('setup-version');
  const keep = pick.value;
  pick.innerHTML = '';
  setups.filter((x) => x.builtIn).forEach((x) => pick.append(new Option(`Minecraft ${x.version}`, x.version)));
  if (keep) pick.value = keep;
}

function renameSetupDialog(x) {
  openModal((card) => {
    card.append(el('h2', '', 'Rename setup'));
    const input = el('input');
    input.type = 'text';
    input.maxLength = 30;
    input.value = x.name;
    input.style.width = '100%';
    input.style.marginTop = '12px';
    const save = async () => {
      try {
        await window.phantom.renameSetup({ id: x.id, name: input.value });
        closeModal();
        loadSetupList();
      } catch (err) {
        toast(err.message);
      }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    card.append(input, actions(button('Cancel', 'ghost', closeModal), button('Save', 'primary text-btn', save)));
    setTimeout(() => input.select(), 0);
  });
}

$('setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const x = await window.phantom.createSetup({ name: $('setup-name').value, version: $('setup-version').value });
    $('setup-name').value = '';
    toast(`Added ${x.name}. Pick it on Home to play; its mods download the first time.`);
    loadSetupList();
  } catch (err) {
    toast(err.message);
  }
});

// Modpack import: the button on the Setups card, or drop a .mrpack while Settings is open.
async function importPackFile(file) {
  if (!file || !file.name.toLowerCase().endsWith('.mrpack')) {
    toast('Pick a .mrpack modpack file.');
    return;
  }
  const b = $('import-pack');
  b.disabled = true;
  toast(`Reading ${file.name}...`);
  try {
    const r = await window.phantom.importModpack(await fileToBase64(file));
    toast(`Imported ${r.name} (${r.files} files). Pick it on Home to play.`);
    loadSetupList();
  } catch (err) {
    toast(`Could not import: ${err.message}`);
  }
  b.disabled = false;
}

$('import-pack').addEventListener('click', () => $('pack-file').click());
$('pack-file').addEventListener('change', () => {
  importPackFile($('pack-file').files[0]);
  $('pack-file').value = '';
});
$('view-settings').addEventListener('dragover', (e) => e.preventDefault());
$('view-settings').addEventListener('drop', (e) => {
  e.preventDefault();
  importPackFile(e.dataTransfer.files[0]);
});

// ---------------------------------------------------------------------------------------------
// Game HUD (Settings page)

const HUD_NAMES = {
  fps: ['FPS', '144 FPS'],
  coords: ['Coordinates, facing and biome', 'XYZ: 12 / 64 / -30\nFacing: North-East (+X -Z)\nBiome: Plains'],
  cps: ['Clicks per second', '7 | 0 CPS'],
  keystrokes: ['Keystrokes', 'W A S D'],
  armor: ['Armor with durability', 'Helmet 312  86%\nChest 480  92%\nLegs 410  91%\nBoots 22 !  5%'],
  potions: ['Potion timers', 'Speed 2  1:30'],
  ping: ['Ping', 'Ping: 42 ms'],
  clock: ['Clock', '21:30'],
  speed: ['Speed', '5.6 blocks/s'],
  day: ['Day counter', 'Day 12'],
};
const CORNER_NAMES = [['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right']];
let hudState = null;

function drawHudPreview() {
  document.querySelectorAll('.hud-corner').forEach((box) => {
    box.innerHTML = '';
    box.classList.toggle('bg', hudState.background);
    for (const [key, [, sample]] of Object.entries(HUD_NAMES)) {
      const m = hudState.modules[key];
      if (!m.on || m.corner !== box.dataset.corner) continue;
      const line = el('span', 'hud-sample', sample);
      line.style.color = hudState.color;
      box.append(line);
    }
  });
}

async function saveHud() {
  try {
    hudState = await window.phantom.setHud(hudState);
  } catch (err) {
    toast(err.message);
  }
  drawHudPreview();
}

async function loadHud() {
  hudState = await window.phantom.getHud();
  const list = $('hud-modules');
  list.innerHTML = '';
  for (const [key, [label]] of Object.entries(HUD_NAMES)) {
    const m = hudState.modules[key];
    const rowEl = el('div', 'hud-module');
    const sw = el('label', 'switch');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = m.on;
    input.setAttribute('aria-label', `Show ${label}`);
    input.addEventListener('change', () => { hudState.modules[key].on = input.checked; saveHud(); });
    sw.append(input);
    const where = el('select');
    where.setAttribute('aria-label', `Where ${label} shows`);
    CORNER_NAMES.forEach(([v, n]) => where.append(new Option(n, v)));
    where.value = m.corner;
    where.addEventListener('change', () => { hudState.modules[key].corner = where.value; saveHud(); });
    rowEl.append(sw, el('b', '', label), where);
    list.append(rowEl);
  }
  $('hud-color').value = hudState.color;
  $('hud-bg').checked = hudState.background;
  drawHudPreview();
}

// Phantom features (Settings page): each switch is saved as soon as it changes.
async function loadPhantomFeatures() {
  const f = await window.phantom.getPhantomFeatures();
  document.querySelectorAll('[data-feature]').forEach((input) => { input.checked = !!f[input.dataset.feature]; });
}
document.querySelectorAll('[data-feature]').forEach((input) => {
  input.addEventListener('change', async () => {
    try {
      await window.phantom.setPhantomFeatures({ [input.dataset.feature]: input.checked });
    } catch (err) {
      toast(err.message);
      loadPhantomFeatures();
    }
  });
});

$('hud-color').addEventListener('change', () => { hudState.color = $('hud-color').value; saveHud(); });
$('hud-color').addEventListener('input', () => { hudState.color = $('hud-color').value; drawHudPreview(); });
$('hud-bg').addEventListener('change', () => { hudState.background = $('hud-bg').checked; saveHud(); });

$('set-tray').addEventListener('change', () => saveSetting({ trayWhilePlaying: $('set-tray').checked }));
$('set-discord').addEventListener('change', () => saveSetting({ discordAppId: $('set-discord').value }));
$('set-discord-place').addEventListener('change', () => saveSetting({ discordShowPlace: $('set-discord-place').checked }));

// Graphics tuned to this PC (Settings page)
const TIER_NAMES = { high: 'High', medium: 'Medium', low: 'Light' };

async function showGraphicsPlan() {
  try {
    const p = await window.phantom.graphicsPlan();
    $('tune-plan').textContent = `${p.gpu}, ${p.ramGb} GB memory → ${TIER_NAMES[p.tier]}: render distance ${p.values.renderDistance}, simulation distance ${p.values.simulationDistance}. New setups start like this.`;
  } catch {
    $('tune-plan').textContent = 'Could not read the graphics card.';
  }
}

function fillTuneSetups() {
  const pick = $('tune-setup');
  const keep = pick.value;
  pick.innerHTML = '';
  setups.forEach((x) => pick.append(new Option(setupLabel(x.id), x.id)));
  if (versions.includes(keep)) pick.value = keep;
}

$('tune-btn').addEventListener('click', async () => {
  const id = $('tune-setup').value;
  try {
    const p = await window.phantom.tuneGraphics(id);
    toast(`${setupLabel(id)} now uses render distance ${p.values.renderDistance} and simulation distance ${p.values.simulationDistance}.`);
  } catch (err) {
    toast(err.message);
  }
});
$('set-gc').addEventListener('change', () => saveSetting({ gc: $('set-gc').value }));
