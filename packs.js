// Shader packs and resource packs for a setup.
// Shaders run through Iris: the chosen pack is saved in config/iris.properties.
// Resource packs are turned on in options.txt ("resourcePacks" list), the same place the
// game's own Resource Packs screen saves them.
const fs = require('fs');
const path = require('path');
const {
  instanceDir, instanceModsDir, isSetup, isRunning, setupLabel, installModrinthMod,
} = require('./launcher');

const KINDS = { shader: 'shaderpacks', resourcepack: 'resourcepacks' };

function checkKind(kind) {
  if (!KINDS[kind]) throw new Error('Unknown pack type.');
}

function checkSetup(setup) {
  if (!isSetup(setup)) throw new Error('That setup no longer exists.');
}

const packDir = (setup, kind) => path.join(instanceDir(setup), KINDS[kind]);
const irisFile = (setup) => path.join(instanceDir(setup), 'config', 'iris.properties');
const optionsFile = (setup) => path.join(instanceDir(setup), 'options.txt');

function readProps(file) {
  const props = new Map();
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^([^#=]+)=(.*)$/.exec(line);
      if (m) props.set(m[1].trim(), m[2]);
    }
  } catch {
    // No file yet.
  }
  return props;
}

function writeProps(file, props) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [...props].map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
}

// options.txt keeps resource packs as a JSON list: ["vanilla","fabric","file/Pack.zip"].
function readResourcePackList(setup) {
  try {
    const line = fs.readFileSync(optionsFile(setup), 'utf8').split(/\r?\n/).find((l) => l.startsWith('resourcePacks:'));
    const list = line ? JSON.parse(line.slice('resourcePacks:'.length)) : null;
    return Array.isArray(list) ? list : ['vanilla'];
  } catch {
    return ['vanilla'];
  }
}

function writeResourcePackList(setup, list) {
  const file = optionsFile(setup);
  let lines = [];
  let eol = '\r\n'; // the game writes Windows line endings; an existing file keeps its own
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('\r\n') && text.includes('\n')) eol = '\n';
    lines = text.split(/\r?\n/);
  } catch {
    // The game fills in the rest of options.txt on first start.
  }
  const value = `resourcePacks:${JSON.stringify(list)}`;
  const at = lines.findIndex((l) => l.startsWith('resourcePacks:'));
  if (at >= 0) lines[at] = value;
  else lines.unshift(value);
  // Packs turned off by hand must not linger in the "incompatible" list either.
  const inc = lines.findIndex((l) => l.startsWith('incompatibleResourcePacks:'));
  if (inc >= 0) {
    try {
      const old = JSON.parse(lines[inc].slice('incompatibleResourcePacks:'.length));
      lines[inc] = `incompatibleResourcePacks:${JSON.stringify(old.filter((p) => list.includes(p)))}`;
    } catch {
      // Leave it.
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.filter((l, i) => l || i < lines.length - 1).join(eol) + eol);
}

function hasIris(setup) {
  try {
    return fs.readdirSync(instanceModsDir(setup)).some((f) => f.toLowerCase().startsWith('iris') && f.toLowerCase().endsWith('.jar'));
  } catch {
    return false;
  }
}

// Packs in a setup's folder, with which ones are on.
function listPacks(setup, kind) {
  checkSetup(setup);
  checkKind(kind);
  const dir = packDir(setup, kind);
  const names = fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.name.toLowerCase().endsWith('.zip'))
      .map((d) => d.name)
    : [];
  if (kind === 'shader') {
    const props = readProps(irisFile(setup));
    const active = props.get('enableShaders') === 'true' ? props.get('shaderPack') : null;
    return { iris: hasIris(setup), packs: names.sort().map((name) => ({ name, enabled: name === active })) };
  }
  const list = readResourcePackList(setup);
  return { packs: names.sort().map((name) => ({ name, enabled: list.includes(`file/${name}`) })) };
}

// Turns a pack on or off. Only one shader can be on; resource packs stack (newest on top).
function setPack(setup, kind, name, enabled) {
  checkSetup(setup);
  checkKind(kind);
  if (isRunning(setup)) throw new Error(`Close ${setupLabel(setup)} first; the game saves its own pack choice when it closes.`);
  const clean = path.basename(String(name || ''));
  if (enabled && !fs.existsSync(path.join(packDir(setup, kind), clean))) throw new Error('That pack is no longer in the folder.');
  if (kind === 'shader') {
    const props = readProps(irisFile(setup));
    if (enabled) {
      props.set('shaderPack', clean);
      props.set('enableShaders', 'true');
    } else if (props.get('shaderPack') === clean) {
      props.set('enableShaders', 'false');
    }
    writeProps(irisFile(setup), props);
    return;
  }
  const id = `file/${clean}`;
  const list = readResourcePackList(setup).filter((p) => p !== id);
  if (enabled) list.push(id);
  writeResourcePackList(setup, list);
}

// Installs a shader or resource pack from Modrinth. Shaders need Iris, which is added first
// if the setup doesn't have it yet.
async function installPack(setup, slug, kind, send = () => {}) {
  checkSetup(setup);
  checkKind(kind);
  if (kind === 'shader' && !hasIris(setup)) {
    send('Installing Iris (needed for shaders)...');
    await installModrinthMod('iris', setup, 'mod');
  }
  return installModrinthMod(slug, setup, kind);
}

module.exports = { listPacks, setPack, installPack };
