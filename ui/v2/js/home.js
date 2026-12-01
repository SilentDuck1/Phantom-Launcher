// Home and Recent: recent worlds and servers, the live game card, recap and crash doctor, stats.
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
  // Entries for setups that were removed since are left out (their Play button would fail).
  const entries = readRecent().filter((e) => versions.includes(e.version)).filter((e) => (e.kind === 'world'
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
  const meta = [kind, setupLabel(entry.version), formatDate(entry.at), played ? `${fmtDuration(played)} played` : '']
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
  loadStats();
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
  $('live-title').textContent = `Playing ${setupLabel(s.version)}`;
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
    card.append(el('p', 'muted', `${setupLabel(recap.version)} · ${clock(recap.startedAt)} to ${clock(recap.endedAt)}`));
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
    card.append(el('p', 'muted', `${setupLabel(crash.version)}. Here's what Phantom found.`));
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
// Stats (top of the Recent tab), from the sessions the launcher records.

function weekStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // weeks start on Monday
  return d.getTime();
}

async function loadStats() {
  const data = await window.phantom.getPlaytime().catch(() => null);
  const history = (data && data.history) || [];
  const totals = (data && data.totals) || {};
  $('stats').hidden = history.length === 0;
  if (!history.length) return;

  const allTime = Object.entries(totals).filter(([k]) => k.startsWith('version:')).reduce((a, [, v]) => a + v, 0);
  $('st-time').textContent = fmtDuration(allTime);
  $('st-sessions').textContent = history.length.toLocaleString();
  $('st-sessions').nextElementSibling.textContent = history.length === 1 ? 'session' : 'sessions';
  $('st-blocks').textContent = history.reduce((a, h) => a + (h.blocksMined || 0), 0).toLocaleString();
  $('st-deaths').textContent = history.reduce((a, h) => a + (h.deaths || 0), 0).toLocaleString();

  // Last 8 weeks, oldest first.
  const thisWeek = weekStart(Date.now());
  const weeks = [];
  for (let k = 7; k >= 0; k--) {
    const d = new Date(thisWeek);
    d.setDate(d.getDate() - k * 7);
    weeks.push({ start: d.getTime(), ms: 0 });
  }
  for (const h of history) {
    const w = weeks.find((x) => x.start === weekStart(h.startedAt));
    if (w) w.ms += h.ms;
  }
  const max = Math.max(...weeks.map((w) => w.ms), 1);
  const bars = $('week-bars');
  const labels = $('week-labels');
  const tip = $('week-tip');
  bars.innerHTML = '';
  labels.innerHTML = '';
  const fmtDay = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  weeks.forEach((w, i) => {
    const bar = el('div', 'week-bar');
    const fill = el('span');
    fill.style.height = `${w.ms ? Math.max(3, (w.ms / max) * 100) : 0}%`;
    bar.append(fill);
    const text = `Week of ${fmtDay(w.start)}: ${w.ms ? fmtDuration(w.ms) : 'not played'}`;
    bar.addEventListener('mouseenter', () => {
      tip.textContent = text;
      tip.hidden = false;
      tip.style.left = `${bar.offsetLeft + bar.offsetWidth / 2}px`;
    });
    bar.addEventListener('mouseleave', () => { tip.hidden = true; });
    bars.append(bar);
    labels.append(el('span', '', i === weeks.length - 1 ? 'This week' : fmtDay(w.start)));
  });
  bars.setAttribute('aria-label', `Playtime per week for the last 8 weeks. Most in one week: ${fmtDuration(max)}.`);
  const table = $('week-table');
  table.innerHTML = '<tr><th>Week starting</th><th>Playtime</th></tr>';
  weeks.forEach((w) => {
    const tr = el('tr');
    tr.append(el('td', '', fmtDay(w.start)), el('td', '', fmtDuration(w.ms || 0)));
    table.append(tr);
  });

  // Most played worlds and servers, with the newest name each was seen under.
  const names = {};
  for (const h of [...history].reverse()) for (const p of h.places || []) names[p.key] = p.name;
  const places = Object.entries(totals)
    .filter(([k]) => k.startsWith('world:') || k.startsWith('server:'))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const list = $('top-places');
  list.innerHTML = '';
  if (!places.length) list.append(el('li', 'muted', 'Open a world or join a server to see it here.'));
  const top = places.length ? places[0][1] : 1;
  for (const [key, ms] of places) {
    const li = el('li');
    const name = el('span', 'name', `${key.startsWith('world:') ? 'World' : 'Server'}: ${names[key] || key.replace(/^(world|server):/, '')}`);
    const meter = el('span', 'meter');
    const fillBar = el('i');
    fillBar.style.width = `${(ms / top) * 100}%`;
    meter.append(fillBar);
    li.append(name, el('span', 'time', fmtDuration(ms)), meter);
    list.append(li);
  }
}
