import { dayKey, nextReset, fmtClock, usageTitle } from './lib/time.js';
import { FEED_DOMAINS, hostOf, hostMatches, isFeedHost, isFeedHome, isViewerAllowed, siteForHost } from './lib/sites.js';
import { MAX_RUNS, UNBLOCK_MS, UNBLOCK_GAP_MS, CACHE_KEYS, getSettings, saveSettings, getUsage, saveUsage, getUnblock, unblockState, unblockOpen } from './lib/store.js';
import { applyFeedRules, applySiteRules, blockedUrl } from './lib/rules.js';
import { parsePayload, mediaKeyPaths, contentKey } from './lib/parse.js';
import { curate, translatePosts, LIMIT_COOLDOWN_MS } from './lib/gemini.js';
import { HASH_W, HASH_H, dHash, usableHash, sameImage, hashUrl } from './lib/dedupe.js';
import { REMOTE_MANIFEST, UPDATE_EVERY_MS, isNewer } from './lib/update.js';

const NATIVE_HOST = 'com.socmedblocker.helper';
const PLATFORMS = [
  { id: 'x', url: 'https://x.com/home' },
  { id: 'threads', url: 'https://www.threads.com/' },
];
const LOGIN_URLS = { x: 'https://x.com/i/flow/login', threads: 'https://www.threads.com/login' };
const AUTH = {
  x: { domains: ['x.com', 'twitter.com'], name: 'auth_token' },
  threads: { domains: ['threads.com', 'threads.net'], name: 'sessionid' },
};
const LOGIN_WINDOW_MS = 10 * 60000;
const FEED_MATCHES = FEED_DOMAINS.map(d => `*://*.${d}/*`);
const STALL_MS = 20000;
const PLATFORM_MAX_MS = 4 * 60000;
const MIN_POSTS = 10;
const READ_KEEP = 400;
const SEEN_SEND = 200;
const STORIES_KEEP = 150;
const STORIES_SEND = 80;
const TICK_CAP_S = 45;
const RETRY_WAIT_MS = 60000;
const MAX_AUTO_RETRIES = 15;

let crawl = null;
const shownTitles = new Map();
let busy = false;
let noteChain = Promise.resolve();
let aiAbort = null;
const LABEL = { x: 'X', threads: 'Threads' };

// note — appends a line to the Last run details report
function note(text) {
  const at = Date.now();
  noteChain = noteChain.then(async () => {
    const { lastRun } = await chrome.storage.local.get('lastRun');
    const run = lastRun || { startedAt: at, lines: [] };
    run.lines.push(`+${((at - run.startedAt) / 1000).toFixed(1)}s ${text}`);
    await chrome.storage.local.set({ lastRun: run });
  }).catch(() => {});
  return noteChain;
}

async function startRunLog(settings) {
  const { version } = chrome.runtime.getManifest();
  await chrome.storage.local.set({ lastRun: { startedAt: Date.now(), lines: [] } });
  note(`Socmed Snip & Block ${version}, ${navigator.userAgent.match(/(Chrome|Brave)\/[\d.]+/)?.[0] || ''}; read ${settings.postsPerPlatform}/site, model ${settings.model}`);
}

const session = () => chrome.storage.session.get({ crawlTab: null, crawlWindow: null, viewerTabs: [], loginTabs: {}, lastTick: 0 });
const windowOpen = async () => unblockOpen(unblockState(await getUnblock()));

async function refreshFeedRules() {
  const s = await session();
  await applyFeedRules({ crawlTab: s.crawlTab, viewerTabs: s.viewerTabs, loginTabs: activeLoginTabs(s), open: await windowOpen() });
}

const setCrawlState = state => {
  if (busy && (state.doneAt || (state.status === 'error' && !state.retryAt))) notifyRun(state);
  return chrome.storage.local.set({ crawlState: { ...state, updatedAt: Date.now() } });
};

// notifyRun — system notification when a run finishes or fails
async function notifyRun(state) {
  const done = state.status !== 'error';
  await chrome.notifications.clear('run').catch(() => {});
  chrome.notifications.create('run', {
    type: 'basic',
    iconUrl: 'icons/128.png',
    title: done ? 'Your feed is ready' : 'Run didn\'t finish',
    message: done ? `${state.topics} topics from ${state.total} posts.` : state.message || 'Something went wrong.',
  }).catch(() => {});
}

function withKeepAlive(fn) {
  const t = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  return Promise.resolve().then(fn).finally(() => clearInterval(t));
}

// rollover — daily reset at 3am
async function rollover() {
  const usage = await getUsage();
  const today = dayKey();
  if (usage.day === today) return usage;
  const settings = await getSettings();
  settings.sites = settings.sites
    .filter(s => !s.pendingRemove)
    .map(s => (s.pendingLimit != null ? { ...s, limitMinutes: s.pendingLimit, pendingLimit: null } : s));
  await saveSettings(settings);
  const fresh = { day: today, seconds: {}, runs: 0 };
  await saveUsage(fresh);
  await syncSiteRules();
  scheduleReset();
  return fresh;
}

function scheduleReset() {
  chrome.alarms.create('reset', { when: nextReset() + 1000 });
}

async function syncSiteRules() {
  const [settings, usage] = await Promise.all([getSettings(), getUsage()]);
  const over = settings.sites.filter(s => (usage.seconds[s.id] || 0) >= s.limitMinutes * 60);
  await showUsage(settings, usage);
  await applySiteRules(over);
  if (!over.length) return;
  for (const t of await chrome.tabs.query({})) {
    const site = siteForHost(hostOf(t.url), over);
    if (site) chrome.tabs.update(t.id, { url: blockedUrl(`r=limit&d=${encodeURIComponent(site.domain)}`) }).catch(() => {});
  }
}

// showUsage — per-tab icon hover text for the site in that tab
async function showUsage(settings, usage, tabs) {
  for (const t of tabs ?? await chrome.tabs.query({})) {
    const site = siteForHost(hostOf(t.url), settings.sites);
    const title = usageTitle(site, site ? usage.seconds[site.id] || 0 : 0);
    if (shownTitles.get(t.id) === title) continue;
    shownTitles.set(t.id, title);
    chrome.action.setTitle({ tabId: t.id, title }).catch(() => {});
  }
}

// trackUsage — counts focused+active tab and audible tabs
async function trackUsage() {
  const now = Date.now();
  const { lastTick } = await session();
  await chrome.storage.session.set({ lastTick: now });
  if (!lastTick) return;
  const elapsed = Math.min((now - lastTick) / 1000, TICK_CAP_S);
  const settings = await getSettings();
  if (!settings.sites.length) return;
  const hosts = new Set();
  if ((await chrome.idle.queryState(60)) === 'active') {
    const win = await chrome.windows.getLastFocused().catch(() => null);
    if (win?.focused) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      if (tab) hosts.add(hostOf(tab.url));
    }
  }
  for (const t of await chrome.tabs.query({ audible: true })) hosts.add(hostOf(t.url));
  const hit = new Set();
  for (const h of hosts) {
    const s = siteForHost(h, settings.sites);
    if (s) hit.add(s);
  }
  if (!hit.size) return;
  const usage = await getUsage();
  let crossed = false;
  for (const s of hit) {
    const before = usage.seconds[s.id] || 0;
    usage.seconds[s.id] = before + elapsed;
    if (before < s.limitMinutes * 60 && usage.seconds[s.id] >= s.limitMinutes * 60) crossed = true;
  }
  await saveUsage(usage);
  await showUsage(settings, usage);
  if (crossed) await syncSiteRules();
}

// heartbeat — tells the Mac helper the extension is alive
async function heartbeat(force = false) {
  const settings = await getSettings();
  const block = [...FEED_DOMAINS, ...settings.sites.map(s => s.domain)];
  const allow = [...new Set(settings.sites.flatMap(s => s.exceptions))];
  const lists = { block: block.join('\n'), allow: allow.join('\n') };
  const sig = JSON.stringify(lists);
  const { helperSent } = await chrome.storage.session.get('helperSent');
  let helper = 'ok';
  let helperUninstall = false;
  try {
    const r = await chrome.runtime.sendNativeMessage(NATIVE_HOST, !force && helperSent === sig ? {} : lists);
    helperUninstall = Boolean(r?.uninstall) && r?.v >= 3;
  } catch {
    helper = 'missing';
  }
  await chrome.storage.session.set({ helper, helperUninstall, helperSent: helper === 'ok' ? sig : null });
}

// uninstallCode — one-time code from the helper, valid for 1 hour
async function uninstallCode() {
  const r = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { mint: '1' }).catch(() => null);
  if (!r?.code) throw new Error('The Device Lock helper needs updating. Run the installer once more, then try again.');
  return { code: r.code, expires: r.expires * 1000 };
}

// checkUpdate — once a day, compares the version on GitHub with this one
async function checkUpdate(force = false) {
  const { update } = await chrome.storage.local.get('update');
  if (!force && update?.checkedAt > Date.now() - UPDATE_EVERY_MS) return;
  try {
    const res = await fetch(REMOTE_MANIFEST, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!res.ok) return;
    const { version } = await res.json();
    await chrome.storage.local.set({ update: { latest: version, checkedAt: Date.now() } });
  } catch {}
}

// reloadIfUpdated — the folder on disk has a newer version than the one running
async function reloadIfUpdated() {
  if (crawl || busy) return false;
  const disk = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' }).then(r => r.json()).catch(() => null);
  if (!isNewer(disk?.version, chrome.runtime.getManifest().version)) return false;
  setTimeout(() => chrome.runtime.reload(), 300);
  return true;
}

async function tick() {
  if (await reloadIfUpdated()) return;
  await rollover();
  await expireLoginTabs();
  await checkUnblock();
  await syncUnblockFocus();
  await trackUsage();
  await heartbeat();
}

const activeLoginTabs = s => Object.entries(s.loginTabs)
  .filter(([, v]) => !v.done && v.until > Date.now())
  .map(([id]) => Number(id));

async function guardTab(tabId, url, reason = 'r=feed') {
  const s = await session();
  const login = s.loginTabs[tabId];
  if (login?.done && url.startsWith(blockedUrl('r=feed'))) {
    chrome.tabs.update(tabId, { url: blockedUrl(`r=signedin&p=${login.platform}`) }).catch(() => {});
    return;
  }
  if (!isFeedHost(hostOf(url))) return;
  if (tabId === s.crawlTab) return;
  if (activeLoginTabs(s).includes(tabId)) return;
  if (!isFeedHome(url) && await windowOpen()) return;
  if (s.viewerTabs.includes(tabId) && isViewerAllowed(url)) return;
  const query = login?.done ? `r=signedin&p=${login.platform}` : reason;
  chrome.tabs.update(tabId, { url: blockedUrl(query) }).catch(() => {});
}

async function openViewer(url) {
  if (!isViewerAllowed(url)) throw new Error('That link can\'t be opened.');
  const tab = await chrome.tabs.create({ url: 'about:blank' });
  const s = await session();
  await chrome.storage.session.set({ viewerTabs: [...s.viewerTabs, tab.id] });
  await refreshFeedRules();
  await chrome.tabs.update(tab.id, { url });
}

async function openInCurrentTab(url, windowId) {
  if (!isViewerAllowed(url)) throw new Error('That link can\'t be opened.');
  const [tab] = windowId != null ? await chrome.tabs.query({ active: true, windowId }) : [];
  if (!tab) return openViewer(url);
  const s = await session();
  if (!s.viewerTabs.includes(tab.id)) await chrome.storage.session.set({ viewerTabs: [...s.viewerTabs, tab.id] });
  await refreshFeedRules();
  await chrome.tabs.update(tab.id, { url });
}

let unblockChain = Promise.resolve();
const serialUnblock = fn => (unblockChain = unblockChain.then(fn, fn));

const postKey = url => {
  const m = String(url).match(/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/) || String(url).match(/^https:\/\/(?:www\.)?threads\.(?:com|net)\/@[^/]+\/post\/([A-Za-z0-9_-]+)/);
  return m ? `${/status/.test(m[0]) ? 'x' : 'threads'}:${m[1]}` : null;
};

// poolKeys — ids of posts in the last run, which never count against the timer
async function poolKeys() {
  const { rawPosts, digest } = await chrome.storage.local.get(['rawPosts', 'digest']);
  const keys = new Set((rawPosts?.posts || []).map(p => p.id));
  for (const it of digest?.items || []) for (const p of [it.post, ...(it.similar || [])]) if (p) keys.add(p.id);
  return keys;
}

// viewingFeed — focused active tab or an audible tab is X/Threads, crawler and saved posts excluded
async function viewingFeed() {
  if ((await chrome.idle.queryState(60)) === 'locked') return false;
  const { crawlTab, crawlWindow, viewerTabs } = await session();
  const pool = await poolKeys();
  const isFeed = t => {
    const url = t?.url || t?.pendingUrl || '';
    if (!t || t.id === crawlTab || t.windowId === crawlWindow || !isFeedHost(hostOf(url))) return false;
    if (viewerTabs.includes(t.id) && isViewerAllowed(url)) return false;
    return !pool.has(postKey(url));
  };
  const win = await chrome.windows.getLastFocused().catch(() => null);
  if (win?.focused && win.id !== crawlWindow) {
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    if (isFeed(tab)) return true;
  }
  return (await chrome.tabs.query({ audible: true })).some(isFeed);
}

function pauseUnblock(u, auto) {
  chrome.alarms.clear('unblock-end');
  clearTimeout(unblockTimer);
  unblockTimer = null;
  return { ...u, usedMs: u.usedMs + Date.now() - u.runningSince, runningSince: null, autoPaused: auto };
}

function resumeUnblock(u, leftMs) {
  scheduleUnblockEnd(leftMs);
  return { ...u, runningSince: Date.now(), autoPaused: false };
}

// toggleUnblock — starts, pauses or resumes the 15-minute window; counts only while X/Threads is in view
const toggleUnblock = () => serialUnblock(async () => {
  let u = await getUnblock();
  const st = unblockState(u);
  if (st.status === 'cooldown') throw new Error(`Your next 15 minutes start at ${fmtClock(st.until)}.`);
  if (st.status === 'expired') return endUnblock();
  if (st.fresh) u = { usedMs: 0, runningSince: null, cooldownUntil: 0, autoPaused: false };
  if (st.status === 'running') u = pauseUnblock(u, false);
  else if (st.status === 'away') u = { ...u, autoPaused: false };
  else if (await viewingFeed()) u = resumeUnblock(u, st.leftMs);
  else u = { ...u, autoPaused: true };
  await chrome.storage.local.set({ unblock: u });
  await refreshFeedRules();
});

// syncUnblockFocus — auto-pause when X/Threads leaves view, auto-resume when it's back
const syncUnblockFocus = () => serialUnblock(async () => {
  const u = await getUnblock();
  const st = unblockState(u);
  if (st.status !== 'running' && st.status !== 'away') return;
  const viewing = await viewingFeed();
  if (st.status === 'running' && !viewing) await chrome.storage.local.set({ unblock: pauseUnblock(u, true) });
  else if (st.status === 'away' && viewing) await chrome.storage.local.set({ unblock: resumeUnblock(u, st.leftMs) });
});

let unblockTimer = null;
function scheduleUnblockEnd(ms) {
  chrome.alarms.create('unblock-end', { when: Date.now() + ms });
  clearTimeout(unblockTimer);
  unblockTimer = setTimeout(() => ready.then(checkUnblock), ms + 200);
}

async function checkUnblock() {
  const st = unblockState(await getUnblock());
  if (st.status === 'expired') await endUnblock();
  else if (st.status === 'running' && !unblockTimer) scheduleUnblockEnd(st.leftMs);
}

async function endUnblock() {
  clearTimeout(unblockTimer);
  unblockTimer = null;
  chrome.alarms.clear('unblock-end');
  await chrome.storage.local.set({ unblock: { usedMs: UNBLOCK_MS, runningSince: null, cooldownUntil: Date.now() + UNBLOCK_GAP_MS } });
  await refreshFeedRules();
  for (const t of await chrome.tabs.query({ url: FEED_MATCHES })) guardTab(t.id, t.url, 'r=window-ended');
}

// openLogin — tab may reach any X/Threads page until signed in or LOGIN_WINDOW_MS passes
async function openLogin(platform) {
  if (!AUTH[platform]) throw new Error('Unknown site.');
  if ((await signInStatus())[platform]) return { already: true };
  const tab = await chrome.tabs.create({ url: 'about:blank' });
  const s = await session();
  await chrome.storage.session.set({ loginTabs: { ...s.loginTabs, [tab.id]: { platform, until: Date.now() + LOGIN_WINDOW_MS } } });
  await refreshFeedRules();
  await chrome.tabs.update(tab.id, { url: LOGIN_URLS[platform] });
}

async function finishLogins(platform) {
  const s = await session();
  const ids = Object.entries(s.loginTabs).filter(([, v]) => v.platform === platform && !v.done).map(([id]) => Number(id));
  if (!ids.length) return;
  const loginTabs = { ...s.loginTabs };
  for (const id of ids) loginTabs[id] = { ...loginTabs[id], done: true };
  await chrome.storage.session.set({ loginTabs });
  await refreshFeedRules();
  for (const id of ids) chrome.tabs.update(id, { url: blockedUrl(`r=signedin&p=${platform}`) }).catch(() => {});
}

async function expireLoginTabs() {
  const s = await session();
  const expired = Object.entries(s.loginTabs).filter(([, v]) => !v.done && v.until <= Date.now()).map(([id]) => Number(id));
  if (!expired.length) return;
  const loginTabs = { ...s.loginTabs };
  for (const id of expired) delete loginTabs[id];
  await chrome.storage.session.set({ loginTabs });
  await refreshFeedRules();
  for (const id of expired) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab && isFeedHost(hostOf(tab.url))) chrome.tabs.update(id, { url: blockedUrl('r=feed') }).catch(() => {});
  }
}

const cookieHost = c => c.domain.replace(/^\./, '');

function platformForCookie(c) {
  return Object.keys(AUTH).find(p => AUTH[p].name === c.name && AUTH[p].domains.some(d => hostMatches(cookieHost(c), d))) || null;
}

// signInStatus — checks that the session cookie exists, never reads its value
async function signInStatus() {
  const out = {};
  for (const [p, { domains, name }] of Object.entries(AUTH)) {
    out[p] = false;
    for (const domain of domains) {
      if ((await chrome.cookies.getAll({ domain, name })).length) out[p] = true;
    }
  }
  return out;
}

async function signOut(platform) {
  if (!AUTH[platform]) throw new Error('Unknown site.');
  if (crawl) throw new Error('Wait for the current run to finish.');
  for (const domain of AUTH[platform].domains) {
    for (const c of await chrome.cookies.getAll({ domain })) {
      await chrome.cookies.remove({ url: `https://${cookieHost(c)}${c.path}`, name: c.name, storeId: c.storeId }).catch(() => {});
    }
  }
}

// crawl — opens a popup window, scrolls X then Threads, collects posts
async function startCrawl() {
  if (crawl || busy) throw new Error('Already running.');
  const settings = await getSettings();
  if (!settings.apiKey) throw new Error('Add your Gemini API key in Settings first.');
  const usage = await rollover();
  if (usage.runs >= MAX_RUNS) throw new Error('No runs left today.');
  chrome.alarms.clear('auto-retry');
  const { readIds = [], readKeys = [], rawPosts } = await chrome.storage.local.get(['readIds', 'readKeys', 'rawPosts']);
  const lastPosts = rawPosts?.posts || [];
  crawl = {
    readBefore: new Set([...readIds, ...lastPosts.map(p => p.id)]),
    keysBefore: new Set([...readKeys, ...lastPosts.map(contentKey).filter(Boolean)]),
    keys: new Set(),
    repeats: { x: 0, threads: 0 },
    posts: new Map(),
    counts: { x: 0, threads: 0 },
    target: settings.postsPerPlatform,
    platform: null,
    cancelled: false,
    windowClosed: false,
    lastNew: 0,
    lastWrite: 0,
  };
  busy = true;
  await startRunLog(settings);
  withKeepAlive(runCrawl).catch(e => setCrawlState({ status: 'error', stage: 'crawl', message: e.message })).finally(() => {
    crawl = null;
    busy = false;
  });
}

async function runCrawl() {
  try {
    await setCrawlState({ status: 'crawling', platform: 'x', counts: crawl.counts, target: crawl.target });
    const win = await chrome.windows.create({ url: 'about:blank', type: 'popup', focused: false, width: 520, height: 860 });
    for (let i = 0; i < 4; i++) {
      await chrome.windows.update(win.id, { state: 'minimized' }).catch(() => {});
      if ((await chrome.windows.get(win.id).catch(() => ({}))).state === 'minimized') break;
      await new Promise(r => setTimeout(r, 300));
    }
    note(`Crawler window ${(await chrome.windows.get(win.id).catch(() => ({}))).state || 'unknown'}`);
    crawl.windowId = win.id;
    crawl.tabId = win.tabs[0].id;
    await chrome.tabs.update(crawl.tabId, { muted: true }).catch(() => {});
    await chrome.storage.session.set({ crawlTab: crawl.tabId, crawlWindow: win.id });
    await refreshFeedRules();
    for (const p of PLATFORMS) {
      if (crawl.cancelled || crawl.windowClosed) break;
      await crawlPlatform(p);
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
  for (const p of ['x', 'threads']) crawl.counts[p] = posts.filter(post => post.platform === p).length;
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
  const { readIds = [], readKeys = [], readHashes = [] } = await chrome.storage.local.get(['readIds', 'readKeys', 'readHashes']);
  await chrome.storage.local.set({
    readHashes: [...new Set([...hashes, ...readHashes])].slice(0, READ_KEEP),
    rawPosts: { posts, counts: { ...crawl.counts }, crawledAt: Date.now() },
    readIds: [...new Set([...posts.map(p => p.id), ...readIds])].slice(0, READ_KEEP),
    readKeys: [...new Set([...posts.map(contentKey).filter(Boolean), ...readKeys])].slice(0, READ_KEEP),
  });
  await summarize();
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
  await Promise.all(Array.from({ length: 6 }, async () => {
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

function liveState() {
  return { status: 'crawling', platform: crawl.platform, counts: crawl.counts, target: crawl.target, visible: crawl.visible };
}

async function showCrawlWindow(reason) {
  if (!crawl || crawl.visible) return;
  note(`${LABEL[crawl.platform]}: background loading failed (${reason}), showing window and scrolling`);
  crawl.visible = true;
  crawl.lastNew = Date.now();
  await chrome.windows.update(crawl.windowId, { state: 'normal' }).catch(() => {});
  await chrome.windows.update(crawl.windowId, { width: 520, height: 860, focused: true }).catch(() => {});
  chrome.tabs.sendMessage(crawl.tabId, { type: 'crawler:scroll' }).catch(() => {});
  setCrawlState(liveState());
}

async function crawlPlatform(p) {
  crawl.platform = p.id;
  crawl.platformDone = false;
  crawl.lastNew = Date.now();
  if (crawl.visible) {
    crawl.visible = false;
    await chrome.windows.update(crawl.windowId, { state: 'minimized' }).catch(() => {});
  }
  const started = Date.now();
  setCrawlState(liveState());
  note(`${LABEL[p.id]}: opening feed`);
  return new Promise(resolve => {
    const timer = setInterval(() => {
      const now = Date.now();
      const reason = crawl.counts[p.id] >= crawl.target ? 'reached target'
        : now - crawl.lastNew > STALL_MS ? `no new posts for ${STALL_MS / 1000}s`
        : now - started > PLATFORM_MAX_MS ? 'time limit'
        : crawl.platformDone ? 'site has no more posts'
        : crawl.cancelled ? 'cancelled'
        : crawl.windowClosed ? 'window closed'
        : null;
      if (!reason) return;
      clearInterval(timer);
      note(`${LABEL[p.id]}: stopped (${reason}) with ${crawl.counts[p.id]} posts${p.id === 'x' ? `, ${crawl.xMedia || 0} with media` : ''}`);
      chrome.tabs.sendMessage(crawl.tabId, { type: 'crawler:stop' }).catch(() => {});
      crawl.platform = null;
      resolve();
    }, 1000);
    chrome.tabs.update(crawl.tabId, { url: p.url }).catch(() => { crawl.windowClosed = true; });
  });
}

async function endCrawlWindow() {
  const { crawlWindow } = await session();
  if (crawlWindow != null) await chrome.windows.remove(crawlWindow).catch(() => {});
  await chrome.storage.session.set({ crawlTab: null, crawlWindow: null });
  await refreshFeedRules();
}

function handlePayload(msg, sender) {
  if (!crawl?.platform || sender.tab?.id !== crawl.tabId) return;
  const host = hostOf(sender.url || sender.tab.url);
  const platform = hostMatches(host, 'x.com') || hostMatches(host, 'twitter.com') ? 'x' : 'threads';
  if (platform !== crawl.platform) return;
  let added = 0;
  const parsed = parsePayload(platform, msg.body);
  if (platform === 'x' && parsed.length) {
    crawl.xSeen = (crawl.xSeen || 0) + parsed.length;
    crawl.xMedia = (crawl.xMedia || 0) + parsed.filter(p => p.media.length).length;
    if (!crawl.xMedia && crawl.xSeen >= 20 && !crawl.xMediaNoted) {
      crawl.xMediaNoted = true;
      note(`X: no media found in ${crawl.xSeen} posts; media keys: ${mediaKeyPaths(msg.body).join(', ') || 'none'}`);
    }
  }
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
  const skipped = (repeats ? `, skipped ${repeats} read in an earlier run` : '') + (copies ? `, ${copies} copies of posts already read` : '');
  if (!added) {
    if (repeats || copies) note(`${LABEL[platform]}: no new posts${skipped}`);
    return;
  }
  note(`${LABEL[platform]}: +${added} posts (${crawl.counts[platform]})${skipped}`);
  crawl.lastNew = Date.now();
  if (Date.now() - crawl.lastWrite > 700) {
    crawl.lastWrite = Date.now();
    setCrawlState(liveState());
  }
}

// translateItems — English versions of non-English lead posts; a failure keeps the originals
async function translateItems(items, settings, model, signal) {
  if (!model || !items.length) return;
  const t0 = Date.now();
  try {
    const leads = items.map(it => it.post);
    const map = await translatePosts(leads, settings.apiKey, model, signal);
    for (const p of leads) if (map.has(p.id)) p.translation = map.get(p.id);
    note(`Gemini: translated ${map.size} posts to English in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    note(`Gemini: translation skipped: ${e.message}`);
  }
}

// storyText — what a group is about, short, for Gemini to compare with later runs
const storyText = it => {
  const p = it.post;
  const t = [p.article?.title, p.text, p.quoted?.text].filter(Boolean).join(' — ').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  return t.length >= 15 ? t.slice(0, 140) : null;
};

const retryable = e => e?.status === 429 || e?.status === 0 || e?.status >= 500;

async function summarize(autoTries = 0) {
  const { rawPosts } = await chrome.storage.local.get('rawPosts');
  if (!rawPosts?.posts?.length) throw new Error('No saved posts to summarize.');
  await setCrawlState({ status: 'summarizing', counts: rawPosts.counts });
  try {
    const settings = await getSettings();
    note(`Sending to Gemini, model ${settings.model}`);
    const { goodModel, goneModels = [], limitedModels = {}, readStories = [] } = await chrome.storage.local.get(['goodModel', 'goneModels', 'limitedModels', 'readStories']);
    const read = readStories.slice(0, STORIES_SEND);
    const gone = new Set(goneModels);
    const limited = Object.fromEntries(Object.entries(limitedModels).filter(([, until]) => until > Date.now()));
    const onLimited = m => { limited[m] = Date.now() + LIMIT_COOLDOWN_MS; };
    const abort = new AbortController();
    aiAbort = abort;
    const results = await Promise.all(['x', 'threads'].map(async platform => {
      const posts = rawPosts.posts.filter(p => p.platform === platform);
      if (!posts.length) return { items: [], model: settings.model };
      const t0 = Date.now();
      const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
      try {
        const r = await curate(posts, settings, { signal: abort.signal, prefer: goodModel, avoid: goneModels, onGone: m => gone.add(m), limited, onLimited, read, onRetry: msg => note(`Gemini ${LABEL[platform]}: ${msg}`) });
        note(`Gemini ${LABEL[platform]}: ${posts.length} posts → ${r.items.length} groups (${r.unsorted} left unsorted) in ${secs()}s, model ${r.model}${r.retried ? ', changed thinking setting' : ''}`);
        return r;
      } catch (e) {
        if (!abort.signal.aborted) {
          note(`Gemini ${LABEL[platform]}: failed after ${secs()}s: ${e.detail || e.message}`);
          abort.abort();
        }
        throw e;
      }
    })).finally(async () => {
      if (aiAbort === abort) aiAbort = null;
      if (gone.size > goneModels.length) await chrome.storage.local.set({ goneModels: [...gone] });
      await chrome.storage.local.set({ limitedModels: limited });
    });
    const all = results.flatMap(r => r.items);
    const items = all.filter(it => !it.old);
    const hidden = { x: 0, threads: 0 };
    for (const it of all) if (it.old) hidden[it.post.platform] += 1;
    if (read.length) note(`Gemini: hid stories already read in earlier runs: X ${hidden.x}, Threads ${hidden.threads}`);
    const used = results.find(r => r.items.length)?.model;
    await translateItems(items, settings, used, abort.signal);
    if (used) await chrome.storage.local.set({ goodModel: used });
    await chrome.storage.local.set({
      digest: { createdAt: Date.now(), crawledAt: rawPosts.crawledAt, counts: rawPosts.counts, total: rawPosts.posts.length, items, hidden },
      readStories: [...new Set([...items.map(storyText).filter(Boolean), ...readStories])].slice(0, STORIES_KEEP),
    });
    await setCrawlState({ status: 'idle', doneAt: Date.now(), topics: items.length, total: rawPosts.posts.length });
  } catch (e) {
    const retryAt = retryable(e) && autoTries < MAX_AUTO_RETRIES ? Date.now() + RETRY_WAIT_MS : 0;
    if (retryAt) chrome.alarms.create('auto-retry', { when: retryAt });
    await setCrawlState({ status: 'error', stage: 'ai', message: e.message, retryAt, autoTries });
  }
}

// retrySummary — manual Retry waits out the countdown; the auto-retry alarm counts its tries
async function retrySummary(auto = false) {
  if (crawl || busy) throw new Error('Already running.');
  const { crawlState } = await chrome.storage.local.get('crawlState');
  if (!auto && crawlState?.retryAt > Date.now()) throw new Error('Retrying automatically when the countdown ends.');
  chrome.alarms.clear('auto-retry');
  const tries = auto ? (crawlState?.autoTries || 0) + 1 : 0;
  busy = true;
  withKeepAlive(() => summarize(tries))
    .catch(e => setCrawlState({ status: 'error', stage: 'ai', message: e.message }))
    .finally(() => { busy = false; });
}

async function autoRetry() {
  const { crawlState } = await chrome.storage.local.get('crawlState');
  if (crawlState?.status === 'error' && crawlState.stage === 'ai' && crawlState.retryAt) await retrySummary(true).catch(() => {});
}

async function handle(msg, sender) {
  await ready;
  switch (msg?.type) {
    case 'relay:hello': {
      const s = await session();
      const id = sender.tab?.id;
      if (crawl && id === s.crawlTab) {
        const seen = [...crawl.readBefore].filter(k => k.startsWith('x:')).slice(0, SEEN_SEND).map(k => k.slice(2));
        return { role: 'crawler', seen };
      }
      return { role: s.viewerTabs.includes(id) ? 'viewer' : activeLoginTabs(s).includes(id) ? 'login' : 'none' };
    }
    case 'relay:payload': return handlePayload(msg, sender);
    case 'relay:need-visible':
      if (crawl && sender.tab?.id === crawl.tabId) await showCrawlWindow(msg.reason);
      return;
    case 'relay:note':
      if (crawl?.platform && sender.tab?.id === crawl.tabId) note(`${LABEL[crawl.platform]}: ${String(msg.text).slice(0, 500)}`);
      return;
    case 'relay:alive':
      if (crawl?.platform && sender.tab?.id === crawl.tabId) crawl.lastNew = Date.now();
      return;
    case 'relay:resumed':
      if (crawl?.visible && sender.tab?.id === crawl.tabId) {
        crawl.visible = false;
        await chrome.windows.update(crawl.windowId, { state: 'minimized' }).catch(() => {});
        note(`${LABEL[crawl.platform]}: window minimized again`);
        setCrawlState(liveState());
      }
      return;
    case 'relay:done':
      if (crawl && sender.tab?.id === crawl.tabId) crawl.platformDone = true;
      return;
    case 'crawl:start': return startCrawl();
    case 'crawl:cancel': if (crawl) crawl.cancelled = true; return;
    case 'summarize:retry': return retrySummary();
    case 'open:post': return openInCurrentTab(msg.url, msg.windowId);
    case 'open:login': return openLogin(msg.platform);
    case 'unblock:toggle': return toggleUnblock();
    case 'unblock:state': {
      const u = await getUnblock();
      const st = unblockState(u);
      const s = await session();
      const id = sender.tab?.id;
      const exempt = Boolean((crawl && id === s.crawlTab) || activeLoginTabs(s).includes(id) || (s.viewerTabs.includes(id) && isViewerAllowed(msg.url || '')));
      const endsAt = st.status === 'running' ? u.runningSince + UNBLOCK_MS - u.usedMs : 0;
      return { ...st, endsAt, exempt, cover: !exempt && st.status !== 'running' };
    }
    case 'signout': return signOut(msg.platform);
    case 'signin:status': return signInStatus();
    case 'cache:clear':
      await chrome.storage.local.remove(CACHE_KEYS);
      if (!busy) await setCrawlState({ status: 'idle' });
      return;
    case 'sites:changed':
      await syncSiteRules();
      await heartbeat();
      return;
    case 'helper:check': return heartbeat(true);
    case 'helper:code': return uninstallCode();
    case 'update:reload': return { reloading: await reloadIfUpdated() };
  }
}

async function init() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  if (!(await chrome.alarms.get('tick'))) chrome.alarms.create('tick', { periodInMinutes: 0.5 });
  scheduleReset();
  chrome.alarms.clear('inbox-end');
  await checkUnblock();
  const { crawlState } = await chrome.storage.local.get('crawlState');
  if (!crawl && ['crawling', 'summarizing'].includes(crawlState?.status)) {
    await endCrawlWindow();
    await setCrawlState({ status: 'error', stage: crawlState.status === 'summarizing' ? 'ai' : 'crawl', message: 'The last run was interrupted. Try again.' });
  } else {
    await refreshFeedRules();
  }
  await rollover();
  await syncSiteRules();
  for (const t of await chrome.tabs.query({ url: FEED_MATCHES })) guardTab(t.id, t.url);
  await reattachRelay();
  if (!(await chrome.alarms.get('update-check'))) chrome.alarms.create('update-check', { periodInMinutes: 60 });
  checkUpdate();
}

// reattachRelay — tabs open before a reload keep a dead copy of relay.js; give them a live one
async function reattachRelay() {
  const { relayAttached } = await chrome.storage.session.get('relayAttached');
  if (relayAttached) return;
  await chrome.storage.session.set({ relayAttached: true });
  for (const t of await chrome.tabs.query({ url: FEED_MATCHES })) {
    chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content/relay.js'] }).catch(() => {});
  }
}

const ready = init().catch(e => console.error('init', e));
ready.then(tick);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(r => reply(r ?? { ok: true }), e => reply({ error: e.message }));
  return true;
});

chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'tick') ready.then(tick);
  if (a.name === 'reset') ready.then(rollover);
  if (a.name === 'unblock-end') ready.then(checkUnblock);
  if (a.name === 'auto-retry') ready.then(autoRetry);
  if (a.name === 'update-check') ready.then(() => checkUpdate());
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url) guardTab(tabId, info.url);
  if (info.url) ready.then(async () => {
    shownTitles.delete(tabId);
    const [settings, usage] = await Promise.all([getSettings(), getUsage()]);
    await showUsage(settings, usage, [tab]);
  });
  if (info.url || 'audible' in info) ready.then(syncUnblockFocus);
});

chrome.tabs.onRemoved.addListener(tabId => shownTitles.delete(tabId));
chrome.tabs.onActivated.addListener(() => ready.then(syncUnblockFocus));
chrome.windows.onFocusChanged.addListener(() => ready.then(syncUnblockFocus));
chrome.idle.onStateChanged.addListener(() => ready.then(syncUnblockFocus));

chrome.tabs.onRemoved.addListener(async tabId => {
  const s = await session();
  if (!s.viewerTabs.includes(tabId) && !s.loginTabs[tabId]) return;
  const loginTabs = { ...s.loginTabs };
  delete loginTabs[tabId];
  await chrome.storage.session.set({ viewerTabs: s.viewerTabs.filter(id => id !== tabId), loginTabs });
  await refreshFeedRules();
});

chrome.cookies.onChanged.addListener(({ removed, cookie }) => {
  if (removed) return;
  const platform = platformForCookie(cookie);
  if (platform) ready.then(() => finishLogins(platform));
});

chrome.notifications.onClicked.addListener(async id => {
  if (id !== 'run') return;
  chrome.notifications.clear(id);
  const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (!win) return;
  chrome.sidePanel.open({ windowId: win.id }).catch(() => {});
  chrome.windows.update(win.id, { focused: true }).catch(() => {});
});

chrome.windows.onRemoved.addListener(id => {
  if (crawl && id === crawl.windowId) crawl.windowClosed = true;
});

chrome.runtime.onStartup.addListener(() => ready);
chrome.runtime.onInstalled.addListener(() => ready);
