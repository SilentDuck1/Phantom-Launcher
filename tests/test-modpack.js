// Modpack import against a scratch folder (no game, no window, needs internet):
// a real pack installs and gets a setup; unsafe or wrong packs are refused and leave nothing behind.
// Usage: node tests/test-modpack.js <scratch folder>
const Module = require('module');
const path = require('path');
const fs = require('fs');

const root = path.resolve(process.argv[2]);
const launcherDir = path.resolve(__dirname, '..');
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
const fakeElectron = {
  app: { getPath: () => root, isPackaged: false },
  shell: { trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }) },
  nativeImage: {}, clipboard: {},
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return fakeElectron;
  return load.call(this, request, ...rest);
};
const AdmZip = require(path.join(launcherDir, 'node_modules', 'adm-zip'));
const launcher = require(path.join(launcherDir, 'launcher.js'));
const { importModpack } = require(path.join(launcherDir, 'modpacks.js'));
const check = (name, ok, detail = '') => console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`);

function pack(index, overrides = {}) {
  const zip = new AdmZip();
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index)));
  for (const [p, text] of Object.entries(overrides)) zip.addFile(p, Buffer.from(text));
  return zip.toBuffer();
}

(async () => {
  // A real file from Modrinth: the newest AppleSkin for 1.21.11.
  const list = await (await fetch('https://api.modrinth.com/v2/project/appleskin/version?loaders=%5B%22fabric%22%5D&game_versions=%5B%221.21.11%22%5D',
    { headers: { 'User-Agent': 'PhantomLauncher-tests' } })).json();
  const f = list[0].files.find((x) => x.primary) || list[0].files[0];
  const good = {
    formatVersion: 1, game: 'minecraft', versionId: '1.0', name: 'Test Pack',
    dependencies: { minecraft: '1.21.11', 'fabric-loader': '0.16.14' },
    files: [{ path: `mods/${f.filename}`, hashes: { sha512: f.hashes.sha512, sha1: f.hashes.sha1 }, downloads: [f.url], fileSize: f.size }],
  };
  const r = await importModpack(pack(good, { 'overrides/config/test-pack.txt': 'from overrides' }));
  const dir = launcher.instanceDir(r.setup.id);
  check('real pack becomes a setup', launcher.isSetup(r.setup.id) && r.setup.version === '1.21.11', JSON.stringify(r.setup));
  check('pack mod downloaded and verified', fs.existsSync(path.join(dir, 'mods', f.filename)));
  check('overrides copied', fs.readFileSync(path.join(dir, 'config', 'test-pack.txt'), 'utf8') === 'from overrides');

  const before = launcher.listSetups().length;
  const refused = async (name, buf, pattern) => {
    try {
      await importModpack(buf);
      check(name, false, 'was accepted');
    } catch (err) {
      check(name, pattern.test(err.message) && launcher.listSetups().length === before, err.message);
    }
  };
  await refused('path escaping the folder is refused', pack({ ...good, files: [{ ...good.files[0], path: '../../evil.jar' }] }), /unsafe path/);
  await refused('override escaping the folder is refused, setup rolled back', pack({ ...good, files: [] }, { 'overrides/../../evil.txt': 'x' }), /unsafe path/);
  await refused('download from another host is refused', pack({ ...good, files: [{ ...good.files[0], downloads: ['https://example.com/x.jar'] }] }), /no download/);
  await refused('wrong checksum is refused', pack({ ...good, files: [{ ...good.files[0], hashes: { sha512: '0'.repeat(128) } }] }), /checksum/);
  await refused('Forge pack is refused', pack({ ...good, dependencies: { minecraft: '1.21.11', forge: '1' } }), /Only Fabric/);
  await refused('other Minecraft version is refused', pack({ ...good, dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.16' } }), /Phantom supports/);
  check('nothing written outside the setup', !fs.existsSync(path.join(root, '.phantom', 'evil.jar')) && !fs.existsSync(path.join(root, '.phantom', 'instances', 'evil.txt')));

  await launcher.deleteSetup(r.setup.id);
  check('removing the setup clears it', !launcher.isSetup(r.setup.id) && !fs.existsSync(dir));
  fs.rmSync(root, { recursive: true, force: true });
})().catch((err) => { console.error('FAILED', err); process.exit(1); });
