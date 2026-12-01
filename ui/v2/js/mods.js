// The Mods tab: browse and install mods, shaders and resource packs; installed list, profiles, updates.
// Mods
function modVersion() {
  return $('mod-version').value || defaultVersion();
}

// Browse can show mods, shaders or resource packs; each has its own categories.
let browseKind = 'mod';
const KIND_CATEGORIES = {
  mod: CATEGORIES,
  shader: [['', 'All'], ['realistic', 'Realistic'], ['semi-realistic', 'Semi-realistic'], ['cartoon', 'Cartoon'], ['fantasy', 'Fantasy'], ['vanilla-like', 'Vanilla-like']],
  resourcepack: [['', 'All'], ['16x', '16x'], ['32x', '32x'], ['simplistic', 'Simple'], ['realistic', 'Realistic'], ['themed', 'Themed'], ['combat', 'PvP']],
};
const KIND_WORDS = { mod: 'mods', shader: 'shaders', resourcepack: 'resource packs' };

function buildChips() {
  const box = $('category-chips');
  box.innerHTML = '';
  KIND_CATEGORIES[browseKind].forEach(([value, label]) => {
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
  document.querySelectorAll('#view-mods .seg[data-panel]').forEach((s) => s.classList.toggle('active', s.dataset.panel === name));
  $('panel-browse').classList.toggle('active', name === 'browse');
  $('panel-installed').classList.toggle('active', name === 'installed');
  if (name === 'installed') loadInstalled();
}

document.querySelectorAll('#view-mods .seg[data-panel]').forEach((s) => {
  s.addEventListener('click', () => showModPanel(s.dataset.panel));
});

document.querySelectorAll('#view-mods .seg[data-kind]').forEach((s) => {
  s.addEventListener('click', () => {
    browseKind = s.dataset.kind;
    browseCategory = '';
    browsePage = 0;
    document.querySelectorAll('#view-mods .seg[data-kind]').forEach((x) => x.classList.toggle('active', x === s));
    $('mod-search').placeholder = `Search ${KIND_WORDS[browseKind]}`;
    $('mod-results-empty').textContent = `No ${KIND_WORDS[browseKind]} found. Try another search or category.`;
    loadModsView();
  });
});

async function searchModrinth() {
  const version = modVersion();
  if (!version) return;
  const box = $('mod-results');
  box.innerHTML = '<p class="empty">Loading...</p>';
  try {
    const kind = browseKind;
    const [{ hits, total }, installedNames] = await Promise.all([
      window.phantom.modrinthSearch({
        query: $('mod-search').value,
        version,
        category: browseCategory,
        offset: browsePage * PAGE_SIZE,
        kind,
      }),
      kind === 'mod'
        ? window.phantom.listMods(version).then((l) => l.map((m) => m.name)).catch(() => [])
        : window.phantom.listPacks({ version, kind }).then((r) => r.packs.map((p) => p.name)).catch(() => []),
    ]);
    if (kind !== browseKind) return; // the user switched type while this loaded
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
        await window.phantom.modrinthInstall({ version, slug: hit.slug, kind: browseKind });
        toast(browseKind === 'mod'
          ? `Installed ${hit.title}. Restart the game to load it.`
          : `Installed ${hit.title}. Turn it on under Installed.`);
        markInstalled(install, hit.title);
        loadInstalled();
      } catch (err) {
        toast(`Could not install ${hit.title}: ${err.message}`);
        install.disabled = false;
      }
    });
  }
  const parts = [iconBox(hit.icon, hit.title.charAt(0)), box, install];
  if (hit.preview) {
    const shot = el('img', 'preview');
    shot.src = hit.preview;
    shot.alt = '';
    shot.loading = 'lazy';
    parts.splice(1, 0, shot);
  }
  return row(...parts);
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
  $('mod-panel').hidden = browseKind !== 'mod';
  $('pack-panel').hidden = browseKind === 'mod';
  if (browseKind !== 'mod') {
    loadPacksInstalled(version, browseKind);
    return;
  }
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
    card.append(el('p', 'muted', `Saves which mods are on right now in ${setupLabel(modVersion())}, so you can switch back to this set later.`));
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
    toast(`All mods in ${setupLabel(version)} are up to date.`);
    return;
  }
  openModal((card) => {
    card.append(el('h2', '', `${list.length} mod update${list.length === 1 ? '' : 's'}`));
    card.append(el('p', 'muted', `Newest builds for ${setupLabel(version)} from Modrinth. Each download is checked against Modrinth's checksum. Mods you turned off stay off.`));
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

// Installed shaders and resource packs: one shader at a time, any number of resource packs.
async function loadPacksInstalled(version, kind) {
  const list = $('pack-list');
  list.innerHTML = '';
  let result;
  try {
    result = await window.phantom.listPacks({ version, kind });
  } catch (err) {
    toast(err.message);
    return;
  }
  if (kind !== browseKind) return;
  $('pack-note').textContent = kind === 'shader'
    ? (result.iris ? 'Shaders run through Iris. Only one can be on at a time. In game, K turns shaders on or off and O opens the Iris shader list.' : 'Shaders need Iris, which is installed with your first shader.')
    : 'Packs that are on load in this order, newest on top. You can reorder them in the game under Options → Resource Packs.';
  $('pack-empty').hidden = result.packs.length > 0;
  result.packs.forEach((p) => {
    const label = el('p', 'row-title' + (p.enabled ? '' : ' off'), p.name.replace(/\.zip$/i, ''));
    const toggle = el('label', 'switch');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = p.enabled;
    input.setAttribute('aria-label', `${p.enabled ? 'Turn off' : 'Turn on'} ${p.name}`);
    input.addEventListener('change', async () => {
      try {
        await window.phantom.setPack({ version, kind, name: p.name, enabled: input.checked });
      } catch (err) {
        toast(err.message);
      }
      loadPacksInstalled(version, kind);
    });
    toggle.append(input);
    list.append(row(label, toggle));
  });
}
