const ADMIN_BLOCK = 'net::ERR_BLOCKED_BY_ADMINISTRATOR';

// noteAdminBlock — tab hit the helper's lockdown policy while the extension was away
export async function noteAdminBlock({ tabId, frameId, error, url }) {
  if (frameId !== 0 || error !== ADMIN_BLOCK) return;
  const { adminBlocked = {} } = await chrome.storage.session.get('adminBlocked');
  await chrome.storage.session.set({ adminBlocked: { ...adminBlocked, [tabId]: url } });
}

// retryAdminBlocked — reload those tabs once the helper hears from us again
export async function retryAdminBlocked() {
  const { adminBlocked = {}, helper } = await chrome.storage.session.get(['adminBlocked', 'helper']);
  const ids = Object.keys(adminBlocked);
  if (!ids.length || helper !== 'ok') return;
  await chrome.storage.session.remove('adminBlocked');
  for (const id of ids) {
    const tab = await chrome.tabs.get(Number(id)).catch(() => null);
    if (tab?.url === adminBlocked[id]) chrome.tabs.reload(tab.id).catch(() => {});
  }
}
