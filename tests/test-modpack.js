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
const launcher = require(path.join(launcherDir, 'launcher.js'));
const { importModpack } = require(path.join(launcherDir, 'modpacks.js'));
const check = (name, ok, detail = '') => console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`);

function pack(index, overrides = {}) {
  return rawZip({ 'modrinth.index.json': JSON.stringify(index), ...overrides });
}

// Writes a zip by hand (stored, no compression), so entry names like "../evil.txt" stay exactly
// as given. adm-zip cleans such names when it creates a zip, which would hide the attack.
function rawZip(files) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(text, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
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
