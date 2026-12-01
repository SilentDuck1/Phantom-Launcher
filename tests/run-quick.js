// npm test: the quick checks that need no game and no window. Run before every build.
// 1. Every launcher file parses.  2. Crash doctor scoring.  3. Modpack import (needs internet).
// Exits with code 1 if anything fails.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
let failed = 0;

function step(name, fn) {
  try {
    const out = fn();
    const fails = (out.match(/^FAIL.*$/gm) || []);
    const passes = (out.match(/^PASS/gm) || []).length;
    if (fails.length) {
      failed += fails.length;
      console.log(`FAIL ${name}:\n  ${fails.join('\n  ')}`);
    } else {
      console.log(`PASS ${name}${passes ? ` (${passes} checks)` : ''}`);
    }
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${(err.stdout || err.message).toString().slice(0, 500)}`);
  }
}

const sources = [
  ...fs.readdirSync(root).filter((f) => f.endsWith('.js')),
  ...fs.readdirSync(path.join(root, 'ui', 'v2', 'js')).map((f) => path.join('ui', 'v2', 'js', f)),
  ...fs.readdirSync(path.join(root, 'tests')).filter((f) => f.endsWith('.js')).map((f) => path.join('tests', f)),
];
step(`syntax of ${sources.length} files`, () => {
  for (const f of sources) execFileSync(process.execPath, ['--check', path.join(root, f)], { stdio: 'pipe' });
  return '';
});

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-test-'));
const run = (script) => execFileSync(process.execPath, [path.join(__dirname, script), path.join(scratch, script), root],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
step('crash doctor', () => run('test-crash.js'));
step('modpack import', () => run('test-modpack.js'));
fs.rmSync(scratch, { recursive: true, force: true });

console.log(failed ? `\n${failed} failed` : '\nAll quick checks passed');
process.exit(failed ? 1 : 0);
