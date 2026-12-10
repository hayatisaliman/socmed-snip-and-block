import { dayKey, nextReset, fmtClock, fmtHour } from '../lib/time.js';
import { MAX_RUNS, getSettings, getUsage, getUnblock, unblockState } from '../lib/store.js';
import { platformLabel } from '../lib/platforms.js';
import { $, h, call, showError, mmss, progressBar } from './ui.js';
import { postCard } from './cards.js';

const DONE_MS = 5 * 60000;
const SNIPPET_LEN = 110;
const ALL = 'All';

const view = {
  platform: localStorage.getItem('platform') === 'threads' ? 'threads' : 'x',
  category: ALL,
  digest: null,
  hasKey: true,
};

const digestKey = d => (d ? `${d.createdAt}:${d.items?.length}` : '');
const tabButtons = () => document.querySelectorAll('#platform-tabs button');

let panelWindowId = null;
const openPost = url => call({ type: 'open:post', url, windowId: panelWindowId }).catch(showError);

function setPlatform(p) {
  view.platform = p;
  view.category = ALL;
  localStorage.setItem('platform', p);
  document.body.classList.toggle('p-x', p === 'x');
  document.body.classList.toggle('p-threads', p === 'threads');
  for (const b of tabButtons()) b.setAttribute('aria-selected', String(b.dataset.platform === p));
  renderDigest(view.digest);
}

// renderFeed — run button, status, digest
export async function renderFeed() {
  const [settings, usage, local] = await Promise.all([
    getSettings(),
    getUsage(),
    chrome.storage.local.get(['crawlState', 'digest', 'rawPosts']),
  ]);
  const state = local.crawlState || { status: 'idle' };
  const runsLeft = usage.day === dayKey() ? Math.max(0, MAX_RUNS - usage.runs) : MAX_RUNS;
  view.hasKey = Boolean(settings.apiKey);
  const hasRaw = Boolean(local.rawPosts?.posts?.length);
  const retry = state.status === 'error' && state.stage === 'ai' && hasRaw;
  renderRun(state, runsLeft, retry);
  renderStatus(state, hasRaw);
  renderRetry(retry ? state : null);
  if (digestKey(local.digest) !== digestKey(view.digest) || !$('items').childElementCount) renderDigest(local.digest);
}

// renderRun — Run, Reading, Done (green, 5 min), Last Run
let doneTimer = null;
let seenDoneAt = null;
function renderRun(state, runsLeft, retry) {
  const run = $('run');
  run.dataset.mode = retry ? 'retry' : 'run';
  clearTimeout(doneTimer);
  if (retry) {
    run.className = 'run-btn ready retry';
    run.title = 'Organize the posts already read. Doesn\'t use up a run.';
    return;
  }
  const busy = state.status === 'crawling' || state.status === 'summarizing';
  const doneFor = state.doneAt ? DONE_MS - (Date.now() - state.doneAt) : 0;
  const reset = fmtHour(nextReset());
  let label = 'Run';
  let cls = 'ready';
  let tip = `${runsLeft} of ${MAX_RUNS} runs left today · resets at ${reset}`;
  if (busy) [label, cls, tip] = ['Reading...', 'busy', 'Reading your feeds'];
  else if (doneFor > 0) [label, cls] = ['Done', 'done'];
  else if (!runsLeft) [label, cls, tip] = ['Last Run', 'spent', `Both runs used today · resets at ${reset}`];
  else if (!view.hasKey) tip = 'Add your Gemini API key in Settings first';
  run.textContent = label;
  run.className = `run-btn ${cls}`;
  run.title = tip;
  run.disabled = cls !== 'ready' || !view.hasKey;
  if (doneFor > 0) {
    doneTimer = setTimeout(renderFeed, doneFor + 100);
    if (state.doneAt !== seenDoneAt) window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  seenDoneAt = state.doneAt;
}

// renderUnblock — timer button: start, pause, resume; grey during the 6-hour gap
let unblockSeq = 0;
let unblockTick = null;
export async function renderUnblock() {
  const seq = ++unblockSeq;
  const st = unblockState(await getUnblock());
  if (seq !== unblockSeq) return;
  clearTimeout(unblockTick);
  unblockTick = setTimeout(renderUnblock, st.status === 'running' ? (st.leftMs % 1000) + 20 : 1000);
  const btn = $('unblock');
  const left = mmss(st.leftMs);
  btn.className = `timer-btn ${st.status}`;
  btn.disabled = st.status === 'cooldown';
  $('unblock-time').textContent = ['running', 'paused', 'away'].includes(st.status) ? left : '';
  btn.title = {
    ready: 'Open X and Threads for 15 minutes',
    running: `Pause · ${left} left`,
    paused: `Resume · ${left} left`,
    away: `Paused while X and Threads aren't the open tab · ${left} left. Resumes when you go back. Click to pause fully.`,
    expired: 'Time\'s up',
    cooldown: `Next 15 minutes at ${fmtClock(st.until)}`,
  }[st.status];
  btn.setAttribute('aria-label', btn.title);
}

// errorText — says whether Retry happens by itself or needs a press
function errorText(state, hasRaw) {
  const msg = state.message || 'Something went wrong.';
  if (state.stage !== 'ai' || !hasRaw) return msg;
  if (state.retryAt) return `${msg} Auto retry when the countdown ends.`;
  return /retry/i.test(msg) ? msg : `${msg} Press Retry.`;
}

function crawlingStatus(state) {
  const n = state.counts?.[state.platform] || 0;
  const target = state.target || 100;
  return [
    h('div', { class: 'spinner' }),
    h('div', { class: 'body' },
      h('p', {}, `Reading ${platformLabel(state.platform) || 'feeds'}… ${Math.min(n, target)} / ${target}`),
      progressBar(n / target),
      h('p', { class: 'muted small' }, state.visible
        ? `${platformLabel(state.platform) || 'The site'} refused background loading, so the crawler window is showing. Keep it visible until it finishes.`
        : 'Reading in a minimized window. You can keep browsing.'),
      h('div', { class: 'status-actions' }, h('button', { onclick: () => call({ type: 'crawl:cancel' }) }, 'Cancel')),
    ),
  ];
}

function errorStatus(state, hasRaw) {
  return h('div', { class: 'body' },
    h('p', {}, errorText(state, hasRaw)),
    state.stage === 'ai' && hasRaw
      ? h('div', { class: 'status-actions' }, h('button', { id: 'status-retry', class: 'primary retry', onclick: retryNow }, 'Retry'))
      : null,
  );
}

function renderStatus(state, hasRaw) {
  const box = $('status');
  box.className = state.status === 'error' ? 'status error' : 'status';
  box.hidden = !['crawling', 'summarizing', 'error'].includes(state.status);
  if (state.status === 'crawling') box.replaceChildren(...crawlingStatus(state));
  else if (state.status === 'summarizing') box.replaceChildren(h('div', { class: 'spinner' }), h('div', { class: 'body' }, h('p', {}, 'Organizing posts with Gemini…')));
  else if (state.status === 'error') box.replaceChildren(errorStatus(state, hasRaw));
  else box.replaceChildren();
}

// snippet — one-line preview for a similar post
function snippet(s) {
  const quote = s.quoted ? `Quote: ${s.quoted.text || s.quoted.article?.title || ''}` : '';
  const media = s.media?.length ? (s.media[0].video ? 'Video' : 'Photo') : '';
  const text = s.translation?.text || s.text || s.article?.title || quote || media;
  return text.length > SNIPPET_LEN ? text.slice(0, SNIPPET_LEN) + '…' : text;
}

const groupSize = it => 1 + it.similar.length;

// sortCategories — Opinion first, Other last, the rest by size
const sortCategories = counts => Object.keys(counts)
  .sort((a, b) => (b === 'Opinion') - (a === 'Opinion') || (a === 'Other') - (b === 'Other') || counts[b] - counts[a]);

function digestMeta(digest, all, groups, posts) {
  if (!all.length) return '';
  const { platform } = view;
  const hidden = digest.hidden?.[platform] ? ` · ${digest.hidden[platform]} already read, hidden` : '';
  return `Updated ${fmtClock(digest.createdAt)} · ${posts} ${platformLabel(platform)} posts in ${groups} groups${hidden}`;
}

function emptyText(all) {
  if (all.length) return `No ${platformLabel(view.platform)} posts were read this run.`;
  return view.hasKey ? 'No posts yet. Press Run.' : 'Add your Gemini API key in Settings, then press Run.';
}

function renderDigest(digest) {
  view.digest = digest;
  const all = digest?.items || [];
  const byPlatform = { x: 0, threads: 0 };
  for (const it of all) byPlatform[it.post.platform] += groupSize(it);
  for (const b of tabButtons()) b.querySelector('.count').textContent = all.length ? String(byPlatform[b.dataset.platform]) : '';

  const items = all.filter(it => it.post.platform === view.platform);
  $('digest-meta').textContent = digestMeta(digest, all, items.length, byPlatform[view.platform]);
  $('empty').hidden = items.length > 0;
  $('empty').textContent = emptyText(all);

  const counts = {};
  for (const it of items) counts[it.category] = (counts[it.category] || 0) + groupSize(it);
  const cats = sortCategories(counts);
  if (view.category !== ALL && !counts[view.category]) view.category = ALL;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  $('chips').replaceChildren(...(cats.length > 1 ? [ALL, ...cats] : []).map(c => h('button', {
    'aria-pressed': String(c === view.category),
    onclick: () => { view.category = c; renderDigest(digest); },
  }, c === ALL ? `${ALL} ${total}` : `${c} ${counts[c]}`)));

  const shown = view.category === ALL ? cats : [view.category];
  $('items').replaceChildren(...shown.flatMap(c => [
    h('h3', { class: 'cat-head' }, c, h('span', { class: 'muted' }, ` ${counts[c]}`)),
    ...items.filter(it => it.category === c).map(itemBlock),
  ]));
}

function itemBlock(it) {
  const p = it.post;
  const similarList = it.similar.length ? h('div', { class: 'similar', hidden: true },
    ...it.similar.map(s => h('div', { class: 'sim' },
      h('b', {}, '@' + s.author.handle),
      h('span', { class: 'sim-text' }, snippet(s)),
      h('button', { class: 'link', onclick: () => openPost(s.url) }, 'Open'),
    ))) : null;
  const similarBtn = similarList ? h('button', {
    class: 'link',
    onclick: () => { similarList.hidden = !similarList.hidden; },
  }, `+${it.similar.length} similar`) : null;

  return h('article', { class: 'item' },
    postCard(p),
    h('div', { class: 'btn-row' },
      h('button', { class: 'link', onclick: () => openPost(p.url) }, `Open on ${platformLabel(p.platform)}`),
      similarBtn,
    ),
    similarList,
  );
}

// renderRetry — Retry on the status card and the top button, counting down to the automatic retry
let retryTimer = null;
function renderRetry(state) {
  clearTimeout(retryTimer);
  if (!state) return;
  const left = (state.retryAt || 0) - Date.now();
  const waiting = left > 0;
  const stuck = state.retryAt && left < -15000;
  const label = waiting ? `Retry in ${mmss(left + 999)}` : state.retryAt && !stuck ? 'Retrying…' : 'Retry';
  for (const btn of [$('run'), $('status-retry')]) {
    if (!btn) continue;
    btn.textContent = label;
    btn.disabled = Boolean(state.retryAt) && !stuck;
  }
  if (waiting) retryTimer = setTimeout(() => renderRetry(state), (left % 1000) + 20);
  else if (state.retryAt && !stuck) retryTimer = setTimeout(() => renderRetry(state), 1000);
}

function retryNow() {
  call({ type: 'summarize:retry' }).catch(showError).finally(renderFeed);
}

async function onRun() {
  const run = $('run');
  if (run.dataset.mode === 'retry') return retryNow();
  if (run.disabled) return;
  run.disabled = true;
  await call({ type: 'crawl:start' }).catch(showError);
  renderFeed();
}

export function initFeed() {
  chrome.windows.getCurrent().then(w => { panelWindowId = w.id; });
  for (const b of tabButtons()) b.onclick = () => setPlatform(b.dataset.platform);
  $('run').onclick = onRun;
  $('unblock').onclick = () => call({ type: 'unblock:toggle' }).catch(showError).finally(renderUnblock);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderUnblock(); });
  setPlatform(view.platform);
}
