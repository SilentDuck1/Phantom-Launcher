// Crash doctor scoring: the mod nearest the error wins over one that shows up more often deeper down.
const Module = require('module');
const path = require('path');
const fs = require('fs');

const root = process.argv[2];
const launcherDir = path.resolve(process.argv[3] || path.join(__dirname, '..'));
fs.rmSync(root, { recursive: true, force: true });
const fakeElectron = { app: { getPath: () => root, isPackaged: false }, nativeImage: {}, clipboard: {}, shell: {} };
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return fakeElectron;
  return load.call(this, request, ...rest);
};
const f = require(path.join(launcherDir, 'features.js'));
const AdmZip = require(path.join(launcherDir, 'node_modules', 'adm-zip'));

const inst = path.join(root, '.phantom', 'instances', '1.21.11');
fs.mkdirSync(path.join(inst, 'mods'), { recursive: true });
fs.mkdirSync(path.join(inst, 'crash-reports'), { recursive: true });
function jar(file, id, name, pkg) {
  const zip = new AdmZip();
  zip.addFile('fabric.mod.json', Buffer.from(JSON.stringify({ schemaVersion: 1, id, name, version: '1' })));
  zip.addFile(`${pkg}/Thing.class`, Buffer.from('x'));
  zip.writeZip(path.join(inst, 'mods', file));
}
jar('topmod-1.0.jar', 'topmod', 'Top Mod', 'com/top/mod');
jar('sodium-fabric-0.8.jar', 'sodium', 'Sodium', 'net/caffeinemc/mods');
jar('othermod-1.0.jar', 'othermod', 'Other Mod', 'org/other/mod');

const deep = Array.from({ length: 8 }, (_, k) => `\tat net.caffeinemc.mods.sodium.client.Render${k}.draw(Render.java:${k})`).join('\n');
function report(name, framesText) {
  fs.writeFileSync(path.join(inst, 'crash-reports', name), `---- Minecraft Crash Report ----
Description: Rendering screen

java.lang.NullPointerException: Cannot invoke "Object.toString()" because "x" is null
${framesText}
\tat net.minecraft.client.MinecraftClient.render(MinecraftClient.java:1)

A detailed walkthrough of the error, its code path and all known details is as follows:
`);
}

report('a.txt', `\tat com.top.mod.Thing.run(Thing.java:10)\n\tat net.minecraft.class_1.method_2(class_1.java:5)\n${deep}`);
let r = f.diagnoseCrash('1.21.11', 0);
console.log(r.suspect && r.suspect.name === 'Top Mod' ? 'PASS' : 'FAIL', 'top frame wins:', JSON.stringify(r.suspect), '|', r.reason);

fs.rmSync(path.join(inst, 'crash-reports', 'a.txt'));
report('b.txt', `\tat com.top.mod.Thing.run(Thing.java:10)\n\tat org.other.mod.Thing.call(Thing.java:3)\n\tat net.minecraft.class_1.method_2(class_1.java:5)`);
r = f.diagnoseCrash('1.21.11', 0);
console.log(r.suspect && r.suspect.name === 'Top Mod' && r.suspect.alsoInvolved === 'Other Mod' ? 'PASS' : 'FAIL', 'close call names both:', JSON.stringify(r.suspect));

fs.rmSync(path.join(inst, 'crash-reports', 'b.txt'));
report('c.txt', `\tat net.minecraft.class_1.handler$zza000$othermod$onRender(class_1.java:5)\n${deep}`);
r = f.diagnoseCrash('1.21.11', 0);
console.log(r.suspect && r.suspect.name === 'Other Mod' ? 'PASS' : 'FAIL', 'mixin handler at top wins:', JSON.stringify(r.suspect));
fs.rmSync(root, { recursive: true, force: true });
