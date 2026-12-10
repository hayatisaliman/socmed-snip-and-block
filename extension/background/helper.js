import { FEED_DOMAINS } from '../lib/sites.js';
import { getSettings } from '../lib/store.js';

const NATIVE_HOST = 'com.socmedblocker.helper';
const MIN_UNINSTALL_VERSION = 3;

// heartbeat — tells the Mac helper the extension is alive; sends the lists only when they change
export async function heartbeat(force = false) {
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
    helperUninstall = Boolean(r?.uninstall) && r?.v >= MIN_UNINSTALL_VERSION;
  } catch {
    helper = 'missing';
  }
  await chrome.storage.session.set({ helper, helperUninstall, helperSent: helper === 'ok' ? sig : null });
}

// uninstallCode — one-time code from the helper, valid for 1 hour
export async function uninstallCode() {
  const r = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { mint: '1' }).catch(() => null);
  if (!r?.code) throw new Error('The Device Lock helper needs updating. Run the installer once more, then try again.');
  return { code: r.code, expires: r.expires * 1000 };
}
