import { FEED_DOMAINS } from '../lib/sites.js';

export const run = { crawl: null, busy: false };

export const FEED_MATCHES = FEED_DOMAINS.map(d => `*://*.${d}/*`);

export const ALARMS = {
  tick: 'tick',
  reset: 'reset',
  unblockEnd: 'unblock-end',
  autoRetry: 'auto-retry',
  updateCheck: 'update-check',
};

export const getSession = () => chrome.storage.session.get({ crawlTab: null, crawlWindow: null, viewerTabs: [], loginTabs: {}, lastTick: 0 });

export async function focusedTab() {
  const win = await chrome.windows.getLastFocused().catch(() => null);
  if (!win?.focused) return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  return tab || null;
}

export function withKeepAlive(fn) {
  const t = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  return Promise.resolve().then(fn).finally(() => clearInterval(t));
}

export function setCrawlState(state) {
  if (run.busy && (state.doneAt || (state.status === 'error' && !state.retryAt))) notifyRun(state);
  return chrome.storage.local.set({ crawlState: { ...state, updatedAt: Date.now() } });
}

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
