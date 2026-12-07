const { app } = require('electron');

// Launcher updates from the GitHub releases named in package.json ("publish").
// A newer release downloads in the background; the UI then offers "Restart and update".
// If you just close the launcher, the update installs on quit instead.
// Only the installed launcher updates itself: not the portable exe, and not `npm start`.

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
let updater = null;
let readyVersion = null;

function start(send) {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return;
  ({ autoUpdater: updater } = require('electron-updater'));
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('update-downloaded', (info) => {
    readyVersion = info.version;
    send('update:ready', readyVersion);
  });
  updater.on('error', (err) => console.log(`[phantom] Update check failed: ${err.message}`));
  const check = () => updater.checkForUpdates().catch(() => {}); // offline: try again later
  check();
  setInterval(check, CHECK_EVERY_MS);
}

/** The version that is downloaded and waiting to install, or null. */
const ready = () => readyVersion;

function install() {
  if (!updater || !readyVersion) throw new Error('No update is ready yet.');
  // Silent install (the uninstaller keeps your game files then), and reopen the launcher after.
  updater.quitAndInstall(true, true);
}

module.exports = { start, ready, install };
