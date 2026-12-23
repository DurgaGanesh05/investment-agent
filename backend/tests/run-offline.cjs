// Run the ordinary suite in a fresh environment and preload the offline guard.
const { spawnSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const root = join(__dirname, '..');
const createOfflineEnvironment = (source) => {
  const env = {};
  for (const name of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TMP', 'TEMP', 'TMPDIR']) {
    if (source[name] !== undefined) env[name] = source[name];
  }
  env.SKIP_LIVE_TESTS = '1';
  env.NODE_OPTIONS = `--require="${join(__dirname, 'offline-bootstrap.cjs')}"`;
  return env;
};
module.exports = { createOfflineEnvironment };
if (require.main === module) {
const env = createOfflineEnvironment(process.env);
const files = readdirSync(__dirname).filter(name => name.endsWith('.test.js')).sort().map(name => join(__dirname, name));
const result = spawnSync(process.execPath, ['--test', ...files], { cwd: root, env, stdio: 'inherit' });
if (result.error) { console.error('Unable to launch protected tests:', result.error.message); process.exitCode = 1; }
else process.exitCode = result.status ?? 1;
}
