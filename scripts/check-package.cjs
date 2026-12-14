'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { checkTypes } = require('./check.cjs');
const pkg = require('../package.json');

function npm(cwd, ...args) {
  // npm run exposes the CLI script, including on Windows where npm.cmd needs a shell.
  const cli = process.env.npm_execpath || (process.platform === 'win32'
    ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined);
  const flags = [...args, '--ignore-scripts', '--prefer-offline'];
  execFileSync(cli ? process.execPath : 'npm', cli ? [cli, ...flags] : flags, { cwd, stdio: 'inherit' });
}

async function smoke(dir) {
  const installed = createRequire(path.join(dir, 'package.json'));
  const { App, Context } = installed('koishi');
  const plugin = installed(pkg.name);
  const app = new App();
  app.baseDir = dir;
  try {
    const fork = app.plugin(plugin, {});
    await app.start();
    assert.ifError(fork.runtime.error);
    assert.ok(fork.isActive);
    assert.ok(Reflect.getOwnPropertyDescriptor(app.get('danbooru'), Context.current)?.value);
    assert.equal(typeof app.danbooru.posts.search, 'function');
    assert.equal(typeof app.danbooru.media.get, 'function');
    assert.ok(new plugin.DanbooruError('RATE_LIMITED') instanceof Error);
    assert.ok(app.$commander.get('danbooru.posts'));
  } finally { await app.stop(); }
}

async function main(destination) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'danbooru-package-'));
  try {
    npm(path.resolve(__dirname, '..'), 'pack', '--pack-destination', dir);
    const archive = pkg.name + '-' + pkg.version + '.tgz';
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ private: true }));
    npm(dir, 'install', '--no-audit', '--no-fund', '--no-package-lock', './' + archive,
      'koishi@' + pkg.devDependencies.koishi, '@types/node@' + pkg.devDependencies['@types/node']);
    checkTypes(dir);
    await smoke(dir);
    if (destination) {
      fs.mkdirSync(destination, { recursive: true });
      fs.copyFileSync(path.join(dir, archive), path.join(destination, archive));
    }
    console.log('Installed package, consumer types and Koishi startup passed for ' + archive);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

main(process.argv[2]).catch(err => { console.error(err); process.exitCode = 1; });
