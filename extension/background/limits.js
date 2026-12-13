import { dayKey, nextReset, usageTitle } from '../lib/time.js';
import { hostOf, siteForHost } from '../lib/sites.js';
import { getSettings, saveSettings, getUsage, saveUsage } from '../lib/store.js';
import { BLOCKED_PAGE, applySiteRules, blockedUrl } from '../lib/rules.js';
import { ALARMS, getSession, focusedTab } from './common.js';

const TICK_CAP_S = 45;

const isOver = (site, usage) => (usage.seconds[site.id] || 0) >= site.limitMinutes * 60;

export function scheduleReset() {
  chrome.alarms.create(ALARMS.reset, { when: nextReset() + 1000 });
}

// rollover — daily reset at 3 AM; applies pending limit changes and removals
export async function rollover() {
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

export async function syncSiteRules() {
  const [settings, usage] = await Promise.all([getSettings(), getUsage()]);
  const over = settings.sites.filter(s => isOver(s, usage));
  await showUsage(settings, usage);
  await applySiteRules(over);
  for (const t of await chrome.tabs.query({})) {
    const freed = limitDomain(t.url);
    if (freed && !over.some(s => s.domain === freed)) {
      chrome.tabs.update(t.id, { url: `https://${freed}/` }).catch(() => {});
      continue;
    }
    const site = siteForHost(hostOf(t.url), over);
    if (site) chrome.tabs.update(t.id, { url: blockedUrl(`r=limit&d=${encodeURIComponent(site.domain)}`) }).catch(() => {});
  }
}

// limitDomain — the site a "Time's up" tab is blocking, or null
function limitDomain(url = '') {
  if (!url.startsWith(chrome.runtime.getURL(BLOCKED_PAGE))) return null;
  const q = new URL(url).searchParams;
  return q.get('r') === 'limit' ? q.get('d') : null;
}

// tabHost — the blocked page counts as the site it blocked
function tabHost(url = '') {
  if (!url.startsWith(chrome.runtime.getURL(BLOCKED_PAGE))) return hostOf(url);
  return new URL(url).searchParams.get('d') || '';
}

// showUsage — per-tab icon hover text for the site in that tab; Chrome clears it on navigation, so it's set every time
async function showUsage(settings, usage, tabs) {
  for (const t of tabs ?? await chrome.tabs.query({})) {
    const site = siteForHost(tabHost(t.url), settings.sites);
    const title = usageTitle(site, site ? usage.seconds[site.id] || 0 : 0);
    chrome.action.setTitle({ tabId: t.id, title }).catch(() => {});
  }
}

export async function refreshTabTitle(tab) {
  const [settings, usage] = await Promise.all([getSettings(), getUsage()]);
  await showUsage(settings, usage, [tab]);
}

// trackUsage — counts the focused active tab while the user is active, and audible tabs
export async function trackUsage() {
  const now = Date.now();
  const { lastTick } = await getSession();
  await chrome.storage.session.set({ lastTick: now });
  if (!lastTick) return;
  const elapsed = Math.min((now - lastTick) / 1000, TICK_CAP_S);
  const settings = await getSettings();
  if (!settings.sites.length) return;
  const hosts = new Set();
  if ((await chrome.idle.queryState(60)) === 'active') {
    const tab = await focusedTab();
    if (tab) hosts.add(hostOf(tab.url));
  }
  for (const t of await chrome.tabs.query({ audible: true })) hosts.add(hostOf(t.url));
  const hit = new Set([...hosts].map(h => siteForHost(h, settings.sites)).filter(Boolean));
  if (!hit.size) return;
  const usage = await getUsage();
  let crossed = false;
  for (const s of hit) {
    const wasOver = isOver(s, usage);
    usage.seconds[s.id] = (usage.seconds[s.id] || 0) + elapsed;
    if (!wasOver && isOver(s, usage)) crossed = true;
  }
  await saveUsage(usage);
  await showUsage(settings, usage);
  if (crossed) await syncSiteRules();
}
