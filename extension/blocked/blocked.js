import { nextReset, fmtClock, fmtHour, fmtDuration } from '../lib/time.js';
import { getSettings } from '../lib/store.js';

const params = new URLSearchParams(location.search);
const reason = params.get('r');
const domain = params.get('d') || '';
const $ = id => document.getElementById(id);

const resetAt = nextReset();
const left = fmtDuration((resetAt - Date.now()) / 1000);

if (reason === 'limit') {
  chrome.runtime.sendMessage({ type: 'limits:check' }).catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) chrome.runtime.sendMessage({ type: 'limits:check' }).catch(() => {});
  });
  const site = (await getSettings()).sites.find(s => s.domain === domain);
  document.title = `${domain} blocked`;
  $('title').textContent = `Time's up for ${domain}`;
  $('message').textContent = site
    ? `You've used your ${fmtDuration(site.limitMinutes * 60)} for today.`
    : 'You\'ve used your time for today.';
  $('reset').textContent = `Back at ${fmtHour(resetAt)} (in ${left}).`;
} else if (reason === 'window-ended') {
  const { unblock } = await chrome.storage.local.get('unblock');
  document.title = 'Time\'s up';
  $('title').textContent = 'Your 15 minutes are up';
  $('message').textContent = unblock?.cooldownUntil
    ? `X and Threads are blocked again.\nYour next 15 minutes start at ${fmtClock(unblock.cooldownUntil)}.`
    : 'X and Threads are blocked again.';
  const win = await chrome.windows.getCurrent();
  const btn = $('open-panel');
  btn.hidden = false;
  btn.onclick = () => chrome.sidePanel.open({ windowId: win.id });
} else if (reason === 'signedin') {
  const name = params.get('p') === 'threads' ? 'Threads' : 'X';
  document.title = `Signed in to ${name}`;
  $('title').textContent = `You're signed in to ${name}`;
  $('message').textContent = 'The crawler can read your feed now.\nYou can close this tab.';
  const tab = await chrome.tabs.getCurrent();
  const btn = $('open-panel');
  btn.textContent = 'Close tab';
  btn.hidden = false;
  btn.onclick = () => chrome.tabs.remove(tab.id);
} else {
  $('title').textContent = 'X and Threads are blocked';
  $('message').textContent = 'Your feeds are waiting in the Socmed Snip & Block side panel.';
  const win = await chrome.windows.getCurrent();
  const btn = $('open-panel');
  btn.hidden = false;
  btn.onclick = () => chrome.sidePanel.open({ windowId: win.id });
}
