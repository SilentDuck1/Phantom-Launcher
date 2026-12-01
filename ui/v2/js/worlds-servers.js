// The Worlds and Servers tabs.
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

// Changing "Play with" redraws the worlds, so their Play buttons use the version picked.
$('world-version').addEventListener('change', () => loadWorlds());
