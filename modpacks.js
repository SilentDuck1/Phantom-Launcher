// Modrinth modpack (.mrpack) import. A pack is a zip with modrinth.index.json (the files to
// download, each with its SHA-512) and an overrides/ folder copied into the game folder.
// Each pack becomes a new setup. Packs come from anywhere, so the importer is strict:
// downloads only from the hosts Modrinth's format allows, every file checked against its
// hash, and no path may leave the setup's folder.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const {
  PHANTOM_VERSIONS, createSetup, deleteSetup, instanceDir, USER_AGENT,
} = require('./launcher');

const MAX_PACK_BYTES = 200 * 1024 * 1024;
const ALLOWED_HOSTS = ['cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com'];

// A path from the pack, made safe: relative, inside the setup folder, no ".." or drive letters.
function safeTarget(root, rel) {
  const clean = String(rel || '').replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.split('/').some((p) => p === '..' || p === '')) {
    throw new Error(`The pack contains an unsafe path: ${rel}`);
  }
  const target = path.resolve(root, clean);
  if (!target.startsWith(path.resolve(root) + path.sep)) throw new Error(`The pack contains an unsafe path: ${rel}`);
  return target;
}

async function downloadPackFile(file, root) {
  const target = safeTarget(root, file.path);
  const expected = file.hashes && file.hashes.sha512;
  if (!expected) throw new Error(`${file.path} has no checksum in the pack.`);
  const url = (file.downloads || []).find((u) => {
    try {
      const parsed = new URL(u);
      return parsed.protocol === 'https:' && ALLOWED_HOSTS.includes(parsed.hostname);
    } catch {
      return false;
    }
  });
  if (!url) throw new Error(`${file.path} has no download from Modrinth, GitHub or GitLab.`);
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`Could not download ${path.basename(file.path)} (HTTP ${res.status}).`);
  const data = Buffer.from(await res.arrayBuffer());
  if (crypto.createHash('sha512').update(data).digest('hex') !== expected.toLowerCase()) {
    throw new Error(`${path.basename(file.path)} did not match the pack's checksum.`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
}

// Runs tasks a few at a time.
async function pool(items, size, task) {
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await task(item);
    }
  });
  await Promise.all(workers);
}

async function importModpack(buffer, send = () => {}) {
  if (!buffer.length || buffer.length > MAX_PACK_BYTES) throw new Error('The pack must be a .mrpack file under 200 MB.');
  let zip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    throw new Error('That file is not a .mrpack modpack.');
  }
  const indexEntry = zip.getEntry('modrinth.index.json');
  if (!indexEntry) throw new Error('That file is not a .mrpack modpack (no modrinth.index.json).');
  const index = JSON.parse(indexEntry.getData().toString('utf8'));
  const deps = index.dependencies || {};
  if (index.game !== 'minecraft' || !deps.minecraft) throw new Error('That pack is not a Minecraft modpack.');
  if (!deps['fabric-loader']) {
    throw new Error('Only Fabric modpacks work with Phantom. This one uses another mod loader.');
  }
  if (!PHANTOM_VERSIONS.includes(deps.minecraft)) {
    throw new Error(`This pack is for Minecraft ${deps.minecraft}. Phantom supports ${PHANTOM_VERSIONS.join(' and ')}.`);
  }
  const files = (index.files || []).filter((f) => !(f.env && f.env.client === 'unsupported'));
  const name = String(index.name || 'Modpack').slice(0, 30);
  const setup = createSetup({ name, version: deps.minecraft, pack: `${index.name || 'pack'} ${index.versionId || ''}`.trim() });
  const root = instanceDir(setup.id);
  try {
    // Check every path before downloading anything.
    files.forEach((f) => safeTarget(root, f.path));
    let done = 0;
    send(`Importing ${name}: downloading ${files.length} files...`);
    await pool(files, 6, async (f) => {
      await downloadPackFile(f, root);
      done++;
      if (done % 5 === 0 || done === files.length) send(`Importing ${name}: ${done}/${files.length} files...`);
    });
    // overrides/ apply to every side, client-overrides/ only to the game; client ones win.
    for (const prefix of ['overrides/', 'client-overrides/']) {
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory || !entry.entryName.startsWith(prefix)) continue;
        const target = safeTarget(root, entry.entryName.slice(prefix.length));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, entry.getData());
      }
    }
  } catch (err) {
    await deleteSetup(setup.id).catch(() => {});
    throw err;
  }
  return { setup, files: files.length, summary: index.summary || '' };
}

module.exports = { importModpack };
