const $ = (id) => document.getElementById(id);

let signedIn = false;
let skinBase64 = null;

// Status bar
function setStatus(msg) {
  $('status').textContent = msg || '';
}

// Navigation
function showView(name) {
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${name}`);
  });
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === name);
  });
  if (name === 'worlds') loadWorlds();
  if (name === 'servers') loadServers();
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => showView(btn.dataset.view));
});

// Account
function showAccount(name) {
  signedIn = !!name;
  $('account-name').textContent = name ? `Signed in as ${name}` : 'Not signed in';
  $('signin').hidden = signedIn;
  $('signout').hidden = !signedIn;
  $('play').disabled = !signedIn;
  $('apply-skin').disabled = !signedIn || !skinBase64;
}

// Which login to use for worlds and servers
function currentPlayOptions(extra) {
  if (signedIn) return { mode: 'microsoft', ...extra };
  return { mode: 'offline', offlineName: $('offline-name').value.trim(), ...extra };
}

async function launch(extra) {
  setAllPlayButtons(true);
  setStatus('Starting...');
  await window.phantom.play(currentPlayOptions(extra));
  setAllPlayButtons(false);
}

function setAllPlayButtons(disabled) {
  $('play').disabled = disabled || !signedIn;
  $('play-offline').disabled = disabled;
  document.querySelectorAll('.list button.play').forEach((b) => { b.disabled = disabled; });
}

function formatDate(ms) {
  return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function makeButton(label, className, onClick) {
  const b = document.createElement('button');
  b.textContent = label;
  b.className = className;
  b.addEventListener('click', onClick);
  return b;
}

// Play tab
$('signin').addEventListener('click', async () => {
  $('signin').disabled = true;
  setStatus('Starting Microsoft sign-in...');
  await window.phantom.signIn();
  $('signin').disabled = false;
});

$('signout').addEventListener('click', () => window.phantom.signOut());

$('play').addEventListener('click', () => launch({}));

$('play-offline').addEventListener('click', async () => {
  setAllPlayButtons(true);
  setStatus('Starting offline...');
  await window.phantom.play({ mode: 'offline', offlineName: $('offline-name').value.trim() });
  setAllPlayButtons(false);
});

// Worlds tab
async function loadWorlds() {
  const worlds = await window.phantom.listWorlds();
  const list = $('world-list');
  list.innerHTML = '';
  $('world-empty').hidden = worlds.length > 0;

  worlds.forEach((w) => {
    const li = document.createElement('li');
    const info = document.createElement('div');
    info.innerHTML = '';
    const title = document.createElement('strong');
    title.textContent = w.name;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `Last played ${formatDate(w.lastPlayed)}`;
    info.append(title, meta);

    const play = makeButton('Play', 'ghost play', () => launch({ world: w.id }));
    li.append(info, play);
    list.append(li);
  });
}

// Servers tab
async function loadServers() {
  const servers = await window.phantom.listServers();
  const list = $('server-list');
  list.innerHTML = '';
  $('server-empty').hidden = servers.length > 0;

  servers.forEach((s) => {
    const li = document.createElement('li');
    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = s.name;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = s.address;
    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(
      makeButton('Join', 'ghost play', () => launch({ server: s.address })),
      makeButton('Remove', 'link', async () => {
        await window.phantom.removeServer(s.address);
        loadServers();
      })
    );

    li.append(info, actions);
    list.append(li);
  });
}

$('server-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await window.phantom.addServer({
      name: $('server-name').value,
      address: $('server-address').value,
    });
    $('server-name').value = '';
    $('server-address').value = '';
    loadServers();
    setStatus('Server added.');
  } catch (err) {
    setStatus(`Error: ${err.message}`);
  }
});

// Skins tab
$('skin-file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.type !== 'image/png') {
    setStatus('Pick a PNG file.');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = reader.result;
    $('skin-img').src = dataUrl;
    $('skin-img').hidden = false;
    $('skin-empty').hidden = true;
    skinBase64 = dataUrl.split(',')[1];
    $('apply-skin').disabled = !signedIn;
  };
  reader.readAsDataURL(file);
});

$('apply-skin').addEventListener('click', async () => {
  $('apply-skin').disabled = true;
  setStatus('Uploading skin...');
  await window.phantom.applySkin({ base64: skinBase64, variant: $('skin-variant').value });
  $('apply-skin').disabled = !signedIn;
});

// Events from the main process
window.phantom.onStatus(setStatus);
window.phantom.onAccount(showAccount);
window.phantom.getAccount().then(showAccount);
