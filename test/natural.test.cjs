'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createGalleryIntents } = require('../natural.cjs');
const { lastClosedChart } = require('../gallery.cjs');

const session = { selfId: 'bot', channelId: 'room', userId: 'alice', isDirect: false };
const image = Buffer.alloc(40);
image.set([0xff, 0xd8, 0xff]);
const art = { id: 15, rating: 'g', tag_string: 'hatsune_miku', tag_string_artist: 'artist',
  file_url: 'https://cdn.donmai.us/original/art.jpg', pixiv_id: 42 };
const random = { action: 'danbooru.random', include: ['hatsune_miku'], exclude: ['snow'] };
function gallery(ratings = ['g'], logger) {
  const sent = [];
  const { natural, remember } = createGalleryIntents(async (s, b) => {
    assert.deepEqual(b, image);
    sent.push(s.channelId);
    return 'img' + sent.length;
  }, new Set(['furry']), ratings, logger);
  const run = (d, text = '', s = session) => {
    const action = natural.actions[d.action];
    assert.equal(action.validate(d), true);
    return action.run(s, d, text, () => {});
  };
  return { ...natural, sent, run, remember };
}
test('only a gallery prefix at the start of the request enters natural routing', () => {
  const { match, actions } = gallery();
  for (const text of ['你好', '来张二次元图', '随机给我一张初音图', '最近一期日榜前三发来看看',
    '这张是谁画的？', '从图库随机给我一张初音图', '“图库随机给我一张初音图”是什么意思？'])
    assert.equal(match(text, session), undefined, text);
  for (const text of ['图库随机给我一张初音图', '图库随机一张初音图', '  图库：挑一幅初音的壁纸',
    '图库 : 最近一期日榜前三发来看看', '图库 我不要你画一张，找张已有的风景图就行'])
    assert.equal(match(text, session), true, text);
  assert.deepEqual(match('图库： ', session), { action: 'clarify' });
  assert.deepEqual(match('图库 来张二次元图', session), { action: random.action, include: [], exclude: [] });
  for (const bad of [null, [], { ...random, include: ['f', 'g'] }, { ...random, exclude: ['HATSUNE_MIKU'] },
    { ...random, include: ['rating:e'] }, { ...random, include: ['--post 5'] }, { ...random, target: 'room2' }])
    assert.equal(actions[random.action].validate(bad), false);
  assert.equal(actions['danbooru.ranking'].validate(null), false);
  assert.equal(actions['danbooru.source'].validate(null), false);
});

test('tagged draw, repeat and credit for a quoted QQ image keep scope, provenance and filters', async t => {
  const { match, sent, run, remember } = gallery();
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'cdn.donmai.us') return new Response(image);
    if (url.pathname === '/posts/random.json') {
      assert.equal(url.searchParams.get('tags'), 'rating:g hatsune_miku -snow');
      return Response.json(art);
    }
    const id = Number(url.pathname.match(/\/(\d+)\.json$/)[1]);
    return Response.json({ ...art, id, tag_string: id === 88 ? 'furry' : art.tag_string });
  });
  assert.match(await run(random), /画师 artist.*Danbooru 图号 15/);
  assert.deepEqual(sent, ['room']);
  assert.equal(match('再来一张', session), undefined);
  assert.deepEqual(match('图库再来一张', session), random);
  assert.deepEqual(match('图库再来一张', { ...session, userId: 'bob' }), { action: 'clarify' });
  assert.equal(match('给我画张猫', session), undefined);
  assert.deepEqual(match('图库 再来一张', session), random);
  remember(session, 88, 'another', []);
  const credit = { action: 'danbooru.source' }, other = { ...session, userId: 'bob', quote: { id: 'img1' } };
  assert.equal(match('这张是谁画的？', other), undefined);
  assert.deepEqual(match('图库：这张是谁画的？', other), credit);
  assert.match(await run(credit, '这张是谁画的？', other), /图号 15.*画师 artist.*Pixiv 作品 42/);
  assert.match(await run(credit, '这张是谁画的？', { ...other, channelId: 'other' }), /请引用/);
  assert.match(await run(credit, '图号88来源'), /已被过滤/);
  assert.match(await run(credit, '这张是谁画的？', { ...session, quote: { id: 'unknown' } }), /请引用/);
  assert.equal(match('给我画张猫', session), undefined);
  assert.equal(match('再来一张', session), undefined);
});

test('latest closed daily chart preserves rank, filters artwork and reserves the fifth QQ reply', async t => {
  const { run, sent } = gallery();
  const posts = Array.from({ length: 8 }, (_, i) => ({ ...art, id: i + 1 }));
  posts[1].tag_string = 'furry';
  posts[3].rating = 'e';
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'cdn.donmai.us') return new Response(image);
    assert.equal(url.pathname, '/explore/posts/popular.json');
    assert.equal(url.searchParams.get('date'), lastClosedChart(Date.now()));
    return Response.json(posts);
  });
  const args = { action: 'danbooru.ranking', count: 8, display: 'list' };
  assert.match(await run(args), /第 8 名/);
  assert.deepEqual(sent, []);
  const caption = await run({ ...args, display: 'images' });
  assert.equal(sent.length, 4);
  assert.match(caption, /第 3 名.*图号 3/);
  assert.doesNotMatch(caption, /第 [24] 名/);
  assert.match(caption, /已发 4 张图片/);
});

test('natural intents handle gallery/QQ errors, array receipts, empty ratings and cancellation checks', async t => {
  const warnings = [];
  const logger = { warn: msg => warnings.push(msg) };
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  const g = gallery(['g'], logger);
  assert.match(await g.run({ action: 'danbooru.random', include: [], exclude: [] }), /过于频繁/);
  assert.match(await g.run({ action: 'danbooru.ranking', count: 3, display: 'list' }), /过于频繁/);
  assert.match(await g.run({ action: 'danbooru.source' }, '图号 15'), /过于频繁/);
  assert.equal(warnings.length, 3);

  const paused = gallery([], logger);
  assert.match(await paused.run({ action: 'danbooru.ranking', count: 3, display: 'list' }), /已暂停展示作品/);
  assert.match(await paused.run({ action: 'danbooru.source' }, '图号 15'), /已暂停展示作品/);

  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'cdn.donmai.us') return new Response(image);
    return Response.json({ ...art, tag_string_artist: 'artist\u0007_1', source: 'https://example.test/\r\nsource' });
  });
  const arrayReceipt = createGalleryIntents(async () => ['arr-id'], new Set(), ['g'], logger);
  const reply = await arrayReceipt.natural.actions['danbooru.random'].run(session, { action: 'danbooru.random', include: [], exclude: [] }, '', () => {});
  assert.match(reply, /Danbooru 图号 15/);
  const srcReply = await arrayReceipt.natural.actions['danbooru.source'].run({ ...session, quote: { id: 'arr-id' } }, { action: 'danbooru.source' });
  assert.match(srcReply, /画师 artist _1 · Pixiv 作品 42 · https:\/\/example\.test\/ source/);

  const failingSend = createGalleryIntents(async () => { throw Error('send failed'); }, new Set(), ['g'], logger);
  assert.match(await failingSend.natural.actions['danbooru.random'].run(session, { action: 'danbooru.random', include: [], exclude: [] }, '', () => {}), /QQ 未确认图片发送/);
  await assert.rejects(
    () => failingSend.natural.actions['danbooru.random'].run(session, { action: 'danbooru.random', include: [], exclude: [] }, '', () => { throw Error('cancelled'); }),
    /cancelled/,
  );
});
