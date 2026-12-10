import { FEED_DOMAINS, VIEWER_ALLOW, FEED_HOME, MEDIA_CDNS } from './sites.js';

export const BLOCKED_PAGE = '/blocked/blocked.html';
const SITE_RULE_BASE = 1000;

const redirect = query => ({ type: 'redirect', redirect: { extensionPath: `${BLOCKED_PAGE}?${query}` } });

export async function applyFeedRules({ crawlTab = null, viewerTabs = [], loginTabs = [], open = false } = {}) {
  const old = await chrome.declarativeNetRequest.getSessionRules();
  const block = { requestDomains: FEED_DOMAINS, resourceTypes: ['main_frame'] };
  if (crawlTab != null) block.excludedTabIds = [crawlTab];
  const addRules = [mediaRule()];
  if (!open) addRules.push({ id: 1, priority: 1, action: redirect('r=feed'), condition: block });
  else FEED_HOME.forEach((regexFilter, i) => addRules.push({
    id: 2 + i,
    priority: 1,
    action: redirect('r=feed'),
    condition: { regexFilter, resourceTypes: ['main_frame'], ...(crawlTab != null ? { excludedTabIds: [crawlTab] } : {}) },
  }));
  if (viewerTabs.length) {
    VIEWER_ALLOW.forEach((regexFilter, i) => addRules.push({
      id: 10 + i,
      priority: 2,
      action: { type: 'allow' },
      condition: { regexFilter, resourceTypes: ['main_frame'], tabIds: viewerTabs },
    }));
  }
  if (loginTabs.length) {
    addRules.push({
      id: 20,
      priority: 2,
      action: { type: 'allow' },
      condition: { requestDomains: FEED_DOMAINS, resourceTypes: ['main_frame'], tabIds: loginTabs },
    });
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: old.map(r => r.id), addRules });
}

// mediaRule — lets the side panel play Instagram-hosted Threads videos
function mediaRule() {
  return {
    id: 40,
    priority: 1,
    action: { type: 'modifyHeaders', responseHeaders: [{ header: 'cross-origin-resource-policy', operation: 'remove' }] },
    condition: { requestDomains: MEDIA_CDNS, initiatorDomains: [chrome.runtime.id], resourceTypes: ['media', 'image'] },
  };
}

export async function applySiteRules(blockedSites) {
  const old = await chrome.declarativeNetRequest.getDynamicRules();
  const addRules = blockedSites.map((s, i) => {
    const condition = { requestDomains: [s.domain], resourceTypes: ['main_frame'] };
    if (s.exceptions.length) condition.excludedRequestDomains = s.exceptions;
    return { id: SITE_RULE_BASE + i, priority: 1, action: redirect(`r=limit&d=${encodeURIComponent(s.domain)}`), condition };
  });
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: old.map(r => r.id), addRules });
}

export function blockedUrl(query) {
  return chrome.runtime.getURL(`${BLOCKED_PAGE}?${query}`);
}
