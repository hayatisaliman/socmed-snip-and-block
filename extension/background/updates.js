import { REMOTE_MANIFEST, UPDATE_EVERY_MS, isNewer } from '../lib/update.js';
import { run } from './common.js';

// checkUpdate — once a day, compares the version on GitHub with this one
export async function checkUpdate(force = false) {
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
export async function reloadIfUpdated() {
  if (run.crawl || run.busy) return false;
  const disk = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' }).then(r => r.json()).catch(() => null);
  if (!isNewer(disk?.version, chrome.runtime.getManifest().version)) return false;
  setTimeout(() => chrome.runtime.reload(), 300);
  return true;
}
