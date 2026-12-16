import test from 'node:test';
import assert from 'node:assert/strict';
import { dayKey, nextReset, fmtDuration, usageTitle } from '../extension/lib/time.js';
import { normalizeDomain, siteForHost, isViewerAllowed, isFeedHost, postKey } from '../extension/lib/sites.js';
import { parseX, parseThreads } from '../extension/lib/parse.js';
import { toDigestItems, compactPosts, buildRequest, thinkingConfig, rankByEngagement } from '../extension/lib/gemini.js';
import { isNewer } from '../extension/lib/update.js';

const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

test('day resets at 3am, not midnight', () => {
  assert.equal(dayKey(at(2026, 12, 10, 2, 59)), '2026-12-09');
  assert.equal(dayKey(at(2026, 12, 10, 3, 0)), '2026-12-10');
  assert.equal(dayKey(at(2026, 1, 1, 1)), '2025-12-31');
  assert.equal(nextReset(at(2026, 12, 10, 2, 0)), at(2026, 12, 10, 3));
  assert.equal(nextReset(at(2026, 12, 10, 3, 0)), at(2026, 12, 11, 3));
  assert.equal(nextReset(at(2026, 12, 10, 23, 0)), at(2026, 12, 11, 3));
});

test('fmtDuration', () => {
  assert.equal(fmtDuration(90 * 60), '1h 30m');
  assert.equal(fmtDuration(3600), '1h');
  assert.equal(fmtDuration(59), '1m');
  assert.equal(fmtDuration(0), '0m');
});

test('domains and site matching', () => {
  assert.equal(normalizeDomain('https://www.YouTube.com/watch?v=1'), 'youtube.com');
  assert.equal(normalizeDomain('music.youtube.com'), 'music.youtube.com');
  assert.equal(normalizeDomain('not a domain'), null);
  const sites = [{ id: 'yt', domain: 'youtube.com', exceptions: ['music.youtube.com'], limitMinutes: 90 }];
  assert.equal(siteForHost('www.youtube.com', sites)?.id, 'yt');
  assert.equal(siteForHost('m.youtube.com', sites)?.id, 'yt');
  assert.equal(siteForHost('music.youtube.com', sites), null);
  assert.equal(siteForHost('notyoutube.com', sites), null);
  assert.ok(isFeedHost('www.threads.com'));
  assert.ok(!isFeedHost('example.com'));
});

test('viewer tabs only allow single posts and sign-in pages', () => {
  assert.ok(isViewerAllowed('https://x.com/someone/status/123456'));
  assert.ok(isViewerAllowed('https://x.com/i/flow/login'));
  assert.ok(isViewerAllowed('https://www.threads.com/@someone/post/AbC_12-x'));
  assert.ok(isViewerAllowed('https://www.threads.com/login?next=/'));
  assert.ok(!isViewerAllowed('https://x.com/home'));
  assert.ok(!isViewerAllowed('https://x.com/explore'));
  assert.ok(!isViewerAllowed('https://www.threads.com/'));
  assert.ok(!isViewerAllowed('https://www.threads.com/@someone'));
});

const xUser = (handle, name) => ({ result: { __typename: 'User', is_blue_verified: handle === 'alice', avatar: { image_url: `https://pbs.example/${handle}_normal.jpg` }, core: { screen_name: handle, name } } });
const tweet = (id, handle, text, extra = {}) => ({
  __typename: 'Tweet',
  rest_id: id,
  core: { user_results: xUser(handle, handle.toUpperCase()) },
  views: { count: '1500' },
  legacy: {
    full_text: text,
    created_at: 'Wed Dec 09 10:00:00 +0000 2026',
    favorite_count: 10, retweet_count: 2, reply_count: 1, quote_count: 0,
    entities: { urls: [{ url: 'https://t.co/abc', expanded_url: 'https://example.com/story' }] },
    ...extra,
  },
});

test('parseX reads HomeTimeline entries, skips ads, unwraps reposts', () => {
  const body = JSON.stringify({
    data: { home: { home_timeline_urt: { instructions: [{
      type: 'TimelineAddEntries',
      entries: [
        { entryId: 'tweet-1', content: { itemContent: { tweet_results: { result: tweet('1', 'alice', 'News &amp; more https://t.co/abc') } } } },
        { entryId: 'promoted-tweet-2', content: { itemContent: { promotedMetadata: {}, tweet_results: { result: tweet('2', 'brand', 'Buy now') } } } },
        { entryId: 'tweet-3', content: { itemContent: { tweet_results: { result: {
          __typename: 'TweetWithVisibilityResults',
          tweet: tweet('3', 'bob', 'RT @carol: original', { retweeted_status_result: { result: tweet('4', 'carol', 'original') } }),
        } } } } },
        { entryId: 'home-conversation-5', content: { items: [
          { item: { itemContent: { tweet_results: { result: tweet('5', 'dave', 'thread part', { }) } } } },
        ] } },
      ],
    }] } } },
  });
  const posts = parseX(body);
  assert.deepEqual(posts.map(p => p.id), ['x:1', 'x:4', 'x:5']);
  assert.equal(posts[0].text, 'News & more https://example.com/story');
  assert.equal(posts[0].author.handle, 'alice');
  assert.equal(posts[0].metrics.views, 1500);
  assert.equal(posts[0].url, 'https://x.com/alice/status/1');
  assert.equal(posts[0].author.avatar, 'https://pbs.example/alice_bigger.jpg');
  assert.equal(posts[0].author.verified, true);
  assert.equal(posts[2].author.verified, false);
  assert.equal(posts[1].repostedBy, 'bob');
  assert.equal(posts[1].author.handle, 'carol');
});

const thread = (code, username, text, extra = {}) => ({
  pk: '9' + code, id: `9${code}_1`, code, taken_at: 1765274400,
  user: { username, full_name: username + ' N', profile_pic_url: `https://cdn.example/${username}.jpg`, is_verified: username === 'erin' },
  caption: { text },
  like_count: 40,
  text_post_app_info: { direct_reply_count: 3, repost_count: 2, quote_count: 1 },
  image_versions2: { candidates: [{ url: 'https://cdn.example/img.jpg' }] },
  ...extra,
});

test('parseThreads reads GraphQL and embedded JSON, skips ads and quoted duplicates', () => {
  const gql = 'for (;;);' + JSON.stringify({ data: { feedData: { edges: [
    { node: { thread_items: [{ post: thread('AAA', 'erin', 'hello threads') }] } },
    { node: { thread_items: [{ post: thread('BBB', 'ad', 'sponsored', { ad_id: '1' }) }] } },
    { node: { thread_items: [{ post: thread('CCC', 'fay', 'my take', {
      text_post_app_info: { direct_reply_count: 0, share_info: { quoted_post: thread('DDD', 'gus', 'quoted text') } },
    }) }] } },
  ] } } });
  const posts = parseThreads(gql);
  assert.deepEqual(posts.map(p => p.id), ['threads:AAA', 'threads:CCC']);
  assert.equal(posts[0].url, 'https://www.threads.com/@erin/post/AAA');
  assert.equal(posts[0].metrics.replies, 3);
  assert.deepEqual(posts[0].media[0], { url: 'https://cdn.example/img.jpg', video: false, src: null });
  assert.equal(posts[0].author.avatar, 'https://cdn.example/erin.jpg');
  assert.equal(posts[0].author.verified, true);
  assert.equal(posts[1].quoted.text, 'quoted text');

  const multi = JSON.stringify({ a: { post: thread('EEE', 'hal', 'one') } }) + '\n' + JSON.stringify({ b: { post: thread('FFF', 'ivy', 'two') } });
  assert.equal(parseThreads(multi).length, 2);
});

test('videos: X mp4 variants and Instagram-sourced Threads media', () => {
  const vid = tweet('9', 'eve', 'clip', {
    extended_entities: { media: [{ type: 'video', url: 'https://t.co/v', media_url_https: 'https://pbs.example/thumb.jpg', video_info: { variants: [
      { content_type: 'application/x-mpegURL', url: 'https://video.example/pl.m3u8' },
      { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.example/low.mp4' },
      { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.example/mid.mp4' },
      { content_type: 'video/mp4', bitrate: 10368000, url: 'https://video.example/high.mp4' },
    ] } }] },
  });
  const [x] = parseX(JSON.stringify({ e: { tweet_results: { result: vid } } }));
  assert.deepEqual(x.media, [{ url: 'https://pbs.example/thumb.jpg', video: true, src: 'https://video.example/mid.mp4', gif: false }]);

  const igPost = thread('IGV', 'jeremy', 'Bro has no survival instinct.', {
    image_versions2: { candidates: [] },
    text_post_app_info: { direct_reply_count: 239, linked_inline_media: {
      image_versions2: { candidates: [{ url: 'https://cdn.example/ig-thumb.jpg' }] },
      video_versions: [{ url: 'https://cdn.example/ig.mp4' }],
    } },
  });
  const [t] = parseThreads(JSON.stringify({ post: igPost }));
  assert.deepEqual(t.media, [{ url: 'https://cdn.example/ig-thumb.jpg', video: true, src: 'https://cdn.example/ig.mp4' }]);
  assert.equal(t.author.avatar, 'https://cdn.example/jeremy.jpg');
});

test('every post is organized exactly once, invalid and duplicate ids dropped', () => {
  const posts = ['a', 'b', 'c', 'd'].map((n, i) => ({
    id: `x:${i}`, platform: 'x', url: '', author: { handle: n, name: '' }, text: n.repeat(3), media: [],
    createdAt: Date.now(), metrics: { likes: 1, reposts: 0, replies: 0, quotes: 0, views: 0 }, quoted: null,
  }));
  const groups = [
    { category: 'Tech', score: 50, lead: 'p2', similar: ['p1', 'p99'] },
    { category: 'ai', score: 90, lead: 'p3', similar: ['p2'] },
    { category: 'Gossip', score: 99, lead: 'p2', similar: [] },
  ];
  const items = toDigestItems(groups, posts);
  assert.deepEqual(items.map(i => i.category), ['AI', 'Tech', 'Other']);
  assert.equal(items[2].post.author.handle, 'd');
  assert.equal(items[2].unsorted, true);
  assert.equal(items[1].post.author.handle, 'b');
  assert.deepEqual(items[1].similar.map(p => p.author.handle), ['a']);
  const all = items.flatMap(i => [i.post, ...i.similar]).map(p => p.id).sort();
  assert.deepEqual(all, posts.map(p => p.id).sort());

  assert.equal(compactPosts(posts)[0].id, 'p1');
  const req = buildRequest(posts, 'gemini-2.5-flash');
  const text = req.systemInstruction.parts[0].text;
  assert.match(text, /Never drop a post/);
  assert.match(text, /Opinion: .*Malay/);
  assert.doesNotMatch(text, /best|EXACTLY|{MAX}/);
  assert.equal(req.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(req.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.deepEqual(Object.keys(req.generationConfig.responseSchema.properties.groups.items.properties), ['category', 'score', 'lead', 'similar', 'old']);
  assert.deepEqual(thinkingConfig('gemini-3-flash-preview'), { thinkingLevel: 'minimal' });
  assert.equal(thinkingConfig('gemini-2.0-flash'), null);
});

test('unsorted posts keep engagement order per site', () => {
  const mk = (i, platform, likes) => ({
    id: `${platform}:${i}`, platform, url: '', author: { handle: `u${i}` }, text: `post ${i}`, media: [],
    createdAt: Date.now(), metrics: { likes, reposts: 0, replies: 0, quotes: 0, views: 0 }, quoted: null,
  });
  const posts = Array.from({ length: 212 }, (_, i) => mk(i, i % 2 ? 'x' : 'threads', i % 2 ? i * 100 : i));
  const groups = Array.from({ length: 34 }, (_, i) => ({ category: 'Tech', score: 90 - i, lead: `p${i + 1}`, similar: [`p${i + 101}`] }));
  const items = toDigestItems(groups, posts);
  assert.equal(items.reduce((n, i) => n + 1 + i.similar.length, 0), 212);
  assert.equal(items.filter(i => i.unsorted).length, 212 - 68);
  const ranked = rankByEngagement([mk(1, 'x', 5000), mk(2, 'x', 10), mk(3, 'threads', 40), mk(4, 'threads', 2)]);
  assert.deepEqual(ranked.slice(0, 2).map(p => p.id).sort(), ['threads:3', 'x:1']);
});

test('15-minute window: home feeds stay blocked, other pages allowed', async () => {
  const { isFeedHome } = await import('../extension/lib/sites.js');
  for (const u of ['https://x.com/home', 'https://x.com/', 'https://twitter.com/home?x=1', 'https://www.threads.com/', 'https://threads.net/?a=b', 'https://www.threads.com/following']) assert.ok(isFeedHome(u), u);
  for (const u of ['https://x.com/notifications', 'https://www.threads.com/activity', 'https://x.com/someone/status/1', 'https://x.com/homer', 'https://www.threads.com/@a/post/B']) assert.ok(!isFeedHome(u), u);
});

test('15-minute window: running, paused, used up, then 6 hours later', async () => {
  const { unblockState, unblockOpen, UNBLOCK_MS, UNBLOCK_GAP_MS } = await import('../extension/lib/store.js');
  const t = 1_000_000_000;
  assert.equal(unblockState({}, t).status, 'ready');
  const running = unblockState({ usedMs: 0, runningSince: t - 60000 }, t);
  assert.deepEqual([running.status, running.leftMs], ['running', UNBLOCK_MS - 60000]);
  const paused = unblockState({ usedMs: 5 * 60000, runningSince: null }, t);
  assert.deepEqual([paused.status, paused.leftMs, unblockOpen(paused)], ['paused', 10 * 60000, true]);
  const away = unblockState({ usedMs: 5 * 60000, runningSince: null, autoPaused: true }, t);
  assert.deepEqual([away.status, away.leftMs, unblockOpen(away)], ['away', 10 * 60000, true]);
  assert.equal(unblockState({ usedMs: 0, runningSince: null, autoPaused: true }, t).status, 'away');
  assert.equal(unblockState({ usedMs: 10 * 60000, runningSince: t - 5 * 60000 }, t).status, 'expired');
  const gap = { usedMs: UNBLOCK_MS, runningSince: null, cooldownUntil: t + UNBLOCK_GAP_MS };
  assert.equal(unblockState(gap, t + 1000).status, 'cooldown');
  assert.ok(!unblockOpen(unblockState(gap, t + 1000)));
  const later = unblockState(gap, t + UNBLOCK_GAP_MS + 1);
  assert.deepEqual([later.status, later.leftMs, later.fresh], ['ready', UNBLOCK_MS, true]);
});

test('Auto moves to another model when one is busy; a chosen model never switches', async () => {
  const { curate } = await import('../extension/lib/gemini.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push(String(url).replace(/^.*\/v1beta\//, ''));
    const json = (status, body) => ({ ok: status < 400, status, statusText: '', json: async () => body });
    if (/models\?/.test(url)) return json(200, { models: ['gemini-9-flash', 'gemini-9-flash-lite', 'gemini-8-flash', 'gemini-9-flash-image'].map(n => ({ name: `models/${n}`, supportedGenerationMethods: ['generateContent'] })) });
    if (/gemini-9-flash:/.test(url)) return json(503, { error: { message: 'overloaded' } });
    const groups = [{ category: 'Opinion', score: 9, lead: 'p1', similar: [] }];
    return json(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ groups }) }] } }] });
  };
  try {
    const posts = [{ id: 'a', platform: 'x', text: 'hi', metrics: {}, author: {}, media: [] }];
    const retries = [];
    const r = await curate(posts, { apiKey: 'k', model: 'auto' }, { prefer: 'gemini-9-flash', onRetry: m => retries.push(m) });
    assert.equal(r.model, 'gemini-8-flash');
    assert.equal(r.items.length, 1);
    assert.equal(retries.length, 1);
    assert.deepEqual(calls, ['models/gemini-9-flash:generateContent', 'models?pageSize=200', 'models/gemini-8-flash:generateContent']);
    calls.length = 0;
    await assert.rejects(curate(posts, { apiKey: 'k', model: 'gemini-9-flash' }), /overloaded|busy/);
    assert.deepEqual(calls, ['models/gemini-9-flash:generateContent']);
    calls.length = 0;
    const auto = await curate(posts, { apiKey: 'k', model: 'auto' }, { avoid: ['gemini-9-flash'] });
    assert.equal(auto.model, 'gemini-8-flash');
    assert.deepEqual(calls, ['models?pageSize=200', 'models/gemini-8-flash:generateContent']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a display name or Auto picks a real model id, and a 400 model error switches', async () => {
  const { curate } = await import('../extension/lib/gemini.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    calls.push(String(url).replace(/^.*\/v1beta\//, ''));
    const json = (status, body) => ({ ok: status < 400, status, statusText: '', json: async () => body });
    if (/models\?/.test(url)) return json(200, { models: ['gemini-9-flash', 'gemini-9-flash-lite'].map(n => ({ name: `models/${n}`, displayName: n, supportedGenerationMethods: ['generateContent'] })) });
    if (/gemini-9-flash:/.test(url)) return json(400, { error: { message: '* GenerateContentRequest.model: unexpected model name format' } });
    return json(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ groups: [{ category: 'Tech', score: 5, lead: 'p1', similar: [] }] }) }] } }] });
  };
  try {
    const posts = [{ id: 'a', platform: 'x', text: 'hi', metrics: {}, author: {}, media: [] }];
    const r = await curate(posts, { apiKey: 'k', model: 'Gemini Decision 1' });
    assert.equal(r.model, 'gemini-9-flash-lite');
    assert.deepEqual(calls, ['models?pageSize=200', 'models/gemini-9-flash:generateContent', 'models/gemini-9-flash-lite:generateContent']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('uninstall quiz: whole answers, × or ÷ in every question, math order respected', async () => {
  const { makeQuestion, solve } = await import('../extension/lib/quiz.js');
  assert.equal(solve(13, '+', 10, '×', 2), 33);
  assert.equal(solve(20, '÷', 4, '−', 3), 2);
  assert.ok(Number.isNaN(solve(7, '÷', 2, '+', 1)));
  for (let i = 0; i < 2000; i++) {
    const q = makeQuestion();
    assert.match(q.text, /[×÷]/);
    const js = Function(`return ${q.text.replace(/−/g, '-').replace(/×/g, '*').replace(/÷/g, '/')}`)();
    assert.equal(js, q.answer, q.text);
    assert.ok(Number.isInteger(q.answer) && q.answer >= 0 && q.answer <= 300, q.text);
  }
});

test('thread position: Threads self-threads and X self-conversations get index/total', () => {
  const t = parseThreads(JSON.stringify({ node: { thread_items: [
    { post: thread('T1', 'kim', 'part one') }, { post: thread('T2', 'kim', 'part two') }, { post: thread('T3', 'kim', 'part three') },
  ] } }));
  assert.deepEqual(t.map(p => p.thread), [{ index: 1, total: 3 }, { index: 2, total: 3 }, { index: 3, total: 3 }]);
  const mixed = parseThreads(JSON.stringify({ node: { thread_items: [{ post: thread('M1', 'kim', 'a') }, { post: thread('M2', 'lee', 'b') }] } }));
  assert.ok(mixed.every(p => !p.thread));
  const [lone] = parseThreads(JSON.stringify({ node: { thread_items: [{ post: thread('S1', 'f1', 'Link in first comment', {
    text_post_app_info: { self_thread_info: { self_thread_length: 2, post_position_in_self_thread: 1 } },
  }) }] } }));
  assert.deepEqual(lone.thread, { index: 1, total: 2 });
  const x = parseX(JSON.stringify({ entries: [{ entryId: 'home-conversation-9', content: { items: [
    { item: { itemContent: { tweet_results: { result: tweet('8', 'dave', 'one') } } } },
    { item: { itemContent: { tweet_results: { result: tweet('9', 'dave', 'two') } } } },
  ] } }] }));
  assert.deepEqual(x.map(p => p.thread), [{ index: 1, total: 2 }, { index: 2, total: 2 }]);
});

test('X media found outside legacy entities', () => {
  const t = tweet('77', 'zed', 'pic https://t.co/m1', { entities: { urls: [] } });
  delete t.legacy.extended_entities;
  t.media_entities = [
    { url: 'https://t.co/m1', media_info: { __typename: 'ApiImage', original_img_url: 'https://pbs.twimg.com/media/a.jpg' } },
    { media_info: { __typename: 'ApiVideo', preview_image: { original_img_url: 'https://pbs.twimg.com/v.jpg' }, variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/v.mp4', bit_rate: 832000 }] } },
  ];
  const [p] = parseX(JSON.stringify({ x: { tweet_results: { result: t } } }));
  assert.deepEqual(p.media, [
    { url: 'https://pbs.twimg.com/media/a.jpg', video: false, src: null, gif: false },
    { url: 'https://pbs.twimg.com/v.jpg', video: true, src: 'https://video.twimg.com/v.mp4', gif: false },
  ]);
  assert.equal(p.text, 'pic');
});

test('X new shape: details text, created_at_ms, quoted_tweet_results with an Article', () => {
  const q = { rest_id: '200', details: { full_text: 'quoted body', created_at_ms: 1765000000000 },
    core: { user_results: { result: { core: { screen_name: 'koe', name: 'DAN KOE' } } } },
    article: { article_results: { result: { title: 'How to fix', preview_text: 'If you are', cover_media: { media_info: { original_img_url: 'https://pbs.twimg.com/cover.jpg' } } } } } };
  const t = { rest_id: '100', details: { full_text: 'Solo esa frase.', created_at_ms: 1765200000000, lang: 'es' }, counts: { favorite_count: 9 },
    core: { user_results: { result: { core: { screen_name: 'ann', name: 'Ann' } } } }, quoted_tweet_results: { result: q } };
  const [p] = parseX(JSON.stringify({ x: { tweet_results: { result: t } } }));
  assert.equal(p.text, 'Solo esa frase.');
  assert.equal(p.createdAt, 1765200000000);
  assert.equal(p.metrics.likes, 9);
  assert.equal(p.lang, 'es');
  assert.deepEqual(p.media, []);
  assert.equal(p.quoted.author.handle, 'koe');
  assert.equal(p.quoted.createdAt, 1765000000000);
  assert.deepEqual(p.quoted.article, { title: 'How to fix', preview: 'If you are', cover: 'https://pbs.twimg.com/cover.jpg' });
});

test('needsTranslation: X by language code, Threads always asks Gemini', async () => {
  const { needsTranslation } = await import('../extension/lib/gemini.js');
  assert.ok(needsTranslation({ platform: 'x', lang: 'es', text: 'hola' }));
  assert.ok(!needsTranslation({ platform: 'x', lang: 'en', text: 'hi' }));
  assert.ok(!needsTranslation({ platform: 'x', lang: 'in', text: 'hai' }));
  assert.ok(needsTranslation({ platform: 'threads', text: 'こんにちは' }));
});

test('Auto skips retired and rate-limited models and says the quota is used up', async () => {
  const { curate, nextQuotaReset } = await import('../extension/lib/gemini.js');
  const realFetch = globalThis.fetch;
  const calls = [];
  let quota = new Set();
  globalThis.fetch = async url => {
    calls.push(String(url).replace(/^.*\/v1beta\/(models\/)?/, '').replace(/:generateContent$/, ''));
    const json = (status, body) => ({ ok: status < 400, status, statusText: '', json: async () => body });
    if (/models\?/.test(url)) return json(200, { models: ['gemini-9-flash', 'gemini-8-flash', 'gemini-2.5-flash', 'gemini-9-flash-lite'].map(n => ({ name: `models/${n}`, supportedGenerationMethods: ['generateContent'] })) });
    if (/gemini-2\.5-flash:/.test(url)) return json(404, { error: { message: 'no longer available to new users' } });
    if ([...quota].some(m => url.includes(`/${m}:`))) return json(429, { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } });
    if (/gemini-9-flash-lite:/.test(url)) return json(503, { error: { message: 'high demand' } });
    return json(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ groups: [{ category: 'Tech', score: 5, lead: 'p1', similar: [] }] }) }] } }] });
  };
  try {
    const posts = [{ id: 'a', platform: 'x', text: 'hi', metrics: {}, author: {}, media: [] }];
    const gone = [];
    const limited = [];
    quota = new Set(['gemini-9-flash', 'gemini-8-flash']);
    await assert.rejects(curate(posts, { apiKey: 'k', model: 'auto' }, { onGone: m => gone.push(m), onLimited: m => limited.push(m) }), e => e.status === 429 && /quota is used up/.test(e.message));
    assert.deepEqual(gone, ['gemini-2.5-flash']);
    assert.deepEqual(limited, ['gemini-9-flash', 'gemini-8-flash']);
    calls.length = 0;
    quota = new Set();
    const until = Date.now() + 60000;
    const r = await curate(posts, { apiKey: 'k', model: 'auto' }, { avoid: ['gemini-2.5-flash'], limited: { 'gemini-9-flash': until }, prefer: 'gemini-9-flash' });
    assert.equal(r.model, 'gemini-8-flash');
    assert.deepEqual(calls, ['models?pageSize=200', 'gemini-8-flash']);
    calls.length = 0;
    await assert.rejects(curate(posts, { apiKey: 'k', model: 'auto' }, { avoid: ['gemini-2.5-flash'], limited: { 'gemini-9-flash': until, 'gemini-8-flash': until, 'gemini-9-flash-lite': until } }), /quota is used up/);
    assert.deepEqual(calls, ['models?pageSize=200']);
    const reset = nextQuotaReset(Date.UTC(2026, 11, 10, 9, 30));
    assert.equal(reset, Date.UTC(2026, 11, 11, 8, 0));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('contentKey matches the same post under a new id, not short or different posts', async () => {
  const { contentKey } = await import('../extension/lib/parse.js');
  const a = { platform: 'x', text: 'Breaking: the new phone launches next week with a bigger battery https://t.co/abc', media: [] };
  const b = { platform: 'x', text: 'breaking — The new phone launches next week, with a bigger battery! https://t.co/xyz', media: [] };
  assert.equal(contentKey(a), contentKey(b));
  assert.notEqual(contentKey(a), contentKey({ ...a, platform: 'threads' }));
  assert.equal(contentKey({ platform: 'x', text: 'gm', media: [] }), null);
  const v = { platform: 'x', text: 'lol', media: [{ url: 'https://pbs.twimg.com/media/ABC.jpg?name=small' }] };
  assert.equal(contentKey(v), contentKey({ ...v, text: 'wow', media: [{ url: 'https://pbs.twimg.com/media/ABC.jpg' }] }));
  assert.notEqual(contentKey(a), contentKey({ ...a, text: 'Something else entirely, about a different topic today' }));
});

test('image fingerprints match near-identical pictures and ignore blank ones', async () => {
  const { dHash, hamming, usableHash, sameImage, hashUrl } = await import('../extension/lib/dedupe.js');
  const img = Array.from({ length: 72 }, (_, i) => (i * 37) % 255);
  const brighter = img.map(v => Math.min(255, v + 3));
  const other = Array.from({ length: 72 }, (_, i) => (i * 91 + 13) % 251);
  const a = dHash(img);
  assert.equal(a.length, 16);
  assert.ok(usableHash(a));
  assert.ok(sameImage(a, dHash(brighter)));
  assert.ok(!sameImage(a, dHash(other)));
  assert.equal(hamming(a, a), 0);
  assert.ok(!usableHash(dHash(new Array(72).fill(200))));
  assert.equal(hashUrl({ media: [{ url: 'https://pbs.twimg.com/media/AbC.jpg?name=large' }] }), 'https://pbs.twimg.com/media/AbC.jpg?name=small');
  assert.equal(hashUrl({ media: [{ url: 'https://cdn.example/big.jpg', thumb: 'https://cdn.example/small.jpg' }] }), 'https://cdn.example/small.jpg');
  assert.equal(hashUrl({ media: [] }), null);
});

test('Gemini gets earlier stories and can mark a group old', async () => {
  const { buildRequest, toDigestItems } = await import('../extension/lib/gemini.js');
  const posts = [{ id: 'a', platform: 'x', text: 'hi', metrics: { likes: 0, reposts: 0, replies: 0, views: 0 }, author: {}, media: [] }];
  const plain = buildRequest(posts, 'gemini-9-flash');
  assert.ok(Array.isArray(JSON.parse(plain.contents[0].parts[0].text)));
  assert.doesNotMatch(plain.systemInstruction.parts[0].text, /old:/);
  const withRead = buildRequest(posts, 'gemini-9-flash', ['Phone launch next week']);
  assert.deepEqual(JSON.parse(withRead.contents[0].parts[0].text).read, ['Phone launch next week']);
  assert.match(withRead.systemInstruction.parts[0].text, /old: true only when/);
  const items = toDigestItems([{ category: 'Tech', score: 5, lead: 'p1', similar: [], old: true }], posts);
  assert.equal(items[0].old, true);
  assert.equal(toDigestItems([{ category: 'Tech', score: 5, lead: 'p1', similar: [], old: false }], posts)[0].old, undefined);
});

test('isNewer compares versions by number', () => {
  assert.equal(isNewer('0.3.0', '0.2.0'), true);
  assert.equal(isNewer('0.10.0', '0.9.0'), true);
  assert.equal(isNewer('0.2.1', '0.2'), true);
  assert.equal(isNewer('0.2.0', '0.2.0'), false);
  assert.equal(isNewer('0.2', '0.2.0'), false);
  assert.equal(isNewer('0.1.9', '0.2.0'), false);
  assert.equal(isNewer(undefined, '0.2.0'), false);
  assert.equal(isNewer('abc', '0.2.0'), false);
});

test('usageTitle', () => {
  const site = { id: 'a', domain: 'youtube.com', limitMinutes: 60 };
  assert.equal(usageTitle(site, 38 * 60, 'S'), 'S\nYoutube\n38m / 1h\n[▓▓▓▓▓▓▓▓░░░░]');
  assert.equal(usageTitle(site, 90 * 60, 'S'), 'S\nYoutube\n1h / 1h\n[▓▓▓▓▓▓▓▓▓▓▓▓]');
  assert.equal(usageTitle(null, 0, 'S'), 'S');
});

test('platform lookup by host', async () => {
  const { platformForHost, platformLabel, AUTH_COOKIES } = await import('../extension/lib/platforms.js');
  assert.equal(platformForHost('x.com'), 'x');
  assert.equal(platformForHost('mobile.twitter.com'), 'x');
  assert.equal(platformForHost('www.threads.com'), 'threads');
  assert.equal(platformForHost('threads.net'), 'threads');
  assert.equal(platformForHost('youtube.com'), null);
  assert.equal(platformLabel('threads'), 'Threads');
  assert.deepEqual(AUTH_COOKIES, ['auth_token', 'sessionid']);
});

test('postKey matches parsed post ids', () => {
  assert.equal(postKey('https://x.com/someone/status/123456'), 'x:123456');
  assert.equal(postKey('https://twitter.com/someone/status/123456/photo/1'), 'x:123456');
  assert.equal(postKey('https://x.com/i/web/status/987'), 'x:987');
  assert.equal(postKey('https://www.threads.com/@someone/post/AbC_12-x'), 'threads:AbC_12-x');
  assert.equal(postKey('https://threads.net/@someone/post/AbC?xmt=1'), 'threads:AbC');
  assert.equal(postKey('https://x.com/home'), null);
  assert.equal(postKey('https://www.threads.com/@someone'), null);
});
