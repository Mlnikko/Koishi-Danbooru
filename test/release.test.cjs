'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { publish, readArtifact } = require('../scripts/release.cjs');
const { name, version } = require('../package.json');

const tag = 'v' + version;
const filename = name + '-' + version + '.tgz';
const bytes = Buffer.from('verified tarball');
const digest = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const artifact = { file: join(tmpdir(), filename), digest };
const metadata = { name, version, dist: { integrity: digest } };
const release = { tag_name: tag, draft: false, assets: [{ name: filename, state: 'uploaded' }] };

// Both the registry and subprocess boundary are mocked. No credentials or network are needed.
function setup(t) {
  const repo = 'example/gallery';
  const responses = [];
  const commands = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('https://api.github.com/')) {
      assert.equal(url, 'https://api.github.com/repos/' + repo + '/releases/tags/' + tag);
      assert.equal(options.headers.Authorization, 'Bearer test');
    } else {
      assert.equal(url, 'https://registry.npmjs.org/' + name + '/' + version);
      assert.equal(options.headers, undefined);
    }
    const result = responses.shift();
    if (result instanceof Error) throw result;
    if (result instanceof Response) return result;
    if (typeof result === 'number') return new Response(null, { status: result });
    assert.notEqual(result, undefined, 'Unexpected lookup');
    return Response.json(result);
  });
  function execute(target, download = bytes) {
    return publish(target, artifact, {
      repo, token: 'test', wait: async () => {},
      run(command, args) {
        commands.push([command, ...args]);
        if (args.includes('download')) return download;
      },
    });
  }
  return { execute, commands, responses };
}

test('release rejects the wrong tag, missing tarball or extra artifacts before any write', t => {
  const dir = mkdtempSync(join(tmpdir(), 'danbooru-artifact-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => readArtifact(dir, 'v0.0.0-test'), /Tag/);
  assert.throws(() => readArtifact(dir, tag), /exactly one/);
  writeFileSync(join(dir, filename), bytes);
  writeFileSync(join(dir, 'unexpected.tgz'), bytes);
  assert.throws(() => readArtifact(dir, tag), /exactly one/);
});

test('existing npm versions must have the exact identity and SHA-512 of the tested artifact', async t => {
  const { execute, commands, responses } = setup(t);
  responses.push(metadata);
  await execute('npm');
  for (const record of [{ ...metadata, name: 'other' }, { ...metadata, version: '0.0.0-test' },
    { name, version }, { name, version, dist: { integrity: 'sha512-different' } }]) {
    responses.push(record);
    await assert.rejects(execute('npm'));
  }
  assert.deepEqual(commands, []);
});

test('only a 404 permits npm publication, and delayed metadata is polled without republishing', async t => {
  const { execute, commands, responses } = setup(t);
  responses.push(404, 404, metadata);
  await execute('npm');
  assert.deepEqual(commands, [['npm', 'publish', artifact.file, '--registry', 'https://registry.npmjs.org/',
    '--access', 'public', '--ignore-scripts']]);
  responses.push(404, { name, version, dist: {} });
  await assert.rejects(execute('npm'), /integrity/);
  assert.equal(commands.length, 2);
  responses.push(...Array(14).fill(404));
  await assert.rejects(execute('npm'), /Could not verify/);
  assert.equal(commands.length, 3);
});

test('registry and GitHub lookup failures never trigger a write or download', async t => {
  const { execute, commands, responses } = setup(t);
  for (const target of ['npm', 'github']) {
    for (const failure of [401, 403, 429, 500, new Error('timeout'), new Response('{'), null]) {
      if (target === 'github') responses.push(metadata);
      responses.push(failure);
      await assert.rejects(execute(target));
    }
  }
  responses.push(404);
  await assert.rejects(execute('github'), /npm package/);
  assert.deepEqual(commands, []);
});

test('a new GitHub release is created once and verified against the npm and CI bytes', async t => {
  const { execute, commands, responses } = setup(t);
  responses.push(metadata, 404, 404, release);
  await execute('github');
  assert.deepEqual(commands.map(args => args.slice(0, 3)), [['gh', 'release', 'create'], ['gh', 'release', 'download']]);
  assert.ok(commands[0].includes('--verify-tag'));
  assert.ok(commands[0].includes(artifact.file));
  assert.ok(commands[1].includes(filename));
});

test('existing GitHub releases must be public and provide the exact uploaded asset', async t => {
  const { execute, commands, responses } = setup(t);
  for (const record of [{ ...release, draft: true }, { ...release, tag_name: 'other' },
    { ...release, assets: [] }, { ...release, assets: [{ name: filename, state: 'open' }] }]) {
    responses.push(metadata, record);
    await assert.rejects(execute('github'));
  }
  assert.deepEqual(commands, []);
  responses.push(metadata, release, metadata, release);
  await assert.rejects(execute('github', Buffer.from('different bytes')), /differs/);
  await execute('github');
  assert.deepEqual(commands.map(args => args[2]), ['download', 'download']);
});
