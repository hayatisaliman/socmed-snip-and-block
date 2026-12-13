import { CACHE_KEYS } from './lib/store.js';
import { run, ALARMS, FEED_MATCHES, setCrawlState } from './background/common.js';
import { guardTab, guardFeedTabs, refreshFeedRules, openPost, forgetTab, openLogin, finishLogins, expireLoginTabs, platformForCookie, signInStatus, signOut } from './background/access.js';
import { rollover, scheduleReset, syncSiteRules, trackUsage, refreshTabTitle } from './background/limits.js';
import { toggleUnblock, syncUnblockFocus, checkUnblock, unblockStatusFor } from './background/unblock.js';
import { heartbeat, uninstallCode } from './background/helper.js';
import { noteAdminBlock, retryAdminBlocked } from './background/adminblock.js';
import { checkUpdate, reloadIfUpdated } from './background/updates.js';
import { startCrawl, cancelCrawl, endCrawlWindow, handleRelay, onWindowRemoved } from './background/crawl.js';
import { retrySummary, autoRetry } from './background/summarize.js';

async function tick() {
  if (await reloadIfUpdated()) return;
  await rollover();
  await expireLoginTabs();
  await checkUnblock();
  await syncUnblockFocus();
  await trackUsage();
  await heartbeat();
  await retryAdminBlocked();
}

async function clearCache() {
  await chrome.storage.local.remove(CACHE_KEYS);
  if (!run.busy) await setCrawlState({ status: 'idle' });
}

async function sitesChanged() {
  await syncSiteRules();
  await heartbeat();
}

const HANDLERS = {
  'crawl:start': () => startCrawl(),
  'crawl:cancel': () => cancelCrawl(),
  'summarize:retry': () => retrySummary(),
  'open:post': msg => openPost(msg.url, msg.windowId),
  'open:login': msg => openLogin(msg.platform),
  'unblock:toggle': () => toggleUnblock(),
  'unblock:state': (msg, sender) => unblockStatusFor(sender.tab?.id, msg.url),
  'signout': msg => signOut(msg.platform),
  'signin:status': () => signInStatus(),
  'cache:clear': () => clearCache(),
  'sites:changed': () => sitesChanged(),
  'limits:check': async () => { await rollover(); },
  'helper:check': () => heartbeat(true),
  'helper:code': () => uninstallCode(),
  'update:reload': async () => ({ reloading: await reloadIfUpdated() }),
};

async function handle(msg, sender) {
  await ready;
  const type = msg?.type;
  if (typeof type !== 'string') return;
  if (type.startsWith('relay:')) return handleRelay(msg, sender);
  return HANDLERS[type]?.(msg, sender);
}

// recoverInterruptedRun — the worker restarted mid-run, so that run can't finish
async function recoverInterruptedRun() {
  const { crawlState } = await chrome.storage.local.get('crawlState');
  if (run.crawl || !['crawling', 'summarizing'].includes(crawlState?.status)) return false;
  await endCrawlWindow();
  await setCrawlState({ status: 'error', stage: crawlState.status === 'summarizing' ? 'ai' : 'crawl', message: 'The last run was interrupted. Try again.' });
  return true;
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

async function ensureAlarm(name, periodInMinutes) {
  if (!(await chrome.alarms.get(name))) chrome.alarms.create(name, { periodInMinutes });
}

async function init() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await ensureAlarm(ALARMS.tick, 0.5);
  scheduleReset();
  await checkUnblock();
  if (!(await recoverInterruptedRun())) await refreshFeedRules();
  await rollover();
  await syncSiteRules();
  await guardFeedTabs();
  await reattachRelay();
  await ensureAlarm(ALARMS.updateCheck, 60);
  checkUpdate();
}

const ready = init().catch(e => console.error('init', e));
ready.then(tick);

const ALARM_HANDLERS = {
  [ALARMS.tick]: tick,
  [ALARMS.reset]: rollover,
  [ALARMS.unblockEnd]: checkUnblock,
  [ALARMS.autoRetry]: autoRetry,
  [ALARMS.updateCheck]: () => checkUpdate(),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(r => reply(r ?? { ok: true }), e => reply({ error: e.message }));
  return true;
});

chrome.alarms.onAlarm.addListener(a => {
  const fn = ALARM_HANDLERS[a.name];
  if (fn) ready.then(fn);
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url) guardTab(tabId, info.url);
  if (info.url || info.status === 'complete') ready.then(() => refreshTabTitle(tab));
  if (info.url || 'audible' in info) ready.then(syncUnblockFocus);
});

chrome.tabs.onRemoved.addListener(forgetTab);
chrome.webNavigation.onErrorOccurred.addListener(noteAdminBlock);

chrome.tabs.onActivated.addListener(() => ready.then(syncUnblockFocus));
chrome.windows.onFocusChanged.addListener(() => ready.then(syncUnblockFocus));
chrome.idle.onStateChanged.addListener(() => ready.then(syncUnblockFocus));
chrome.windows.onRemoved.addListener(onWindowRemoved);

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

chrome.runtime.onStartup.addListener(() => ready);
chrome.runtime.onInstalled.addListener(() => ready);
