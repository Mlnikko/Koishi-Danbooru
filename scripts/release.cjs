'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const pkg = require('../package.json');

const registry = 'https://registry.npmjs.org/';
const tag = 'v' + pkg.version;
const filename = pkg.name + '-' + pkg.version + '.tgz';
const integrity = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');

function readArtifact(directory, ref) {
  assert.equal(ref, tag, 'Tag does not match package.json');
  assert.deepEqual(readdirSync(directory), [filename], 'Expected exactly one tested tarball');
  const file = path.resolve(directory, filename);
  const manifest = JSON.parse(execFileSync('tar', ['-xOzf', file, 'package/package.json'], { encoding: 'utf8' }));
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.version, pkg.version);
  const digest = integrity(readFileSync(file));
  console.log(filename, digest);
  return { file, digest };
}

// Only an explicit 404 is a missing release. Broken metadata and access errors must stop the job.
async function lookup(url, headers) {
  const response = await fetch(url, {
    headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return;
  }
  if (response.status !== 200) throw Error('Release lookup failed for ' + url + ' (HTTP ' + response.status + ')');
  const record = await response.json();
  assert.ok(record && typeof record === 'object' && !Array.isArray(record), 'Invalid release metadata');
  return record;
}

// A new publication can take time to become visible. Retry reads only, never the write.
async function ensurePublished(read, create, wait) {
  let record = await read();
  if (record !== undefined) return record;
  create();
  for (let i = 0; i < 13; i++) {
    if (i) await wait(5000);
    record = await read();
    if (record !== undefined) return record;
  }
  throw Error('Could not verify the new publication for ' + tag);
}

async function publish(target, { file, digest }, { run = execFileSync, wait = delay, repo, token } = {}) {
  assert.ok(target === 'npm' || target === 'github', 'Unknown release destination');
  const npmUrl = registry + pkg.name + '/' + pkg.version;
  const readNpm = () => lookup(npmUrl);
  const metadata = target === 'npm'
    ? await ensurePublished(readNpm, () => run('npm', [
      'publish', file, '--registry', registry, '--access', 'public', '--ignore-scripts',
    ], { stdio: 'inherit' }), wait)
    : await readNpm();
  assert.equal(metadata?.name, pkg.name, 'Missing or unexpected npm package');
  assert.equal(metadata.version, pkg.version, 'Unexpected npm version');
  assert.equal(metadata.dist?.integrity, digest, 'npm integrity differs from the tested tarball');
  if (target === 'npm') return;

  assert.ok(repo && token, 'Missing GitHub repository or credentials');
  const url = 'https://api.github.com/repos/' + repo + '/releases/tags/' + encodeURIComponent(tag);
  const release = await ensurePublished(
    () => lookup(url, { Authorization: 'Bearer ' + token }),
    () => run('gh', ['release', 'create', tag, file, '--repo', repo, '--verify-tag', '--generate-notes',
      '--notes', '[更新记录与升级说明](https://github.com/' + repo + '/blob/' + tag + '/docs/changelog.md)'],
    { stdio: 'inherit' }), wait);
  assert.equal(release.tag_name, tag);
  assert.equal(release.draft, false, 'GitHub release is still a draft');
  const assets = release.assets.filter(asset => asset.name === filename);
  assert.ok(assets.length === 1 && assets[0].state === 'uploaded', 'Missing or incomplete GitHub release asset');
  const bytes = run('gh', ['release', 'download', tag, '--repo', repo, '--pattern', filename, '--output', '-'],
    { maxBuffer: 10 * 1024 * 1024 });
  assert.equal(integrity(bytes), digest, 'GitHub release asset differs from the tested tarball');
}

if (require.main === module) {
  const env = process.env;
  assert.equal(env.GITHUB_EVENT_NAME, 'push');
  assert.equal(env.GITHUB_REF_TYPE, 'tag');
  const artifact = readArtifact(process.argv[3], env.GITHUB_REF_NAME);
  publish(process.argv[2], artifact, { repo: env.GITHUB_REPOSITORY, token: env.GH_TOKEN })
    .then(() => console.log('Verified', process.argv[2], tag, artifact.digest))
    .catch(err => { console.error(err); process.exitCode = 1; });
}

module.exports = { readArtifact, publish };
