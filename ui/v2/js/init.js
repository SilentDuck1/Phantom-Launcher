// Startup. Loaded last, so everything it calls is already defined.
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

// The offline name is remembered between launches.
try {
  const savedName = localStorage.getItem('phantom.offlineName');
  if (savedName) $('offline-name').value = savedName;
} catch {
  // Storage unavailable.
}
$('offline-name').addEventListener('input', () => {
  try {
    localStorage.setItem('phantom.offlineName', $('offline-name').value.trim());
  } catch {
    // Storage unavailable.
  }
});
