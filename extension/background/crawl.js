import { hostOf } from '../lib/sites.js';
import { PLATFORMS, PLATFORM_IDS, platformLabel, platformForHost } from '../lib/platforms.js';
import { MAX_RUNS, getSettings, getUsage, saveUsage } from '../lib/store.js';
import { parsePayload, mediaKeyPaths, contentKey } from '../lib/parse.js';
import { HASH_W, HASH_H, dHash, usableHash, sameImage, hashUrl } from '../lib/dedupe.js';
import { run, ALARMS, getSession, withKeepAlive, setCrawlState } from './common.js';
import { note, startRunLog } from './runlog.js';
import { activeLoginTabs, refreshFeedRules } from './access.js';
import { rollover } from './limits.js';
import { summarize } from './summarize.js';

const STALL_MS = 20000;
const PLATFORM_MAX_MS = 4 * 60000;
const MIN_POSTS = 10;
const READ_KEEP = 400;
const SEEN_SEND = 200;
const HASH_WORKERS = 6;
const STATE_WRITE_MS = 700;
const CRAWL_WINDOW = { width: 520, height: 860 };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const perPlatform = value => Object.fromEntries(PLATFORM_IDS.map(p => [p, value]));
const fromCrawler = (crawl, sender) => Boolean(crawl) && sender.tab?.id === crawl.tabId;

function newCrawl(settings, readIds, readKeys, lastPosts) {
  return {
    readBefore: new Set([...readIds, ...lastPosts.map(p => p.id)]),
    keysBefore: new Set([...readKeys, ...lastPosts.map(contentKey).filter(Boolean)]),
    keys: new Set(),
    posts: new Map(),
    counts: perPlatform(0),
    repeats: perPlatform(0),
    target: settings.postsPerPlatform,
    platform: null,
    platformDone: false,
    windowId: null,
    tabId: null,
    visible: false,
    cancelled: false,
    windowClosed: false,
    lastNew: 0,
    lastWrite: 0,
    xSeen: 0,
    xMedia: 0,
    xMediaNoted: false,
  };
}

const liveState = crawl => ({ status: 'crawling', platform: crawl.platform, counts: crawl.counts, target: crawl.target, visible: crawl.visible });

// startCrawl — opens a minimized popup window, scrolls X then Threads, collects posts
export async function startCrawl() {
  if (run.crawl || run.busy) throw new Error('Already running.');
  const settings = await getSettings();
  if (!settings.apiKey) throw new Error('Add your Gemini API key in Settings first.');
  const usage = await rollover();
  if (usage.runs >= MAX_RUNS) throw new Error('No runs left today.');
  chrome.alarms.clear(ALARMS.autoRetry);
  const { readIds = [], readKeys = [], rawPosts } = await chrome.storage.local.get(['readIds', 'readKeys', 'rawPosts']);
  const crawl = newCrawl(settings, readIds, readKeys, rawPosts?.posts || []);
  run.crawl = crawl;
  run.busy = true;
  await startRunLog(settings);
  withKeepAlive(() => runCrawl(crawl))
    .catch(e => setCrawlState({ status: 'error', stage: 'crawl', message: e.message }))
    .finally(() => {
      run.crawl = null;
      run.busy = false;
    });
}

export function cancelCrawl() {
  if (run.crawl) run.crawl.cancelled = true;
}

async function openCrawlWindow(crawl) {
  const win = await chrome.windows.create({ url: 'about:blank', type: 'popup', focused: false, ...CRAWL_WINDOW });
  for (let i = 0; i < 4; i++) {
    await chrome.windows.update(win.id, { state: 'minimized' }).catch(() => {});
    if ((await chrome.windows.get(win.id).catch(() => ({}))).state === 'minimized') break;
    await sleep(300);
  }
  note(`Crawler window ${(await chrome.windows.get(win.id).catch(() => ({}))).state || 'unknown'}`);
  crawl.windowId = win.id;
  crawl.tabId = win.tabs[0].id;
  await chrome.tabs.update(crawl.tabId, { muted: true }).catch(() => {});
  await chrome.storage.session.set({ crawlTab: crawl.tabId, crawlWindow: win.id });
  await refreshFeedRules();
}

export async function endCrawlWindow() {
  const { crawlWindow } = await getSession();
  if (crawlWindow != null) await chrome.windows.remove(crawlWindow).catch(() => {});
  await chrome.storage.session.set({ crawlTab: null, crawlWindow: null });
  await refreshFeedRules();
}

async function runCrawl(crawl) {
  try {
    await setCrawlState({ status: 'crawling', platform: PLATFORM_IDS[0], counts: crawl.counts, target: crawl.target });
    await openCrawlWindow(crawl);
    for (const id of PLATFORM_IDS) {
      if (crawl.cancelled || crawl.windowClosed) break;
      await crawlPlatform(crawl, id);
    }
  } catch (e) {
    await endCrawlWindow();
    return setCrawlState({ status: 'error', stage: 'crawl', message: e.message });
  }
  await endCrawlWindow();
  if (crawl.cancelled) {
    note('Cancelled');
    return setCrawlState({ status: 'idle' });
  }
  note(`Crawl finished: X ${crawl.counts.x}, Threads ${crawl.counts.threads}`);
  const { posts, hashes } = await dropMediaRepeats([...crawl.posts.values()]);
  for (const p of PLATFORM_IDS) crawl.counts[p] = posts.filter(post => post.platform === p).length;
  if (posts.length < MIN_POSTS) {
    return setCrawlState({
      status: 'error',
      stage: 'crawl',
      message: `Only ${posts.length} posts could be read. Make sure you're signed in to X and Threads (Settings → Sign in) and try again. This didn't use up a run.`,
    });
  }
  const usage = await getUsage();
  usage.runs += 1;
  await saveUsage(usage);
  await rememberRead(posts, hashes, crawl.counts);
  await summarize();
}

async function rememberRead(posts, hashes, counts) {
  const { readIds = [], readKeys = [], readHashes = [] } = await chrome.storage.local.get(['readIds', 'readKeys', 'readHashes']);
  const keep = list => [...new Set(list)].slice(0, READ_KEEP);
  await chrome.storage.local.set({
    readHashes: keep([...hashes, ...readHashes]),
    rawPosts: { posts, counts: { ...counts }, crawledAt: Date.now() },
    readIds: keep([...posts.map(p => p.id), ...readIds]),
    readKeys: keep([...posts.map(contentKey).filter(Boolean), ...readKeys]),
  });
}

function stopReason(crawl, id, started) {
  const now = Date.now();
  if (crawl.counts[id] >= crawl.target) return 'reached target';
  if (now - crawl.lastNew > STALL_MS) return `no new posts for ${STALL_MS / 1000}s`;
  if (now - started > PLATFORM_MAX_MS) return 'time limit';
  if (crawl.platformDone) return 'site has no more posts';
  if (crawl.cancelled) return 'cancelled';
  if (crawl.windowClosed) return 'window closed';
  return null;
}

async function crawlPlatform(crawl, id) {
  const label = platformLabel(id);
  crawl.platform = id;
  crawl.platformDone = false;
  crawl.lastNew = Date.now();
  if (crawl.visible) {
    crawl.visible = false;
    await chrome.windows.update(crawl.windowId, { state: 'minimized' }).catch(() => {});
  }
  const started = Date.now();
  setCrawlState(liveState(crawl));
  note(`${label}: opening feed`);
  return new Promise(resolve => {
    const timer = setInterval(() => {
      const reason = stopReason(crawl, id, started);
      if (!reason) return;
      clearInterval(timer);
      note(`${label}: stopped (${reason}) with ${crawl.counts[id]} posts${id === 'x' ? `, ${crawl.xMedia} with media` : ''}`);
      chrome.tabs.sendMessage(crawl.tabId, { type: 'crawler:stop' }).catch(() => {});
      crawl.platform = null;
      resolve();
    }, 1000);
    chrome.tabs.update(crawl.tabId, { url: PLATFORMS[id].home }).catch(() => { crawl.windowClosed = true; });
  });
}

async function showCrawlWindow(crawl, reason) {
  if (crawl.visible) return;
  note(`${platformLabel(crawl.platform)}: background loading failed (${reason}), showing window and scrolling`);
  crawl.visible = true;
  crawl.lastNew = Date.now();
  await chrome.windows.update(crawl.windowId, { state: 'normal' }).catch(() => {});
  await chrome.windows.update(crawl.windowId, { ...CRAWL_WINDOW, focused: true }).catch(() => {});
  chrome.tabs.sendMessage(crawl.tabId, { type: 'crawler:scroll' }).catch(() => {});
  setCrawlState(liveState(crawl));
}

async function hideCrawlWindow(crawl) {
  if (!crawl.visible) return;
  crawl.visible = false;
  await chrome.windows.update(crawl.windowId, { state: 'minimized' }).catch(() => {});
  note(`${platformLabel(crawl.platform)}: window minimized again`);
  setCrawlState(liveState(crawl));
}

function noteXMedia(crawl, parsed, body) {
  crawl.xSeen += parsed.length;
  crawl.xMedia += parsed.filter(p => p.media.length).length;
  if (crawl.xMedia || crawl.xSeen < 20 || crawl.xMediaNoted) return;
  crawl.xMediaNoted = true;
  note(`X: no media found in ${crawl.xSeen} posts; media keys: ${mediaKeyPaths(body).join(', ') || 'none'}`);
}

// handlePayload — new posts from the crawler tab; skips posts read in earlier runs and copies
function handlePayload(crawl, body, url) {
  const platform = platformForHost(hostOf(url));
  if (platform !== crawl.platform) return;
  const parsed = parsePayload(platform, body);
  if (platform === 'x' && parsed.length) noteXMedia(crawl, parsed, body);
  let added = 0;
  let repeats = 0;
  let copies = 0;
  for (const post of parsed) {
    const key = contentKey(post);
    if (crawl.readBefore.has(post.id) || (key && crawl.keysBefore.has(key))) {
      repeats += 1;
      continue;
    }
    const seen = crawl.posts.get(post.id);
    if (seen) {
      if (post.thread && !seen.thread) seen.thread = post.thread;
      continue;
    }
    if (key && crawl.keys.has(key)) {
      copies += 1;
      continue;
    }
    if (key) crawl.keys.add(key);
    crawl.posts.set(post.id, post);
    crawl.counts[platform] += 1;
    added += 1;
  }
  crawl.repeats[platform] += repeats;
  const label = platformLabel(platform);
  const skipped = (repeats ? `, skipped ${repeats} read in an earlier run` : '') + (copies ? `, ${copies} copies of posts already read` : '');
  if (!added) {
    if (repeats || copies) note(`${label}: no new posts${skipped}`);
    return;
  }
  note(`${label}: +${added} posts (${crawl.counts[platform]})${skipped}`);
  crawl.lastNew = Date.now();
  if (Date.now() - crawl.lastWrite > STATE_WRITE_MS) {
    crawl.lastWrite = Date.now();
    setCrawlState(liveState(crawl));
  }
}

// handleRelay — messages from content/relay.js
export async function handleRelay(msg, sender) {
  const crawl = run.crawl;
  if (msg.type === 'relay:hello') {
    const s = await getSession();
    const id = sender.tab?.id;
    if (crawl && id === s.crawlTab) {
      const seen = [...crawl.readBefore].filter(k => k.startsWith('x:')).slice(0, SEEN_SEND).map(k => k.slice(2));
      return { role: 'crawler', seen };
    }
    return { role: s.viewerTabs.includes(id) ? 'viewer' : activeLoginTabs(s).includes(id) ? 'login' : 'none' };
  }
  if (!fromCrawler(crawl, sender)) return;
  const active = Boolean(crawl.platform);
  switch (msg.type) {
    case 'relay:payload': if (active) handlePayload(crawl, msg.body, sender.url || sender.tab.url); return;
    case 'relay:need-visible': return showCrawlWindow(crawl, msg.reason);
    case 'relay:note': if (active) note(`${platformLabel(crawl.platform)}: ${String(msg.text).slice(0, 500)}`); return;
    case 'relay:alive': if (active) crawl.lastNew = Date.now(); return;
    case 'relay:resumed': return hideCrawlWindow(crawl);
    case 'relay:done': crawl.platformDone = true; return;
  }
}

export function onWindowRemoved(windowId) {
  if (run.crawl && windowId === run.crawl.windowId) run.crawl.windowClosed = true;
}

// imageHash — fingerprint of a small copy of the image; null when it can't be loaded
async function imageHash(url) {
  try {
    const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const bmp = await createImageBitmap(await res.blob(), { resizeWidth: HASH_W, resizeHeight: HASH_H, resizeQuality: 'high' });
    const ctx = new OffscreenCanvas(HASH_W, HASH_H).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const d = ctx.getImageData(0, 0, HASH_W, HASH_H).data;
    const gray = [];
    for (let i = 0; i < d.length; i += 4) gray.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    const h = dHash(gray);
    return usableHash(h) ? h : null;
  } catch {
    return null;
  }
}

// dropMediaRepeats — same picture or video frame as an earlier post, from any account, this run or before
async function dropMediaRepeats(posts) {
  const { readHashes = [] } = await chrome.storage.local.get('readHashes');
  const todo = posts.filter(p => hashUrl(p));
  let next = 0;
  await Promise.all(Array.from({ length: HASH_WORKERS }, async () => {
    while (next < todo.length) {
      const p = todo[next++];
      p.mediaHash = await imageHash(hashUrl(p));
    }
  }));
  const kept = [];
  const hashes = [];
  let before = 0;
  let copies = 0;
  for (const p of posts) {
    const h = p.mediaHash;
    if (h && readHashes.some(r => sameImage(h, r))) { before += 1; continue; }
    if (h && hashes.some(r => sameImage(h, r))) { copies += 1; continue; }
    if (h) hashes.push(h);
    kept.push(p);
  }
  note(`Images: checked ${todo.filter(p => p.mediaHash).length} of ${todo.length}; skipped ${before} seen in an earlier run, ${copies} repeated in this run`);
  return { posts: kept, hashes };
}
