import { getSettings } from '../lib/store.js';
import { AUTH_COOKIES } from '../lib/platforms.js';
import { $ } from './ui.js';
import { initFeed, renderFeed, renderUnblock } from './feed.js';
import { initSettings, fillModels, renderSignIn, renderCache, renderRunLog } from './settings.js';
import { initSites, renderSites } from './sites.js';
import { initLock, renderHelper } from './lock.js';
import { renderUpdate } from './update.js';

const REFRESH_MS = 30000;

function showSettings(open) {
  $('view-feed').hidden = open;
  $('view-settings').hidden = !open;
  $('platform-tabs').hidden = open;
  $('settings-btn').setAttribute('aria-pressed', String(open));
  document.body.classList.toggle('in-settings', open);
  if (open) getSettings().then(s => fillModels(s.apiKey, s.model));
}

function renderAll() {
  renderRunLog();
  renderUnblock();
  renderFeed();
  renderSignIn();
  renderSites();
  renderHelper();
  renderCache();
  renderUpdate();
}

function onStorageChanged(changes, area) {
  const changed = (...keys) => keys.some(k => k in changes);
  if (area === 'session' && changed('helper', 'helperUninstall')) renderHelper();
  if (area !== 'local') return;
  if (changed('crawlState', 'digest', 'usage', 'settings', 'rawPosts')) renderFeed();
  if (changed('usage', 'settings')) renderSites();
  if (changed('digest', 'rawPosts', 'readIds')) renderCache();
  if (changed('lastRun')) renderRunLog();
  if (changed('unblock')) renderUnblock();
  if (changed('update')) renderUpdate();
}

// syncToTop — back-to-top button shows at the end of the page
function syncToTop() {
  const el = document.documentElement;
  const atEnd = window.scrollY > window.innerHeight * 0.5 && window.scrollY + window.innerHeight >= el.scrollHeight - 80;
  $('to-top').classList.toggle('show', atEnd);
  $('to-top').tabIndex = atEnd ? 0 : -1;
}

function initToTop() {
  $('to-top').onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
  window.addEventListener('scroll', syncToTop, { passive: true });
  window.addEventListener('resize', syncToTop);
  new ResizeObserver(syncToTop).observe(document.body);
}

$('settings-btn').onclick = () => showSettings($('view-settings').hidden);
initFeed();
initSettings();
initSites();
initLock();
initToTop();

chrome.storage.onChanged.addListener(onStorageChanged);
chrome.cookies.onChanged.addListener(({ cookie }) => {
  if (AUTH_COOKIES.includes(cookie.name)) renderSignIn();
});
window.addEventListener('focus', renderSignIn);
setInterval(renderAll, REFRESH_MS);
renderAll();
