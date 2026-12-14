'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { App } = require('koishi');
const plugin = require('..');
const { resolveConfig } = require('../src/config.cjs');

test('grouped console settings preserve the original flat config and legacy push rows', () => {
  const config = plugin.Config({ dailyPush: [{ groupId: 'demo' }], allowedUsers: ['alice'] });
  assert.deepEqual(config.dailyPush, [{ groupId: 'demo', time: '20:00', count: 3 }]);
  assert.deepEqual(config.allowedUsers, ['alice']);
  assert.equal(config.dataDir, 'data/danbooru');
  assert.deepEqual(config.aliases, ['anime']);
  assert.equal(config.imagePreference, 'sample');
  assert.equal(config.maxImageSize, 5_000_000);
  assert.equal(config.requestTimeout, 15_000);
  assert.equal(config.maxConcurrency, 4);
  assert.equal(config.showArtist, true);
  assert.equal(config.showSource, true);
  assert.equal(config.showRating, false);
  assert.deepEqual(resolveConfig(), resolveConfig(plugin.Config({})));
});

test('explicit empty lists and false switches survive normalization', () => {
  const input = {
    ratings: [], excludedTags: [], aliases: [], enableBrowse: false, groupChat: false,
    imagePreference: 'original', showSource: false, showArtist: false, showRating: true,
  };
  const config = resolveConfig(input);
  assert.deepEqual(resolveConfig(plugin.Config.simplify(plugin.Config(input))), config);
  assert.deepEqual(config.allowedRatings, []);
  assert.deepEqual(config.excluded, new Set());
  assert.deepEqual(config.aliases, []);
  assert.equal(config.enableBrowse, false);
  assert.equal(config.groupChat, false);
  assert.equal(config.imagePreference, 'original');
  assert.equal(config.showSource, false);
  assert.equal(config.showArtist, false);
  assert.equal(config.showRating, true);

  const custom = resolveConfig({ ratings: ['q', 'g', 'q'], excludedTags: ['Snow', 'snow'] });
  assert.deepEqual(custom.allowedRatings, ['g', 'q']);
  assert.deepEqual(custom.excluded, new Set(['snow']));
});

test('image and request limits require integers in range and aliases are single command names', () => {
  for (const [key, min, max] of [
    ['maxImageSize', 1, 5_000_000], ['requestTimeout', 1_000, 60_000], ['maxConcurrency', 1, 16],
  ]) {
    for (const value of [min, max]) assert.equal(plugin.Config({ [key]: value })[key], value);
    for (const value of [min - 1, max + 1, min + 0.5]) {
      assert.throws(() => plugin.Config({ [key]: value }), new RegExp(key));
    }
  }
  assert.throws(() => plugin.Config({ imagePreference: 'unknown' }), /imagePreference/);
  for (const name of ['', 'a b', 'a.b', 'a/b', '//a', null]) {
    assert.throws(() => plugin.Config({ aliases: [name] }), /aliases/);
  }
});

test('custom aliases work with and without a slash, skip occupied names and can be disabled on reload', async t => {
  const request = t.mock.method(globalThis, 'fetch', assert.fail);
  const app = new App();
  t.after(() => app.stop());
  const existing = app.command('fan-art').alias('/taken');
  const aliases = ['Fan_Art', 'taken', 'Art_Box', '/art-box', '抽图', 'danbooru'];
  const fork = app.plugin(plugin, { aliases });
  await app.start();
  assert.ifError(fork.runtime.error);
  const commands = app.$commander;
  const root = commands.get('danbooru');
  const posts = commands.get('danbooru.posts');
  assert.ok(root && posts);
  assert.equal(commands.get('fan-art'), existing);
  assert.equal(commands.get('/taken'), existing);
  for (const name of ['/fan-art', 'taken', 'anime', '/anime']) assert.equal(commands.get(name), undefined);
  for (const name of ['art-box', '/art-box', '抽图', '/抽图']) {
    assert.equal(commands.get(name), root);
    assert.equal(commands.resolve(name + '.posts'), posts);
  }
  await fork.dispose();
  app.plugin(plugin, { aliases: [] });
  await app.lifecycle.flush();
  assert.ok(commands.get('danbooru'));
  assert.equal(commands.get('/danbooru'), commands.get('danbooru'));
  for (const name of ['art-box', '/抽图', 'anime', '/anime']) assert.equal(commands.get(name), undefined);
  assert.equal(request.mock.callCount(), 0);
});

test('occupied canonical names never reparent or modify another plugin’s commands, even across disposal', async t => {
  for (const name of ['danbooru', 'danbooru.posts', 'danbooru.search']) {
    const app = new App();
    t.after(() => app.stop());
    const foreign = app.command('foreign [value:text]').alias(name);
    const previous = { ...foreign.config };
    const fork = app.plugin(plugin);
    await app.start();
    assert.ifError(fork.runtime.error);
    assert.ok(app.danbooru.posts);
    for (const phase of ['running', 'disposed']) {
      if (phase === 'disposed') await fork.dispose();
      assert.equal(app.$commander.get('foreign'), foreign);
      assert.equal(app.$commander.get(name), foreign);
      assert.equal(app.$commander.get('anime'), undefined);
      assert.equal(app.$commander.get('/danbooru'), undefined);
      assert.equal(app.$commander.get('danbooru'), name === 'danbooru' ? foreign : undefined);
      assert.deepEqual({ ...foreign.config }, previous);
    }
  }
});
