import { dayKey, nextReset, fmtDuration, fmtClock, fmtHour } from '../lib/time.js';
import { FEED_DOMAINS, hostMatches, normalizeDomain } from '../lib/sites.js';
import { MAX_RUNS, CACHE_KEYS, getSettings, saveSettings, getUsage, getUnblock, unblockState } from '../lib/store.js';
import { h, postCard } from './cards.js';
import { listModels, isModelId, isTextModel } from '../lib/gemini.js';
import { QUIZ_LENGTH, makeQuestion } from '../lib/quiz.js';
import { UPDATE_CMD, isNewer } from '../lib/update.js';

const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);
const PLATFORM_LABEL = { x: 'X', threads: 'Threads' };

let category = 'All';
let editingSite = null;
let platform = localStorage.getItem('platform') === 'threads' ? 'threads' : 'x';
let lastDigest = null;
let hasKey = true;
const DONE_MS = 5 * 60000;
const digestKey = d => (d ? `${d.createdAt}:${d.items?.length}` : '');

function showSettings(open) {
  $('view-feed').hidden = open;
  $('view-settings').hidden = !open;
  $('platform-tabs').hidden = open;
  $('settings-btn').setAttribute('aria-pressed', String(open));
  document.body.classList.toggle('in-settings', open);
  if (open) getSettings().then(s => fillModels(s.apiKey, s.model));
}
$('settings-btn').onclick = () => showSettings($('view-settings').hidden);

function setPlatform(p) {
  platform = p;
  localStorage.setItem('platform', p);
  category = 'All';
  document.body.classList.toggle('p-x', p === 'x');
  document.body.classList.toggle('p-threads', p === 'threads');
  for (const b of document.querySelectorAll('#platform-tabs button')) b.setAttribute('aria-selected', String(b.dataset.platform === p));
  renderDigest(lastDigest);
}
for (const b of document.querySelectorAll('#platform-tabs button')) b.onclick = () => setPlatform(b.dataset.platform);

async function call(msg) {
  const r = await send(msg);
  if (r?.error) throw new Error(r.error);
  return r;
}

// renderFeed — run button, status, digest
async function renderFeed() {
  const [settings, usage, local] = await Promise.all([
    getSettings(),
    getUsage(),
    chrome.storage.local.get(['crawlState', 'digest', 'rawPosts']),
  ]);
  const state = local.crawlState || { status: 'idle' };
  const runsLeft = usage.day === dayKey() ? Math.max(0, MAX_RUNS - usage.runs) : MAX_RUNS;
  hasKey = Boolean(settings.apiKey);
  const hasRaw = Boolean(local.rawPosts?.posts?.length);
  const retry = state.status === 'error' && state.stage === 'ai' && hasRaw;
  renderRun(state, runsLeft, retry);
  renderStatus(state, hasRaw);
  renderRetry(retry ? state : null);
  if (digestKey(local.digest) !== digestKey(lastDigest) || !$('items').childElementCount) renderDigest(local.digest);
}

// renderRun — Run, Reading, Done (green, 5 min), Last Run
let doneTimer = null;
let seenDoneAt = null;
function renderRun(state, runsLeft, retry) {
  const run = $('run');
  run.dataset.mode = retry ? 'retry' : 'run';
  if (retry) {
    run.className = 'run-btn ready retry';
    run.title = 'Organize the posts already read. Doesn\'t use up a run.';
    clearTimeout(doneTimer);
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
  else if (!hasKey) tip = 'Add your Gemini API key in Settings first';
  run.textContent = label;
  run.className = `run-btn ${cls}`;
  run.title = tip;
  run.disabled = cls !== 'ready' || !hasKey;
  clearTimeout(doneTimer);
  if (doneFor > 0) doneTimer = setTimeout(renderFeed, doneFor + 100);
  if (doneFor > 0 && state.doneAt !== seenDoneAt) window.scrollTo({ top: 0, behavior: 'smooth' });
  seenDoneAt = state.doneAt;
}

// renderUnblock — timer button: start, pause, resume; grey during the 6-hour gap
let unblockSeq = 0;
let unblockTick = null;
async function renderUnblock() {
  const seq = ++unblockSeq;
  const st = unblockState(await getUnblock());
  if (seq !== unblockSeq) return;
  clearTimeout(unblockTick);
  unblockTick = setTimeout(renderUnblock, st.status === 'running' ? (st.leftMs % 1000) + 20 : 1000);
  const btn = $('unblock');
  btn.className = `timer-btn ${st.status}`;
  btn.disabled = st.status === 'cooldown';
  $('unblock-time').textContent = ['running', 'paused', 'away'].includes(st.status) ? mmss(st.leftMs) : '';
  btn.title = {
    ready: 'Open X and Threads for 15 minutes',
    running: `Pause · ${mmss(st.leftMs)} left`,
    paused: `Resume · ${mmss(st.leftMs)} left`,
    away: `Paused while X and Threads aren't the open tab · ${mmss(st.leftMs)} left. Resumes when you go back. Click to pause fully.`,
    expired: 'Time\'s up',
    cooldown: `Next 15 minutes at ${fmtClock(st.until)}`,
  }[st.status];
  btn.setAttribute('aria-label', btn.title);
}

const mmss = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

$('unblock').onclick = () => call({ type: 'unblock:toggle' }).catch(e => alert(e.message)).finally(renderUnblock);
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderUnblock(); });

// errorText — says whether Retry happens by itself or needs a press
function errorText(state, hasRaw) {
  const msg = state.message || 'Something went wrong.';
  if (state.stage !== 'ai' || !hasRaw) return msg;
  if (state.retryAt) return `${msg} Auto retry when the countdown ends.`;
  return /retry/i.test(msg) ? msg : `${msg} Press Retry.`;
}

function renderStatus(state, hasRaw) {
  const box = $('status');
  box.replaceChildren();
  box.className = 'status';
  box.hidden = false;
  if (state.status === 'crawling') {
    const n = state.counts?.[state.platform] || 0;
    const target = state.target || 100;
    box.append(
      h('div', { class: 'spinner' }),
      h('div', { class: 'body' },
        h('p', {}, `Reading ${PLATFORM_LABEL[state.platform] || 'feeds'}… ${Math.min(n, target)} / ${target}`),
        h('div', { class: 'progress' }, h('div', { style: `width:${Math.min(100, (n / target) * 100)}%` })),
        h('p', { class: 'muted small' }, state.visible
          ? `${PLATFORM_LABEL[state.platform] || 'The site'} refused background loading, so the crawler window is showing. Keep it visible until it finishes.`
          : 'Reading in a minimized window. You can keep browsing.'),
        h('div', { class: 'status-actions' }, h('button', { onclick: () => call({ type: 'crawl:cancel' }) }, 'Cancel')),
      ),
    );
  } else if (state.status === 'summarizing') {
    box.append(h('div', { class: 'spinner' }), h('div', { class: 'body' }, h('p', {}, 'Organizing posts with Gemini…')));
  } else if (state.status === 'error') {
    box.classList.add('error');
    box.append(h('div', { class: 'body' },
      h('p', {}, errorText(state, hasRaw)),
      state.stage === 'ai' && hasRaw
        ? h('div', { class: 'status-actions' }, h('button', { id: 'status-retry', class: 'primary retry', onclick: retryNow }, 'Retry'))
        : null,
    ));
  } else {
    box.hidden = true;
  }
}

// snippet — one-line preview for a similar post
function snippet(s) {
  const text = s.translation?.text || s.text || s.article?.title || (s.quoted ? `Quote: ${s.quoted.text || s.quoted.article?.title || ''}` : '') || (s.media?.length ? (s.media[0].video ? 'Video' : 'Photo') : '');
  return text.length > 110 ? text.slice(0, 110) + '…' : text;
}

function renderDigest(digest) {
  lastDigest = digest;
  const all = digest?.items || [];
  const byPlatform = { x: 0, threads: 0 };
  for (const it of all) byPlatform[it.post.platform] += 1 + it.similar.length;
  for (const b of document.querySelectorAll('#platform-tabs button')) {
    b.querySelector('.count').textContent = all.length ? String(byPlatform[b.dataset.platform]) : '';
  }
  $('digest-meta').textContent = all.length
    ? `Updated ${fmtClock(digest.createdAt)} · ${byPlatform[platform]} ${PLATFORM_LABEL[platform]} posts in ${all.filter(it => it.post.platform === platform).length} groups${digest.hidden?.[platform] ? ` · ${digest.hidden[platform]} already read, hidden` : ''}`
    : '';

  const items = all.filter(it => it.post.platform === platform);
  const empty = $('empty');
  empty.hidden = items.length > 0;
  empty.textContent = all.length
    ? `No ${PLATFORM_LABEL[platform]} posts were read this run.`
    : hasKey ? 'No posts yet. Press Run.' : 'Add your Gemini API key in Settings, then press Run.';

  const counts = {};
  for (const it of items) counts[it.category] = (counts[it.category] || 0) + 1 + it.similar.length;
  const cats = Object.keys(counts).sort((a, b) => (b === 'Opinion') - (a === 'Opinion') || (a === 'Other') - (b === 'Other') || counts[b] - counts[a]);
  if (category !== 'All' && !counts[category]) category = 'All';
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  $('chips').replaceChildren(...(cats.length > 1 ? ['All', ...cats] : []).map(c => h('button', {
    'aria-pressed': String(c === category),
    onclick: () => { category = c; renderDigest(digest); },
  }, c === 'All' ? `All ${total}` : `${c} ${counts[c]}`)));

  const shown = category === 'All' ? cats : [category];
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
      h('button', { class: 'link', onclick: () => openPost(p.url) }, `Open on ${PLATFORM_LABEL[p.platform]}`),
      similarBtn,
    ),
    similarList,
  );
}

let panelWindowId = null;
chrome.windows.getCurrent().then(w => { panelWindowId = w.id; });

function openPost(url) {
  call({ type: 'open:post', url, windowId: panelWindowId }).catch(e => alert(e.message));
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
  call({ type: 'summarize:retry' }).catch(e => alert(e.message)).finally(renderFeed);
}

$('run').onclick = async () => {
  if ($('run').dataset.mode === 'retry') return retryNow();
  if ($('run').disabled) return;
  $('run').disabled = true;
  try {
    await call({ type: 'crawl:start' });
  } catch (e) {
    alert(e.message);
  }
  renderFeed();
};

// flash — confirms on the button itself, width held so nothing shifts
function flash(btn, text, ms = 1500) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.textContent = text;
  clearTimeout(btn.flashTimer);
  btn.flashTimer = setTimeout(() => { btn.textContent = btn.dataset.label; btn.style.minWidth = ''; }, ms);
}

// settings — Gemini
const MODEL_LIST_TTL = 10 * 60000;
async function fillModels(apiKey, chosen) {
  const sel = $('model');
  let { modelList, goneModels = [] } = await chrome.storage.local.get(['modelList', 'goneModels']);
  if (apiKey && (!modelList || modelList.key !== apiKey.slice(-6) || !(Date.now() - modelList.at < MODEL_LIST_TTL))) {
    const sameKey = modelList?.key === apiKey.slice(-6);
    if (!sameKey) $('model-note').textContent = 'Loading models…';
    try {
      modelList = { key: apiKey.slice(-6), at: Date.now(), models: await listModels(apiKey) };
      await chrome.storage.local.set({ modelList });
      $('model-note').textContent = '';
    } catch (e) {
      $('model-note').textContent = `Couldn't load models: ${e.message}`;
    }
  }
  const models = (modelList?.models || []).filter(m => isTextModel(m) && !goneModels.includes(m.id));
  if (isModelId(chosen) && !models.some(m => m.id === chosen)) models.unshift({ id: chosen, label: chosen });
  sel.replaceChildren(h('option', { value: 'auto' }, 'Auto (switches if one is busy or at its limit)'),
    ...models.map(m => h('option', { value: m.id }, `${m.label} · ${m.id}`)));
  sel.value = isModelId(chosen) ? chosen : 'auto';
}

async function fillAiSettings() {
  const s = await getSettings();
  $('api-key').value = s.apiKey;
  await fillModels(s.apiKey, s.model);
  $('per-platform').value = s.postsPerPlatform;
}

const clampNum = (v, min, max, dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};

$('save-ai').onclick = async () => {
  const s = await getSettings();
  s.apiKey = $('api-key').value.trim();
  s.model = $('model').value || 'auto';
  s.postsPerPlatform = clampNum($('per-platform').value, 30, 200, 100);
  delete s.maxResults;
  await saveSettings(s);
  $('per-platform').value = s.postsPerPlatform;
  flash($('save-ai'), 'Saved');
  await fillModels(s.apiKey, s.model);
};

$('model').onchange = async () => {
  const s = await getSettings();
  s.model = $('model').value || 'auto';
  await saveSettings(s);
  flash($('save-ai'), 'Saved');
};

$('toggle-key').onclick = () => {
  const input = $('api-key');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  $('toggle-key').textContent = show ? 'Hide' : 'Show';
};

async function renderSignIn() {
  const status = await call({ type: 'signin:status' }).catch(() => null);
  for (const p of ['x', 'threads']) {
    const name = PLATFORM_LABEL[p];
    const signedIn = Boolean(status?.[p]);
    $(`signin-${p}`).replaceChildren(h('span', { class: signedIn ? 'pill ok' : 'pill' }, signedIn ? 'Connected' : 'Not connected'));
    const btn = $(`login-${p}`);
    btn.textContent = signedIn ? 'Sign out' : 'Sign in';
    btn.className = signedIn ? 'btn sm' : 'btn sm primary';
    btn.onclick = signedIn
      ? async () => {
        if (!confirm(`Sign out of ${name} in this browser? The crawler can't read ${name} until you sign in again.`)) return;
        await call({ type: 'signout', platform: p }).catch(e => alert(e.message));
        renderSignIn();
      }
      : () => call({ type: 'open:login', platform: p }).then(renderSignIn, e => alert(e.message));
  }
}

// settings — blocked sites
function limitSelects(hSel, mSel, minutes) {
  hSel.replaceChildren(...Array.from({ length: 13 }, (_, i) => h('option', { value: i }, String(i))));
  mSel.replaceChildren(...Array.from({ length: 12 }, (_, i) => h('option', { value: i * 5 }, String(i * 5).padStart(2, '0'))));
  hSel.value = String(Math.floor(minutes / 60));
  mSel.value = String(minutes % 60 - (minutes % 5));
}
limitSelects($('site-h'), $('site-m'), 60);

async function updateSites(fn) {
  const s = await getSettings();
  s.sites = fn(s.sites);
  await saveSettings(s);
  await call({ type: 'sites:changed' });
}

function setLimit(id, minutes) {
  return updateSites(sites => sites.map(site => {
    if (site.id !== id) return site;
    if (minutes <= site.limitMinutes) return { ...site, limitMinutes: minutes, pendingLimit: null };
    return { ...site, pendingLimit: minutes };
  }));
}

async function renderSites() {
  if (editingSite) return;
  const [settings, usage] = await Promise.all([getSettings(), getUsage()]);
  const today = usage.day === dayKey();
  const reset = fmtHour(nextReset());
  $('sites').replaceChildren(...settings.sites.map(site => {
    const used = today ? usage.seconds[site.id] || 0 : 0;
    const limit = site.limitMinutes * 60;
    const over = used >= limit;
    const tags = [];
    if (over) tags.push(`Blocked until ${reset}`);
    if (site.pendingLimit != null) tags.push(`Limit becomes ${fmtDuration(site.pendingLimit * 60)} at ${reset}`);
    if (site.pendingRemove) tags.push(`Removing at ${reset}`);
    return h('div', { class: 'site', 'data-domain': site.domain },
      h('div', { class: 'site-main' },
        h('div', { class: 'site-name' }, site.domain),
        h('div', { class: 'meta' }, `${fmtDuration(used)} of ${fmtDuration(limit)} used today`),
      ),
      h('div', { class: over ? 'progress over' : 'progress' }, h('div', { style: `width:${limit ? Math.min(100, (used / limit) * 100) : 100}%` })),
      tags.length ? h('div', { class: 'tags' }, ...tags.map(t => h('div', { class: 'tag' }, t))) : null,
      site.exceptions.length ? h('div', { class: 'meta allowed' }, 'Allowed: ' + site.exceptions.join(', ')) : null,
      h('div', { class: 'btns' },
        h('button', { class: 'btn sm', onclick: () => editSite(site) }, 'Edit'),
        site.pendingRemove
          ? h('button', { class: 'btn sm', onclick: () => updateSites(ss => ss.map(x => (x.id === site.id ? { ...x, pendingRemove: false } : x))) }, 'Keep')
          : h('button', { class: 'btn sm danger', onclick: () => updateSites(ss => ss.map(x => (x.id === site.id ? { ...x, pendingRemove: true } : x))) }, 'Remove'),
      ),
    );
  }));
}

function editSite(site) {
  editingSite = site.id;
  const hSel = h('select');
  const mSel = h('select');
  limitSelects(hSel, mSel, site.pendingLimit ?? site.limitMinutes);
  const done = () => { editingSite = null; renderSites(); };
  const row = h('div', { class: 'site editing' },
    h('div', { class: 'site-main' },
      h('div', { class: 'site-name' }, site.domain),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'Hours'), hSel), h('label', { class: 'field' }, h('span', {}, 'Minutes'), mSel)),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn sm primary', onclick: async () => {
          await setLimit(site.id, Number(hSel.value) * 60 + Number(mSel.value));
          done();
        } }, 'Save'),
        h('button', { class: 'btn sm', onclick: done }, 'Cancel'),
      ),
    ),
  );
  const current = [...$('sites').children].find(r => r.dataset.domain === site.domain);
  if (current) current.replaceWith(row);
}

$('add-site').onsubmit = async e => {
  e.preventDefault();
  const note = $('site-note');
  note.textContent = '';
  const domain = normalizeDomain($('site-domain').value);
  if (!domain) { note.textContent = 'Enter a site like youtube.com.'; return; }
  if (FEED_DOMAINS.some(d => hostMatches(domain, d))) { note.textContent = 'X and Threads are already blocked.'; return; }
  const exceptions = [];
  for (const raw of $('site-exceptions').value.split(/[\s,]+/).filter(Boolean)) {
    const ex = normalizeDomain(raw);
    if (!ex || ex === domain || !hostMatches(ex, domain)) { note.textContent = `“${raw}” must be part of ${domain}, like music.${domain}.`; return; }
    exceptions.push(ex);
  }
  const settings = await getSettings();
  if (settings.sites.some(s => s.domain === domain)) { note.textContent = `${domain} is already in the list.`; return; }
  const limitMinutes = Number($('site-h').value) * 60 + Number($('site-m').value);
  await updateSites(sites => [...sites, {
    id: crypto.randomUUID(), domain, exceptions, limitMinutes, pendingLimit: null, pendingRemove: false,
  }]);
  $('site-domain').value = '';
  $('site-exceptions').value = '';
  note.textContent = '';
  flash(e.submitter || $('add-site').querySelector('[type=submit]'), 'Added');
};

// settings — Device Lock and cache
let quiz = null;

async function renderHelper() {
  const { helper, helperUninstall } = await chrome.storage.session.get(['helper', 'helperUninstall']);
  $('helper').replaceChildren(h('span', { class: helper === 'ok' ? 'pill ok' : 'pill' }, helper === 'ok' ? 'Connected' : helper === 'missing' ? 'Not installed' : 'Checking…'));
  if (quiz) return;
  const tools = $('lock-tools');
  if (helper === 'missing') {
    tools.replaceChildren(installSteps('Without it, turning off the extension removes all blocks. To install it, open Terminal in the Socmed Snip & Block folder (the one with README.md) and run:'));
  } else if (helper === 'ok' && !helperUninstall) {
    tools.replaceChildren(installSteps('Your Device Lock needs an update to keep sites blocked when the extension is off. Open Terminal in the Socmed Snip & Block folder (the one with README.md) and run the installer once more:'));
  } else if (helper === 'ok') {
    tools.replaceChildren(h('div', { class: 'list' }, h('div', { class: 'line' },
      h('span', { class: 'line-label grow' }, 'Remove the Device Lock from this Mac'),
      h('button', { class: 'btn sm danger', onclick: startQuiz }, 'Uninstall'),
    )));
  } else {
    tools.replaceChildren();
  }
}

const INSTALL_CMD = 'bash helper/install.sh';

function copyButton(text) {
  const btn = h('button', { class: 'btn sm', onclick: async () => {
    await navigator.clipboard.writeText(text);
    flash(btn, 'Copied');
  } }, 'Copy');
  return btn;
}

function installSteps(text) {
  return h('div', { class: 'stack' },
    h('p', { class: 'hint' }, text),
    h('div', { class: 'cmd' }, h('code', {}, INSTALL_CMD), copyButton(INSTALL_CMD)),
    h('p', { class: 'hint' }, 'It asks for your Mac password. Restart the browser afterwards, then press Check again.'),
  );
}

$('helper-check').onclick = async () => {
  $('helper-check').disabled = true;
  await call({ type: 'helper:check' }).catch(() => {});
  $('helper-check').disabled = false;
  renderHelper();
};

// startQuiz — QUIZ_LENGTH questions before the uninstall command shows; closing the panel starts over
function startQuiz() {
  quiz = { done: 0, q: makeQuestion() };
  renderQuiz();
}

function stopQuiz() {
  quiz = null;
  renderHelper();
}

function renderQuiz() {
  const input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', class: 'quiz-input', 'aria-label': 'Answer' });
  const next = h('button', { class: 'btn primary', type: 'submit' }, 'Next');
  const form = h('form', { class: 'quiz-q' }, h('span', { class: 'quiz-expr' }, `${quiz.q.text} =`), input, next);
  form.onsubmit = e => {
    e.preventDefault();
    const value = input.value.trim().replace(/^−/, '-');
    if (value !== '' && Number(value) === quiz.q.answer) {
      quiz.done += 1;
      if (quiz.done >= QUIZ_LENGTH) return renderUninstall();
      quiz.q = makeQuestion();
      return renderQuiz();
    }
    input.classList.add('wrong');
    next.textContent = 'Try again';
    input.select();
  };
  $('lock-tools').replaceChildren(h('div', { class: 'quiz' },
    h('p', { class: 'hint' }, `Answer ${QUIZ_LENGTH} math questions to get the uninstall command.`),
    h('div', { class: 'quiz-top' },
      h('span', { class: 'note' }, `Question ${quiz.done + 1} of ${QUIZ_LENGTH}`),
      h('button', { class: 'btn text', type: 'button', onclick: stopQuiz }, 'Cancel'),
    ),
    h('div', { class: 'progress' }, h('div', { style: `width:${(quiz.done / QUIZ_LENGTH) * 100}%` })),
    form,
  ));
  input.focus();
}

const UNINSTALL_CMD = 'bash "/Library/Application Support/SocmedBlocker/uninstall.sh"';

async function renderUninstall() {
  const done = h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: stopQuiz }, 'Done'));
  $('lock-tools').replaceChildren(h('p', { class: 'hint' }, 'Getting your code…'));
  let r;
  try {
    r = await call({ type: 'helper:code' });
  } catch (e) {
    if (quiz) $('lock-tools').replaceChildren(h('div', { class: 'stack' }, h('p', { class: 'hint' }, e.message), done));
    return;
  }
  if (!quiz) return;
  const cmd = `${UNINSTALL_CMD} ${r.code}`;
  $('lock-tools').replaceChildren(h('div', { class: 'stack' },
    h('p', { class: 'hint' }, 'Run this in Terminal. It asks for your Mac password, then removes the Device Lock. The extension itself keeps blocking in the browser.'),
    h('div', { class: 'cmd' }, h('code', {}, cmd), copyButton(cmd)),
    h('p', { class: 'hint' }, `This code works until ${fmtClock(r.expires)}. Getting a new code cancels this one.`),
    done,
  ));
}

// renderUpdate — banner when GitHub has a newer version; Update now copies the Terminal command
let updateOpen = false;
let updatePoll = null;

async function renderUpdate() {
  const { update } = await chrome.storage.local.get('update');
  const current = chrome.runtime.getManifest().version;
  const box = $('update');
  if (!isNewer(update?.latest, current)) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const steps = updateOpen ? h('div', { class: 'stack' },
    h('ol', {},
      h('li', {}, 'Open the Terminal app (press ⌘ + Space, type Terminal, press Enter).'),
      h('li', {}, 'Paste the command (⌘ + V) and press Enter.'),
      h('li', {}, 'When it says Done, the extension restarts by itself. Click its icon to open the side panel again.'),
    ),
    h('div', { class: 'cmd' }, h('code', {}, UPDATE_CMD), copyButton(UPDATE_CMD)),
  ) : null;
  box.replaceChildren(
    h('div', { class: 'line' },
      h('span', { class: 'grow' }, `Update available: ${update.latest} (you have ${current})`),
      updateOpen ? null : h('button', { class: 'btn sm primary', onclick: startUpdate }, 'Update now'),
    ),
    ...(steps ? [steps] : []),
  );
}

async function startUpdate() {
  await navigator.clipboard.writeText(UPDATE_CMD).catch(() => {});
  updateOpen = true;
  await renderUpdate();
  flash($('update').querySelector('.cmd .btn'), 'Copied');
  clearInterval(updatePoll);
  updatePoll = setInterval(() => send({ type: 'update:reload' }).catch(() => {}), 3000);
}

async function renderCache() {
  const bytes = await chrome.storage.local.getBytesInUse(CACHE_KEYS);
  const size = bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
  $('cache-size').textContent = bytes ? size : 'Empty';
  $('clear-cache').disabled = !bytes;
}

$('clear-cache').onclick = async () => {
  if (!confirm('Clear saved posts and the organized list? This doesn\'t give back any runs.')) return;
  await call({ type: 'cache:clear' });
  renderCache();
};

async function renderRunLog() {
  const { lastRun } = await chrome.storage.local.get('lastRun');
  $('run-log').textContent = lastRun ? `Run at ${new Date(lastRun.startedAt).toLocaleString()}\n${lastRun.lines.join('\n')}` : 'No run yet.';
  $('copy-run-log').disabled = !lastRun;
}

$('copy-run-log').onclick = async () => {
  await navigator.clipboard.writeText($('run-log').textContent);
  flash($('copy-run-log'), 'Copied');
};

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

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && (changes.helper || changes.helperUninstall)) renderHelper();
  if (area !== 'local') return;
  if (changes.crawlState || changes.digest || changes.usage || changes.settings || changes.rawPosts) renderFeed();
  if (changes.usage || changes.settings) renderSites();
  if (changes.digest || changes.rawPosts || changes.readIds) renderCache();
  if (changes.lastRun) renderRunLog();
  if (changes.unblock) renderUnblock();
  if (changes.update) renderUpdate();
});

setPlatform(platform);
setInterval(renderAll, 30000);
window.addEventListener('focus', renderSignIn);
chrome.cookies.onChanged.addListener(({ cookie }) => {
  if (['auth_token', 'sessionid'].includes(cookie.name)) renderSignIn();
});
fillAiSettings();
renderAll();

// toTop — shows at the end of the page
function syncToTop() {
  const el = document.documentElement;
  const atEnd = window.scrollY > window.innerHeight * 0.5 && window.scrollY + window.innerHeight >= el.scrollHeight - 80;
  $('to-top').classList.toggle('show', atEnd);
  $('to-top').tabIndex = atEnd ? 0 : -1;
}
$('to-top').onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
window.addEventListener('scroll', syncToTop, { passive: true });
window.addEventListener('resize', syncToTop);
new ResizeObserver(syncToTop).observe(document.body);
