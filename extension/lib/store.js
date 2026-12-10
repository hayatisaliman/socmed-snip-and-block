import { dayKey } from './time.js';

export const MAX_RUNS = 2;
export const UNBLOCK_MS = 15 * 60000;
export const UNBLOCK_GAP_MS = 6 * 3600000;
const FRESH_UNBLOCK = { usedMs: 0, runningSince: null, cooldownUntil: 0, autoPaused: false };

export const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'auto',
  postsPerPlatform: 100,
  sites: [],
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings, sites: settings?.sites || [] };
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

export async function getUsage() {
  const { usage } = await chrome.storage.local.get('usage');
  return usage || { day: dayKey(), seconds: {}, runs: 0 };
}

export async function saveUsage(usage) {
  await chrome.storage.local.set({ usage });
}

export const CACHE_KEYS = ['digest', 'rawPosts', 'readIds', 'readKeys', 'readHashes', 'readStories'];

export async function getUnblock() {
  const { unblock } = await chrome.storage.local.get('unblock');
  return { ...FRESH_UNBLOCK, ...unblock };
}

// unblockState — ready, running, away (auto-paused off X/Threads), paused, expired or cooldown
export function unblockState(u, now = Date.now()) {
  const s = { ...FRESH_UNBLOCK, ...u };
  if (s.cooldownUntil > now) return { status: 'cooldown', leftMs: 0, until: s.cooldownUntil };
  if (s.cooldownUntil) return { status: 'ready', leftMs: UNBLOCK_MS, fresh: true };
  const leftMs = Math.max(0, UNBLOCK_MS - s.usedMs - (s.runningSince ? now - s.runningSince : 0));
  if (s.runningSince) return { status: leftMs ? 'running' : 'expired', leftMs };
  if (s.autoPaused) return { status: 'away', leftMs };
  return { status: s.usedMs ? 'paused' : 'ready', leftMs };
}

export const unblockOpen = st => st.status === 'running' || st.status === 'paused' || st.status === 'away';
