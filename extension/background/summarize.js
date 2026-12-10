import { getSettings } from '../lib/store.js';
import { PLATFORM_IDS, platformLabel } from '../lib/platforms.js';
import { curate, translatePosts, LIMIT_COOLDOWN_MS } from '../lib/gemini.js';
import { run, ALARMS, withKeepAlive, setCrawlState } from './common.js';
import { note } from './runlog.js';

const STORIES_KEEP = 150;
const STORIES_SEND = 80;
const RETRY_WAIT_MS = 60000;
const MAX_AUTO_RETRIES = 15;

const secondsSince = t0 => ((Date.now() - t0) / 1000).toFixed(1);
const retryable = e => e?.status === 429 || e?.status === 0 || e?.status >= 500;

// storyText — what a group is about, short, for Gemini to compare with later runs
function storyText(it) {
  const p = it.post;
  const t = [p.article?.title, p.text, p.quoted?.text].filter(Boolean).join(' — ').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  return t.length >= 15 ? t.slice(0, 140) : null;
}

// translateItems — English versions of non-English lead posts; a failure keeps the originals
async function translateItems(items, settings, model, signal) {
  if (!model || !items.length) return;
  const t0 = Date.now();
  try {
    const leads = items.map(it => it.post);
    const map = await translatePosts(leads, settings.apiKey, model, signal);
    for (const p of leads) if (map.has(p.id)) p.translation = map.get(p.id);
    note(`Gemini: translated ${map.size} posts to English in ${secondsSince(t0)}s`);
  } catch (e) {
    note(`Gemini: translation skipped: ${e.message}`);
  }
}

// curateAll — one Gemini request per platform, in parallel; the first failure cancels the other
async function curateAll(posts, settings, read) {
  const { goodModel, goneModels = [], limitedModels = {} } = await chrome.storage.local.get(['goodModel', 'goneModels', 'limitedModels']);
  const gone = new Set(goneModels);
  const limited = Object.fromEntries(Object.entries(limitedModels).filter(([, until]) => until > Date.now()));
  const abort = new AbortController();
  const options = {
    signal: abort.signal,
    prefer: goodModel,
    avoid: goneModels,
    onGone: m => gone.add(m),
    limited,
    onLimited: m => { limited[m] = Date.now() + LIMIT_COOLDOWN_MS; },
    read,
  };
  try {
    const results = await Promise.all(PLATFORM_IDS.map(async platform => {
      const own = posts.filter(p => p.platform === platform);
      if (!own.length) return { items: [], model: settings.model };
      const label = platformLabel(platform);
      const t0 = Date.now();
      try {
        const r = await curate(own, settings, { ...options, onRetry: msg => note(`Gemini ${label}: ${msg}`) });
        note(`Gemini ${label}: ${own.length} posts → ${r.items.length} groups (${r.unsorted} left unsorted) in ${secondsSince(t0)}s, model ${r.model}${r.retried ? ', changed thinking setting' : ''}`);
        return r;
      } catch (e) {
        if (!abort.signal.aborted) {
          note(`Gemini ${label}: failed after ${secondsSince(t0)}s: ${e.detail || e.message}`);
          abort.abort();
        }
        throw e;
      }
    }));
    return { results, signal: abort.signal };
  } finally {
    if (gone.size > goneModels.length) await chrome.storage.local.set({ goneModels: [...gone] });
    await chrome.storage.local.set({ limitedModels: limited });
  }
}

export async function summarize(autoTries = 0) {
  const { rawPosts } = await chrome.storage.local.get('rawPosts');
  if (!rawPosts?.posts?.length) throw new Error('No saved posts to summarize.');
  await setCrawlState({ status: 'summarizing', counts: rawPosts.counts });
  try {
    const settings = await getSettings();
    note(`Sending to Gemini, model ${settings.model}`);
    const { readStories = [] } = await chrome.storage.local.get('readStories');
    const read = readStories.slice(0, STORIES_SEND);
    const { results, signal } = await curateAll(rawPosts.posts, settings, read);
    const all = results.flatMap(r => r.items);
    const items = all.filter(it => !it.old);
    const hidden = Object.fromEntries(PLATFORM_IDS.map(p => [p, 0]));
    for (const it of all) if (it.old) hidden[it.post.platform] += 1;
    if (read.length) note(`Gemini: hid stories already read in earlier runs: X ${hidden.x}, Threads ${hidden.threads}`);
    const used = results.find(r => r.items.length)?.model;
    await translateItems(items, settings, used, signal);
    if (used) await chrome.storage.local.set({ goodModel: used });
    await chrome.storage.local.set({
      digest: { createdAt: Date.now(), crawledAt: rawPosts.crawledAt, counts: rawPosts.counts, total: rawPosts.posts.length, items, hidden },
      readStories: [...new Set([...items.map(storyText).filter(Boolean), ...readStories])].slice(0, STORIES_KEEP),
    });
    await setCrawlState({ status: 'idle', doneAt: Date.now(), topics: items.length, total: rawPosts.posts.length });
  } catch (e) {
    const retryAt = retryable(e) && autoTries < MAX_AUTO_RETRIES ? Date.now() + RETRY_WAIT_MS : 0;
    if (retryAt) chrome.alarms.create(ALARMS.autoRetry, { when: retryAt });
    await setCrawlState({ status: 'error', stage: 'ai', message: e.message, retryAt, autoTries });
  }
}

// retrySummary — manual Retry waits out the countdown; the auto-retry alarm counts its tries
export async function retrySummary(auto = false) {
  if (run.crawl || run.busy) throw new Error('Already running.');
  const { crawlState } = await chrome.storage.local.get('crawlState');
  if (!auto && crawlState?.retryAt > Date.now()) throw new Error('Retrying automatically when the countdown ends.');
  chrome.alarms.clear(ALARMS.autoRetry);
  const tries = auto ? (crawlState?.autoTries || 0) + 1 : 0;
  run.busy = true;
  withKeepAlive(() => summarize(tries))
    .catch(e => setCrawlState({ status: 'error', stage: 'ai', message: e.message }))
    .finally(() => { run.busy = false; });
}

export async function autoRetry() {
  const { crawlState } = await chrome.storage.local.get('crawlState');
  if (crawlState?.status === 'error' && crawlState.stage === 'ai' && crawlState.retryAt) await retrySummary(true).catch(() => {});
}
