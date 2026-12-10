import { hostOf, hostMatches, isFeedHost, isFeedHome, isViewerAllowed } from '../lib/sites.js';
import { PLATFORMS } from '../lib/platforms.js';
import { getUnblock, unblockState, unblockOpen } from '../lib/store.js';
import { applyFeedRules, blockedUrl } from '../lib/rules.js';
import { run, getSession, FEED_MATCHES } from './common.js';

const LOGIN_WINDOW_MS = 10 * 60000;

const redirectTo = (tabId, query) => chrome.tabs.update(tabId, { url: blockedUrl(query) }).catch(() => {});

export const activeLoginTabs = s => Object.entries(s.loginTabs)
  .filter(([, v]) => !v.done && v.until > Date.now())
  .map(([id]) => Number(id));

const windowOpen = async () => unblockOpen(unblockState(await getUnblock()));

export async function refreshFeedRules() {
  const s = await getSession();
  await applyFeedRules({ crawlTab: s.crawlTab, viewerTabs: s.viewerTabs, loginTabs: activeLoginTabs(s), open: await windowOpen() });
}

// guardTab — sends a tab on X/Threads to the blocked page unless something allows it
export async function guardTab(tabId, url, reason = 'r=feed') {
  const s = await getSession();
  const login = s.loginTabs[tabId];
  if (login?.done && url.startsWith(blockedUrl('r=feed'))) return redirectTo(tabId, `r=signedin&p=${login.platform}`);
  if (!isFeedHost(hostOf(url))) return;
  if (tabId === s.crawlTab) return;
  if (activeLoginTabs(s).includes(tabId)) return;
  if (!isFeedHome(url) && await windowOpen()) return;
  if (s.viewerTabs.includes(tabId) && isViewerAllowed(url)) return;
  redirectTo(tabId, login?.done ? `r=signedin&p=${login.platform}` : reason);
}

export async function guardFeedTabs(reason) {
  for (const t of await chrome.tabs.query({ url: FEED_MATCHES })) guardTab(t.id, t.url, reason);
}

// openPost — opens a single post in the panel's window, in a viewer tab
export async function openPost(url, windowId) {
  if (!isViewerAllowed(url)) throw new Error('That link can\'t be opened.');
  const [active] = windowId != null ? await chrome.tabs.query({ active: true, windowId }) : [];
  const tab = active || await chrome.tabs.create({ url: 'about:blank' });
  const s = await getSession();
  if (!s.viewerTabs.includes(tab.id)) await chrome.storage.session.set({ viewerTabs: [...s.viewerTabs, tab.id] });
  await refreshFeedRules();
  await chrome.tabs.update(tab.id, { url });
}

export async function forgetTab(tabId) {
  const s = await getSession();
  if (!s.viewerTabs.includes(tabId) && !s.loginTabs[tabId]) return;
  const loginTabs = { ...s.loginTabs };
  delete loginTabs[tabId];
  await chrome.storage.session.set({ viewerTabs: s.viewerTabs.filter(id => id !== tabId), loginTabs });
  await refreshFeedRules();
}

// openLogin — tab may reach any X/Threads page until signed in or LOGIN_WINDOW_MS passes
export async function openLogin(platform) {
  if (!PLATFORMS[platform]) throw new Error('Unknown site.');
  if ((await signInStatus())[platform]) return { already: true };
  const tab = await chrome.tabs.create({ url: 'about:blank' });
  const s = await getSession();
  await chrome.storage.session.set({ loginTabs: { ...s.loginTabs, [tab.id]: { platform, until: Date.now() + LOGIN_WINDOW_MS } } });
  await refreshFeedRules();
  await chrome.tabs.update(tab.id, { url: PLATFORMS[platform].login });
}

export async function finishLogins(platform) {
  const s = await getSession();
  const ids = Object.entries(s.loginTabs).filter(([, v]) => v.platform === platform && !v.done).map(([id]) => Number(id));
  if (!ids.length) return;
  const loginTabs = { ...s.loginTabs };
  for (const id of ids) loginTabs[id] = { ...loginTabs[id], done: true };
  await chrome.storage.session.set({ loginTabs });
  await refreshFeedRules();
  for (const id of ids) redirectTo(id, `r=signedin&p=${platform}`);
}

export async function expireLoginTabs() {
  const s = await getSession();
  const expired = Object.entries(s.loginTabs).filter(([, v]) => !v.done && v.until <= Date.now()).map(([id]) => Number(id));
  if (!expired.length) return;
  const loginTabs = { ...s.loginTabs };
  for (const id of expired) delete loginTabs[id];
  await chrome.storage.session.set({ loginTabs });
  await refreshFeedRules();
  for (const id of expired) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab && isFeedHost(hostOf(tab.url))) redirectTo(id, 'r=feed');
  }
}

const cookieHost = c => c.domain.replace(/^\./, '');

export function platformForCookie(c) {
  return Object.keys(PLATFORMS).find(p => PLATFORMS[p].authCookie === c.name && PLATFORMS[p].authDomains.some(d => hostMatches(cookieHost(c), d))) || null;
}

// signInStatus — checks that the session cookie exists, never reads its value
export async function signInStatus() {
  const out = {};
  for (const [p, { authDomains, authCookie }] of Object.entries(PLATFORMS)) {
    out[p] = false;
    for (const domain of authDomains) {
      if ((await chrome.cookies.getAll({ domain, name: authCookie })).length) out[p] = true;
    }
  }
  return out;
}

export async function signOut(platform) {
  if (!PLATFORMS[platform]) throw new Error('Unknown site.');
  if (run.crawl) throw new Error('Wait for the current run to finish.');
  for (const domain of PLATFORMS[platform].authDomains) {
    for (const c of await chrome.cookies.getAll({ domain })) {
      await chrome.cookies.remove({ url: `https://${cookieHost(c)}${c.path}`, name: c.name, storeId: c.storeId }).catch(() => {});
    }
  }
}
