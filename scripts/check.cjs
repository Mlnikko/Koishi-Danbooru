'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..');

function checkSyntax(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.cjs')) {
      execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    } else if (entry.isDirectory() && (dir !== root || ['src', 'scripts', 'test'].includes(entry.name))) {
      checkSyntax(file);
    }
  }
}

function checkMetadata() {
  const lock = require('../package-lock.json');
  const plugin = require('..');
  assert.equal(pkg.name, 'koishi-plugin-' + plugin.name);
  assert.ok(pkg.peerDependencies.koishi);
  assert.ok(pkg.koishi.service.implements.includes('danbooru'));
  assert.deepEqual(pkg.koishi.service.optional, plugin.inject.optional);
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version);
  for (const key of ['name', 'version', 'engines', 'peerDependencies', 'devDependencies']) {
    assert.deepEqual(lock.packages[''][key], pkg[key], 'package-lock.json is out of sync for ' + key);
  }
}

function checkTypes(dir = root) {
  const ts = require('typescript');
  const local = dir === root;
  const source = path.join(__dirname, 'consumer.ts');
  const file = local ? source : path.join(dir, 'consumer.ts');
  if (!local) fs.copyFileSync(source, file);
  const options = {
    module: ts.ModuleKind.NodeNext, strict: true, noEmit: true, skipLibCheck: true,
    types: ['node'], typeRoots: [path.join(dir, 'node_modules/@types')],
    // In the isolated installation the package name must resolve without any mapping.
    paths: local ? { [pkg.name]: [path.join(root, pkg.types)] } : undefined,
  };
  const program = ts.createProgram([file], options);
  const errors = ts.getPreEmitDiagnostics(program);
  if (errors.length) throw Error(ts.formatDiagnostics(errors, ts.createCompilerHost(options)));
}

if (require.main === module) {
  checkSyntax(root);
  checkMetadata();
  checkTypes();
  console.log('Syntax, package metadata and TypeScript consumer checks passed.');
}

module.exports = { checkTypes };
