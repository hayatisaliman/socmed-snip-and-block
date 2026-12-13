import { dayKey, nextReset, fmtDuration, fmtHour } from '../lib/time.js';
import { FEED_DOMAINS, hostMatches, normalizeDomain } from '../lib/sites.js';
import { getSettings, saveSettings, getUsage } from '../lib/store.js';
import { $, h, call, send, flash, progressBar } from './ui.js';

const MAX_HOURS = 12;
const MINUTE_STEP = 5;
const DEFAULT_LIMIT_MIN = 60;

let editingSite = null;

function limitSelects(hSel, mSel, minutes) {
  hSel.replaceChildren(...Array.from({ length: MAX_HOURS + 1 }, (_, i) => h('option', { value: i }, String(i))));
  mSel.replaceChildren(...Array.from({ length: 60 / MINUTE_STEP }, (_, i) => h('option', { value: i * MINUTE_STEP }, String(i * MINUTE_STEP).padStart(2, '0'))));
  hSel.value = String(Math.floor(minutes / 60));
  mSel.value = String(minutes % 60 - (minutes % MINUTE_STEP));
}

const selectedMinutes = (hSel, mSel) => Number(hSel.value) * 60 + Number(mSel.value);

async function updateSites(fn) {
  const s = await getSettings();
  s.sites = fn(s.sites);
  await saveSettings(s);
  await call({ type: 'sites:changed' });
}

const patchSite = (id, patch) => updateSites(sites => sites.map(s => (s.id === id ? { ...s, ...patch } : s)));

// setLimit — lowering applies now; raising waits for the next reset
function setLimit(id, minutes) {
  return updateSites(sites => sites.map(s => {
    if (s.id !== id) return s;
    return minutes <= s.limitMinutes ? { ...s, limitMinutes: minutes, pendingLimit: null } : { ...s, pendingLimit: minutes };
  }));
}

function siteTags(site, over, reset) {
  const tags = [];
  if (over) tags.push(`Blocked until ${reset}`);
  if (site.pendingLimit != null) tags.push(`Limit becomes ${fmtDuration(site.pendingLimit * 60)} at ${reset}`);
  if (site.pendingRemove) tags.push(`Removing at ${reset}`);
  return tags;
}

function siteRow(site, used, reset) {
  const limit = site.limitMinutes * 60;
  const over = used >= limit;
  const tags = siteTags(site, over, reset);
  return h('div', { class: 'site', 'data-domain': site.domain },
    h('div', { class: 'site-main' },
      h('div', { class: 'site-name' }, site.domain),
      h('div', { class: 'meta' }, `${fmtDuration(used)} of ${fmtDuration(limit)} used today`),
    ),
    progressBar(limit ? used / limit : 1, over ? 'progress over' : 'progress'),
    tags.length ? h('div', { class: 'tags' }, ...tags.map(t => h('div', { class: 'tag' }, t))) : null,
    site.exceptions.length ? h('div', { class: 'meta allowed' }, 'Allowed: ' + site.exceptions.join(', ')) : null,
    h('div', { class: 'btns' },
      h('button', { class: 'btn sm', onclick: () => editSite(site) }, 'Edit'),
      site.pendingRemove
        ? h('button', { class: 'btn sm', onclick: () => patchSite(site.id, { pendingRemove: false }) }, 'Keep')
        : h('button', { class: 'btn sm danger', onclick: () => patchSite(site.id, { pendingRemove: true }) }, 'Remove'),
    ),
  );
}

export async function renderSites() {
  if (editingSite) return;
  const [settings, usage] = await Promise.all([getSettings(), getUsage()]);
  const today = usage.day === dayKey();
  if (!today) send({ type: 'limits:check' }).catch(() => {});
  const reset = fmtHour(nextReset());
  $('sites').replaceChildren(...settings.sites.map(site => siteRow(site, today ? usage.seconds[site.id] || 0 : 0, reset)));
}

function editSite(site) {
  editingSite = site.id;
  const hSel = h('select');
  const mSel = h('select');
  limitSelects(hSel, mSel, site.pendingLimit ?? site.limitMinutes);
  const done = () => { editingSite = null; renderSites(); };
  const save = async () => {
    await setLimit(site.id, selectedMinutes(hSel, mSel));
    done();
  };
  const row = h('div', { class: 'site editing' },
    h('div', { class: 'site-main' },
      h('div', { class: 'site-name' }, site.domain),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'Hours'), hSel), h('label', { class: 'field' }, h('span', {}, 'Minutes'), mSel)),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn sm primary', onclick: save }, 'Save'),
        h('button', { class: 'btn sm', onclick: done }, 'Cancel'),
      ),
    ),
  );
  const current = [...$('sites').children].find(r => r.dataset.domain === site.domain);
  if (current) current.replaceWith(row);
}

// readNewSite — validated form values, or an error message
function readNewSite(sites) {
  const domain = normalizeDomain($('site-domain').value);
  if (!domain) return { error: 'Enter a site like youtube.com.' };
  if (FEED_DOMAINS.some(d => hostMatches(domain, d))) return { error: 'X and Threads are already blocked.' };
  const exceptions = [];
  for (const raw of $('site-exceptions').value.split(/[\s,]+/).filter(Boolean)) {
    const ex = normalizeDomain(raw);
    if (!ex || ex === domain || !hostMatches(ex, domain)) return { error: `“${raw}” must be part of ${domain}, like music.${domain}.` };
    exceptions.push(ex);
  }
  if (sites.some(s => s.domain === domain)) return { error: `${domain} is already in the list.` };
  return { domain, exceptions };
}

async function addSite(e) {
  e.preventDefault();
  const note = $('site-note');
  note.textContent = '';
  const { error, domain, exceptions } = readNewSite((await getSettings()).sites);
  if (error) {
    note.textContent = error;
    return;
  }
  const limitMinutes = selectedMinutes($('site-h'), $('site-m'));
  await updateSites(sites => [...sites, {
    id: crypto.randomUUID(), domain, exceptions, limitMinutes, pendingLimit: null, pendingRemove: false,
  }]);
  $('site-domain').value = '';
  $('site-exceptions').value = '';
  flash(e.submitter || $('add-site').querySelector('[type=submit]'), 'Added');
}

export function initSites() {
  limitSelects($('site-h'), $('site-m'), DEFAULT_LIMIT_MIN);
  $('add-site').onsubmit = addSite;
}
