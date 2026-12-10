import { fmtClock } from '../lib/time.js';
import { hostOf, isFeedHost, isViewerAllowed } from '../lib/sites.js';
import { UNBLOCK_MS, UNBLOCK_GAP_MS, getUnblock, unblockState } from '../lib/store.js';
import { run, ALARMS, getSession, focusedTab } from './common.js';
import { activeLoginTabs, refreshFeedRules, guardFeedTabs } from './access.js';

let timer = null;
let chain = Promise.resolve();
const serial = fn => (chain = chain.then(fn, fn));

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
  const { crawlTab, crawlWindow, viewerTabs } = await getSession();
  const pool = await poolKeys();
  const isFeed = t => {
    const url = t?.url || t?.pendingUrl || '';
    if (!t || t.id === crawlTab || t.windowId === crawlWindow || !isFeedHost(hostOf(url))) return false;
    if (viewerTabs.includes(t.id) && isViewerAllowed(url)) return false;
    return !pool.has(postKey(url));
  };
  if (isFeed(await focusedTab())) return true;
  return (await chrome.tabs.query({ audible: true })).some(isFeed);
}

function clearEnd() {
  chrome.alarms.clear(ALARMS.unblockEnd);
  clearTimeout(timer);
  timer = null;
}

function scheduleEnd(ms) {
  chrome.alarms.create(ALARMS.unblockEnd, { when: Date.now() + ms });
  clearTimeout(timer);
  timer = setTimeout(checkUnblock, ms + 200);
}

function pause(u, auto) {
  clearEnd();
  return { ...u, usedMs: u.usedMs + Date.now() - u.runningSince, runningSince: null, autoPaused: auto };
}

function resume(u, leftMs) {
  scheduleEnd(leftMs);
  return { ...u, runningSince: Date.now(), autoPaused: false };
}

// toggleUnblock — starts, pauses or resumes the 15-minute window; counts only while X/Threads is in view
export const toggleUnblock = () => serial(async () => {
  let u = await getUnblock();
  const st = unblockState(u);
  if (st.status === 'cooldown') throw new Error(`Your next 15 minutes start at ${fmtClock(st.until)}.`);
  if (st.status === 'expired') return endUnblock();
  if (st.fresh) u = { usedMs: 0, runningSince: null, cooldownUntil: 0, autoPaused: false };
  if (st.status === 'running') u = pause(u, false);
  else if (st.status === 'away') u = { ...u, autoPaused: false };
  else if (await viewingFeed()) u = resume(u, st.leftMs);
  else u = { ...u, autoPaused: true };
  await chrome.storage.local.set({ unblock: u });
  await refreshFeedRules();
});

// syncUnblockFocus — auto-pause when X/Threads leaves view, auto-resume when it's back
export const syncUnblockFocus = () => serial(async () => {
  const u = await getUnblock();
  const st = unblockState(u);
  if (st.status !== 'running' && st.status !== 'away') return;
  const viewing = await viewingFeed();
  if (st.status === 'running' && !viewing) await chrome.storage.local.set({ unblock: pause(u, true) });
  else if (st.status === 'away' && viewing) await chrome.storage.local.set({ unblock: resume(u, st.leftMs) });
});

export async function checkUnblock() {
  const st = unblockState(await getUnblock());
  if (st.status === 'expired') await endUnblock();
  else if (st.status === 'running' && !timer) scheduleEnd(st.leftMs);
}

async function endUnblock() {
  clearEnd();
  await chrome.storage.local.set({ unblock: { usedMs: UNBLOCK_MS, runningSince: null, cooldownUntil: Date.now() + UNBLOCK_GAP_MS } });
  await refreshFeedRules();
  await guardFeedTabs('r=window-ended');
}

// unblockStatusFor — what the in-page cover shows in a given tab
export async function unblockStatusFor(tabId, url = '') {
  const u = await getUnblock();
  const st = unblockState(u);
  const s = await getSession();
  const exempt = Boolean((run.crawl && tabId === s.crawlTab) || activeLoginTabs(s).includes(tabId) || (s.viewerTabs.includes(tabId) && isViewerAllowed(url)));
  const endsAt = st.status === 'running' ? u.runningSince + UNBLOCK_MS - u.usedMs : 0;
  return { ...st, endsAt, exempt, cover: !exempt && st.status !== 'running' };
}
