const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { app } = require('electron');
const { Client } = require('minecraft-launcher-core');
const Handler = require('minecraft-launcher-core/components/handler');
const { readSettings } = require('./settings');

const execFileAsync = promisify(execFile);
// Windows' own tar (it reads and writes zip files). A full path, so another tar on PATH
// (like Git's, which can't handle "C:" paths) is never used instead.
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

const MC_VERSION = '1.21.11';
const FABRIC_LOADER = '0.20.1';
const USER_AGENT = 'PhantomLauncher/0.1.3';

// Game memory: a quarter of the PC's RAM, kept between 2 and 4 GB.
// More than 4 GB doesn't make a mostly vanilla game faster, it only makes GC pauses longer.
const MEMORY_MB = Math.max(2048, Math.min(4096, Math.floor(os.totalmem() / 1024 / 1024 / 4 / 256) * 256));

// minecraft-launcher-core SHA-1-hashes every asset (about 4,600 files, 450 MB) on every launch,
// which takes 10+ seconds. Phantom hashes them once, writes a marker next to the asset index,
// and skips the check on later launches. The marker is removed if the game crashes, so a
// damaged install gets checked again on the next launch.
const originalGetAssets = Handler.prototype.getAssets;
const assetMarkerFor = (options) => {
  const assetDir = path.resolve(options.overrides.assetRoot || path.join(options.root, 'assets'));
  const assetId = options.version.custom || options.version.number;
  return path.join(assetDir, 'indexes', `${assetId}.verified`);
};
Handler.prototype.getAssets = async function getAssetsOnce() {
  const marker = assetMarkerFor(this.options);
  if (fs.existsSync(marker)) {
    this.client.emit('debug', '[Phantom]: Assets were verified before, skipping the hash check');
    return;
  }
  await originalGetAssets.call(this);
  fs.writeFileSync(marker, new Date().toISOString());
};

// Versions that have a Phantom build. Every other version launches as vanilla Minecraft.
// Add a version here when its Phantom build is ready.
const PHANTOM_VERSIONS = ['26.2', '26.1.2', '1.21.11', '1.21.10', '1.21.9', '1.21.8', '1.21.7', '1.21.6', '1.21.5', '1.21.4', '1.21.3', '1.21.1'];

// Java major version each Minecraft version expects (matches Mojang's own requirements).
// Examples: 1.16 uses Java 8, 1.17 uses 16, 1.18 to 1.20.4 use 17, 1.20.5 and newer use 21.
function javaFor(version) {
  const match = /^1\.(\d+)(?:\.(\d+))?/.exec(version);
  if (!match) return 25; // Newer version format (like 26.1) needs Java 25.
  const minor = Number(match[1]);
  const patch = Number(match[2] || 0);
  if (minor >= 21 || (minor === 20 && patch >= 5)) return 21;
  if (minor >= 18) return 17;
  if (minor === 17) return 16;
  return 8;
}

const fabricIdFor = (version) => `fabric-loader-${FABRIC_LOADER}-${version}`;

// Java flags tuned for Minecraft's G1 garbage collector, which reduces stutter.
const JVM_FLAGS = [
  '-XX:+UnlockExperimentalVMOptions',
  '-XX:+UseG1GC',
  '-XX:G1NewSizePercent=30',
  '-XX:G1MaxNewSizePercent=40',
  '-XX:G1HeapRegionSize=8M',
  '-XX:G1ReservePercent=20',
  '-XX:MaxGCPauseMillis=200',
  '-XX:G1HeapWastePercent=5',
  '-XX:G1MixedGCCountTarget=4',
  '-XX:InitiatingHeapOccupancyPercent=15',
  '-XX:G1MixedGCLiveThresholdPercent=90',
  '-XX:G1RSetUpdatingPauseTimePercent=5',
  '-XX:SurvivorRatio=32',
  '-XX:+PerfDisableSharedMem',
  '-XX:MaxTenuringThreshold=1',
  '-XX:+ParallelRefProcEnabled',
  '-XX:+DisableExplicitGC',
  // Mod problems go to Phantom's crash doctor instead of Fabric's own popup window,
  // which kept the game process open until it was closed by hand.
  '-Dfabric.noGui=true',
];

// "Smooth" mode (Settings → Smoothness): generational ZGC. Measured on 1.21.11 against the G1
// flags above (3 runs each, 60 s in a world): GC pauses fell from ~30 a minute of up to 68 ms
// to under 1 ms, but the game started ~3 s slower and averaged ~10% fewer FPS. G1 with a 40 ms
// pause target was tried too and didn't shorten its pauses.
const ZGC_FLAGS = [
  '-XX:+UseZGC',
  '-XX:+ZGenerational',
  '-XX:+PerfDisableSharedMem',
  '-XX:+DisableExplicitGC',
  '-Dfabric.noGui=true',
];

// Fabric mods installed from Modrinth. "prefix" is how the jar filename starts (any case),
// so each mod is only downloaded once. Optional mods are skipped when a version has no build,
// and you can turn them off in the Mods tab.
const CLIENT_MODS = [
  { slug: 'fabric-api', prefix: 'fabric-api' },                       // required by Phantom
  { slug: 'sodium', prefix: 'sodium' },                               // faster rendering
  { slug: 'lithium', prefix: 'lithium' },                             // faster game logic
  { slug: 'ferrite-core', prefix: 'ferritecore' },                    // lower memory use
  // Faster game start. ModernFix-mVUS is a fork with builds for newer versions (like 1.21.11),
  // used when ModernFix itself has none. Both jars start with "modernfix".
  { slug: 'modernfix', fallback: 'modernfix-mvus', prefix: 'modernfix', optional: true },
  { slug: 'immediatelyfast', prefix: 'immediatelyfast', optional: true }, // faster HUD and text drawing
  { slug: 'entityculling', prefix: 'entityculling', optional: true }, // skips hidden mobs and chests
  { slug: 'dynamic-fps', prefix: 'dynamic-fps', optional: true },     // lower FPS when the game is in the background
];

// Phantom keeps its own game folder, separate from the official .minecraft folder.
const gameRoot = () => path.join(app.getPath('appData'), '.phantom');
const runtimeDir = (major) => path.join(gameRoot(), 'runtime', `java-${major}`);
// Each Phantom version runs from its own instance folder, so mods never mix between versions.
// Worlds are shared through a junction to .phantom/saves.
const instanceDir = (version) => path.join(gameRoot(), 'instances', version);
const instanceModsDir = (version) => path.join(instanceDir(version), 'mods');

// Setups: one game folder each, with its own mods and settings. Every Phantom version has a
// built-in setup whose id is the version itself ("1.21.11"), so existing folders stay as they
// are. Setups you add ("PvP" on 1.21.11) get ids like "1.21.11-pvp" and are listed in
// .phantom/setups.json. Worlds stay shared between all setups.
const setupsFile = () => path.join(gameRoot(), 'setups.json');

function customSetups() {
  try {
    const list = JSON.parse(fs.readFileSync(setupsFile(), 'utf8'));
    return Array.isArray(list) ? list.filter((s) => s && PHANTOM_VERSIONS.includes(s.version)) : [];
  } catch {
    return [];
  }
}

function listSetups() {
  return [
    ...PHANTOM_VERSIONS.map((v) => ({ id: v, name: `Minecraft ${v}`, version: v, builtIn: true })),
    ...customSetups().map((s) => ({ id: s.id, name: s.name, version: s.version, builtIn: false, pack: s.pack || null })),
  ];
}

// How a setup is named in messages: "Minecraft 1.21.11", or "PvP (1.21.11)" for one you added.
function setupLabel(id) {
  const setup = listSetups().find((s) => s.id === id);
  if (!setup) return `Minecraft ${id}`;
  return setup.builtIn ? setup.name : `${setup.name} (${setup.version})`;
}

const isSetup = (id) => typeof id === 'string' && listSetups().some((s) => s.id === id);

// The Minecraft version a setup runs.
function mcOf(id) {
  const setup = listSetups().find((s) => s.id === id);
  if (!setup) throw new Error('That setup no longer exists.');
  return setup.version;
}

function cleanSetupName(name) {
  const clean = String(name || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 30);
  if (!clean) throw new Error('Give the setup a name.');
  return clean;
}

function createSetup({ name, version, pack = null }) {
  if (!isSetup(version)) throw new Error('Pick a Phantom version for the setup.');
  const clean = cleanSetupName(name);
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'setup';
  const taken = new Set(listSetups().map((s) => s.id));
  let id = `${version}-${slug}`;
  for (let n = 2; taken.has(id) || fs.existsSync(instanceDir(id)); n++) id = `${version}-${slug}-${n}`;
  const list = customSetups();
  list.push({ id, name: clean, version, created: Date.now(), ...(pack ? { pack } : {}) });
  fs.mkdirSync(gameRoot(), { recursive: true });
  fs.writeFileSync(setupsFile(), JSON.stringify(list, null, 2));
  prepareInstance(id);
  // Start from the same game settings as the version's main setup.
  const baseOptions = path.join(instanceDir(version), 'options.txt');
  const options = path.join(instanceDir(id), 'options.txt');
  if (fs.existsSync(baseOptions) && !fs.existsSync(options)) fs.copyFileSync(baseOptions, options);
  return listSetups().find((s) => s.id === id);
}

function renameSetup(id, name) {
  const list = customSetups();
  const setup = list.find((s) => s.id === id);
  if (!setup) throw new Error('Only setups you added can be renamed.');
  setup.name = cleanSetupName(name);
  fs.writeFileSync(setupsFile(), JSON.stringify(list, null, 2));
}

// Removes a setup you added. Its folder goes to the Recycle Bin; worlds are not touched
// (the shared saves link is removed first, so nothing inside .phantom/saves is moved).
async function deleteSetup(id) {
  const list = customSetups();
  if (!list.some((s) => s.id === id)) throw new Error('Only setups you added can be removed.');
  if (running.has(id)) throw new Error('Close that game first.');
  const dir = instanceDir(id);
  const saves = path.join(dir, 'saves');
  try {
    if (fs.lstatSync(saves).isSymbolicLink()) fs.rmdirSync(saves); // removes only the link
  } catch {
    // No saves link.
  }
  // If saves is still there (a real folder, or a link that wouldn't go), never risk the worlds.
  if (fs.existsSync(saves) && fs.readdirSync(saves).length) {
    throw new Error('That setup has worlds in its own folder, so it was kept. Move them out first.');
  }
  if (fs.existsSync(dir)) await require('electron').shell.trashItem(dir);
  fs.writeFileSync(setupsFile(), JSON.stringify(list.filter((s) => s.id !== id), null, 2));
}
// Phantom jars you put in phantom-launcher/mods/ next to this file.
// Packaged builds read mods from the install folder; development runs read them from the project.
const bundledModsDir = () => (app.isPackaged
  ? path.join(process.resourcesPath, 'mods')
  : path.join(__dirname, 'mods'));

// Finds the Java program inside a folder such as runtime\java-21\jdk-21.0.x+y\bin\.
// Prefers javaw.exe, which runs the game without opening a console window.
function findJavaExe(dir) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const exe of ['javaw.exe', 'java.exe']) {
      const candidate = path.join(dir, entry.name, 'bin', exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

// Escapes a path for a single-quoted PowerShell string (a ' inside becomes '').
const psQuote = (s) => String(s).replace(/'/g, "''");

// Unzips with Windows' built-in tar, which is much faster than PowerShell's Expand-Archive.
// Falls back to Expand-Archive on older Windows without tar.
async function unzip(zipPath, dir) {
  try {
    await execFileAsync(TAR, ['-xf', zipPath, '-C', dir], { windowsHide: true });
  } catch {
    await execFileAsync('powershell', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${psQuote(zipPath)}' -DestinationPath '${psQuote(dir)}' -Force`,
    ], { windowsHide: true });
  }
}

// Downloads Temurin Java for the given major version once, then reuses it on later launches.
// It fetches the JRE (about a quarter of the JDK's size), which is all the game needs.
// Only one download runs per Java version, even if Play is pressed while the background prepare runs.
const javaDownloads = new Map();
async function ensureJava(send, major) {
  const existing = findJavaExe(runtimeDir(major));
  if (existing) return existing;
  if (!javaDownloads.has(major)) {
    javaDownloads.set(major, downloadJava(send, major).finally(() => javaDownloads.delete(major)));
  }
  return javaDownloads.get(major);
}

async function downloadJava(send, major) {
  const dir = runtimeDir(major);

  send(`Downloading Java ${major} (first time only)...`);
  fs.mkdirSync(dir, { recursive: true });
  const zipPath = path.join(dir, 'java.zip');
  const adoptium = (image) => `https://api.adoptium.net/v3/binary/latest/${major}/ga/windows/x64/${image}/hotspot/normal/eclipse?project=jdk`;
  let res = await fetch(adoptium('jre'), { headers: { 'User-Agent': USER_AGENT } });
  // A few old Java versions have no JRE build, so use the JDK there.
  if (res.status === 404) res = await fetch(adoptium('jdk'), { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`Could not download Java ${major} (HTTP ${res.status}).`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(zipPath));

  send('Extracting Java...');
  // Unpack into a side folder and move it in at the end, so an interrupted unpack
  // never leaves a half-finished Java that looks installed.
  const unpackDir = path.join(dir, '.unpack');
  fs.rmSync(unpackDir, { recursive: true, force: true });
  fs.mkdirSync(unpackDir);
  await unzip(zipPath, unpackDir);
  for (const entry of fs.readdirSync(unpackDir)) {
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
    fs.renameSync(path.join(unpackDir, entry), path.join(dir, entry));
  }
  fs.rmSync(unpackDir, { recursive: true, force: true });
  fs.unlinkSync(zipPath);

  const javaExe = findJavaExe(dir);
  if (!javaExe) throw new Error(`Java ${major} was downloaded but java.exe was not found.`);
  return javaExe;
}

// Creates the instance folder for a Phantom version and links it to the shared saves folder.
function prepareInstance(version) {
  const savesRoot = path.join(gameRoot(), 'saves');
  fs.mkdirSync(savesRoot, { recursive: true });
  fs.mkdirSync(instanceModsDir(version), { recursive: true });
  const instSaves = path.join(instanceDir(version), 'saves');
  if (!fs.existsSync(instSaves)) {
    try {
      fs.symlinkSync(savesRoot, instSaves, 'junction');
    } catch (err) {
      console.error('Could not link saves folder:', err.message);
    }
  }
  // Start with the same settings as the main folder, if this version has none yet.
  const rootOptions = path.join(gameRoot(), 'options.txt');
  const instOptions = path.join(instanceDir(version), 'options.txt');
  if (fs.existsSync(rootOptions) && !fs.existsSync(instOptions)) {
    fs.copyFileSync(rootOptions, instOptions);
  }
}

// Phantom jars for one version: bundled in phantom-launcher/mods/<version>/.
function phantomJarsFor(version) {
  const dir = path.join(bundledModsDir(), version);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.startsWith('phantom') && !f.includes('sources') && f.endsWith('.jar'))
    .map((f) => path.join(dir, f));
}

// Copies a file only when it differs in size or is newer, so unchanged jars aren't rewritten.
function copyIfChanged(from, to) {
  try {
    const a = fs.statSync(from);
    const b = fs.statSync(to);
    if (a.size === b.size && a.mtimeMs <= b.mtimeMs) return;
  } catch {
    // The target doesn't exist yet.
  }
  fs.copyFileSync(from, to);
}

function copyPhantomJars(version) {
  const mc = mcOf(version);
  const jars = phantomJarsFor(mc);
  if (jars.length === 0) {
    throw new Error(`Phantom mod for ${mc} not found. Copy the phantom jar into phantom-launcher/mods/${mc}/.`);
  }
  // Remove Phantom jars from an older release first (phantom-client-0.1.0.jar when 0.1.2 is
  // bundled): two copies of the same mod stop Fabric from starting.
  const keep = new Set(jars.map((j) => path.basename(j).toLowerCase()));
  const modsDir = instanceModsDir(version);
  if (fs.existsSync(modsDir)) {
    for (const f of fs.readdirSync(modsDir)) {
      if (/^phantom-client-.*\.jar$/i.test(f) && !keep.has(f.toLowerCase())) fs.rmSync(path.join(modsDir, f), { force: true });
    }
  }
  for (const jar of jars) copyIfChanged(jar, path.join(modsDir, path.basename(jar)));
}

// Optional mods with no build for a version. Saved in the instance folder and checked again
// after a day, so Modrinth isn't asked (and "Downloading..." isn't shown) on every launch.
const UNAVAILABLE_RECHECK_MS = 24 * 60 * 60 * 1000;
const unavailableFile = (version) => path.join(instanceDir(version), '.phantom-unavailable.json');

function readUnavailable(version) {
  try {
    return JSON.parse(fs.readFileSync(unavailableFile(version), 'utf8'));
  } catch {
    return {};
  }
}

// Key for the unavailable list; includes the fallback, so adding one gets the mod checked again.
const modKey = (mod) => (mod.fallback ? `${mod.slug}|${mod.fallback}` : mod.slug);

function markUnavailable(version, slug) {
  const list = readUnavailable(version);
  list[slug] = Date.now();
  fs.writeFileSync(unavailableFile(version), JSON.stringify(list, null, 2));
}

// Installs the Fabric loader, its mods and the Phantom jar for a Phantom version.
async function installVersion(send, version) {
  prepareInstance(version);
  const mc = mcOf(version);
  const fabricId = fabricIdFor(mc);

  // 1. Fabric loader profile
  const versionDir = path.join(gameRoot(), 'versions', fabricId);
  const profilePath = path.join(versionDir, `${fabricId}.json`);
  const fabricTask = (async () => {
    if (fs.existsSync(profilePath)) return;
    send('Installing Fabric loader...');
    const url = `https://meta.fabricmc.net/v2/versions/loader/${mc}/${FABRIC_LOADER}/profile/json`;
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    if (!res.ok) throw new Error(`Could not download Fabric loader (HTTP ${res.status}).`);
    const profile = await res.json();
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2));
  })();

  // 2. Performance mods, downloaded once per instance and all at the same time.
  const files = fs.readdirSync(instanceModsDir(version)).map((f) => f.toLowerCase());
  const skipped = readUnavailable(version);
  const missing = CLIENT_MODS.filter((mod) => !files.some((f) => f.startsWith(mod.prefix))
    && !(mod.optional && Date.now() - (skipped[modKey(mod)] || 0) < UNAVAILABLE_RECHECK_MS));
  if (missing.length) send(`Downloading ${missing.map((m) => m.slug).join(', ')}...`);
  const modTasks = missing.map(async (mod) => {
    try {
      try {
        await installModrinthMod(mod.slug, version);
      } catch (err) {
        if (!mod.fallback) throw err;
        await installModrinthMod(mod.fallback, version);
      }
    } catch (err) {
      if (!mod.optional) throw err;
      markUnavailable(version, modKey(mod));
      console.log(`[phantom] Skipping optional ${mod.slug}: ${err.message}`);
    }
  });

  await Promise.all([fabricTask, ...modTasks]);

  // 3. Phantom mod for this version
  copyPhantomJars(version);
}

// One install at a time per version. The launcher starts preparing your last-played version
// at startup, and pressing Play joins that same work instead of starting it again.
// A finished install is kept, so later Plays only recheck the Phantom jar.
const installs = new Map();
async function ensureInstalled(send, version = MC_VERSION) {
  if (!installs.has(version)) installs.set(version, installVersion(send, version));
  try {
    await installs.get(version);
  } catch (err) {
    installs.delete(version); // let the next Play try again
    throw err;
  }
  copyPhantomJars(version); // picks up a rebuilt Phantom jar without restarting the launcher
}

// Gets Java and the mods ready in the background, without status messages.
// Called at startup so pressing Play doesn't have to wait for downloads.
async function prepare(version) {
  if (!isSetup(version)) return;
  const quiet = () => {};
  await Promise.all([ensureJava(quiet, javaFor(mcOf(version))), ensureInstalled(quiet, version)]);
}

// Installs the newest Fabric build of a Modrinth project into a setup's folder.
// kind is "mod" (mods/), "shader" (shaderpacks/) or "resourcepack" (resourcepacks/).
async function installModrinthMod(slug, version, kind = 'mod') {
  const mc = mcOf(version);
  const loaders = kind === 'mod' ? '["fabric"]' : (kind === 'shader' ? '["iris"]' : '["minecraft"]');
  const q = `loaders=${encodeURIComponent(loaders)}&game_versions=${encodeURIComponent(`["${mc}"]`)}`;
  const listRes = await fetch(`https://api.modrinth.com/v2/project/${slug}/version?${q}`, {
    headers: { 'User-Agent': USER_AGENT },
  });
  if (!listRes.ok) throw new Error(`Could not look up ${slug} (HTTP ${listRes.status}).`);
  const versions = await listRes.json();
  if (!versions.length) throw new Error(`No ${slug} build found for ${mc}.`);

  const file = versions[0].files.find((f) => f.primary) || versions[0].files[0];
  const dir = kind === 'mod' ? instanceModsDir(version) : path.join(instanceDir(version), kind === 'shader' ? 'shaderpacks' : 'resourcepacks');
  fs.mkdirSync(dir, { recursive: true });
  return downloadModFile(file, dir, kind === 'mod' ? '.jar' : '.zip');
}

// Downloads one Modrinth file into a mods folder and checks it against Modrinth's SHA-512,
// so a cut-off, corrupted or tampered download is never installed. Returns the file name.
async function downloadModFile(file, dir, ext = '.jar') {
  const name = path.basename(file.filename);
  if (!name.toLowerCase().endsWith(ext)) throw new Error(`${name} is not a ${ext} file.`);
  const res = await fetch(file.url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`Could not download ${name} (HTTP ${res.status}).`);
  const data = Buffer.from(await res.arrayBuffer());
  const expected = file.hashes && file.hashes.sha512;
  if (!expected) throw new Error(`Modrinth gave no checksum for ${name}, so it was not installed.`);
  const actual = require('crypto').createHash('sha512').update(data).digest('hex');
  if (actual !== expected.toLowerCase()) {
    throw new Error(`${name} did not match Modrinth's checksum, so it was not installed. Try again.`);
  }
  // Write to a temporary name first, so a cut-off write never looks like an installed mod.
  const target = path.join(dir, name);
  const temp = `${target}.part`;
  fs.writeFileSync(temp, data);
  fs.renameSync(temp, target);
  return name;
}

// Only the versions Phantom supports, newest first.
// The setups to pick from (built-in ones first), each with the Minecraft version it runs.
async function listVersions() {
  return listSetups();
}

// True when the game's log shows Fabric refused to start because of a mod.
function modProblemIn(dir) {
  try {
    const log = fs.readFileSync(path.join(dir, 'logs', 'latest.log'), 'utf8').slice(0, 64 * 1024);
    return /Mod resolution failed|Incompatible mods? found/.test(log);
  } catch {
    return false;
  }
}

// Versions whose game is open right now, so a second Play click doesn't start a second copy.
const running = new Set();

async function launchGame(authorization, send, target = {}) {
  const version = target.version || MC_VERSION;
  if (running.has(version)) throw new Error(`${setupLabel(version)} is already running.`);
  const isPhantom = isSetup(version);
  const mc = isPhantom ? mcOf(version) : version; // the Minecraft version this setup runs
  const settings = readSettings();
  const memoryMb = settings.memoryMb || MEMORY_MB;
  const [w, h] = settings.window.split('x').map(Number);
  const gameWindow = settings.window === 'fullscreen' ? { fullscreen: true } : { width: w, height: h };
  const javaMajor = javaFor(mc);
  const javaPath = await ensureJava(send, javaMajor);
  const launcher = new Client();

  // Download progress arrives once per file (thousands of times), so pass on at most ~6 a second.
  let lastProgress = 0;
  launcher.on('progress', (p) => {
    const now = Date.now();
    if (now - lastProgress < 150 && p.task !== p.total) return;
    lastProgress = now;
    send(`Downloading ${p.type} (${p.task}/${p.total})...`);
  });
  launcher.on('debug', (m) => console.log('[mclc]', m));
  // The game prints "Sound engine started" when it finishes loading, just before the menu shows.
  let ready = false;
  launcher.on('data', (m) => {
    console.log('[game]', m);
    if (!ready && m.includes('Sound engine started')) {
      ready = true;
      send(`${setupLabel(version)} is ready.`);
    }
  });

  const options = {
    authorization,
    root: gameRoot(),
    overrides: {
      // Phantom versions run inside their own instance folder: gameDirectory gives them their
      // own mods and settings, and cwd keeps their logs and crash reports apart too
      // (Minecraft writes logs/latest.log relative to the folder the game starts in).
      ...(isPhantom ? { gameDirectory: instanceDir(version), cwd: instanceDir(version) } : {}),
      // More parallel downloads make the first install much faster (the default is 2).
      maxSockets: 16,
    },
    // Versions without a Phantom build launch as vanilla Minecraft.
    version: isPhantom
      ? { number: mc, type: 'release', custom: fabricIdFor(mc) }
      : { number: mc, type: 'release' },
    // Starting with half the heap means far fewer garbage collections while the game loads.
    memory: { max: `${memoryMb}M`, min: `${Math.floor(memoryMb / 2)}M` },
    customArgs: settings.gc === 'zgc' ? ZGC_FLAGS : JVM_FLAGS,
    // The size picked in Settings (1280x720 by default, instead of Minecraft's tiny 854x480).
    window: gameWindow,
    customLaunchArgs: buildGameArgs(target, version),
    javaPath,
  };

  launcher.on('close', (code) => {
    running.delete(version);
    if (code === 0) {
      send('Game closed.');
    } else {
      // A crash may come from a damaged file, so check every asset again on the next launch.
      // Not when Fabric stopped over a mod problem: assets weren't involved, and the check
      // would make the next start (after fixing the mod) 10+ seconds slower.
      if (!modProblemIn(isPhantom ? instanceDir(version) : gameRoot())) {
        fs.rmSync(assetMarkerFor(options), { force: true });
      }
      send(`Game closed with an error (code ${code}).`);
    }
    // The session tracker and crash doctor take it from here.
    if (target.onClose) target.onClose(code);
  });

  running.add(version);
  try {
    const child = await launcher.launch(options);
    if (!child) throw new Error('Java could not start the game.');
    if (target.onStart) target.onStart();
  } catch (err) {
    running.delete(version);
    throw err;
  }
}


// A world's icon.png as a data URI, or null when the world has none.
function worldIcon(file) {
  try {
    return fs.existsSync(file) ? `data:image/png;base64,${fs.readFileSync(file).toString('base64')}` : null;
  } catch {
    return null;
  }
}

// Singleplayer worlds: any folder in .phantom/saves that contains a level.dat file.
function listWorlds() {
  const saves = path.join(gameRoot(), 'saves');
  if (!fs.existsSync(saves)) return [];
  return fs.readdirSync(saves, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(saves, d.name, 'level.dat')))
    .map((d) => {
      const level = readLevelInfo(d.name);
      return {
        id: d.name,
        name: level.name || d.name,
        version: level.version,
        lastPlayed: fs.statSync(path.join(saves, d.name)).mtimeMs,
        icon: worldIcon(path.join(saves, d.name, 'icon.png')),
      };
    })
    .sort((a, b) => b.lastPlayed - a.lastPlayed);
}

// Minimal reader for Minecraft's NBT format (level.dat is gzipped NBT).
// Returns plain objects; lists and arrays come back as JS arrays.
function readNbt(buf) {
  let i = 0;
  const u8 = () => buf.readUInt8(i++);
  const i16 = () => { const v = buf.readInt16BE(i); i += 2; return v; };
  const i32 = () => { const v = buf.readInt32BE(i); i += 4; return v; };
  const str = () => { const n = buf.readUInt16BE(i); i += 2; const s = buf.toString('utf8', i, i + n); i += n; return s; };
  const payload = (type) => {
    switch (type) {
      case 1: return buf.readInt8(i++);
      case 2: return i16();
      case 3: return i32();
      case 4: i += 8; return 0; // long: not needed here
      case 5: i += 4; return 0; // float
      case 6: i += 8; return 0; // double
      case 7: { const n = i32(); i += n; return []; } // byte array
      case 8: return str();
      case 9: { const t = u8(); const n = i32(); const out = []; for (let k = 0; k < n; k++) out.push(payload(t)); return out; }
      case 10: { const o = {}; for (;;) { const t = u8(); if (t === 0) return o; const name = str(); o[name] = payload(t); } }
      case 11: { const n = i32(); i += n * 4; return []; } // int array
      case 12: { const n = i32(); i += n * 8; return []; } // long array
      default: throw new Error(`Unknown NBT tag ${type}`);
    }
  };
  if (u8() !== 10) throw new Error('Not an NBT compound');
  str();
  return payload(10);
}

// The world's display name and the Minecraft version it was last saved in ("1.21.11"),
// read from level.dat. Missing values are null.
const levelCache = new Map(); // world -> { mtime, info }
function readLevelInfo(world) {
  const file = path.join(gameRoot(), 'saves', world, 'level.dat');
  try {
    const mtime = fs.statSync(file).mtimeMs;
    const cached = levelCache.get(world);
    if (cached && cached.mtime === mtime) return cached.info;
    const data = readNbt(require('zlib').gunzipSync(fs.readFileSync(file))).Data || {};
    const info = {
      name: typeof data.LevelName === 'string' ? data.LevelName : null,
      version: data.Version && typeof data.Version.Name === 'string' ? data.Version.Name : null,
    };
    levelCache.set(world, { mtime, info });
    return info;
  } catch {
    return { name: null, version: null };
  }
}

// Compares release versions like 1.21.1 and 1.21.11. Returns null for snapshots and the like.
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

// The version a world was saved in, when that's newer than the version about to open it.
// Opening a world in an older version can damage it, so the launcher asks first.
function newerWorldVersion(world, version) {
  const saved = readLevelInfo(world).version;
  return compareVersions(saved, version) === 1 ? saved : null;
}

// Quick-play arguments only exist in Minecraft 1.20 and newer (and every 26.x and later).
function supportsQuickPlay(version) {
  const m = /^1\.(\d+)/.exec(version);
  if (!m) return /^\d{2,}\./.test(version);
  return Number(m[1]) >= 20;
}

// Minecraft's quick-play options: open a world or join a server straight from the launcher.
function buildGameArgs(target, version) {
  if (!supportsQuickPlay(version)) return [];
  if (target.world) return ['--quickPlaySingleplayer', target.world];
  if (target.server) return ['--quickPlayMultiplayer', target.server];
  return [];
}

// Mods in a Phantom version's folder. Disabled mods end in ".disabled" and stay listed.
function listUserMods(version) {
  const dir = instanceModsDir(version);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /\.jar(\.disabled)?$/i.test(f))
    .map((f) => {
      const name = f.replace(/\.disabled$/i, '');
      const lower = name.toLowerCase();
      return {
        name,
        enabled: !/\.disabled$/i.test(f),
        builtIn: BUILT_IN_PREFIXES.some((p) => lower.startsWith(p)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Saves a dropped .jar into a Phantom version's mods folder.
function addUserMod(version, fileName, buffer) {
  if (!isSetup(version)) {
    throw new Error('Mods can only be added to Phantom versions.');
  }
  const safe = path.basename(fileName);
  if (!safe.toLowerCase().endsWith('.jar')) {
    throw new Error('Only .jar mod files can be added.');
  }
  if (buffer.length === 0 || buffer.length > 100 * 1024 * 1024) {
    throw new Error('That file is empty or larger than 100 MB.');
  }
  const dir = instanceModsDir(version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, safe), buffer);
  return safe;
}

// Mods Phantom installs itself. These can't be deleted from the launcher.
const BUILT_IN_PREFIXES = ['fabric-api', 'sodium', 'lithium', 'ferritecore', 'phantom'];

// Turns a mod on or off. A disabled mod is renamed to "<name>.jar.disabled", which Fabric
// ignores, so nothing is lost and it can be turned back on.
function setUserModEnabled(version, fileName, enabled) {
  if (!isSetup(version)) {
    throw new Error('Mods can only be changed on Phantom versions.');
  }
  const base = path.basename(fileName).replace(/\.disabled$/i, '');
  if (!base.toLowerCase().endsWith('.jar')) {
    throw new Error('Only .jar mod files can be changed.');
  }
  const lower = base.toLowerCase();
  if (BUILT_IN_PREFIXES.some((p) => lower.startsWith(p))) {
    throw new Error('That mod is part of Phantom and cannot be turned off.');
  }
  const onPath = path.join(instanceModsDir(version), base);
  const offPath = `${onPath}.disabled`;
  const from = enabled ? offPath : onPath;
  const to = enabled ? onPath : offPath;
  if (!fs.existsSync(from)) {
    throw new Error('That mod is no longer in the folder.');
  }
  fs.renameSync(from, to);
  return base;
}

// Mod updates. Modrinth looks up every jar by its SHA-1 in one request and answers with the
// newest Fabric build for this Minecraft version. Jars not from Modrinth (like Phantom's own)
// simply get no answer. The last check is kept so "Update" installs exactly what was shown.
const updateChecks = new Map(); // version -> [{ current, latest, versionNumber, project, file }]

async function checkModUpdates(version) {
  if (!isSetup(version)) throw new Error('Mods can only be updated on Phantom versions.');
  const dir = instanceModsDir(version);
  if (!fs.existsSync(dir)) return [];
  const crypto = require('crypto');
  const byHash = {};
  for (const f of fs.readdirSync(dir)) {
    if (!/\.jar(\.disabled)?$/i.test(f) || f.toLowerCase().startsWith('phantom')) continue;
    byHash[crypto.createHash('sha1').update(fs.readFileSync(path.join(dir, f))).digest('hex')] = f;
  }
  const hashes = Object.keys(byHash);
  if (!hashes.length) return [];
  const res = await fetch('https://api.modrinth.com/v2/version_files/update', {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/json' },
    body: JSON.stringify({ hashes, algorithm: 'sha1', loaders: ['fabric'], game_versions: [mcOf(version)] }),
  });
  if (!res.ok) throw new Error(`Could not check for updates (HTTP ${res.status}).`);
  const latest = await res.json();
  const updates = [];
  for (const [hash, v] of Object.entries(latest)) {
    const file = v.files.find((x) => x.primary) || v.files[0];
    if (!file || !file.hashes || file.hashes.sha1 === hash) continue;
    updates.push({
      current: byHash[hash].replace(/\.disabled$/i, ''),
      disabled: /\.disabled$/i.test(byHash[hash]),
      latest: file.filename,
      versionNumber: v.version_number,
      file,
    });
  }
  updates.sort((a, b) => a.current.localeCompare(b.current));
  updateChecks.set(version, updates);
  return updates.map(({ file, ...rest }) => rest);
}

// Installs the updates found by the last check. Turned-off mods stay turned off.
async function updateMods(version) {
  if (running.has(version)) throw new Error(`Close ${setupLabel(version)} first; mods can't change while it runs.`);
  const updates = updateChecks.get(version) || [];
  const dir = instanceModsDir(version);
  let done = 0;
  for (const u of updates) {
    const oldPath = path.join(dir, u.disabled ? `${u.current}.disabled` : u.current);
    if (!fs.existsSync(oldPath)) continue;
    const name = await downloadModFile(u.file, dir);
    if (name !== u.current) fs.rmSync(oldPath, { force: true });
    if (u.disabled) fs.renameSync(path.join(dir, name), path.join(dir, `${name}.disabled`));
    done++;
  }
  updateChecks.delete(version);
  return done;
}

// Installs a mod from Modrinth into a Phantom version's folder (latest Fabric build for that version).
async function installForVersion(version, slug) {
  if (!isSetup(version)) throw new Error('Mods can only be added to Phantom versions.');
  fs.mkdirSync(instanceModsDir(version), { recursive: true });
  await installModrinthMod(slug, version);
}

const isRunning = (version) => running.has(version);
const anyRunning = () => running.size > 0;

module.exports = {
  gameRoot, instanceDir, instanceModsDir, CLIENT_MODS, BUILT_IN_PREFIXES, isRunning, anyRunning, newerWorldVersion, compareVersions, MEMORY_MB,
  installForVersion, checkModUpdates, updateMods,
  ensureInstalled, prepare, launchGame, listWorlds, listVersions, listUserMods, addUserMod, setUserModEnabled, MC_VERSION, PHANTOM_VERSIONS,
  JVM_FLAGS, listSetups, isSetup, mcOf, setupLabel, createSetup, renameSetup, deleteSetup, installModrinthMod, downloadModFile, prepareInstance, USER_AGENT,
};
